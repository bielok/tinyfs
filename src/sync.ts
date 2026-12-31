// Two-way filesystem sync.
//
// Model: each replica produces a manifest (path, type, size, mtime, content
// hash). The last agreed manifest is persisted as the base. A three-way merge
// computes a desired tree, then the engine applies it safely:
//
//   1. validate names against replica constraints (case/unicode collisions)
//   2. read every source file and STAGE all writes on both replicas
//   3. preserve every file that will be replaced or deleted in `.tinyfs-trash`
//   4. revalidate touched paths against the scanned manifest
//   5. remove/delete, create directories, commit staged writes atomically
//   6. verify touched paths, discard staging, then advance the base
//
// No destructive operation happens before all replacement content is staged.
// Writes commit atomically (temp+rename on TinyFS, createWritable swap on FSA)
// and deletes/replacements keep recoverable copies in `.tinyfs-trash/<hash>/`.
// Crash recovery is simply rerunning from the old base: staging is wiped and
// all destructive operations are idempotent and trash-backed.

import { TinyFS, O } from "./tinyfs.ts";
import type { StatBuf, DirEnt } from "./tinyfs.ts";
import { Sha256, sha256Hex } from "./sha256.ts";
import { SyncConcurrentError, SyncSafetyError, SyncVerificationError } from "./errors.ts";
export { SyncConcurrentError, SyncSafetyError, SyncVerificationError };
export { sha256Hex };

export type SyncEntryType = "file" | "dir" | "symlink";

export interface SyncEntry
{
    type     : SyncEntryType;
    size     : number;
    mtimeMs  : number;
    mode     : number;
    hash     : string;
    /** TinyFS identity for conditional operations; absent on FSA. */
    ino?     : number;
    version? : number;
}

export type Manifest = Map<string, SyncEntry>;

export interface HashCacheEntry
{
    size     : number;
    mtimeMs  : number;
    hash     : string;
    version? : number;
    ctimeMs? : number;
    ino?     : number;
}

export type HashCache = Map<string, HashCacheEntry>;

export interface ReplicaConstraints
{
    /** If false, two paths differing only by case/unicode normalization are refused. */
    caseSensitive?       : boolean;
    /** Normalize to NFD before collision checks (macOS-like volumes). */
    normalizeUnicode?    : boolean;
    /** Maximum name length in UTF-8 bytes (default 255). */
    maxNameBytes?        : number;
    /** Refuse Windows reserved/invalid names (enabled automatically on Windows FSA). */
    windowsNames?        : boolean;
}

export interface SyncReplica
{
    readonly id : string;
    readonly constraints? : ReplicaConstraints;

    scan(cache : HashCache, exclude : (path : string) => boolean): Promise<Manifest>;
    /** Fresh stat + hash of one path (never cached). null if absent. */
    inspect(path : string): Promise<SyncEntry | null>;
    read(path : string): Promise<Uint8Array>;
    /** Stream file chunks; throws SyncConcurrentError if the file changes mid-read. */
    readChunks(path : string): AsyncIterable<Uint8Array>;

    /** Write bytes into replica-internal staging storage; returns a token. */
    stage(path : string, data : Uint8Array, hash : string): Promise<string>;
    /** Stream chunks into staging while hashing; discards on hash mismatch. */
    stageChunks(path : string, chunks : AsyncIterable<Uint8Array>, hash : string): Promise<string>;
    /**
     * Atomically replace `path` with staged contents. `expected` is the scanned
     * target entry, or null when it must still be absent. Replicas with
     * conditional primitives fail with SyncConcurrentError on mismatch.
     */
    commitStage(token : string, path : string, mode? : number, expected? : SyncEntry | null): Promise<void>;
    discardStage(token : string): Promise<void>;
    /** Backup the current file at `path` into `.tinyfs-sync/trash/<hash>/<path>`. */
    preserve(path : string, entry : SyncEntry): Promise<void>;
    /** Enumerate recoverable files under `.tinyfs-sync/trash/`. */
    listTrash(): Promise<TrashEntry[]>;
    /** Remove one trash file and prune now-empty directories. */
    removeTrash(hash : string, path : string): Promise<void>;
    /** Remove leftover staging data (called under the sync lock). */
    cleanup?(): Promise<void>;

    mkdir(path : string): Promise<void>;
    /** Remove a path; `expected` is the scanned entry when content must match. */
    remove(path : string, type : SyncEntryType, expected? : SyncEntry | null): Promise<void>;
    setMode?(path : string, mode : number): Promise<void>;
    setTimes?(path : string, mtimeMs : number): Promise<void>;
    onDidChange?(listener : () => void): (() => void) | null;
}

export interface TrashEntry
{
    hash    : string;
    path    : string;
    entry   : SyncEntry;
}

export interface TrashRetention
{
    /** Remove entries older than this many milliseconds. */
    maxAgeMs? : number;
    /** Keep at most the newest N entries. */
    keep?     : number;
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
    local            : SyncReplica;
    remote           : SyncReplica;
    state?           : SyncStateStore;
    exclude?         : string[];
    includeSymlinks? : boolean;
    /** Keep recoverable copies of replaced/deleted files (default true). */
    trash?           : boolean;
    /** Web Locks name; defaults to one per replica-id pair. */
    lockName?        : string;
    /** Called when an automatic sync cycle fails. */
    onError?         : (err : unknown) => void;
    /** Optional trash pruning applied after a successful cycle. */
    trashRetention?  : TrashRetention;
}

export interface SyncReport
{
    localWrites   : string[];
    remoteWrites  : string[];
    localDeletes  : string[];
    remoteDeletes : string[];
    conflicts     : Array<{ path : string; copy : string }>;
    preserved     : string[];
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

// ---------------------------------------------------------------------------
// Exclusive lock (Web Locks when available, in-process queue otherwise)

const localLocks = new Map<string, Promise<void>>();

async function withExclusiveLock<T> (name : string, fn : () => Promise<T>) : Promise<T>
{
    const locks = (globalThis.navigator as any)?.locks;

    if (locks !== undefined && typeof locks.request === "function")
        return await locks.request(name, { mode: "exclusive" }, fn) as T;

    const prev = localLocks.get(name) ?? Promise.resolve();
    let release! : () => void;
    const gate = new Promise<void>(r => { release = r; });
    const next = prev.then(() => gate);
    localLocks.set(name, next);

    await prev;

    try
    {
        return await fn();
    }
    finally
    {
        release();

        if (localLocks.get(name) === next)
            localLocks.delete(name);
    }
}

// ---------------------------------------------------------------------------
// Path and manifest helpers

const INTERNAL_ROOT  = ".tinyfs-sync";
const INTERNAL_TMP   = ".tinyfs-sync/tmp";
const INTERNAL_TRASH = ".tinyfs-sync/trash";
const INTERNAL_OWNER = ".tinyfs-sync/owner";
const INTERNAL_MAGIC = "tinyfs-sync-internal-v1";
const RACY_WINDOW_MS = 2000;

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

function isInternalPath (path : string) : boolean
{
    return path.split("/")[0] === INTERNAL_ROOT;
}

function validateRelativePath (path : string) : void
{
    if (path === "" || path.startsWith("/") || path.endsWith("/") || path.includes("//") || path.includes("\0"))
        throw new SyncSafetyError(`invalid relative path ${JSON.stringify(path)}`);

    for (const part of path.split("/"))
        if (part === "" || part === "." || part === "..")
            throw new SyncSafetyError(`invalid relative path ${JSON.stringify(path)}`);

    if (isInternalPath(path))
        throw new SyncSafetyError(`refusing to restore into internal path ${JSON.stringify(path)}`);
}

export function trashPathFor (hash : string, path : string) : string
{
    return joinPath(joinPath(INTERNAL_TRASH, hash), path);
}

/**
 * Restore one trashed file back to its original path (or another path).
 * Existing destination content is preserved to trash first, and the restored
 * bytes are hash-verified before the commit.
 */
export async function restoreFromTrash (
    replica   : SyncReplica,
    item      : TrashEntry,
    destPath? : string
): Promise<void>
{
    const target = (destPath ?? item.path).replace(/^\/+/, "");

    validateRelativePath(target);
    validateRelativePath(item.path);

    const srcPath = trashPathFor(item.hash, item.path);
    const srcEntry = await replica.inspect(srcPath);

    if (srcEntry === null)
        throw new Error(`trash entry missing: ${item.hash}/${item.path}`);

    if (srcEntry.type !== "file")
        throw new SyncSafetyError(`trash entry is not a file: ${item.hash}/${item.path}`);

    if (srcEntry.hash !== item.hash)
        throw new SyncVerificationError(`trash entry hash mismatch: ${item.path}`);

    const existing = await replica.inspect(target);

    if (existing !== null)
    {
        if (existing.type === "dir")
            throw new SyncSafetyError(`cannot restore file over directory: ${target}`);

        await replica.preserve(target, existing);
    }

    const token = await replica.stageChunks(target, replica.readChunks(srcPath), item.hash);

    try
    {
        await replica.commitStage(token, target, item.entry.mode, existing);
    }
    catch (err)
    {
        try { await replica.discardStage(token); } catch { /* best effort */ }
        throw err;
    }

    const check = await replica.inspect(target);

    if (check === null || check.hash !== item.hash)
        throw new SyncVerificationError(`restored file failed verification: ${target}`);
}

/**
 * Prune trash by age and/or keep the newest N entries. Returns removed count.
 */
export async function pruneTrash (
    replica   : SyncReplica,
    retention : TrashRetention
): Promise<number>
{
    const items = await replica.listTrash();

    if (items.length === 0)
        return 0;

    const sorted = items.slice().sort((a, b) => b.entry.mtimeMs - a.entry.mtimeMs);
    const remove = new Map<string, TrashEntry>();
    const now = Date.now();

    if (retention.maxAgeMs !== undefined)
    {
        for (const item of sorted)
            if (now - item.entry.mtimeMs > retention.maxAgeMs)
                remove.set(`${item.hash}\0${item.path}`, item);
    }

    if (retention.keep !== undefined)
    {
        for (let i = Math.max(0, retention.keep); i < sorted.length; i++)
        {
            const item = sorted[i]!;
            remove.set(`${item.hash}\0${item.path}`, item);
        }
    }

    for (const item of remove.values())
        await replica.removeTrash(item.hash, item.path);

    return remove.size;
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

function findExistingConflictCopy (
    path     : string,
    hash     : string,
    manifests : Manifest[]
) : string | undefined
{
    const dir  = parentOf(path);
    const name = baseName(path);
    const prefix = `${name}.sync-conflict-`;

    for (const m of manifests)
    {
        for (const [k, e] of m)
        {
            if (parentOf(k) === dir && baseName(k).startsWith(prefix) && e.type !== "dir" && e.hash === hash)
                return k;
        }
    }

    return undefined;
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

// ---------------------------------------------------------------------------
// Planner

export interface SyncSource
{
    side : "local" | "remote";
    path : string;
}

export interface SyncPlan
{
    desired   : Manifest;
    conflicts : Array<{ path : string; copy : string }>;
    sources   : Map<string, SyncSource>;
}

export function planSync (
    base    : Manifest,
    local   : Manifest,
    remote  : Manifest,
    opts?   : { includeSymlinks? : boolean }
) : SyncPlan
{
    const includeSymlinks = opts?.includeSymlinks ?? false;
    const desired : Manifest = new Map();
    const sources = new Map<string, SyncSource>();
    const conflicts : Array<{ path : string; copy : string }> = [];
    const paths = new Set<string>();
    const taken = new Set<string>();

    for (const p of base.keys())   paths.add(p);
    for (const p of local.keys())  paths.add(p);
    for (const p of remote.keys()) paths.add(p);

    for (const p of paths)
        taken.add(p);

    const sorted = Array.from(paths).sort((a, b) => depthOf(a) - depthOf(b) || a.localeCompare(b));

    const put = (path : string, entry : SyncEntry, side? : "local" | "remote", sourcePath = path) : void =>
    {
        desired.set(path, entry);

        if (side !== undefined)
            sources.set(path, { side, path: sourcePath });
    };

    for (const p of sorted)
    {
        const b = base.get(p);
        const l = local.get(p);
        const r = remote.get(p);

        if (!includeSymlinks && (l?.type === "symlink" || r?.type === "symlink" || b?.type === "symlink"))
            continue;

        const lChanged = !entryEqual(l, b);
        const rChanged = !entryEqual(r, b);

        if (!lChanged && !rChanged)
        {
            if (b !== undefined)
            {
                if (l !== undefined && entryEqual(l, b)) put(p, b, "local", p);
                else if (r !== undefined && entryEqual(r, b)) put(p, b, "remote", p);
                else put(p, b);
            }

            continue;
        }

        if (lChanged && !rChanged)
        {
            if (l !== undefined) put(p, l, "local", p);
            continue;
        }

        if (!lChanged && rChanged)
        {
            if (r !== undefined) put(p, r, "remote", p);
            continue;
        }

        if (entryEqual(l, r))
        {
            if (l !== undefined) put(p, l, "local", p);
            continue;
        }

        if (l === undefined && r !== undefined)
        {
            put(p, r, "remote", p);
            continue;
        }

        if (r === undefined && l !== undefined)
        {
            put(p, l, "local", p);
            continue;
        }

        if (l!.type === "dir" && r!.type === "dir")
        {
            put(p, l!, "local", p);
            continue;
        }

        if (l!.type === "dir" || r!.type === "dir")
        {
            const localIsDir = l!.type === "dir";

            if (localIsDir)
            {
                put(p, l!, "local", p);
                const copy = findExistingConflictCopy(p, r!.hash, [local, remote, base])
                    ?? conflictPath(p, r!.hash, taken);
                taken.add(copy);
                put(copy, r!, "remote", p);
                conflicts.push({ path: p, copy });
            }
            else
            {
                put(p, r!, "remote", p);
                const copy = findExistingConflictCopy(p, l!.hash, [local, remote, base])
                    ?? conflictPath(p, l!.hash, taken);
                taken.add(copy);
                put(copy, l!, "local", p);
                conflicts.push({ path: p, copy });
            }

            continue;
        }

        if (l!.type === "symlink" || r!.type === "symlink")
        {
            // Symlinks are only planned when explicitly enabled; preserve both
            // by treating them like regular divergent files for now.
        }

        put(p, l!, "local", p);
        const copy = findExistingConflictCopy(p, r!.hash, [local, remote, base])
            ?? conflictPath(p, r!.hash, taken);
        taken.add(copy);
        put(copy, r!, "remote", p);
        conflicts.push({ path: p, copy });
    }

    // Drop entries under a non-directory ancestor, then fill in ancestors.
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
        {
            desired.delete(p);
            sources.delete(p);
        }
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

    return { desired, conflicts, sources };
}

// ---------------------------------------------------------------------------
// Safety validation

function validateDesired (desired : Manifest, replicas : SyncReplica[]) : void
{
    for (const replica of replicas)
    {
        const c = replica.constraints ?? {};
        const caseSensitive = c.caseSensitive ?? true;
        const normalizeUnicode = c.normalizeUnicode ?? !caseSensitive;
        const maxNameBytes = c.maxNameBytes ?? 255;
        const seen = new Map<string, string>();

        for (const path of desired.keys())
        {
            if (path === "" || path.startsWith("/") || path.endsWith("/") || path.includes("//") || path.includes("\0"))
                throw new SyncSafetyError(`${replica.id}: invalid path ${JSON.stringify(path)}`);

            for (const part of path.split("/"))
            {
                if (part === "" || part === "." || part === "..")
                    throw new SyncSafetyError(`${replica.id}: invalid path ${JSON.stringify(path)}`);

                if (new TextEncoder().encode(part).length > maxNameBytes)
                    throw new SyncSafetyError(`${replica.id}: name too long: ${JSON.stringify(path)}`);
            }

            if (c.windowsNames)
            {
                for (const part of path.split("/"))
                {
                    if (/[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part))
                        throw new SyncSafetyError(`${replica.id}: name is not valid on Windows: ${JSON.stringify(path)}`);

                    const stem = part.split(".")[0]!.toUpperCase();

                    if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem))
                        throw new SyncSafetyError(`${replica.id}: reserved Windows name: ${JSON.stringify(path)}`);
                }
            }

            let key = path;

            if (normalizeUnicode)
                key = key.normalize("NFD");

            if (!caseSensitive)
            {
                // Approximate Unicode case folding (handles e.g. ß -> SS).
                key = key.toUpperCase().toLowerCase();
            }

            const prev = seen.get(key);

            if (prev !== undefined && prev !== path)
                throw new SyncSafetyError(`${replica.id}: paths collide on this filesystem: ${JSON.stringify(prev)} and ${JSON.stringify(path)}`);

            seen.set(key, path);
        }
    }
}

// ---------------------------------------------------------------------------
// Apply planning

interface SideOp
{
    path    : string;
    kind    : "mkdir" | "write" | "delete";
    entry?  : SyncEntry;
    current? : SyncEntry;
}

function planSide (
    current : Manifest,
    desired : Manifest
) : SideOp[]
{
    const ops : SideOp[] = [];

    for (const [path, want] of desired)
    {
        const have = current.get(path);

        if (entryEqual(have, want))
            continue;

        if (want.type === "dir")
            ops.push({ path, kind: "mkdir", entry: want, current: have });
        else
            ops.push({ path, kind: "write", entry: want, current: have });
    }

    for (const [path, have] of current)
    {
        if (!desired.has(path))
            ops.push({ path, kind: "delete", entry: have, current: have });
    }

    return ops;
}

// ---------------------------------------------------------------------------
// Engine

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
    const useTrash   = opts.trash ?? true;
    const lockName   = opts.lockName ?? `tinyfs-sync:${opts.local.id}:${opts.remote.id}`;

    if (opts.local.id === opts.remote.id)
        throw new SyncSafetyError("sync replicas must have distinct ids");

    const isExcluded = (path : string) : boolean =>
    {
        if (isInternalPath(path))
            return true;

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

    const freshEntry = async (replica : SyncReplica, path : string) : Promise<SyncEntry | null> =>
    {
        const e = await replica.inspect(path);

        if (e !== null && e.type === "file" && e.hash === "")
            throw new Error(`replica ${replica.id} returned unhashed entry for ${path}`);

        return e;
    };

    const revalidate = async (
        replica : SyncReplica,
        scanned : Manifest,
        path    : string
    ) : Promise<void> =>
    {
        const before = scanned.get(path) ?? null;
        const now    = await freshEntry(replica, path);

        if (!entryEqual(before ?? undefined, now ?? undefined))
            throw new SyncConcurrentError(
                `${replica.id}: ${path} changed during sync (was ${before?.hash ?? "absent"}, now ${now?.hash ?? "absent"})`
            );
    };

    const doSync = async (refreshCaches = false) : Promise<SyncReport> =>
    {
        await opts.local.cleanup?.();
        await opts.remote.cleanup?.();

        const prev = await stateStore.load();
        const base = stateToManifest(prev?.base ?? {});
        // A retry after a concurrent-change failure forces full re-hashing so
        // a stale metadata cache can never wedge sync in a retry loop.
        const localCache  = refreshCaches ? new Map() : recordToCache(prev?.caches?.[opts.local.id]);
        const remoteCache = refreshCaches ? new Map() : recordToCache(prev?.caches?.[opts.remote.id]);

        const local  = await opts.local.scan(localCache, isExcluded);
        const remote = await opts.remote.scan(remoteCache, isExcluded);

        if (!includeSymlinks)
        {
            const dropSymlinks = (m : Manifest) : void =>
            {
                for (const [p, e] of Array.from(m))
                    if (e.type === "symlink")
                        m.delete(p);
            };

            dropSymlinks(base);
            dropSymlinks(local);
            dropSymlinks(remote);
        }

        const plan = planSync(base, local, remote, { includeSymlinks });

        validateDesired(plan.desired, [opts.local, opts.remote]);

        const desired = plan.desired;

        for (const [p, e] of desired)
        {
            if (e.type === "symlink")
                throw new SyncSafetyError(`sync: symlink entries are not supported yet: ${p}`);
        }

        const sides = [
            {
                replica : opts.local,
                other   : opts.remote,
                current : local,
                otherM  : remote,
                ops     : planSide(local, desired),
                writes  : [] as string[],
                deletes : [] as string[],
            },
            {
                replica : opts.remote,
                other   : opts.local,
                current : remote,
                otherM  : local,
                ops     : planSide(remote, desired),
                writes  : [] as string[],
                deletes : [] as string[],
            },
        ];

        const stages : Array<{ replica : SyncReplica; token : string; path : string; mode : number }> = [];
        const preserved : string[] = [];

        try
        {
            // Phase 1: stage every write on both replicas. No mutation yet, so
            // every source read sees the exact scanned tree.
            for (const side of sides)
            {
                for (const op of side.ops)
                {
                    if (op.kind !== "write")
                        continue;

                    const want  = op.entry!;
                    const src   = plan.sources.get(op.path);

                    if (src === undefined)
                        throw new SyncSafetyError(`sync: no source for ${op.path}`);

                    const sourceReplica = src.side === "local" ? opts.local : opts.remote;
                    const token = await side.replica.stageChunks(op.path, sourceReplica.readChunks(src.path), want.hash);
                    stages.push({ replica: side.replica, token, path: op.path, mode: want.mode });
                }
            }

            // Tokens are per replica; use a composite map keyed by replica id + path.
            const tokenFor = new Map<string, string>();

            for (const s of stages)
                tokenFor.set(`${s.replica.id}\0${s.path}`, s.token);

            // Phase 2: preserve and revalidate every path we will modify before
            // any destructive action. Deletions run deepest-first.
            for (const side of sides)
            {
                const replica = side.replica;
                const toPreserve : string[] = [];
                const toDelete = side.ops.filter(o => o.kind === "delete")
                    .sort((a, b) => depthOf(b.path) - depthOf(a.path) || a.path.localeCompare(b.path));

                for (const op of side.ops)
                {
                    if (op.kind === "write")
                        toPreserve.push(op.path);
                    else if (op.kind === "mkdir" && op.current !== undefined && op.current.type !== "dir")
                        toPreserve.push(op.path);
                }

                for (const op of toDelete)
                {
                    if (op.entry!.type !== "dir")
                        toPreserve.push(op.path);
                }

                const uniquePreserve = Array.from(new Set(toPreserve));

                for (const path of uniquePreserve)
                {
                    const currentEntry = side.current.get(path);

                    if (currentEntry === undefined || currentEntry.type === "dir")
                        continue;

                    await revalidate(replica, side.current, path);

                    if (useTrash)
                    {
                        await replica.preserve(path, currentEntry);
                        preserved.push(`${replica.id}:${path}`);
                    }
                }

                // Revalidate delete targets too (including directories) before
                // removing anything.
                for (const op of toDelete)
                    await revalidate(replica, side.current, op.path);

                // Revalidate mkdir targets that did not exist or were files.
                for (const op of side.ops)
                    if (op.kind === "mkdir" && op.current === undefined)
                        await revalidate(replica, side.current, op.path);

                // Deletes: deepest first. Directories are only removed when
                // empty; a concurrently-created child makes remove fail safely.
                for (const op of toDelete)
                {
                    if (op.entry!.type !== "dir")
                        await revalidate(replica, side.current, op.path);

                    await replica.remove(op.path, op.entry!.type, op.entry ?? null);
                    side.deletes.push(op.path);
                }

                // Directory creation and type transitions (file <-> dir).
                const mkdirs = side.ops.filter(o => o.kind === "mkdir")
                    .sort((a, b) => depthOf(a.path) - depthOf(b.path) || a.path.localeCompare(b.path));

                for (const op of mkdirs)
                {
                    if (op.current !== undefined && op.current.type !== "dir")
                    {
                        await revalidate(replica, side.current, op.path);
                        await replica.remove(op.path, op.current.type, op.current);
                    }

                    await replica.mkdir(op.path);
                    side.writes.push(op.path + "/");
                }

                // Writes: parent directories exist now. Commit each staged file.
                const writes = side.ops.filter(o => o.kind === "write")
                    .sort((a, b) => depthOf(a.path) - depthOf(b.path) || a.path.localeCompare(b.path));

                for (const op of writes)
                {
                    const currentEntry = op.current;

                    let expectedTarget : SyncEntry | null = currentEntry ?? null;

                    if (currentEntry !== undefined && currentEntry.type === "dir")
                    {
                        // All children should already have been deleted; this
                        // fails safely if something new appeared.
                        await revalidate(replica, side.current, op.path);
                        await replica.remove(op.path, "dir", currentEntry);
                        expectedTarget = null;
                    }
                    else
                    {
                        // Catches edits between scan/preserve and this commit.
                        await revalidate(replica, side.current, op.path);
                    }

                    const token = tokenFor.get(`${replica.id}\0${op.path}`);

                    if (token === undefined)
                        throw new SyncVerificationError(`missing staged content for ${op.path}`);

                    await replica.commitStage(token, op.path, op.entry!.mode, expectedTarget);

                    if (replica.setMode !== undefined)
                        await replica.setMode(op.path, op.entry!.mode);

                    if (replica.setTimes !== undefined)
                        await replica.setTimes(op.path, op.entry!.mtimeMs);

                    side.writes.push(op.path);

                    const si = stages.findIndex(s => s.replica === replica && s.token === token);
                    if (si >= 0) stages.splice(si, 1);
                }
            }

            // Phase 3: verify every touched path on the side that changed it.
            for (const side of sides)
            {
                const touched = new Set<string>();

                for (const op of side.ops)
                    touched.add(op.path);

                for (const path of touched)
                {
                    const want = desired.get(path);
                    const got  = await freshEntry(side.replica, path);

                    if (!entryEqual(want, got ?? undefined))
                        throw new SyncVerificationError(
                            `${side.replica.id}: ${path} failed verification (wanted ${want?.type}:${want?.hash ?? ""}, got ${got?.type ?? "absent"}:${got?.hash ?? ""})`
                        );
                }
            }

            const finalState : SyncState = {
                base:   manifestToRecord(desired),
                caches: {
                    [opts.local.id]:  cacheToRecord(localCache),
                    [opts.remote.id]: cacheToRecord(remoteCache),
                },
            };

            await stateStore.save(finalState);

            if (opts.trashRetention !== undefined)
            {
                for (const replica of [opts.local, opts.remote])
                {
                    try { await pruneTrash(replica, opts.trashRetention); }
                    catch (err) { opts.onError?.(err); }
                }
            }

            return {
                localWrites:   sides[0]!.writes,
                remoteWrites:  sides[1]!.writes,
                localDeletes:  sides[0]!.deletes,
                remoteDeletes: sides[1]!.deletes,
                conflicts:     plan.conflicts,
                preserved,
            };
        }
        finally
        {
            // Discard staged files that were never committed; at worst these
            // are internal temp copies, never user data.
            for (const s of stages)
            {
                try { await s.replica.discardStage(s.token); } catch { /* best effort */ }
            }

            await opts.local.cleanup?.().catch(() => {});
            await opts.remote.cleanup?.().catch(() => {});
        }
    };

    let chain : Promise<void> = Promise.resolve();

    const sync = () : Promise<SyncReport> =>
    {
        const run = chain.then(() => withExclusiveLock(lockName, async () => {
            let lastError : unknown;

            for (let attempt = 0; attempt < 3; attempt++)
            {
                try
                {
                    return await doSync(attempt > 0);
                }
                catch (err)
                {
                    lastError = err;

                    if (err instanceof SyncConcurrentError && attempt < 2)
                        continue;

                    throw err;
                }
            }

            throw lastError;
        }));

        chain = run.then(() => undefined, () => undefined);
        return run;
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
        let running = false;
        let pending = false;

        const runAuto = async () : Promise<void> =>
        {
            if (stopped)
                return;

            if (running)
            {
                pending = true;
                return;
            }

            running = true;

            try
            {
                await sync();
            }
            catch (err)
            {
                opts.onError?.(err);
                // Auto keeps retrying on the next poll/event.
            }
            finally
            {
                running = false;

                if (pending && !stopped)
                {
                    pending = false;
                    trigger();
                }
            }
        };

        const trigger = () : void =>
        {
            if (stopped || timer !== null)
                return;

            timer = setTimeout(() => {
                timer = null;
                void runAuto();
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

function tinyfsJoin (root : string, rel : string) : string
{
    return tinyfsAbs(root, rel);
}

export function createTinyFSReplica (tfs : TinyFS, root = "/", id = "tinyfs") : SyncReplica
{
    const abs = (p : string) : string => tinyfsAbs(root, p);
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const CHUNK_SIZE = 256 * 1024;
    let tokenCounter = 0;

    const statRaw = async (rel : string) : Promise<StatBuf | null> =>
    {
        const sb : StatBuf = { size: 0, mode: 0, nlink: 0 };
        return (await tfs.lstat(abs(rel), sb) === 0) ? sb : null;
    };

    const toEntry = (sb : StatBuf) : SyncEntry =>
    {
        const typeBits = sb.mode & O.TYPE_MASK;
        const type : SyncEntryType = typeBits === O.TYPE_DIR ? "dir"
            : typeBits === O.TYPE_LINK ? "symlink" : "file";

        return {
            type,
            size:    sb.size,
            mtimeMs: sb.mtimeMs ?? 0,
            mode:    sb.mode & 0o7777,
            hash:    "",
            ino:     sb.ino,
            version: sb.version,
        };
    };

    const sameStat = (a : StatBuf, b : StatBuf) : boolean =>
        a.ino === b.ino &&
        a.size === b.size &&
        a.mtimeMs === b.mtimeMs &&
        a.ctimeMs === b.ctimeMs &&
        a.version === b.version;

    const readStable = async (rel : string) : Promise<{ data : Uint8Array; sb : StatBuf }> =>
    {
        for (let attempt = 0; attempt < 4; attempt++)
        {
            const before = await statRaw(rel);

            if (before === null)
                throw new SyncConcurrentError(`${id}: ${rel} disappeared while reading`);

            const data = await tfs.readFile(abs(rel));

            if (data === null)
                throw new SyncConcurrentError(`${id}: cannot read ${rel}`);

            const after = await statRaw(rel);

            if (after !== null && sameStat(before, after))
                return { data, sb: after };
        }

        throw new SyncConcurrentError(`${id}: ${rel} kept changing while reading`);
    };

    const hashPathStable = async (rel : string) : Promise<{ hash : string; sb : StatBuf }> =>
    {
        for (let attempt = 0; attempt < 4; attempt++)
        {
            const before = await statRaw(rel);

            if (before === null)
                throw new SyncConcurrentError(`${id}: ${rel} disappeared while hashing`);

            const fd = await tfs.open(abs(rel), O.READ);

            if (fd < 0)
                throw new SyncConcurrentError(`${id}: cannot open ${rel}`);

            const hash = new Sha256();
            const buf  = new Uint8Array(CHUNK_SIZE);

            try
            {
                while (true)
                {
                    const n = await tfs.read(fd, buf, CHUNK_SIZE);

                    if (n < 0)
                        throw new SyncConcurrentError(`${id}: cannot read ${rel}`);

                    if (n === 0)
                        break;

                    hash.update(buf.subarray(0, n));
                }
            }
            finally
            {
                tfs.close(fd);
            }

            const after = await statRaw(rel);

            if (after !== null && sameStat(before, after))
                return { hash: hash.digestHex(), sb: after };
        }

        throw new SyncConcurrentError(`${id}: ${rel} kept changing while hashing`);
    };

    const ensureParents = async (rel : string) : Promise<void> =>
    {
        const parent = parentOf(rel);

        if (parent !== "")
            await replica.mkdir(parent);
    };

    const removeInternalTree = async (rel : string) : Promise<void> =>
    {
        const sb = await statRaw(rel);

        if (sb === null)
            return;

        if ((sb.mode & O.TYPE_MASK) === O.TYPE_DIR)
        {
            const entries = await tfs.readdir(abs(rel));

            if (Array.isArray(entries))
            {
                for (const ent of entries as DirEnt[])
                    await removeInternalTree(joinPath(rel, ent.name));
            }

            await tfs.rmdir(abs(rel));
        }
        else
        {
            await tfs.unlink(abs(rel));
        }
    };

    const ensureInternalRoot = async () : Promise<void> =>
    {
        const rootSb = await statRaw(INTERNAL_ROOT);

        if (rootSb === null)
        {
            await tfs.mkdir(abs(INTERNAL_ROOT));
        }
        else if ((rootSb.mode & O.TYPE_MASK) !== O.TYPE_DIR)
        {
            throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} exists and is not a directory`);
        }

        const owner = await tfs.readFile(abs(INTERNAL_OWNER));

        if (owner !== null)
        {
            if (decoder.decode(owner) !== INTERNAL_MAGIC)
                throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} exists but is not owned by tinyfs sync`);

            return;
        }

        // A crash between mkdir and writing the marker can leave an empty
        // directory. Anything non-empty without a marker belongs to the user.
        const entries = await tfs.readdir(abs(INTERNAL_ROOT));

        if (!Array.isArray(entries) || entries.length > 0)
            throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} already exists without a tinyfs sync marker`);

        if (await tfs.writeFile(abs(INTERNAL_OWNER), encoder.encode(INTERNAL_MAGIC)) !== 0)
            throw new SyncSafetyError(`${id}: cannot create sync marker`);
    };

    const validateInternalRootIfPresent = async () : Promise<boolean> =>
    {
        const rootSb = await statRaw(INTERNAL_ROOT);

        if (rootSb === null)
            return false;

        if ((rootSb.mode & O.TYPE_MASK) !== O.TYPE_DIR)
            throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} exists and is not a directory`);

        const owner = await tfs.readFile(abs(INTERNAL_OWNER));

        if (owner === null)
        {
            const entries = await tfs.readdir(abs(INTERNAL_ROOT));

            if (!Array.isArray(entries) || entries.length > 0)
                throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} already exists without a tinyfs sync marker`);

            return false;
        }

        if (decoder.decode(owner) !== INTERNAL_MAGIC)
            throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} exists but is not owned by tinyfs sync`);

        return true;
    };

    const replica : SyncReplica = {
        id,
        constraints: { caseSensitive: true, normalizeUnicode: false, windowsNames: false },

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

                    if (isInternalPath(childRel) || exclude(childRel))
                        continue;

                    const sb = await statRaw(childRel);

                    if (sb === null)
                        continue;

                    const entry = toEntry(sb);

                    if (entry.type === "dir")
                    {
                        manifest.set(childRel, entry);
                        await walk(childRel);
                        continue;
                    }

                    if (entry.type === "symlink")
                    {
                        const target = await tfs.readlink(abs(childRel));
                        entry.hash = await sha256Hex(encoder.encode(target ?? ""));
                        manifest.set(childRel, entry);
                        continue;
                    }

                    const cached = cache.get(childRel);

                    if (cached !== undefined &&
                        cached.size === entry.size &&
                        cached.mtimeMs === entry.mtimeMs &&
                        cached.version === sb.version &&
                        cached.ctimeMs === sb.ctimeMs &&
                        cached.ino === sb.ino)
                    {
                        entry.hash = cached.hash;
                    }
                    else
                    {
                        const { hash, sb: after } = await hashPathStable(childRel);

                        entry.size    = after.size;
                        entry.mtimeMs = after.mtimeMs ?? 0;
                        entry.hash    = hash;
                        entry.ino     = after.ino;
                        entry.version = after.version;

                        cache.set(childRel, {
                            size:    entry.size,
                            mtimeMs: entry.mtimeMs,
                            hash,
                            version: after.version,
                            ctimeMs: after.ctimeMs,
                            ino:     after.ino,
                        });
                    }

                    seen.add(childRel);
                    manifest.set(childRel, entry);
                }
            };

            await walk("");

            for (const key of Array.from(cache.keys()))
                if (!seen.has(key))
                    cache.delete(key);

            return manifest;
        },

        async inspect (path : string) : Promise<SyncEntry | null>
        {
            const sb = await statRaw(path);

            if (sb === null)
                return null;

            const entry = toEntry(sb);

            if (entry.type === "symlink")
            {
                const target = await tfs.readlink(abs(path));
                entry.hash = await sha256Hex(encoder.encode(target ?? ""));
                return entry;
            }

            if (entry.type === "file")
            {
                const { hash, sb: after } = await hashPathStable(path);
                entry.size    = after.size;
                entry.mtimeMs = after.mtimeMs ?? 0;
                entry.hash    = hash;
                entry.ino     = after.ino;
                entry.version = after.version;
            }

            return entry;
        },

        async read (path : string) : Promise<Uint8Array>
        {
            const parts : Uint8Array[] = [];
            let total = 0;

            for await (const chunk of replica.readChunks(path))
            {
                parts.push(chunk);
                total += chunk.length;
            }

            const out = new Uint8Array(total);
            let offset = 0;

            for (const p of parts)
            {
                out.set(p, offset);
                offset += p.length;
            }

            return out;
        },

        async *readChunks (path : string) : AsyncIterable<Uint8Array>
        {
            const before = await statRaw(path);

            if (before === null)
                throw new SyncConcurrentError(`${id}: ${path} disappeared while reading`);

            if ((before.mode & O.TYPE_MASK) !== O.TYPE_FILE)
                throw new SyncConcurrentError(`${id}: ${path} is not a regular file`);

            const fd = await tfs.open(abs(path), O.READ);

            if (fd < 0)
                throw new SyncConcurrentError(`${id}: cannot open ${path}`);

            try
            {
                const buf = new Uint8Array(CHUNK_SIZE);

                while (true)
                {
                    const n = await tfs.read(fd, buf, CHUNK_SIZE);

                    if (n < 0)
                        throw new SyncConcurrentError(`${id}: cannot read ${path}`);

                    if (n === 0)
                        break;

                    yield buf.slice(0, n);
                }
            }
            finally
            {
                tfs.close(fd);
            }

            const after = await statRaw(path);

            if (after === null || !sameStat(before, after))
                throw new SyncConcurrentError(`${id}: ${path} changed while reading`);
        },

        async stage (path : string, data : Uint8Array, hash : string) : Promise<string>
        {
            async function* one () : AsyncIterable<Uint8Array> { yield data; }
            return await replica.stageChunks(path, one(), hash);
        },

        async stageChunks (path : string, chunks : AsyncIterable<Uint8Array>, hash : string) : Promise<string>
        {
            await ensureInternalRoot();

            const token = `${Date.now().toString(36)}-${(++tokenCounter).toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
            const tmpRel = joinPath(INTERNAL_TMP, token);

            await ensureParents(tmpRel);

            const fd = await tfs.open(abs(tmpRel), O.CREATE | O.EXCLUSIVE | O.WRITE);

            if (fd < 0)
                throw new Error(`${id}: cannot stage ${path}`);

            const hasher = new Sha256();

            try
            {
                for await (const chunk of chunks)
                {
                    hasher.update(chunk);

                    let offset = 0;

                    while (offset < chunk.length)
                    {
                        const n = await tfs.write(fd, chunk.subarray(offset), chunk.length - offset);

                        if (n <= 0)
                            throw new Error(`${id}: cannot write staged data for ${path}`);

                        offset += n;
                    }
                }
            }
            catch (err)
            {
                tfs.close(fd);
                try { await tfs.unlink(abs(tmpRel)); } catch { /* best effort */ }
                throw err;
            }

            tfs.close(fd);

            const got = hasher.digestHex();

            if (got !== hash)
            {
                try { await tfs.unlink(abs(tmpRel)); } catch { /* best effort */ }
                throw new SyncConcurrentError(`${id}: staged content hash mismatch for ${path} (expected ${hash}, got ${got})`);
            }

            return token;
        },

        async commitStage (token : string, path : string, mode? : number, expected? : SyncEntry | null) : Promise<void>
        {
            const tmpRel = joinPath(INTERNAL_TMP, token);
            const tmpSb = await statRaw(tmpRel);

            if (tmpSb === null)
                throw new SyncVerificationError(`${id}: staged content missing for ${path}`);

            await ensureParents(path);

            const exp = expected ?? null;
            const expIno = exp?.ino ?? 0;
            const expVer = exp?.version ?? 0;

            if (exp !== null && (exp.ino === undefined || exp.version === undefined))
                throw new SyncSafetyError(`${id}: missing inode identity for ${path}`);

            const ret = await tfs.renameChecked(
                abs(tmpRel),
                abs(path),
                tmpSb.ino!,
                tmpSb.version!,
                expIno,
                expVer
            );

            if (ret === -2)
                throw new SyncConcurrentError(`${id}: ${path} changed before commit`);

            if (ret !== 0)
                throw new SyncConcurrentError(`${id}: cannot commit ${path}`);

            if (mode !== undefined)
                await tfs.chmod(abs(path), mode);
        },

        async discardStage (token : string) : Promise<void>
        {
            const tmpRel = joinPath(INTERNAL_TMP, token);

            if (await statRaw(tmpRel) !== null)
                await tfs.unlink(abs(tmpRel));
        },

        async preserve (path : string, entry : SyncEntry) : Promise<void>
        {
            if (entry.type === "dir")
                return;

            await ensureInternalRoot();

            const trashRel = joinPath(joinPath(INTERNAL_TRASH, entry.hash), path);
            let existingEntry : SyncEntry | null = null;
            const existingSb = await statRaw(trashRel);

            if (existingSb !== null)
            {
                const existing = await hashPathStable(trashRel);

                if (existing.hash === entry.hash)
                    return;

                existingEntry = {
                    ...toEntry(existing.sb),
                    hash: existing.hash,
                    ino: existing.sb.ino,
                    version: existing.sb.version,
                };
            }

            const token = await replica.stageChunks(trashRel, replica.readChunks(path), entry.hash);

            try
            {
                await replica.commitStage(token, trashRel, entry.mode, existingEntry);
            }
            catch (err)
            {
                try { await replica.discardStage(token); } catch { /* best effort */ }
                throw err;
            }
        },

        async listTrash () : Promise<TrashEntry[]>
        {
            if (!await validateInternalRootIfPresent())
                return [];

            if (await statRaw(INTERNAL_TRASH) === null)
                return [];

            const out : TrashEntry[] = [];

            const walk = async (dirRel : string, hash : string, rel : string) : Promise<void> =>
            {
                const entries = await tfs.readdir(abs(dirRel));

                if (!Array.isArray(entries))
                    return;

                for (const ent of entries as DirEnt[])
                {
                    const childRel = joinPath(dirRel, ent.name);
                    const sb = await statRaw(childRel);

                    if (sb === null)
                        continue;

                    if ((sb.mode & O.TYPE_MASK) === O.TYPE_DIR)
                    {
                        if (hash === "")
                            await walk(childRel, ent.name, "");
                        else
                            await walk(childRel, hash, joinPath(rel, ent.name));

                        continue;
                    }

                    if (hash === "")
                        continue;

                    const path = joinPath(rel, ent.name);
                    const { hash: fileHash, sb: after } = await hashPathStable(childRel);
                    out.push({
                        hash,
                        path,
                        entry: { ...toEntry(after), hash: fileHash },
                    });
                }
            };

            await walk(INTERNAL_TRASH, "", "");
            return out;
        },

        async removeTrash (hash : string, path : string) : Promise<void>
        {
            if (!await validateInternalRootIfPresent())
                return;

            const full = joinPath(joinPath(INTERNAL_TRASH, hash), path);

            if (await statRaw(full) !== null)
                await tfs.unlink(abs(full));

            let relDir = parentOf(full);

            while (relDir !== INTERNAL_TRASH && relDir.startsWith(INTERNAL_TRASH + "/"))
            {
                if (await statRaw(relDir) === null)
                    break;

                if (await tfs.rmdir(abs(relDir)) !== 0)
                    break;

                relDir = parentOf(relDir);
            }
        },

        async cleanup () : Promise<void>
        {
            if (!await validateInternalRootIfPresent())
                return;

            await removeInternalTree(INTERNAL_TMP);
        },

        async mkdir (path : string) : Promise<void>
        {
            if (path === "")
                return;

            const parent = parentOf(path);

            if (parent !== "")
                await replica.mkdir(parent);

            const sb = await statRaw(path);

            if (sb !== null)
            {
                if ((sb.mode & O.TYPE_MASK) === O.TYPE_DIR)
                    return;

                throw new SyncConcurrentError(`${id}: ${path} exists as a non-directory`);
            }

            if (await tfs.mkdir(abs(path)) !== 0)
            {
                const sb2 = await statRaw(path);

                if (sb2 !== null && (sb2.mode & O.TYPE_MASK) === O.TYPE_DIR)
                    return;

                throw new Error(`${id}: cannot mkdir ${path}`);
            }
        },

        async remove (path : string, type : SyncEntryType, expected? : SyncEntry | null) : Promise<void>
        {
            if (expected !== undefined && expected !== null && expected.ino !== undefined && expected.version !== undefined)
            {
                const ret = type === "dir"
                    ? await tfs.rmdirChecked(abs(path), expected.ino, expected.version)
                    : await tfs.unlinkChecked(abs(path), expected.ino, expected.version);

                if (ret === -2)
                    throw new SyncConcurrentError(`${id}: ${path} changed before removal`);

                if (ret !== 0)
                {
                    const sb = await statRaw(path);

                    if (sb !== null)
                        throw new Error(`${id}: cannot remove ${type === "dir" ? "directory " : ""}${path}`);
                }

                return;
            }

            if (type === "dir")
            {
                const ret = await tfs.rmdir(abs(path));

                if (ret !== 0)
                {
                    const sb = await statRaw(path);

                    if (sb !== null)
                        throw new Error(`${id}: cannot remove directory ${path} (not empty?)`);
                }
            }
            else
            {
                const ret = await tfs.unlink(abs(path));

                if (ret !== 0)
                {
                    const sb = await statRaw(path);

                    if (sb !== null)
                        throw new Error(`${id}: cannot remove ${path}`);
                }
            }
        },

        async setMode (path : string, mode : number) : Promise<void>
        {
            await tfs.chmod(abs(path), mode);
        },

        async setTimes (path : string, mtimeMs : number) : Promise<void>
        {
            if (mtimeMs > 0)
                await tfs.utimes(abs(path), mtimeMs, mtimeMs);
        },

        onDidChange (listener : () => void) : () => void
        {
            return tfs.onChange(() => listener());
        },
    };

    return replica;
}

export default createSyncEngine;
