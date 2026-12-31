// Two-way filesystem sync.
//
// The model is Syncthing-like: each side produces a manifest (path, type,
// size, mtime, content hash), the last agreed manifest is persisted as the
// base, and a three-way merge computes one desired tree applied to both
// sides. Because both replicas are local to the same browser tab there is no
// network protocol or vector clock involved.

import { TinyFS, O } from "./tinyfs.ts";
import type { StatBuf, DirEnt } from "./tinyfs.ts";

export type SyncEntryType = "file" | "dir" | "symlink";

export interface SyncEntry
{
    type     : SyncEntryType;
    size     : number;
    mtimeMs  : number;
    mode     : number;
    hash     : string;
}

export type Manifest = Map<string, SyncEntry>;

export interface HashCacheEntry
{
    size    : number;
    mtimeMs : number;
    hash    : string;
}

export type HashCache = Map<string, HashCacheEntry>;

export interface SyncReplica
{
    readonly id : string;
    scan(cache : HashCache, exclude : (path : string) => boolean): Promise<Manifest>;
    read(path : string): Promise<Uint8Array>;
    write(path : string, data : Uint8Array, mode? : number): Promise<void>;
    mkdir(path : string): Promise<void>;
    remove(path : string, type : SyncEntryType): Promise<void>;
    setMode?(path : string, mode : number): Promise<void>;
    onDidChange?(listener : () => void): (() => void) | null;
}

export interface SyncState
{
    base   : Record<string, SyncEntry>;
    caches : Record<string, Record<string, HashCacheEntry>>;
}

export interface SyncStateStore
{
    load() : Promise<SyncState | null>;
    save(state : SyncState) : Promise<void>;
}

export interface SyncOptions
{
    local         : SyncReplica;
    remote        : SyncReplica;
    state?        : SyncStateStore;
    exclude?      : string[];
    includeSymlinks? : boolean;
    conflictLabel? : string;
}

export interface SyncReport
{
    localWrites   : string[];
    remoteWrites  : string[];
    localDeletes  : string[];
    remoteDeletes : string[];
    conflicts     : Array<{ path : string; copy : string }>;
}

export interface SyncEngine
{
    sync() : Promise<SyncReport>;
    startAuto(opts? : { pollMs? : number; debounceMs? : number }) : () => void;
    stop() : void;
    readonly state : SyncStateStore;
}

export class MemoryStateStore implements SyncStateStore
{
    private state : SyncState | null = null;

    constructor (initial? : SyncState | null)
    {
        this.state = initial ?? null;
    }

    async load () : Promise<SyncState | null>
    {
        return this.state;
    }

    async save (state : SyncState) : Promise<void>
    {
        this.state = JSON.parse(JSON.stringify(state)) as SyncState;
    }
}

export class IndexedDBStateStore implements SyncStateStore
{
    private dbName : string;
    private key    : string;

    constructor (dbName : string, key = "state")
    {
        this.dbName = dbName;
        this.key    = key;
    }

    private async open () : Promise<IDBDatabase>
    {
        return await new Promise<IDBDatabase>((resolve, reject) => {
            const req = indexedDB.open(this.dbName, 1);

            req.onupgradeneeded = () : void => {
                const db = req.result;

                if (!db.objectStoreNames.contains("sync"))
                    db.createObjectStore("sync");
            };

            req.onsuccess = () : void => resolve(req.result);
            req.onerror   = () : void => reject(req.error);
            req.onblocked = () : void => reject(new Error("IndexedDB blocked"));
        });
    }

    async load () : Promise<SyncState | null>
    {
        const db = await this.open();

        try
        {
            return await new Promise<SyncState | null>((resolve, reject) => {
                const tx  = db.transaction("sync", "readonly");
                const req = tx.objectStore("sync").get(this.key);
                req.onsuccess = () : void => resolve((req.result as SyncState | undefined) ?? null);
                req.onerror   = () : void => reject(req.error);
            });
        }
        finally
        {
            db.close();
        }
    }

    async save (state : SyncState) : Promise<void>
    {
        const db = await this.open();

        try
        {
            await new Promise<void>((resolve, reject) => {
                const tx = db.transaction("sync", "readwrite");
                tx.objectStore("sync").put(state, this.key);
                tx.oncomplete = () : void => resolve();
                tx.onerror    = () : void => reject(tx.error);
            });
        }
        finally
        {
            db.close();
        }
    }
}

export async function sha256Hex (data : Uint8Array) : Promise<string>
{
    const digest = await crypto.subtle.digest("SHA-256", data as unknown as BufferSource);
    const bytes  = new Uint8Array(digest);
    let out = "";

    for (let i = 0; i < bytes.length; i++)
        out += bytes[i]!.toString(16).padStart(2, "0");

    return out;
}

function parentOf (path : string) : string
{
    const i = path.lastIndexOf("/");
    return i <= 0 ? "" : path.slice(0, i);
}

function baseName (path : string) : string
{
    const i = path.lastIndexOf("/");
    return i < 0 ? path : path.slice(i + 1);
}

function joinPath (parent : string, name : string) : string
{
    return parent === "" ? name : parent + "/" + name;
}

function depthOf (path : string) : number
{
    let d = 0;

    for (let i = 0; i < path.length; i++)
        if (path.charCodeAt(i) === 47) d++;

    return d;
}

function entryEqual (a : SyncEntry | undefined, b : SyncEntry | undefined) : boolean
{
    if (a === undefined || b === undefined)
        return a === b;

    if (a.type !== b.type)
        return false;

    if (a.type === "dir")
        return true;

    return a.hash === b.hash;
}

function conflictPath (path : string, hash : string, taken : Set<string>) : string
{
    const dir  = parentOf(path);
    const name = baseName(path);
    const tag  = hash.slice(0, 8) || "conflict";
    let candidate = joinPath(dir, `${name}.sync-conflict-${tag}`);
    let n = 1;

    while (taken.has(candidate))
        candidate = joinPath(dir, `${name}.sync-conflict-${tag}-${n++}`);

    return candidate;
}

export interface SyncPlan
{
    desired  : Manifest;
    conflicts: Array<{ path : string; copy : string }>;
}

/**
 * Pure three-way merge. `base` is the last agreed manifest; entries present
 * only on one side are copied, deletes need base evidence, and concurrent
 * divergent edits keep both versions (local content at `path`, remote content
 * in a deterministic conflict copy).
 */
export function planSync (
    base    : Manifest,
    local   : Manifest,
    remote  : Manifest,
    opts?   : { includeSymlinks? : boolean }
) : SyncPlan
{
    const includeSymlinks = opts?.includeSymlinks ?? false;
    const desired : Manifest = new Map();
    const conflicts : Array<{ path : string; copy : string }> = [];
    const paths = new Set<string>();
    const taken = new Set<string>();

    for (const p of base.keys())   paths.add(p);
    for (const p of local.keys())  paths.add(p);
    for (const p of remote.keys()) paths.add(p);

    for (const p of paths)
        taken.add(p);

    const sorted = Array.from(paths).sort((a, b) => depthOf(a) - depthOf(b) || a.localeCompare(b));

    for (const p of sorted)
    {
        const b = base.get(p);
        const l = local.get(p);
        const r = remote.get(p);

        if (!includeSymlinks)
        {
            if (l?.type === "symlink" || r?.type === "symlink" || b?.type === "symlink")
                continue;
        }

        const lChanged = !entryEqual(l, b);
        const rChanged = !entryEqual(r, b);

        if (!lChanged && !rChanged)
        {
            if (b !== undefined) desired.set(p, b);
            continue;
        }

        if (lChanged && !rChanged)
        {
            if (l !== undefined) desired.set(p, l);
            continue;
        }

        if (!lChanged && rChanged)
        {
            if (r !== undefined) desired.set(p, r);
            continue;
        }

        // Both sides changed relative to base.

        if (entryEqual(l, r))
        {
            if (l !== undefined) desired.set(p, l);
            continue;
        }

        if (l === undefined && r !== undefined)
        {
            // Delete vs modify: the modification wins and is restored.
            desired.set(p, r);
            continue;
        }

        if (r === undefined && l !== undefined)
        {
            desired.set(p, l);
            continue;
        }

        // Both present with different content or type.

        if (l!.type === "dir" && r!.type === "dir")
        {
            desired.set(p, l!);
            continue;
        }

        if (l!.type === "dir" || r!.type === "dir")
        {
            // Directories win the path; the file side becomes a conflict copy.
            const dirEntry = l!.type === "dir" ? l! : r!;
            const fileEntry = l!.type === "dir" ? r! : l!;
            const fileDataPath = p;
            desired.set(p, dirEntry);

            // We need the content of the file that lost; it is materialized
            // during apply by copying from whichever side still has it. Stash
            // its identity in the conflict list with a sentinel hash.
            const copy = conflictPath(fileDataPath, fileEntry.hash, taken);
            taken.add(copy);
            desired.set(copy, fileEntry);
            conflicts.push({ path: p, copy });
            continue;
        }

        // Files (or symlinks) diverged: local wins the original path and the
        // remote content is preserved in a deterministic conflict copy.
        desired.set(p, l!);
        const copy = conflictPath(p, r!.hash, taken);
        taken.add(copy);
        desired.set(copy, r!);
        conflicts.push({ path: p, copy });
    }

    // Drop entries whose ancestor is a file in the desired tree (possible
    // after file-vs-directory conflicts), then make sure every directory on
    // the way to a desired entry is itself present and marked as a directory.
    const desiredPaths = Array.from(desired.keys()).sort((a, b) => depthOf(a) - depthOf(b));

    for (const p of desiredPaths)
    {
        const entry = desired.get(p)!;

        if (entry.type === "dir")
            continue;

        let parent = parentOf(p);
        let blocked = false;

        while (parent !== "")
        {
            const pe = desired.get(parent);

            if (pe !== undefined && pe.type !== "dir")
            {
                blocked = true;
                break;
            }

            parent = parentOf(parent);
        }

        if (blocked)
            desired.delete(p);
    }

    for (const p of Array.from(desired.keys()))
    {
        const entry = desired.get(p)!;

        if (entry.type === "dir")
            continue;

        let parent = parentOf(p);

        while (parent !== "")
        {
            if (!desired.has(parent))
            {
                const fromSide = local.get(parent)?.type === "dir" ? local.get(parent)
                    : remote.get(parent)?.type === "dir" ? remote.get(parent)
                    : base.get(parent)?.type === "dir" ? base.get(parent)
                    : undefined;

                desired.set(parent, fromSide ?? {
                    type:    "dir",
                    size:    0,
                    mtimeMs: 0,
                    mode:    0o755,
                    hash:    "",
                });
            }

            parent = parentOf(parent);
        }
    }

    return { desired, conflicts };
}

interface DiffOp
{
    path : string;
    kind : "write" | "delete" | "mkdir";
    entry? : SyncEntry;
    from? : SyncEntry;
}

function diffManifests (
    current : Manifest,
    desired : Manifest,
    local   : Manifest,
    remote  : Manifest,
    side    : "local" | "remote"
) : DiffOp[]
{
    const ops : DiffOp[] = [];

    for (const [path, want] of desired)
    {
        const have = current.get(path);

        if (entryEqual(have, want))
            continue;

        if (want.type === "dir")
        {
            if (have?.type !== "dir")
                ops.push({ path, kind: "mkdir", entry: want });
        }
        else
        {
            ops.push({ path, kind: "write", entry: want, from: have });
        }
    }

    for (const [path, have] of current)
    {
        if (!desired.has(path))
            ops.push({ path, kind: "delete", entry: have });
    }

    // Delete deepest first, create/write shallowest first.
    ops.sort((a, b) => {
        const da = depthOf(a.path);
        const db = depthOf(b.path);

        if (a.kind === "delete" && b.kind === "delete")
            return db - da || a.path.localeCompare(b.path);

        if (a.kind !== "delete" && b.kind !== "delete")
            return da - db || a.path.localeCompare(b.path);

        return a.kind === "delete" ? -1 : 1;
    });

    void local;
    void remote;
    void side;
    return ops;
}

function stateToManifest (base : Record<string, SyncEntry>) : Manifest
{
    const m : Manifest = new Map();

    for (const [k, v] of Object.entries(base))
        m.set(k, { ...v });

    return m;
}

function manifestToRecord (m : Manifest) : Record<string, SyncEntry>
{
    const out : Record<string, SyncEntry> = {};

    for (const [k, v] of m)
        out[k] = { ...v };

    return out;
}

function cacheToRecord (c : HashCache) : Record<string, HashCacheEntry>
{
    const out : Record<string, HashCacheEntry> = {};

    for (const [k, v] of c)
        out[k] = { ...v };

    return out;
}

function recordToCache (r : Record<string, HashCacheEntry> | undefined) : HashCache
{
    const c : HashCache = new Map();

    for (const [k, v] of Object.entries(r ?? {}))
        c.set(k, { ...v });

    return c;
}

export function createSyncEngine (opts : SyncOptions) : SyncEngine
{
    const stateStore = opts.state ?? new MemoryStateStore();
    const excludes   = opts.exclude ?? [".git"];
    const includeSymlinks = opts.includeSymlinks ?? false;

    const isExcluded = (path : string) : boolean =>
    {
        for (const ex of excludes)
        {
            const e = ex.replace(/^\/+|\/+$/g, "");

            if (e === "")
                continue;

            if (path === e || path.startsWith(e + "/") || path.split("/").includes(e))
                return true;
        }

        return false;
    };

    let running : Promise<SyncReport> | null = null;

    const doSync = async () : Promise<SyncReport> =>
    {
        const prev = await stateStore.load();
        const base = stateToManifest(prev?.base ?? {});
        const localCache  = recordToCache(prev?.caches?.[opts.local.id]);
        const remoteCache = recordToCache(prev?.caches?.[opts.remote.id]);

        const local  = await opts.local.scan(localCache, isExcluded);
        const remote = await opts.remote.scan(remoteCache, isExcluded);

        const plan = planSync(base, local, remote, { includeSymlinks });

        // Conflict copies need their data copied from the side that owns the
        // remote content. We handle that by adding source hints: when the
        // desired copy entry has the same hash as an entry in `remote` at the
        // original path, the local applier reads from remote.
        const localOps  = diffManifests(local, plan.desired, local, remote, "local");
        const remoteOps = diffManifests(remote, plan.desired, local, remote, "remote");

        const copySources = new Map<string, string>();

        for (const c of plan.conflicts)
            copySources.set(c.copy, c.path);

        const applySmart = async (
            replica : SyncReplica,
            other   : SyncReplica,
            ops     : DiffOp[],
            current : Manifest
        ) : Promise<{ writes : string[]; deletes : string[] }> =>
        {
            const writes : string[] = [];
            const deletes : string[] = [];
            const mkdirs : DiffOp[] = [];
            const normalWrites : DiffOp[] = [];
            const copyWrites : DiffOp[] = [];

            for (const op of ops)
            {
                if (op.kind === "mkdir")
                    mkdirs.push(op);
                else if (op.kind === "delete")
                    continue;
                else if (copySources.has(op.path))
                    copyWrites.push(op);
                else
                    normalWrites.push(op);
            }

            const deletesOps = ops.filter(o => o.kind === "delete");
            const ordered = [...deletesOps, ...mkdirs, ...copyWrites, ...normalWrites];

            for (const op of ordered)
            {
                if (op.kind === "mkdir")
                {
                    await replica.mkdir(op.path);
                    writes.push(op.path + "/");
                    continue;
                }

                if (op.kind === "delete")
                {
                    await replica.remove(op.path, op.entry!.type);
                    deletes.push(op.path);
                    continue;
                }

                const want = op.entry!;
                let data : Uint8Array | null = null;
                const orig = copySources.get(op.path) ?? op.path;
                const have = current.get(orig);

                // Conflict copies must be written before the winner replaces
                // the original path; prefer whichever replica still holds the
                // wanted bytes at the original path.
                if (have !== undefined && have.hash === want.hash)
                {
                    data = await replica.read(orig);
                }
                else
                {
                    try { data = await other.read(orig); } catch { data = null; }

                    if (data === null)
                    {
                        const otherPath = op.path;
                        try { data = await other.read(otherPath); } catch { data = null; }
                    }

                    if (data === null)
                        throw new Error(`sync: no source content for ${op.path}`);
                }

                await replica.write(op.path, data, want.mode);

                if (replica.setMode !== undefined)
                    await replica.setMode(op.path, want.mode);

                writes.push(op.path);
            }

            return { writes, deletes };
        };

        const localResult  = await applySmart(opts.local, opts.remote, localOps, local);
        const remoteResult = await applySmart(opts.remote, opts.local, remoteOps, remote);

        const finalState : SyncState = {
            base:   manifestToRecord(plan.desired),
            caches: {
                [opts.local.id]:  cacheToRecord(localCache),
                [opts.remote.id]: cacheToRecord(remoteCache),
            },
        };

        await stateStore.save(finalState);

        return {
            localWrites:   localResult.writes,
            remoteWrites:  remoteResult.writes,
            localDeletes:  localResult.deletes,
            remoteDeletes: remoteResult.deletes,
            conflicts:     plan.conflicts,
        };
    };

    const sync = () : Promise<SyncReport> =>
    {
        if (running !== null)
            return running;

        running = doSync().finally(() => { running = null; });
        return running;
    };

    let stopAuto : (() => void) | null = null;

    const stop = () : void =>
    {
        if (stopAuto !== null)
        {
            stopAuto();
            stopAuto = null;
        }
    };

    const startAuto = (autoOpts? : { pollMs? : number; debounceMs? : number }) : (() => void) =>
    {
        stop();

        const pollMs     = autoOpts?.pollMs ?? 5000;
        const debounceMs = autoOpts?.debounceMs ?? 150;
        const unsubs : Array<() => void> = [];
        let timer : ReturnType<typeof setTimeout> | null = null;
        let stopped = false;

        const trigger = () : void =>
        {
            if (stopped || timer !== null)
                return;

            timer = setTimeout(() => {
                timer = null;
                void sync().catch(() => { /* surfaced by explicit sync() callers */ });
            }, debounceMs);
        };

        const unLocal = opts.local.onDidChange?.(trigger);
        if (unLocal) unsubs.push(unLocal);

        const unRemote = opts.remote.onDidChange?.(trigger);
        if (unRemote) unsubs.push(unRemote);

        const interval = setInterval(trigger, pollMs);
        unsubs.push(() => clearInterval(interval));

        stopAuto = () =>
        {
            stopped = true;

            if (timer !== null)
                clearTimeout(timer);

            for (const u of unsubs)
                u();

            unsubs.length = 0;
        };

        return stop;
    };

    return { sync, startAuto, stop, state: stateStore };
}

// ---------------------------------------------------------------------------
// TinyFS replica

function tinyfsAbs (root : string, rel : string) : string
{
    if (root === "/")
        return rel === "" ? "/" : "/" + rel;

    return rel === "" ? root : root + "/" + rel;
}

export function createTinyFSReplica (tfs : TinyFS, root = "/", id = "tinyfs") : SyncReplica
{
    const abs = (p : string) : string => tinyfsAbs(root, p);

    const statEntry = async (path : string) : Promise<SyncEntry | null> =>
    {
        const sb : StatBuf = { size: 0, mode: 0, nlink: 0 };

        if (await tfs.lstat(abs(path), sb) !== 0)
            return null;

        const typeBits = sb.mode & O.TYPE_MASK;
        const type : SyncEntryType = typeBits === O.TYPE_DIR ? "dir"
            : typeBits === O.TYPE_LINK ? "symlink" : "file";

        return {
            type,
            size:    sb.size,
            mtimeMs: sb.mtimeMs ?? 0,
            mode:    sb.mode & 0o7777,
            hash:    "",
        };
    };

    return {
        id,

        async scan (cache : HashCache, exclude : (p : string) => boolean) : Promise<Manifest>
        {
            const manifest : Manifest = new Map();
            const seen = new Set<string>();

            const walk = async (rel : string) : Promise<void> =>
            {
                const entries = await tfs.readdir(abs(rel));

                if (!Array.isArray(entries))
                    return;

                for (const ent of entries as DirEnt[])
                {
                    const childRel = joinPath(rel, ent.name);

                    if (exclude(childRel))
                        continue;

                    const st = await statEntry(childRel);

                    if (st === null)
                        continue;

                    if (st.type === "dir")
                    {
                        manifest.set(childRel, st);
                        await walk(childRel);
                        continue;
                    }

                    if (st.type === "symlink")
                    {
                        const target = await tfs.readlink(abs(childRel));
                        st.hash = await sha256Hex(new TextEncoder().encode(target ?? ""));
                        manifest.set(childRel, st);
                        continue;
                    }

                    const cached = cache.get(childRel);

                    if (cached !== undefined && cached.size === st.size && cached.mtimeMs === st.mtimeMs)
                    {
                        st.hash = cached.hash;
                    }
                    else
                    {
                        const data = await tfs.readFile(abs(childRel));

                        if (data === null)
                            continue;

                        st.hash = await sha256Hex(data);
                        cache.set(childRel, { size: st.size, mtimeMs: st.mtimeMs, hash: st.hash });
                    }

                    seen.add(childRel);
                    manifest.set(childRel, st);
                }
            };

            await walk("");

            for (const key of Array.from(cache.keys()))
                if (!seen.has(key))
                    cache.delete(key);

            return manifest;
        },

        async read (path : string) : Promise<Uint8Array>
        {
            const data = await tfs.readFile(abs(path));

            if (data === null)
                throw new Error(`tinyfs replica: cannot read ${path}`);

            return data;
        },

        async write (path : string, data : Uint8Array, mode? : number) : Promise<void>
        {
            const parent = parentOf(path);

            if (parent !== "")
                await this.mkdir(parent);

            const ret = await tfs.writeFile(abs(path), data);

            if (ret !== 0)
                throw new Error(`tinyfs replica: cannot write ${path}`);

            if (mode !== undefined)
                await tfs.chmod(abs(path), mode);
        },

        async mkdir (path : string) : Promise<void>
        {
            if (path === "")
                return;

            const parent = parentOf(path);

            if (parent !== "")
                await this.mkdir(parent);

            const sb : StatBuf = { size: 0, mode: 0, nlink: 0 };

            if (await tfs.lstat(abs(path), sb) === 0)
            {
                if ((sb.mode & O.TYPE_MASK) !== O.TYPE_DIR)
                    await this.remove(path, "file");

                return;
            }

            const ret = await tfs.mkdir(abs(path));

            if (ret !== 0)
            {
                const sb2 : StatBuf = { size: 0, mode: 0, nlink: 0 };
                if (await tfs.lstat(abs(path), sb2) === 0 && (sb2.mode & O.TYPE_MASK) === O.TYPE_DIR)
                    return;
                throw new Error(`tinyfs replica: cannot mkdir ${path}`);
            }
        },

        async remove (path : string, type : SyncEntryType) : Promise<void>
        {
            if (type === "dir")
            {
                const ret = await tfs.rmdir(abs(path));

                if (ret !== 0)
                {
                    const sb : StatBuf = { size: 0, mode: 0, nlink: 0 };
                    if (await tfs.lstat(abs(path), sb) === 0)
                        throw new Error(`tinyfs replica: cannot remove directory ${path}`);
                }
            }
            else
            {
                const ret = await tfs.unlink(abs(path));

                if (ret !== 0)
                {
                    const sb : StatBuf = { size: 0, mode: 0, nlink: 0 };
                    if (await tfs.lstat(abs(path), sb) === 0)
                        throw new Error(`tinyfs replica: cannot remove ${path}`);
                }
            }
        },

        async setMode (path : string, mode : number) : Promise<void>
        {
            await tfs.chmod(abs(path), mode);
        },

        onDidChange (listener : () => void) : () => void
        {
            return tfs.onChange(() => listener());
        },
    };
}

export default createSyncEngine;
