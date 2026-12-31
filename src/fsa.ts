// File System Access replica for two-way sync.
//
// Chrome-only: Chromium exposes `showDirectoryPicker()` / directory handles,
// while Firefox and Safari do not. The replica only needs walk/read/write/
// remove operations; FSA has no symlinks or permission bits, so files come
// back as regular 0644 files.

import { sha256Hex } from "./sync.ts";
import type { SyncReplica, Manifest, SyncEntry, SyncEntryType, HashCache } from "./sync.ts";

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

function isNotFound (err : unknown) : boolean
{
    return err instanceof DOMException && (err.name === "NotFoundError" || err.name === "TypeError");
}

export interface FSAReplicaOptions
{
    id? : string;
}

export function createFSAReplica (
    root : FileSystemDirectoryHandle,
    opts? : FSAReplicaOptions
) : SyncReplica
{
    const replica : SyncReplica = {
        id: opts?.id ?? "fsa",

        async scan (cache : HashCache, exclude : (p : string) => boolean) : Promise<Manifest>
        {
            const manifest : Manifest = new Map();
            const seen = new Set<string>();

            const walk = async (dir : FileSystemDirectoryHandle, rel : string) : Promise<void> =>
            {
                for await (const [name, handle] of (dir as any).entries() as AsyncIterable<[string, FileSystemHandle]>)
                {
                    const childRel = joinPath(rel, name);

                    if (exclude(childRel))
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
                    let file : File;

                    try
                    {
                        file = await fileHandle.getFile();
                    }
                    catch
                    {
                        continue;
                    }

                    const entry : SyncEntry = {
                        type:    "file",
                        size:    file.size,
                        mtimeMs: file.lastModified,
                        mode:    0o644,
                        hash:    "",
                    };

                    const cached = cache.get(childRel);

                    if (cached !== undefined && cached.size === entry.size && cached.mtimeMs === entry.mtimeMs)
                    {
                        entry.hash = cached.hash;
                    }
                    else
                    {
                        const bytes = new Uint8Array(await file.arrayBuffer());
                        entry.hash = await sha256Hex(bytes);
                        cache.set(childRel, { size: entry.size, mtimeMs: entry.mtimeMs, hash: entry.hash });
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

        async read (path : string) : Promise<Uint8Array>
        {
            const parent = await resolveParent(root, path, false);
            const handle = await parent.getFileHandle(baseName(path), { create: false });
            const file   = await handle.getFile();
            return new Uint8Array(await file.arrayBuffer());
        },

        async write (path : string, data : Uint8Array, _mode? : number) : Promise<void>
        {
            const parent = await resolveParent(root, path, true);
            const handle = await parent.getFileHandle(baseName(path), { create: true });
            const writable = await handle.createWritable();
            await writable.write(data as unknown as BufferSource);
            await writable.close();
        },

        async mkdir (path : string) : Promise<void>
        {
            if (path === "")
                return;

            await resolveDir(root, path, true);
        },

        async remove (path : string, type : SyncEntryType) : Promise<void>
        {
            const parent = await resolveParent(root, path, false);

            try
            {
                await parent.removeEntry(baseName(path), { recursive: type === "dir" });
            }
            catch (err)
            {
                if (!isNotFound(err))
                    throw err;
            }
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

const HANDLE_DB  = "tinyfs-fsa-handles";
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
