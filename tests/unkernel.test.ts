import { test, expect, describe, beforeAll } from "bun:test";
import "fake-indexeddb/auto";
import { TinyFS } from "../src/tinyfs.ts";
import { createUnkernelFs, FsError } from "../src/unkernel.ts";

let tfs : TinyFS;
let fs  : ReturnType<typeof createUnkernelFs>;

beforeAll(async () => {
    tfs = await TinyFS.create("unkernel-adapter-" + Date.now());
    fs  = createUnkernelFs(tfs);
});

describe("unkernel adapter", () => {
    test("mkdir / create / getattr / readdir", async () => {
        await fs.mkdir!("/work", 0o750);
        const dir = await fs.getattr("/work");
        expect(dir.type).toBe("dir");
        expect(dir.mode).toBe(0o750);

        const f = await fs.create!("/work/a.txt", 0o600, { append: false });
        expect((await f.write!(0, new TextEncoder().encode("hello")))).toBe(5);
        await f.close!();

        const a = await fs.getattr("/work/a.txt");
        expect(a.type).toBe("file");
        expect(a.size).toBe(5);
        expect(a.mode).toBe(0o600);
        expect(a.nlink).toBe(1);

        const entries = await fs.readdir("/work");
        expect(entries).toEqual([{ name: "a.txt", type: "file", ino: a.ino, dev: 1 }]);
    });

    test("positional reads and writes through an open file", async () => {
        const f = await fs.open("/work/a.txt", { read: true, write: true, truncate: false, append: false });
        expect(new TextDecoder().decode(await f.read(1, 3))).toBe("ell");
        await f.write!(0, new TextEncoder().encode("H"));
        expect(new TextDecoder().decode(await f.read(0, 5))).toBe("Hello");
        await f.close!();
    });

    test("open file survives rename and unlink", async () => {
        const f = await fs.open("/work/a.txt", { read: true, write: true, truncate: false, append: false });
        await fs.rename!("/work/a.txt", "/work/b.txt");
        expect((await fs.getattr("/work/b.txt")).ino).toBe((await f.getattr!()).ino ?? 0) as any;

        await fs.remove!("/work/b.txt", false);
        expect(new TextDecoder().decode(await f.read(0, 5))).toBe("Hello");

        await Promise.resolve(fs.getattr("/work/b.txt")).then(
            () => { throw new Error("expected ENOENT"); },
            (err : any) => expect(err).toBeInstanceOf(FsError),
        );

        await f.close!();
    });

    test("symlinks", async () => {
        await fs.symlink!("/work/link", "b.txt");
        expect(await fs.readlink!("/work/link")).toBe("b.txt");
        expect((await fs.getattr("/work/link")).type).toBe("symlink");
    });

    test("hard links and nlink", async () => {
        const f = await fs.create!("/work/h1", 0o644, { append: false });
        await f.write!(0, new TextEncoder().encode("x"));
        await f.close!();
        await fs.link!("/work/h1", "/work/h2");
        expect((await fs.getattr("/work/h1")).nlink).toBe(2);
        expect((await fs.getattr("/work/h2")).ino).toBe((await fs.getattr("/work/h1")).ino);
    });

    test("setattr size, mode and times", async () => {
        await fs.setattr!("/work/h1", { mode: 0o755, size: 1, mtimeMs: 1234567, atimeMs: 7654321 });
        const a = await fs.getattr("/work/h1");
        expect(a.mode).toBe(0o755);
        expect(a.size).toBe(1);
        expect(a.mtimeMs).toBe(1234567);
        expect(a.atimeMs).toBe(7654321);
    });

    test("rename directory and reject moving into itself", async () => {
        await fs.mkdir!("/d", 0o755);
        await fs.mkdir!("/d/sub", 0o755);
        await fs.rename!("/d", "/d2");
        expect((await fs.getattr("/d2/sub")).type).toBe("dir");
        await Promise.resolve(fs.rename!("/d2", "/d2/sub/x")).then(
            () => { throw new Error("expected failure"); },
            (err : any) => expect(err).toBeInstanceOf(FsError),
        );
    });

    test("create works without the optional flags argument (unkernel calls create(path, mode))", async () => {
        const f = await fs.create!("/no-flags.txt", 0o644);
        expect((await f.write!(0, new TextEncoder().encode("ok")))).toBe(2);
        await f.close!();
        expect((await fs.getattr("/no-flags.txt")).size).toBe(2);
    });

    test("create with append flag appends", async () => {
        const f = await fs.create!("/append.txt", 0o644, { append: true });
        await f.write!(0, new TextEncoder().encode("a"));
        await f.close!();
        const g = await fs.open("/append.txt", { read: true, write: true, truncate: false, append: true });
        await g.write!(0, new TextEncoder().encode("b"));
        await g.close!();
        const r = await fs.open("/append.txt", { read: true, write: false, truncate: false, append: false });
        expect(new TextDecoder().decode((await r.read(0, 2)) as Uint8Array)).toBe("ab");
        await r.close!();
    });

    test("errors carry errno codes", async () => {
        await Promise.resolve(fs.getattr("/nope")).then(
            () => { throw new Error("expected ENOENT"); },
            (err : any) => {
                expect(err).toBeInstanceOf(FsError);
                expect(err.code).toBe("ENOENT");
                expect(err.errno).toBe(2);
            },
        );

        await Promise.resolve(fs.mkdir!("/d2", 0o755)).then(
            () => { throw new Error("expected EEXIST"); },
            (err : any) => expect(err.code).toBe("EEXIST"),
        );
    });
});
