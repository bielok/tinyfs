import { test, expect, describe, beforeEach } from "bun:test";
import "fake-indexeddb/auto";
import { TinyFS, O } from "../src/tinyfs.ts";
import {
    createSyncEngine,
    createTinyFSReplica,
    planSync,
    MemoryStateStore,
    sha256Hex,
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
                return {
                    size: node.data.length,
                    lastModified: node.lastModified,
                    async arrayBuffer () { return node.data.slice().buffer; },
                };
            },
            async createWritable () {
                let buf = new Uint8Array(0);
                return {
                    async write (data : Uint8Array) { buf = new Uint8Array(data); },
                    async close () { node.data = buf; node.lastModified = Date.now() + Math.random(); },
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
    });
});
