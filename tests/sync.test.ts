import { test, expect, describe, beforeEach } from "bun:test";
import "fake-indexeddb/auto";
import { TinyFS, O } from "../src/tinyfs.ts";
import {
    createSyncEngine,
    createTinyFSReplica,
    planSync,
    MemoryStateStore,
    sha256Hex,
    SyncConcurrentError,
    SyncSafetyError,
    restoreFromTrash,
    pruneTrash,
} from "../src/sync.ts";
import type { Manifest, SyncEntry, SyncReplica, SyncState, HashCache } from "../src/sync.ts";

function file (content : string) : SyncEntry {
    return {
        type: "file",
        size: new TextEncoder().encode(content).length,
        mtimeMs: 1,
        mode: 0o644,
        hash: "h:" + content,
    };
}

function manifest (entries : Record<string, SyncEntry>) : Manifest {
    const m : Manifest = new Map();
    for (const [k, v] of Object.entries(entries)) m.set(k, v);
    return m;
}

describe("planSync", () => {
    test("initial merge copies both sides and deletes nothing", () => {
        const local  = manifest({ "a.txt": file("a"), "dir": { type: "dir", size: 0, mtimeMs: 0, mode: 0o755, hash: "" } });
        const remote = manifest({ "b.txt": file("b") });

        const plan = planSync(new Map(), local, remote);
        expect(plan.desired.has("a.txt")).toBe(true);
        expect(plan.desired.has("b.txt")).toBe(true);
        expect(plan.desired.has("dir")).toBe(true);
        expect(plan.conflicts.length).toBe(0);
    });

    test("pushes local-only change and pulls remote-only change", () => {
        const base   = manifest({ "a.txt": file("a"), "b.txt": file("b") });
        const local  = manifest({ "a.txt": file("a2"), "b.txt": file("b") });
        const remote = manifest({ "a.txt": file("a"), "b.txt": file("b2") });

        const plan = planSync(base, local, remote);
        expect(plan.desired.get("a.txt")!.hash).toBe("h:a2");
        expect(plan.desired.get("b.txt")!.hash).toBe("h:b2");
    });

    test("deletes propagate only with base evidence", () => {
        const base   = manifest({ "a.txt": file("a"), "b.txt": file("b") });
        const local  = manifest({ "b.txt": file("b") });
        const remote = manifest({ "a.txt": file("a"), "b.txt": file("b") });

        const plan = planSync(base, local, remote);
        expect(plan.desired.has("a.txt")).toBe(false);
        expect(plan.desired.has("b.txt")).toBe(true);
    });

    test("modify vs delete keeps the modification", () => {
        const base   = manifest({ "a.txt": file("a") });
        const local  = manifest({ "a.txt": file("changed") });
        const remote = manifest({});

        const plan = planSync(base, local, remote);
        expect(plan.desired.get("a.txt")!.hash).toBe("h:changed");
    });

    test("divergent edits keep both via conflict copy", () => {
        const base   = manifest({ "a.txt": file("base") });
        const local  = manifest({ "a.txt": file("local") });
        const remote = manifest({ "a.txt": file("remote") });

        const plan = planSync(base, local, remote);
        expect(plan.desired.get("a.txt")!.hash).toBe("h:local");
        expect(plan.conflicts.length).toBe(1);
        const copy = plan.desired.get(plan.conflicts[0]!.copy)!;
        expect(copy.hash).toBe("h:remote");
    });
});

async function newSyncPair (state? : MemoryStateStore) {
    const db = "sync-" + Math.random().toString(36).slice(2);
    const a = await TinyFS.create(db + "-a");
    const b = await TinyFS.create(db + "-b");
    const local  = createTinyFSReplica(a, "/", "a");
    const remote = createTinyFSReplica(b, "/", "b");
    const store  = state ?? new MemoryStateStore();
    const engine = createSyncEngine({ local, remote, state: store });
    return { a, b, local, remote, engine, store };
}

describe("two-way sync", () => {
    test("merges, pushes, pulls and propagates deletes", async () => {
        const { a, b, engine } = await newSyncPair();

        await a.writeFile("/local.txt", new TextEncoder().encode("L"));
        await b.writeFile("/remote.txt", new TextEncoder().encode("R"));

        let rep = await engine.sync();
        expect(new TextDecoder().decode((await a.readFile("/remote.txt"))!)).toBe("R");
        expect(new TextDecoder().decode((await b.readFile("/local.txt"))!)).toBe("L");

        await a.writeFile("/local.txt", new TextEncoder().encode("L2"));
        rep = await engine.sync();
        expect(new TextDecoder().decode((await b.readFile("/local.txt"))!)).toBe("L2");
        expect(rep.remoteWrites).toContain("local.txt");

        await b.writeFile("/remote.txt", new TextEncoder().encode("R2"));
        rep = await engine.sync();
        expect(new TextDecoder().decode((await a.readFile("/remote.txt"))!)).toBe("R2");
        expect(rep.localWrites).toContain("remote.txt");

        await a.unlink("/local.txt");
        rep = await engine.sync();
        expect(await b.stat("/local.txt", { size: 0, mode: 0, nlink: 0 })).toBe(-1);
        expect(rep.remoteDeletes).toContain("local.txt");
    });

    test("directories and nested files round-trip", async () => {
        const { a, b, engine } = await newSyncPair();
        await a.mkdir("/src");
        await a.mkdir("/src/lib");
        await a.writeFile("/src/lib/x.ts", new TextEncoder().encode("export {}"));

        await engine.sync();
        expect(await b.readFile("/src/lib/x.ts")).not.toBeNull();
        expect(new TextDecoder().decode((await b.readFile("/src/lib/x.ts"))!)).toBe("export {}");
    });

    test("conflicting edits converge with a conflict copy", async () => {
        const { a, b, engine } = await newSyncPair();
        await a.writeFile("/f.txt", new TextEncoder().encode("base"));
        await engine.sync();

        await a.writeFile("/f.txt", new TextEncoder().encode("local"));
        await b.writeFile("/f.txt", new TextEncoder().encode("remote"));

        const rep = await engine.sync();
        expect(rep.conflicts.length).toBe(1);
        const copy = rep.conflicts[0]!.copy;

        expect(new TextDecoder().decode((await a.readFile("/f.txt"))!)).toBe("local");
        expect(new TextDecoder().decode((await b.readFile("/f.txt"))!)).toBe("local");
        expect(new TextDecoder().decode((await a.readFile("/" + copy))!)).toBe("remote");
        expect(new TextDecoder().decode((await b.readFile("/" + copy))!)).toBe("remote");

        const again = await engine.sync();
        expect(again.localWrites.length).toBe(0);
        expect(again.remoteWrites.length).toBe(0);
        expect(again.conflicts.length).toBe(0);
    });

    test("delete vs modify converges to the modified file", async () => {
        const { a, b, engine } = await newSyncPair();
        await a.writeFile("/f.txt", new TextEncoder().encode("base"));
        await engine.sync();

        await a.unlink("/f.txt");
        await b.writeFile("/f.txt", new TextEncoder().encode("edited"));

        await engine.sync();
        expect(new TextDecoder().decode((await a.readFile("/f.txt"))!)).toBe("edited");
        expect(new TextDecoder().decode((await b.readFile("/f.txt"))!)).toBe("edited");
    });

    test("excludes .git by default", async () => {
        const { a, b, engine } = await newSyncPair();
        await a.mkdir("/.git");
        await a.writeFile("/.git/HEAD", new TextEncoder().encode("ref"));
        await a.writeFile("/keep.txt", new TextEncoder().encode("k"));

        await engine.sync();
        expect(await b.stat("/.git/HEAD", { size: 0, mode: 0, nlink: 0 })).toBe(-1);
        expect(await b.readFile("/keep.txt")).not.toBeNull();
    });

    test("file vs directory conflict preserves the file before replacing it", async () => {
        const { a, b, engine } = await newSyncPair();
        await a.writeFile("/x", new TextEncoder().encode("LOCALFILE"));
        await b.mkdir("/x");
        await b.writeFile("/x/child", new TextEncoder().encode("C"));

        const rep = await engine.sync();
        expect(rep.conflicts.length).toBe(1);
        const copy = rep.conflicts[0]!.copy;

        // Directory wins the original path; the file content survives as a
        // conflict copy on both sides and in the trash on the side it came from.
        const sb : { size : number; mode : number; nlink : number } = { size: 0, mode: 0, nlink: 0 };
        expect((await a.stat("/x", sb))).toBe(0);
        expect((sb.mode & O.TYPE_DIR) !== 0).toBe(true);
        expect(new TextDecoder().decode((await a.readFile("/" + copy))!)).toBe("LOCALFILE");
        expect(new TextDecoder().decode((await b.readFile("/" + copy))!)).toBe("LOCALFILE");
        expect(new TextDecoder().decode((await b.readFile("/x/child"))!)).toBe("C");

        const hash = await sha256Hex(new TextEncoder().encode("LOCALFILE"));
        expect(new TextDecoder().decode((await a.readFile(`/.tinyfs-sync/trash/${hash}/x`))!)).toBe("LOCALFILE");
    });

    test("deletes keep a recoverable trash copy", async () => {
        const { a, b, engine } = await newSyncPair();
        await a.writeFile("/f.txt", new TextEncoder().encode("valuable"));
        await engine.sync();
        await a.unlink("/f.txt");
        const rep = await engine.sync();
        expect(rep.remoteDeletes).toContain("f.txt");

        const hash = await sha256Hex(new TextEncoder().encode("valuable"));
        expect((await b.stat("/f.txt", { size: 0, mode: 0, nlink: 0 }))).toBe(-1);
        expect(new TextDecoder().decode((await b.readFile(`/.tinyfs-sync/trash/${hash}/f.txt`))!)).toBe("valuable");
    });

    test("a failure before commit leaves the original and old base intact, then recovers", async () => {
        const { a, b, local, remote, store } = await newSyncPair();
        await a.writeFile("/f.txt", new TextEncoder().encode("v1"));
        await createSyncEngine({ local, remote, state: store }).sync();

        let failNext = true;
        const flakyRemote : SyncReplica = {
            ...remote,
            async commitStage (token : string, path : string, mode? : number) {
                if (failNext) { failNext = false; throw new Error("simulated crash"); }
                return remote.commitStage(token, path, mode);
            },
        };

        await a.writeFile("/f.txt", new TextEncoder().encode("v2"));
        const engine = createSyncEngine({ local, remote: flakyRemote, state: store });

        await expect(engine.sync()).rejects.toThrow("simulated crash");

        // Local was updated; remote still has v1; base was not advanced, and
        // v1 is in remote trash only if it was replaced (it was not).
        expect(new TextDecoder().decode((await a.readFile("/f.txt"))!)).toBe("v2");
        expect(new TextDecoder().decode((await b.readFile("/f.txt"))!)).toBe("v1");
        expect(await store.load().then(s => s?.base["f.txt"]?.hash)).toBe(await sha256Hex(new TextEncoder().encode("v1")));

        // Next cycle with a healthy replica converges without loss.
        const rep = await createSyncEngine({ local, remote, state: store }).sync();
        expect(new TextDecoder().decode((await b.readFile("/f.txt"))!)).toBe("v2");
        expect(rep.conflicts.length).toBe(0);
    });

    test("concurrent modification after scan aborts instead of being overwritten", async () => {
        const { a, b, local, remote, store } = await newSyncPair();
        await a.writeFile("/f.txt", new TextEncoder().encode("base"));
        await createSyncEngine({ local, remote, state: store }).sync();

        await a.writeFile("/f.txt", new TextEncoder().encode("agent-edit"));

        // These replicas mutate the scanned side right after its scan, simulating
        // an editor/agent writing between scan and apply.
        let mutated = false;
        const racing : SyncReplica = {
            ...remote,
            async scan (cache, exclude) {
                const m = await remote.scan(cache, exclude);
                if (!mutated) { mutated = true; await b.writeFile("/f.txt", new TextEncoder().encode("user-edit")); }
                return m;
            },
        };

        const engine = createSyncEngine({ local, remote: racing, state: store });
        const rep = await engine.sync();
        expect(rep.conflicts.length).toBe(1);
        const copy = rep.conflicts[0]!.copy;

        // The retry re-scanned, saw both edits and preserved both as a conflict.
        expect(new TextDecoder().decode((await a.readFile("/f.txt"))!)).toBe("agent-edit");
        expect(new TextDecoder().decode((await b.readFile("/f.txt"))!)).toBe("agent-edit");
        expect(new TextDecoder().decode((await a.readFile("/" + copy))!)).toBe("user-edit");
        expect(new TextDecoder().decode((await b.readFile("/" + copy))!)).toBe("user-edit");
    });

    test("refuses case/normalization collisions on case-insensitive replicas", async () => {
        const { createFSAReplica } = await import("../src/fsa.ts");
        const { a } = await newSyncPair();
        const tfsA = a;
        await tfsA.writeFile("/Foo", new TextEncoder().encode("A"));
        await tfsA.writeFile("/foo", new TextEncoder().encode("B"));

        const root = memDir() as Extract<MemNode, { kind: "dir" }>;
        const fsa = createFSAReplica(makeFakeHandle(root), { id: "disk" });
        const engine = createSyncEngine({
            local: createTinyFSReplica(tfsA, "/", "tfs"),
            remote: fsa,
            state: new MemoryStateStore(),
        });

        await expect(engine.sync()).rejects.toBeInstanceOf(SyncSafetyError);
        expect(root.children.has("Foo")).toBe(false);
        expect(root.children.has("foo")).toBe(false);
    });

    test("FSA preserved-mtime same-size edits are still detected", async () => {
        const { createFSAReplica } = await import("../src/fsa.ts");
        const tfs = await TinyFS.create("fsa-racy-" + Date.now());
        const root = memDir() as Extract<MemNode, { kind: "dir" }>;
        const oldMtime = Date.now() - 60_000;
        const node = { kind: "file" as const, data: new TextEncoder().encode("aaaa"), lastModified: oldMtime };
        root.children.set("f.txt", node);

        const fsa = createFSAReplica(makeFakeHandle(root), { id: "disk" });
        const engine = createSyncEngine({
            local: createTinyFSReplica(tfs, "/", "tfs"),
            remote: fsa,
            state: new MemoryStateStore(),
        });

        await engine.sync();
        expect(new TextDecoder().decode((await tfs.readFile("/f.txt"))!)).toBe("aaaa");

        // Old mtime + same size + new content: caching by metadata alone would
        // miss this forever; default FSA scanning re-hashes.
        node.data = new TextEncoder().encode("bbbb");
        await engine.sync();
        expect(new TextDecoder().decode((await tfs.readFile("/f.txt"))!)).toBe("bbbb");
    });

    test("trash can be listed, restored and pruned", async () => {
        const { a, b, local, remote, store } = await newSyncPair();
        const enc = (s : string) => new TextEncoder().encode(s);
        const dec = (u : Uint8Array | null) => new TextDecoder().decode(u!);
        const engine = createSyncEngine({ local, remote, state: store });

        await a.writeFile("/one.txt", enc("one"));
        await a.writeFile("/two.txt", enc("two"));
        await engine.sync();
        await a.unlink("/one.txt");
        await engine.sync();
        await a.unlink("/two.txt");
        await engine.sync();

        const items = await remote.listTrash();
        expect(items.length).toBe(2);

        const one = items.find(i => i.path === "one.txt")!;
        await restoreFromTrash(remote, one, "/restored.txt");
        expect(dec(await b.readFile("/restored.txt"))).toBe("one");

        // Restoring over an existing file preserves the overwritten version.
        await restoreFromTrash(remote, items.find(i => i.path === "two.txt")!, "/restored.txt");
        expect(dec(await b.readFile("/restored.txt"))).toBe("two");

        // A sync brings the restored file back to the other side.
        await engine.sync();
        expect(dec(await a.readFile("/restored.txt"))).toBe("two");

        const removed = await pruneTrash(remote, { keep: 1 });
        expect(removed).toBeGreaterThanOrEqual(2);
        expect((await remote.listTrash()).length).toBeLessThanOrEqual(1);
    });

    test("leftover staging from a crash is cleaned up", async () => {
        const { a, b, engine } = await newSyncPair();
        // A valid internal root (marker present) with a leftover staging file.
        await a.mkdir("/.tinyfs-sync");
        await a.writeFile("/.tinyfs-sync/owner", new TextEncoder().encode("tinyfs-sync-internal-v1"));
        await a.mkdir("/.tinyfs-sync/tmp");
        await a.writeFile("/.tinyfs-sync/tmp/stale-token", new TextEncoder().encode("junk"));
        await a.writeFile("/real.txt", new TextEncoder().encode("real"));

        await engine.sync();
        expect(await a.stat("/.tinyfs-sync/tmp", { size: 0, mode: 0, nlink: 0 })).toBe(-1);
        expect(new TextDecoder().decode((await b.readFile("/real.txt"))!)).toBe("real");
        expect(await b.stat("/.tinyfs-sync/tmp", { size: 0, mode: 0, nlink: 0 })).toBe(-1);
    });

    test("an unowned .tinyfs-sync directory is never touched", async () => {
        const { a, b, engine } = await newSyncPair();
        await a.mkdir("/.tinyfs-sync");
        await a.writeFile("/.tinyfs-sync/user-data.txt", new TextEncoder().encode("important"));
        await a.writeFile("/real.txt", new TextEncoder().encode("real"));

        await expect(engine.sync()).rejects.toBeInstanceOf(SyncSafetyError);
        expect(new TextDecoder().decode((await a.readFile("/.tinyfs-sync/user-data.txt"))!)).toBe("important");
        expect(await b.stat("/real.txt", { size: 0, mode: 0, nlink: 0 })).toBe(-1);
    });

    test("symlinks are left untouched instead of being deleted or synced", async () => {
        const { a, b, engine } = await newSyncPair();
        await a.writeFile("/target.txt", new TextEncoder().encode("T"));
        await a.symlink("target.txt", "/link");
        await b.writeFile("/other.txt", new TextEncoder().encode("O"));

        await engine.sync();
        expect(await a.readlink("/link")).toBe("target.txt");
        expect(await b.stat("/link", { size: 0, mode: 0, nlink: 0 })).toBe(-1);
        expect(new TextDecoder().decode((await a.readFile("/other.txt"))!)).toBe("O");
    });

    test("a corrupt/partial trash copy is rewritten before the original is destroyed", async () => {
        const { a, b, engine } = await newSyncPair();
        await a.writeFile("/f.txt", new TextEncoder().encode("keepme"));
        await engine.sync();

        const hash = await sha256Hex(new TextEncoder().encode("keepme"));
        await b.mkdir("/.tinyfs-sync");
        await b.mkdir(`/.tinyfs-sync/trash`);
        await b.mkdir(`/.tinyfs-sync/trash/${hash}`);
        await b.writeFile(`/.tinyfs-sync/trash/${hash}/f.txt`, new TextEncoder().encode("partial"));

        await a.unlink("/f.txt");
        await engine.sync();

        expect(await b.stat("/f.txt", { size: 0, mode: 0, nlink: 0 })).toBe(-1);
        expect(new TextDecoder().decode((await b.readFile(`/.tinyfs-sync/trash/${hash}/f.txt`))!)).toBe("keepme");
    });

    test("streams multi-chunk files without corruption", async () => {
        const { createFSAReplica } = await import("../src/fsa.ts");
        const tfs = await TinyFS.create("fsa-large-" + Date.now());
        const root = memDir() as Extract<MemNode, { kind: "dir" }>;

        const size = 700 * 1024;
        const big = new Uint8Array(size);
        for (let i = 0; i < size; i++) big[i] = (i * 13 + 5) & 0xff;
        root.children.set("big.bin", { kind: "file", data: big, lastModified: 10 });

        const fsa = createFSAReplica(makeFakeHandle(root), { id: "disk" });
        const engine = createSyncEngine({
            local: createTinyFSReplica(tfs, "/", "tfs"),
            remote: fsa,
            state: new MemoryStateStore(),
        });

        await engine.sync();
        const got = (await tfs.readFile("/big.bin"))!;
        expect(got.length).toBe(size);
        expect(await sha256Hex(got)).toBe(await sha256Hex(big));

        const updated = new Uint8Array(size);
        updated.set(big);
        updated[350 * 1024] = (updated[350 * 1024]! + 1) & 0xff;
        await tfs.writeFile("/big.bin", updated);
        await engine.sync();

        const node = root.children.get("big.bin") as Extract<MemNode, { kind: "file" }>;
        expect(node.data.length).toBe(size);
        expect(await sha256Hex(node.data)).toBe(await sha256Hex(updated));
    });

    test("fault injection at every remote mutation recovers without loss", async () => {
        for (let failAt = 1; failAt <= 12; failAt++)
        {
            const { a, b, local, remote, store } = await newSyncPair();
            const enc = (s : string) => new TextEncoder().encode(s);
            const dec = (u : Uint8Array | null) => new TextDecoder().decode(u!);

            await a.writeFile("/a.txt", enc("old-a"));
            await a.writeFile("/b.txt", enc("old-b"));
            await a.writeFile("/c.txt", enc("same"));
            await createSyncEngine({ local, remote, state: store }).sync();

            await a.writeFile("/a.txt", enc("new-a"));
            await a.unlink("/b.txt");
            await a.writeFile("/d.txt", enc("new-d"));

            let calls = 0;
            let injected = false;
            const wrapped : SyncReplica = {
                ...remote,
                async stageChunks (path, chunks, hash) {
                    calls++;
                    if (calls === failAt) { injected = true; throw new Error("inject stage"); }
                    return remote.stageChunks(path, chunks, hash);
                },
                async commitStage (token, path, mode, expected) {
                    calls++;
                    if (calls === failAt) { injected = true; throw new Error("inject commit"); }
                    return remote.commitStage(token, path, mode, expected);
                },
                async preserve (path, entry) {
                    calls++;
                    if (calls === failAt) { injected = true; throw new Error("inject preserve"); }
                    return remote.preserve(path, entry);
                },
                async remove (path, type, expected) {
                    calls++;
                    if (calls === failAt) { injected = true; throw new Error("inject remove"); }
                    return remote.remove(path, type, expected);
                },
            };

            try
            {
                await createSyncEngine({ local, remote: wrapped, state: store }).sync();
            }
            catch
            {
                // expected at the injected point
            }

            const rep = await createSyncEngine({ local, remote, state: store }).sync();
            expect(rep.conflicts.length).toBe(0);

            expect(dec(await a.readFile("/a.txt"))).toBe("new-a");
            expect(dec(await b.readFile("/a.txt"))).toBe("new-a");
            expect(dec(await a.readFile("/d.txt"))).toBe("new-d");
            expect(dec(await b.readFile("/d.txt"))).toBe("new-d");
            expect(await a.stat("/b.txt", { size: 0, mode: 0, nlink: 0 })).toBe(-1);
            expect(await b.stat("/b.txt", { size: 0, mode: 0, nlink: 0 })).toBe(-1);
            expect(dec(await a.readFile("/c.txt"))).toBe("same");
            expect(dec(await b.readFile("/c.txt"))).toBe("same");

            const oldAHash = await sha256Hex(enc("old-a"));
            expect(dec(await b.readFile(`/.tinyfs-sync/trash/${oldAHash}/a.txt`))).toBe("old-a");

            if (!injected && failAt > 8)
                break;
        }
    });

    test("persists base across engines and restarts", async () => {
        const store = new MemoryStateStore();
        const { a, b, engine } = await newSyncPair(store);
        await a.writeFile("/f.txt", new TextEncoder().encode("one"));
        await engine.sync();
        await a.unlink("/f.txt");
        const engine2 = createSyncEngine({
            local: createTinyFSReplica(a, "/", "a"),
            remote: createTinyFSReplica(b, "/", "b"),
            state: store,
        });
        await engine2.sync();
        expect(await b.stat("/f.txt", { size: 0, mode: 0, nlink: 0 })).toBe(-1);
    });
});

// Minimal in-memory File System Access directory mock for exercising fsaReplica.

type MemNode =
    | { kind: "file"; data: Uint8Array; lastModified: number }
    | { kind: "dir"; children: Map<string, MemNode> };

function memDir () : MemNode { return { kind: "dir", children: new Map() }; }

function makeFakeHandle (node : MemNode, name = "", rootNode? : MemNode) : any
{
    if (node.kind === "file")
    {
        return {
            kind: "file",
            name,
            async getFile () {
                const data = node.data.slice();
                return {
                    size: data.length,
                    lastModified: node.lastModified,
                    async arrayBuffer () { return data.slice().buffer; },
                    stream () {
                        return new ReadableStream<Uint8Array>({
                            start (controller) {
                                const step = 64 * 1024;
                                for (let i = 0; i < data.length; i += step)
                                    controller.enqueue(data.subarray(i, Math.min(data.length, i + step)));
                                controller.close();
                            },
                        });
                    },
                };
            },
            async createWritable () {
                const chunks : Uint8Array[] = [];
                return {
                    async write (data : Uint8Array) { chunks.push(new Uint8Array(data)); },
                    async close () {
                        let total = 0;
                        for (const c of chunks) total += c.length;
                        const buf = new Uint8Array(total);
                        let off = 0;
                        for (const c of chunks) { buf.set(c, off); off += c.length; }
                        node.data = buf;
                        node.lastModified = Date.now() + Math.random();
                    },
                };
            },
        };
    }

    const handle : any = {
        kind: "directory",
        name,
        async getDirectoryHandle (childName : string, opts? : { create?: boolean }) {
            let child = node.children.get(childName);
            if (child === undefined)
            {
                if (!opts?.create) throw new DOMException("missing", "NotFoundError");
                child = memDir();
                node.children.set(childName, child);
            }
            if (child.kind !== "dir") throw new DOMException("type mismatch", "TypeMismatchError");
            return makeFakeHandle(child, childName);
        },
        async getFileHandle (childName : string, opts? : { create?: boolean }) {
            let child = node.children.get(childName);
            if (child === undefined)
            {
                if (!opts?.create) throw new DOMException("missing", "NotFoundError");
                child = { kind: "file", data: new Uint8Array(0), lastModified: Date.now() };
                node.children.set(childName, child);
            }
            if (child.kind !== "file") throw new DOMException("type mismatch", "TypeMismatchError");
            return makeFakeHandle(child, childName);
        },
        async removeEntry (childName : string, opts? : { recursive?: boolean }) {
            const child = node.children.get(childName);
            if (child === undefined) throw new DOMException("missing", "NotFoundError");
            if (child.kind === "dir" && child.children.size > 0 && !opts?.recursive)
                throw new DOMException("not empty", "InvalidModificationError");
            node.children.delete(childName);
        },
        async *entries () {
            for (const [childName, child] of node.children)
                yield [childName, makeFakeHandle(child, childName)] as [string, any];
        },
    };

    return handle;
}

describe("FSA replica (mock)", () => {
    test("syncs with tinyfs", async () => {
        const { createFSAReplica } = await import("../src/fsa.ts");
        const tfs = await TinyFS.create("fsa-sync-" + Date.now());
        const root = memDir() as Extract<MemNode, { kind: "dir" }>;
        root.children.set("local.txt", { kind: "file", data: new TextEncoder().encode("hello"), lastModified: 5 });

        const fsa = createFSAReplica(makeFakeHandle(root), { id: "disk" });
        const tfsRep = createTinyFSReplica(tfs, "/", "tfs");
        const engine = createSyncEngine({ local: tfsRep, remote: fsa, state: new MemoryStateStore() });

        await engine.sync();
        expect(new TextDecoder().decode((await tfs.readFile("/local.txt"))!)).toBe("hello");

        await tfs.mkdir("/nested");
        await tfs.writeFile("/nested/a.txt", new TextEncoder().encode("A"));
        await engine.sync();
        const nested = root.children.get("nested") as any;
        expect(nested.kind).toBe("dir");
        const a = nested.children.get("a.txt");
        expect(new TextDecoder().decode(a.data)).toBe("A");

        await tfs.unlink("/local.txt");
        await engine.sync();
        expect(root.children.has("local.txt")).toBe(false);

        const trash = await fsa.listTrash();
        expect(trash.length).toBe(1);
        await restoreFromTrash(fsa, trash[0]!, "restored.txt");
        expect(new TextDecoder().decode(await fsa.read("restored.txt"))).toBe("hello");
        expect(await pruneTrash(fsa, { keep: 0 })).toBe(1);
        expect((await fsa.listTrash()).length).toBe(0);
    });
});
