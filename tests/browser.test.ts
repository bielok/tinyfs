import puppeteer, { Browser, Page } from "puppeteer-core";
import { test, expect, describe, beforeAll, afterAll } from "bun:test";

let browser : Browser | null = null;
let page    : Page | null    = null;
let server  : any            = null;

beforeAll(async () =>
{
    server = Bun.serve({
        port: 0,
        async fetch (
            req : Request
        ) : Promise<Response>
        {
            const url  = new URL(req.url);
            const file = Bun.file("." + url.pathname);

            if (!await file.exists())
                return new Response("not found", { status: 404 });

            return new Response(file);
        },
    });

    browser = await puppeteer.launch({
        headless: !process.env.NO_HEADLESS,
        channel: 'chrome',
        args: ["--no-sandbox", "--disable-web-security"],
    });

    page = await browser.newPage();
    await page.goto(`http://localhost:${server.port}/tests/browser-harness.html`);
    await page.waitForFunction("typeof window.__tests !== 'undefined'");
    await page.evaluate(async () => {
        const { TinyFS } = window.tinyfs;
        window.tfs = await TinyFS.create("tinyfs");
    });
});

afterAll(async () => {
    if (browser)
        await browser.close();

    if (server)
        server.stop();
});

describe("browser", () => {
    for (const name of [
        "stat root directory",
        "stat nonexistent path",
        "stat a new directory",
        "stat a regular file",
        "mkdir and rmdir basic",
        "rmdir non-empty directory",
        "mkdir existing returns -1",
        "mkdir missing parent returns -1",
        "rmdir on root returns -1",
        "rmdir on regular file returns -1",
        "open with CREATE succeeds",
        "close invalid fd returns -1",
        "EXCLUSIVE fails on existing file",
        "open dir with WRONLY returns -1",
        "open without CREATE on missing file returns -1",
        "write and read back",
        "read 0 bytes at EOF on fresh file",
        "write across block boundary",
        "READ rejects writes",
        "WRITE rejects reads",
        "write 0 bytes returns 0",
        "lseek SET CURRENT END",
        "lseek invalid whence returns -1",
        "hard link preserves data",
        "unlink directory returns -1",
        "TRUNCATE clears file",
        "APPEND appends regardless of seek",
        "readdir lists entries",
        "readdir on regular file returns -1",
        "rename preserves data",
        "rename nonexistent source returns -1",
        "rmdir nonexistent directory returns -1",
        "exhaust fd table gracefully",
        "handle partial read",
        "overwrite at offset after seek",
        "write on directory fd returns -1",
        "read 0 bytes returns 0",
        "read on directory fd returns -1",
        "lseek invalid fd returns -1",
        "decrement nlink on unlink",
        "link directory returns -1",
        "link nonexistent source returns -1",
        "link target exists returns -1",
        "unlink nonexistent path returns -1",
        "unlink root returns -1",
        "TRUNCATE no-op on empty file",
        "TRUNCATE fails without CREATE on nonexistent file",
        "create and stat deeply nested dirs",
        "path normalization with ..",
        "two fds to same file write via one read via the other",
        "open unlink close close succeeds after unlink",
        "write exactly BLOCK_SIZE bytes",
        "write BLOCK_SIZE + 1 bytes cross one boundary",
        "write 2 times BLOCK_SIZE bytes",
        "unlink one link preserves data via the other",
        "unlink all links deletes file",
        "sparse file seek past EOF write read back",
        "APPEND with two fds both append to end",
        "fd slot reuse after close",
        "read fewer bytes than requested near EOF",
        "readdir empty directory returns empty array",
        "readdir nonexistent path returns -1",
        "rename overwrite existing target",
        "rename directory source succeeds",
        "rename target parent missing returns -1",
        "export and import roundtrip",
    ])
    {
        test(name, async () => {
            const result = await page!.evaluate(
                (n : string) => window.__tests[n]!(),
                name
            );

            expect(result).toBeNull();
        });
    }

    test("two-way sync against a real OPFS directory handle", async () => {
        const result = await page!.evaluate(async () => {
            const { TinyFS } = await import("/dist/tinyfs.esm.js" as any);
            const { createSyncEngine, createTinyFSReplica, MemoryStateStore } = await import("/dist/sync.esm.js" as any);
            const { createFSAReplica } = await import("/dist/fsa.esm.js" as any);

            const enc = (s : string) => new TextEncoder().encode(s);
            const dec = (b : Uint8Array | null) => new TextDecoder().decode(b!);

            const opfsRoot = await navigator.storage.getDirectory();
            const work = await opfsRoot.getDirectoryHandle("sync-test-" + Date.now(), { create: true });
            const tfs = await TinyFS.create("opfs-sync-" + Date.now());
            const engine = createSyncEngine({
                local: createTinyFSReplica(tfs, "/", "tfs"),
                remote: createFSAReplica(work, { id: "opfs" }),
                state: new MemoryStateStore(),
            });

            const writeOpfs = async (name : string, data : Uint8Array) => {
                const h = await work.getFileHandle(name, { create: true });
                const w = await h.createWritable();
                await w.write(data as unknown as BufferSource);
                await w.close();
            };

            await writeOpfs("from-disk.txt", enc("disk"));
            await engine.sync();
            const fromDisk = dec(await tfs.readFile("/from-disk.txt"));

            await tfs.writeFile("/from-web.txt", enc("web"));
            await engine.sync();
            const webFile = await (await work.getFileHandle("from-web.txt")).getFile();
            const fromWeb = dec(new Uint8Array(await webFile.arrayBuffer()));

            await tfs.unlink("/from-disk.txt");
            await engine.sync();
            let gone = false;
            try { await work.getFileHandle("from-disk.txt"); } catch { gone = true; }

            await tfs.writeFile("/conf.txt", enc("base"));
            await engine.sync();
            await tfs.writeFile("/conf.txt", enc("local"));
            await writeOpfs("conf.txt", enc("remote"));
            const rep = await engine.sync();
            const copy = rep.conflicts[0]?.copy as string | undefined;
            const remoteConf = dec(new Uint8Array(await (await (await work.getFileHandle("conf.txt")).getFile()).arrayBuffer()));
            const copyLocal  = copy ? dec((await tfs.readFile("/" + copy))!) : null;
            const copyRemoteFile = copy ? await (await work.getFileHandle(copy)).getFile() : null;
            const copyRemote = copyRemoteFile ? dec(new Uint8Array(await copyRemoteFile.arrayBuffer())) : null;

            return {
                fromDisk,
                fromWeb,
                gone,
                conflictCount: rep.conflicts.length,
                localWinner: dec(await tfs.readFile("/conf.txt")),
                remoteWinner: remoteConf,
                copyLocal,
                copyRemote,
            };
        });

        expect(result).toEqual({
            fromDisk: "disk",
            fromWeb: "web",
            gone: true,
            conflictCount: 1,
            localWinner: "local",
            remoteWinner: "local",
            copyLocal: "remote",
            copyRemote: "remote",
        });
    });
});
