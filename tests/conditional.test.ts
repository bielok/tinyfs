import { test, expect, describe, beforeAll } from "bun:test";
import "fake-indexeddb/auto";
import { TinyFS, O } from "../src/tinyfs.ts";
import type { StatBuf } from "../src/tinyfs.ts";

let tfs : TinyFS;

beforeAll(async () => {
    tfs = await TinyFS.create("conditional-" + Date.now());
});

async function sb (path : string) : Promise<StatBuf> {
    const b : StatBuf = { size: 0, mode: 0, nlink: 0 };
    expect(await tfs.lstat(path, b)).toBe(0);
    return b;
}

describe("conditional operations", () => {
    test("unlinkChecked rejects a stale version and succeeds with the current one", async () => {
        const fd = await tfs.open("/f", O.CREATE | O.WRITE);
        await tfs.write(fd, new Uint8Array([1]), 1);
        tfs.close(fd);

        const before = await sb("/f");
        const fd2 = await tfs.open("/f", O.WRITE);
        await tfs.write(fd2, new Uint8Array([2, 3]), 2);
        tfs.close(fd2);

        expect(await tfs.unlinkChecked("/f", before.ino!, before.version!)).toBe(-2);
        expect(await tfs.lstat("/f", { size: 0, mode: 0, nlink: 0 })).toBe(0);

        const now = await sb("/f");
        expect(await tfs.unlinkChecked("/f", now.ino!, now.version!)).toBe(0);
        expect(await tfs.lstat("/f", { size: 0, mode: 0, nlink: 0 })).toBe(-1);
    });

    test("renameChecked requires destination state to match", async () => {
        const mk = async (path : string, byte : number) => {
            const fd = await tfs.open(path, O.CREATE | O.WRITE);
            await tfs.write(fd, new Uint8Array([byte]), 1);
            tfs.close(fd);
        };

        await mk("/src", 1);
        await mk("/dst", 2);

        const src = await sb("/src");
        const dst = await sb("/dst");

        // Destination changed after scan -> -2, no mutation.
        const fd = await tfs.open("/dst", O.WRITE);
        await tfs.write(fd, new Uint8Array([9]), 1);
        tfs.close(fd);

        expect(await tfs.renameChecked("/src", "/dst", src.ino!, src.version!, dst.ino!, dst.version!)).toBe(-2);
        expect(await tfs.lstat("/src", { size: 0, mode: 0, nlink: 0 })).toBe(0);

        const dstNow = await sb("/dst");
        expect(await tfs.renameChecked("/src", "/dst", src.ino!, src.version!, dstNow.ino!, dstNow.version!)).toBe(0);
        expect(await tfs.lstat("/src", { size: 0, mode: 0, nlink: 0 })).toBe(-1);
        expect(await tfs.lstat("/dst", { size: 0, mode: 0, nlink: 0 })).toBe(0);

        // Expecting absent target but it exists -> -2.
        await mk("/src2", 3);
        const s2 = await sb("/src2");
        const d2 = await sb("/dst");
        expect(await tfs.renameChecked("/src2", "/dst", s2.ino!, s2.version!, 0, 0)).toBe(-2);

        // Expecting absent target and absent target -> success.
        expect(await tfs.renameChecked("/src2", "/fresh", s2.ino!, s2.version!, 0, 0)).toBe(0);
        expect(await tfs.lstat("/fresh", { size: 0, mode: 0, nlink: 0 })).toBe(0);
    });
});
