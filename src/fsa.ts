// File System Access replica for two-way sync.
//
// Chrome-only: Chromium exposes directory handles; Firefox and Safari do not.
// Writes use `createWritable()` (a swap file committed on close), staging is
// kept under `.tinyfs-sync/tmp`, and replaced/deleted files are backed up to
// `.tinyfs-sync/trash/<hash>/<path>`. Files are streamed in chunks; FSA has no
// conditional operations, so commit/remove do a final fresh verification right
// before the destructive call (the narrow OS-level race is unavoidable there).

import { SyncConcurrentError, SyncSafetyError, SyncVerificationError } from "./errors.ts";
import { Sha256, sha256Hex } from "./sha256.ts";
import type {
    SyncReplica,
    Manifest,
    SyncEntry,
    SyncEntryType,
    HashCache,
    ReplicaConstraints,
    TrashEntry,
} from "./sync.ts";

const INTERNAL_ROOT  = ".tinyfs-sync";
const INTERNAL_TMP   = ".tinyfs-sync/tmp";
const INTERNAL_TRASH = ".tinyfs-sync/trash";
const INTERNAL_OWNER = ".tinyfs-sync/owner";
const INTERNAL_MAGIC = "tinyfs-sync-internal-v1";
const RACY_WINDOW_MS = 2000;
const CHUNK_SIZE     = 256 * 1024;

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

function splitPath (path : string) : string[]
{
    return path === "" ? [] : path.split("/");
}

function isNotFound (err : unknown) : boolean
{
    if (typeof DOMException !== "undefined" && err instanceof DOMException)
        return err.name === "NotFoundError";

    return (err as any)?.name === "NotFoundError";
}

function isWrongType (err : unknown) : boolean
{
    return (err as any)?.name === "TypeMismatchError";
}

async function resolveDir (root : FileSystemDirectoryHandle, path : string, create = false) : Promise<FileSystemDirectoryHandle>
{
    let dir = root;

    for (const part of splitPath(path))
        dir = await dir.getDirectoryHandle(part, { create });

    return dir;
}

async function resolveParent (root : FileSystemDirectoryHandle, path : string, create = false) : Promise<FileSystemDirectoryHandle>
{
    return resolveDir(root, parentOf(path), create);
}

async function writeFileAt (root : FileSystemDirectoryHandle, path : string, data : Uint8Array) : Promise<void>
{
    const parent = await resolveParent(root, path, true);
    const handle = await parent.getFileHandle(baseName(path), { create: true });
    const writable = await handle.createWritable();
    await writable.write(data as unknown as BufferSource);
    await writable.close();
}

async function readFileAt (root : FileSystemDirectoryHandle, path : string) : Promise<Uint8Array>
{
    const parent = await resolveParent(root, path, false);
    const handle = await parent.getFileHandle(baseName(path), { create: false });
    const file   = await handle.getFile();
    return new Uint8Array(await file.arrayBuffer());
}

async function* fileChunks (file : File) : AsyncIterable<Uint8Array>
{
    const stream = (file as any).stream;

    if (typeof stream === "function")
    {
        const reader = (file as any).stream().getReader();

        try
        {
            while (true)
            {
                const { done, value } = await reader.read();

                if (done)
                    break;

                if (value !== undefined)
                    yield value instanceof Uint8Array ? value : new Uint8Array(value);
            }
        }
        finally
        {
            reader.releaseLock();
        }

        return;
    }

    yield new Uint8Array(await file.arrayBuffer());
}

export interface FSAReplicaOptions
{
    id?               : string;
    /** Set true on case-sensitive volumes (most Linux). Defaults to false. */
    caseSensitive?    : boolean;
    normalizeUnicode? : boolean;
    /** Defaults to true on Windows, false elsewhere. */
    windowsNames?     : boolean;
    /**
     * Skip re-hashing unchanged files by trusting size+lastModified. Off by
     * default: an external edit can preserve both, and hashing is the only
     * reliable change detector FSA offers.
     */
    trustFileMetadata? : boolean;
}

function detectWindows () : boolean
{
    try
    {
        const nav = globalThis.navigator as any;

        if (nav === undefined)
            return false;

        return /Win/i.test(nav.userAgentData?.platform ?? nav.platform ?? nav.userAgent ?? "");
    }
    catch
    {
        return false;
    }
}

export function createFSAReplica (
    root : FileSystemDirectoryHandle,
    opts? : FSAReplicaOptions
) : SyncReplica
{
    const id = opts?.id ?? "fsa";
    const trustFileMetadata = opts?.trustFileMetadata ?? false;
    let tokenCounter = 0;

    const constraints : ReplicaConstraints = {
        caseSensitive:    opts?.caseSensitive ?? false,
        normalizeUnicode: opts?.normalizeUnicode ?? true,
        windowsNames:     opts?.windowsNames ?? detectWindows(),
        maxNameBytes:     255,
    };

    const hashFileStable = async (handle : FileSystemFileHandle, path : string) : Promise<{ entry : SyncEntry; hash : string }> =>
    {
        for (let attempt = 0; attempt < 4; attempt++)
        {
            const file1 = await handle.getFile();
            const size1 = file1.size;
            const mtime1 = file1.lastModified;
            const hasher = new Sha256();

            for await (const chunk of fileChunks(file1))
                hasher.update(chunk);

            const file2 = await handle.getFile();

            if (file2.size !== size1 || file2.lastModified !== mtime1)
                continue;

            return {
                hash: hasher.digestHex(),
                entry: {
                    type:    "file",
                    size:    size1,
                    mtimeMs: mtime1,
                    mode:    0o644,
                    hash:    hasher.digestHex(),
                },
            };
        }

        throw new SyncConcurrentError(`${id}: ${path} kept changing while reading`);
    };

    const validateInternalRootIfPresent = async () : Promise<boolean> =>
    {
        try
        {
            await root.getFileHandle(INTERNAL_ROOT, { create: false });
            throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} exists and is not a directory`);
        }
        catch (err)
        {
            if (isNotFound(err))
                return false;
            if (!isWrongType(err))
                throw err;
        }

        let dir : FileSystemDirectoryHandle;

        try
        {
            dir = await root.getDirectoryHandle(INTERNAL_ROOT, { create: false });
        }
        catch (err)
        {
            if (isNotFound(err))
                return false;
            throw err;
        }

        let ownerData : Uint8Array | null = null;

        try
        {
            const ownerHandle = await dir.getFileHandle(baseName(INTERNAL_OWNER), { create: false });
            const ownerFile = await ownerHandle.getFile();
            ownerData = new Uint8Array(await ownerFile.arrayBuffer());
        }
        catch (err)
        {
            if (!isNotFound(err))
                throw err;
        }

        if (ownerData === null)
        {
            let count = 0;

            for await (const _ of (dir as any).entries() as AsyncIterable<[string, FileSystemHandle]>)
                count++;

            if (count > 0)
                throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} already exists without a tinyfs sync marker`);

            return false;
        }

        if (new TextDecoder().decode(ownerData) !== INTERNAL_MAGIC)
            throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} exists but is not owned by tinyfs sync`);

        return true;
    };

    const ensureInternalRoot = async () : Promise<void> =>
    {
        try
        {
            await root.getFileHandle(INTERNAL_ROOT, { create: false });
            throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} exists and is not a directory`);
        }
        catch (err)
        {
            if (isNotFound(err))
            {
                // Not a file; create/check directory below.
            }
            else if (!isWrongType(err))
            {
                throw err;
            }
        }

        const dir = await root.getDirectoryHandle(INTERNAL_ROOT, { create: true });
        let ownerData : Uint8Array | null = null;

        try
        {
            const ownerHandle = await dir.getFileHandle(baseName(INTERNAL_OWNER), { create: false });
            const ownerFile = await ownerHandle.getFile();
            ownerData = new Uint8Array(await ownerFile.arrayBuffer());
        }
        catch (err)
        {
            if (!isNotFound(err))
                throw err;
        }

        if (ownerData !== null)
        {
            if (new TextDecoder().decode(ownerData) !== INTERNAL_MAGIC)
                throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} exists but is not owned by tinyfs sync`);
            return;
        }

        let count = 0;

        for await (const _ of (dir as any).entries() as AsyncIterable<[string, FileSystemHandle]>)
            count++;

        if (count > 0)
            throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} already exists without a tinyfs sync marker`);

        await writeFileAt(root, INTERNAL_OWNER, new TextEncoder().encode(INTERNAL_MAGIC));
    };

    const replica : SyncReplica = {
        id,
        constraints,

        async scan (cache : HashCache, exclude : (p : string) => boolean) : Promise<Manifest>
        {
            const manifest : Manifest = new Map();
            const seen = new Set<string>();

            const walk = async (dir : FileSystemDirectoryHandle, rel : string) : Promise<void> =>
            {
                for await (const [name, handle] of (dir as any).entries() as AsyncIterable<[string, FileSystemHandle]>)
                {
                    const childRel = joinPath(rel, name);

                    if (isInternalPath(childRel) || exclude(childRel))
                        continue;

                    if (handle.kind === "directory")
                    {
                        manifest.set(childRel, {
                            type:    "dir",
                            size:    0,
                            mtimeMs: 0,
                            mode:    0o755,
                            hash:    "",
                        });

                        await walk(handle as FileSystemDirectoryHandle, childRel);
                        continue;
                    }

                    const fileHandle = handle as FileSystemFileHandle;
                    let file1 : File;

                    try
                    {
                        file1 = await fileHandle.getFile();
                    }
                    catch
                    {
                        continue;
                    }

                    const size = file1.size;
                    const mtimeMs = file1.lastModified;
                    const entry : SyncEntry = {
                        type:    "file",
                        size,
                        mtimeMs,
                        mode:    0o644,
                        hash:    "",
                    };

                    const cached = cache.get(childRel);
                    const cacheSafe = trustFileMetadata &&
                        cached !== undefined &&
                        cached.size === size &&
                        cached.mtimeMs === mtimeMs &&
                        (Date.now() - mtimeMs) > RACY_WINDOW_MS;

                    if (cacheSafe)
                    {
                        entry.hash = cached.hash;
                    }
                    else
                    {
                        const { entry: fresh } = await hashFileStable(fileHandle, childRel);
                        entry.size    = fresh.size;
                        entry.mtimeMs = fresh.mtimeMs;
                        entry.hash    = fresh.hash;
                        cache.set(childRel, {
                            size:    entry.size,
                            mtimeMs: entry.mtimeMs,
                            hash:    entry.hash,
                        });
                    }

                    seen.add(childRel);
                    manifest.set(childRel, entry);
                }
            };

            await walk(root, "");

            for (const key of Array.from(cache.keys()))
                if (!seen.has(key))
                    cache.delete(key);

            return manifest;
        },

        async inspect (path : string) : Promise<SyncEntry | null>
        {
            const parent = await resolveParent(root, path, false).catch((err) => {
                if (isNotFound(err)) return null;
                throw err;
            });

            if (parent === null)
                return null;

            const name = baseName(path);

            try
            {
                const fh = await parent.getFileHandle(name, { create: false });
                const { entry } = await hashFileStable(fh, path);
                return entry;
            }
            catch (err)
            {
                if (!isNotFound(err) && !isWrongType(err))
                    throw err;
            }

            try
            {
                await parent.getDirectoryHandle(name, { create: false });
                return { type: "dir", size: 0, mtimeMs: 0, mode: 0o755, hash: "" };
            }
            catch (err)
            {
                if (isNotFound(err))
                    return null;
                throw err;
            }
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
            const parent = await resolveParent(root, path, false);
            const handle = await parent.getFileHandle(baseName(path), { create: false });
            const file1  = await handle.getFile();
            const size1  = file1.size;
            const mtime1 = file1.lastModified;

            for await (const chunk of fileChunks(file1))
                yield chunk;

            const file2 = await handle.getFile();

            if (file2.size !== size1 || file2.lastModified !== mtime1)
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
            const tmp = joinPath(INTERNAL_TMP, token);
            const parent = await resolveParent(root, tmp, true);
            const handle = await parent.getFileHandle(baseName(tmp), { create: true });
            const writable = await handle.createWritable();
            const hasher = new Sha256();

            try
            {
                for await (const chunk of chunks)
                {
                    hasher.update(chunk);
                    await writable.write(chunk as unknown as BufferSource);
                }

                await writable.close();
            }
            catch (err)
            {
                try { await (writable as any).abort?.(); } catch { /* best effort */ }
                try { await removeFileAt(root, tmp); } catch { /* best effort */ }
                throw err;
            }

            const got = hasher.digestHex();

            if (got !== hash)
            {
                try { await removeFileAt(root, tmp); } catch { /* best effort */ }
                throw new SyncConcurrentError(`${id}: staged content hash mismatch for ${path} (expected ${hash}, got ${got})`);
            }

            return token;
        },

        async commitStage (token : string, path : string, _mode? : number, expected? : SyncEntry | null) : Promise<void>
        {
            // No CAS in FSA: re-read the target immediately before replacing.
            const fresh = await replica.inspect(path).catch(() => undefined);
            const exp = expected ?? null;

            if (fresh === undefined)
                throw new SyncConcurrentError(`${id}: ${path} could not be inspected before commit`);

            if (!entryEqualForReplica(exp, fresh))
                throw new SyncConcurrentError(`${id}: ${path} changed before commit`);

            const tmp = joinPath(INTERNAL_TMP, token);
            let tempParent : FileSystemDirectoryHandle;

            try
            {
                tempParent = await resolveParent(root, tmp, false);
            }
            catch (err)
            {
                if (isNotFound(err))
                    throw new SyncVerificationError(`${id}: staged content missing for ${path}`);
                throw err;
            }

            let tempHandle : FileSystemFileHandle;

            try
            {
                tempHandle = await tempParent.getFileHandle(baseName(tmp), { create: false });
            }
            catch (err)
            {
                if (isNotFound(err))
                    throw new SyncVerificationError(`${id}: staged content missing for ${path}`);
                throw err;
            }

            const tempFile = await tempHandle.getFile();
            const targetParent = await resolveParent(root, path, true);
            const targetHandle = await targetParent.getFileHandle(baseName(path), { create: true });
            const writable = await targetHandle.createWritable();

            try
            {
                for await (const chunk of fileChunks(tempFile))
                    await writable.write(chunk as unknown as BufferSource);

                await writable.close();
            }
            catch (err)
            {
                try { await (writable as any).abort?.(); } catch { /* best effort */ }
                throw err;
            }

            try { await removeFileAt(root, tmp); } catch { /* best effort */ }
        },

        async discardStage (token : string) : Promise<void>
        {
            const tmp = joinPath(INTERNAL_TMP, token);

            try { await removeFileAt(root, tmp); } catch { /* already gone */ }
        },

        async preserve (path : string, entry : SyncEntry) : Promise<void>
        {
            if (entry.type === "dir")
                return;

            await ensureInternalRoot();

            const trashPath = joinPath(joinPath(INTERNAL_TRASH, entry.hash), path);
            const existing = await replica.inspect(trashPath).catch(() => null);

            if (existing !== null && existing.hash === entry.hash)
                return;

            const token = await replica.stageChunks(trashPath, replica.readChunks(path), entry.hash);

            try
            {
                await replica.commitStage(token, trashPath, entry.mode, existing);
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

            let trashDir : FileSystemDirectoryHandle;

            try
            {
                trashDir = await resolveDir(root, INTERNAL_TRASH, false);
            }
            catch (err)
            {
                if (isNotFound(err))
                    return [];
                throw err;
            }

            const out : TrashEntry[] = [];

            const walk = async (dir : FileSystemDirectoryHandle, hash : string, rel : string) : Promise<void> =>
            {
                for await (const [name, handle] of (dir as any).entries() as AsyncIterable<[string, FileSystemHandle]>)
                {
                    if (handle.kind === "directory")
                    {
                        const nextHash = hash === "" ? name : hash;
                        const nextRel  = hash === "" ? "" : joinPath(rel, name);
                        await walk(handle as FileSystemDirectoryHandle, nextHash, nextRel);
                        continue;
                    }

                    if (hash === "")
                        continue;

                    const childRel = joinPath(rel, name);
                    const fileHandle = handle as FileSystemFileHandle;
                    const { entry } = await hashFileStable(fileHandle, childRel);
                    out.push({ hash, path: childRel, entry });
                }
            };

            await walk(trashDir, "", "");
            return out;
        },

        async removeTrash (hash : string, path : string) : Promise<void>
        {
            if (!await validateInternalRootIfPresent())
                return;

            const full = joinPath(joinPath(INTERNAL_TRASH, hash), path);

            try { await removeFileAt(root, full); }
            catch (err) { if (!isNotFound(err)) throw err; }

            let relDir = parentOf(full);

            while (relDir !== INTERNAL_TRASH && relDir.startsWith(INTERNAL_TRASH + "/"))
            {
                const parent = await resolveParent(root, relDir, false);
                const name = baseName(relDir);

                try
                {
                    await parent.removeEntry(name, { recursive: false });
                }
                catch (err)
                {
                    if (!isNotFound(err))
                        break;
                }

                relDir = parentOf(relDir);
            }
        },

        async cleanup () : Promise<void>
        {
            if (!await validateInternalRootIfPresent())
                return;

            try
            {
                const internalDir = await root.getDirectoryHandle(INTERNAL_ROOT, { create: false });
                await internalDir.removeEntry(baseName(INTERNAL_TMP), { recursive: true });
            }
            catch (err)
            {
                if (!isNotFound(err))
                    throw err;
            }
        },

        async mkdir (path : string) : Promise<void>
        {
            if (path === "")
                return;

            await resolveDir(root, path, true);
        },

        async remove (path : string, _type : SyncEntryType, expected? : SyncEntry | null) : Promise<void>
        {
            if (expected !== undefined)
            {
                const fresh = await replica.inspect(path).catch(() => undefined);

                if (fresh === undefined)
                    throw new SyncConcurrentError(`${id}: ${path} could not be inspected before removal`);

                if (!entryEqualForReplica(expected, fresh))
                    throw new SyncConcurrentError(`${id}: ${path} changed before removal`);
            }

            const parent = await resolveParent(root, path, false);
            // Never recursive: a concurrently-created child must make this fail
            // rather than being deleted without a scan/preserve pass.
            await parent.removeEntry(baseName(path), { recursive: false });
        },

        onDidChange (listener : () => void) : (() => void) | null
        {
            const Observer = (globalThis as any).FileSystemObserver;

            if (typeof Observer !== "function")
                return null;

            try
            {
                const observer = new Observer(() => listener());
                void observer.observe(root, { recursive: true });

                return () => {
                    try { observer.disconnect(); } catch { /* already gone */ }
                };
            }
            catch
            {
                return null;
            }
        },
    };

    return replica;
}

function entryEqualForReplica (a : SyncEntry | null | undefined, b : SyncEntry | null | undefined) : boolean
{
    if (a === null || a === undefined || b === null || b === undefined)
        return (a ?? null) === (b ?? null);

    if (a.type !== b.type)
        return false;

    if (a.type === "dir")
        return true;

    return a.hash === b.hash;
}

function isInternalPath (path : string) : boolean
{
    return path.split("/")[0] === INTERNAL_ROOT;
}

async function removeFileAt (root : FileSystemDirectoryHandle, path : string) : Promise<void>
{
    const parent = await resolveParent(root, path, false);
    await parent.removeEntry(baseName(path), { recursive: false });
}

export async function ensurePermission (
    handle : FileSystemDirectoryHandle,
    mode : "read" | "readwrite" = "readwrite"
) : Promise<boolean>
{
    const anyHandle = handle as any;

    if (typeof anyHandle.queryPermission === "function")
    {
        const state = await anyHandle.queryPermission({ mode });

        if (state === "granted")
            return true;
    }

    if (typeof anyHandle.requestPermission === "function")
    {
        const state = await anyHandle.requestPermission({ mode });
        return state === "granted";
    }

    return true;
}

const HANDLE_DB    = "tinyfs-fsa-handles";
const HANDLE_STORE = "handles";

function openHandleDb () : Promise<IDBDatabase>
{
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(HANDLE_DB, 1);

        req.onupgradeneeded = () : void => {
            if (!req.result.objectStoreNames.contains(HANDLE_STORE))
                req.result.createObjectStore(HANDLE_STORE);
        };

        req.onsuccess = () : void => resolve(req.result);
        req.onerror   = () : void => reject(req.error);
    });
}

export async function saveDirectoryHandle (key : string, handle : FileSystemDirectoryHandle) : Promise<void>
{
    const db = await openHandleDb();

    try
    {
        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(HANDLE_STORE, "readwrite");
            tx.objectStore(HANDLE_STORE).put(handle, key);
            tx.oncomplete = () : void => resolve();
            tx.onerror    = () : void => reject(tx.error);
        });
    }
    finally
    {
        db.close();
    }
}

export async function loadDirectoryHandle (key : string) : Promise<FileSystemDirectoryHandle | null>
{
    const db = await openHandleDb();

    try
    {
        return await new Promise<FileSystemDirectoryHandle | null>((resolve, reject) => {
            const tx  = db.transaction(HANDLE_STORE, "readonly");
            const req = tx.objectStore(HANDLE_STORE).get(key);
            req.onsuccess = () : void => resolve((req.result as FileSystemDirectoryHandle | undefined) ?? null);
            req.onerror   = () : void => reject(req.error);
        });
    }
    finally
    {
        db.close();
    }
}

export default createFSAReplica;
