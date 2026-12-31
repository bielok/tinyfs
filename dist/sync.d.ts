import { TinyFS } from "./tinyfs.js";
import { sha256Hex } from "./sha256.js";
import { SyncConcurrentError, SyncSafetyError, SyncVerificationError } from "./errors.js";
export { SyncConcurrentError, SyncSafetyError, SyncVerificationError };
export { sha256Hex };
export type SyncEntryType = "file" | "dir" | "symlink";
export interface SyncEntry {
    type: SyncEntryType;
    size: number;
    mtimeMs: number;
    mode: number;
    hash: string;
    /** TinyFS identity for conditional operations; absent on FSA. */
    ino?: number;
    version?: number;
}
export type Manifest = Map<string, SyncEntry>;
export interface HashCacheEntry {
    size: number;
    mtimeMs: number;
    hash: string;
    version?: number;
    ctimeMs?: number;
    ino?: number;
}
export type HashCache = Map<string, HashCacheEntry>;
export interface ReplicaConstraints {
    /** If false, two paths differing only by case/unicode normalization are refused. */
    caseSensitive?: boolean;
    /** Normalize to NFD before collision checks (macOS-like volumes). */
    normalizeUnicode?: boolean;
    /** Maximum name length in UTF-8 bytes (default 255). */
    maxNameBytes?: number;
    /** Refuse Windows reserved/invalid names (enabled automatically on Windows FSA). */
    windowsNames?: boolean;
}
export interface SyncReplica {
    readonly id: string;
    readonly constraints?: ReplicaConstraints;
    scan(cache: HashCache, exclude: (path: string) => boolean): Promise<Manifest>;
    /** Fresh stat + hash of one path (never cached). null if absent. */
    inspect(path: string): Promise<SyncEntry | null>;
    read(path: string): Promise<Uint8Array>;
    /** Stream file chunks; throws SyncConcurrentError if the file changes mid-read. */
    readChunks(path: string): AsyncIterable<Uint8Array>;
    /** Write bytes into replica-internal staging storage; returns a token. */
    stage(path: string, data: Uint8Array, hash: string): Promise<string>;
    /** Stream chunks into staging while hashing; discards on hash mismatch. */
    stageChunks(path: string, chunks: AsyncIterable<Uint8Array>, hash: string): Promise<string>;
    /**
     * Atomically replace `path` with staged contents. `expected` is the scanned
     * target entry, or null when it must still be absent. Replicas with
     * conditional primitives fail with SyncConcurrentError on mismatch.
     */
    commitStage(token: string, path: string, mode?: number, expected?: SyncEntry | null): Promise<void>;
    discardStage(token: string): Promise<void>;
    /** Backup the current file at `path` into `.tinyfs-sync/trash/<hash>/<path>`. */
    preserve(path: string, entry: SyncEntry): Promise<void>;
    /** Enumerate recoverable files under `.tinyfs-sync/trash/`. */
    listTrash(): Promise<TrashEntry[]>;
    /** Remove one trash file and prune now-empty directories. */
    removeTrash(hash: string, path: string): Promise<void>;
    /** Remove leftover staging data (called under the sync lock). */
    cleanup?(): Promise<void>;
    mkdir(path: string): Promise<void>;
    /** Remove a path; `expected` is the scanned entry when content must match. */
    remove(path: string, type: SyncEntryType, expected?: SyncEntry | null): Promise<void>;
    setMode?(path: string, mode: number): Promise<void>;
    setTimes?(path: string, mtimeMs: number): Promise<void>;
    onDidChange?(listener: () => void): (() => void) | null;
}
export interface TrashEntry {
    hash: string;
    path: string;
    entry: SyncEntry;
}
export interface TrashRetention {
    /** Remove entries older than this many milliseconds. */
    maxAgeMs?: number;
    /** Keep at most the newest N entries. */
    keep?: number;
}
export interface SyncState {
    base: Record<string, SyncEntry>;
    caches: Record<string, Record<string, HashCacheEntry>>;
}
export interface SyncStateStore {
    load(): Promise<SyncState | null>;
    save(state: SyncState): Promise<void>;
}
export interface SyncOptions {
    local: SyncReplica;
    remote: SyncReplica;
    state?: SyncStateStore;
    exclude?: string[];
    includeSymlinks?: boolean;
    /** Keep recoverable copies of replaced/deleted files (default true). */
    trash?: boolean;
    /** Web Locks name; defaults to one per replica-id pair. */
    lockName?: string;
    /** Called when an automatic sync cycle fails. */
    onError?: (err: unknown) => void;
    /** Optional trash pruning applied after a successful cycle. */
    trashRetention?: TrashRetention;
}
export interface SyncReport {
    localWrites: string[];
    remoteWrites: string[];
    localDeletes: string[];
    remoteDeletes: string[];
    conflicts: Array<{
        path: string;
        copy: string;
    }>;
    preserved: string[];
}
export interface SyncEngine {
    sync(): Promise<SyncReport>;
    startAuto(opts?: {
        pollMs?: number;
        debounceMs?: number;
    }): () => void;
    stop(): void;
    readonly state: SyncStateStore;
}
export declare class MemoryStateStore implements SyncStateStore {
    private state;
    constructor(initial?: SyncState | null);
    load(): Promise<SyncState | null>;
    save(state: SyncState): Promise<void>;
}
export declare class IndexedDBStateStore implements SyncStateStore {
    private dbName;
    private key;
    constructor(dbName: string, key?: string);
    private open;
    load(): Promise<SyncState | null>;
    save(state: SyncState): Promise<void>;
}
export declare function trashPathFor(hash: string, path: string): string;
/**
 * Restore one trashed file back to its original path (or another path).
 * Existing destination content is preserved to trash first, and the restored
 * bytes are hash-verified before the commit.
 */
export declare function restoreFromTrash(replica: SyncReplica, item: TrashEntry, destPath?: string): Promise<void>;
/**
 * Prune trash by age and/or keep the newest N entries. Returns removed count.
 */
export declare function pruneTrash(replica: SyncReplica, retention: TrashRetention): Promise<number>;
export interface SyncSource {
    side: "local" | "remote";
    path: string;
}
export interface SyncPlan {
    desired: Manifest;
    conflicts: Array<{
        path: string;
        copy: string;
    }>;
    sources: Map<string, SyncSource>;
}
export declare function planSync(base: Manifest, local: Manifest, remote: Manifest, opts?: {
    includeSymlinks?: boolean;
}): SyncPlan;
export declare function createSyncEngine(opts: SyncOptions): SyncEngine;
export declare function createTinyFSReplica(tfs: TinyFS, root?: string, id?: string): SyncReplica;
export default createSyncEngine;
