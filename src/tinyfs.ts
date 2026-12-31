type int  = number;
type uint = number;

export
interface INode
{
    id       : int | undefined;
    mode     : int;
    nlink    : uint;
    size     : uint;
    entries  : Record<string, int> | undefined;
    atimeMs? : number;
    mtimeMs? : number;
    ctimeMs? : number;
    uid?     : uint;
    gid?     : uint;
    version? : uint;
    orphan?  : boolean;
}

export
interface FileBlock
{
    inode_id    : int;
    block_index : uint;
    data        : Uint8Array;
}

export
interface FileDescriptor
{
    inode_id : int;
    offset   : int;
    flags    : int;
    used     : boolean;
    path?    : string;
}

export
interface DirEnt
{
    id   : int;
    name : string;
}

interface FdLockEntry
{
    resolve : () => void;
    promise : Promise<void>;
}

export
interface StatBuf
{
    size      : uint;
    mode      : int;
    nlink     : uint;
    atimeMs?  : number;
    mtimeMs?  : number;
    ctimeMs?  : number;
    uid?      : uint;
    gid?      : uint;
    ino?      : uint;
    version?  : uint;
}

export
interface TinyFSChange
{
    type     : string;
    path?    : string;
    inode_id? : int;
}

export
interface PathResolution
{
    id   : int;
    name : string;
}

export
interface TinyFSOptions
{
    block_size? : uint;
    max_fd?     : int;
}

export
enum O
{
    READ        = 0x00,
    WRITE       = 0x01,
    READ_WRITE  = 0x02,
    ACCESS_MODE = 0x03,
    CREATE      = 0x40,
    EXCLUSIVE   = 0x80,
    TRUNCATE    = 0x200,
    APPEND      = 0x400,
    SET         = 0,
    CURRENT     = 1,
    END         = 2,
    TYPE_MASK   = 0o170000,
    TYPE_DIR    = 0o040000,
    TYPE_FILE   = 0o100000,
    TYPE_LINK   = 0o120000,
}

export
const DEFAULT_UID : uint = 1000;

export
const DEFAULT_GID : uint = 1000;

export
const BLOCK_SIZE : uint = 4096;

export
const MAX_FD: int = 256;

export
const ROOT_INODE : IDBValidKey = 1;

export
const DB_VERSION : uint = 1;

export const FORMAT_VERSION : uint = 2;

export
const STORE_INODES : string = "inodes";

export
const STORE_BLOCKS : string = "blocks";

const TX_READ_WRITE : IDBTransactionMode = "readwrite";
const TX_READ_ONLY  : IDBTransactionMode = "readonly";

export
type INodeID = uint;

/**
 * Wraps an IDBRequest into a Promise.
 * Resolves with req.result on success, rejects with req.error on failure.
 */

function _idbRequest<T> (
    req : IDBRequest<T>
) : Promise<T>
{
    function handler (
        resolve : (value: T)     => void,
        reject  : (reason?: any) => void
    ) : void
    {
        req.onsuccess = function () : void
        {
            resolve(req.result);
        }

        req.onerror = function () : void
        {
            reject(req.error);
        }
    }

    return new Promise<T>(handler);
}

export
class TinyFS
{
    static readonly MAGIC       : Uint8Array = new TextEncoder().encode("_TINYFS_");
    static readonly HEADER_SIZE : uint       = 8 + 4 + 4 + 4; // magic + version + inode_ct + block_ct.

    readonly block_size : uint        = BLOCK_SIZE;
    readonly max_fd     : int         = MAX_FD;
    readonly encoder    : TextEncoder = new TextEncoder();
    readonly decoder    : TextDecoder = new TextDecoder();

    fs_db       : IDBDatabase | null            = null;
    dcache      : Map<string, int>              = new Map();
    fd_table    : FileDescriptor[]              = [];
    fd_mutex    : (FdLockEntry[] | undefined)[] = [];
    open_counts : Map<int, uint>                = new Map();
    listeners   : Set<(c : TinyFSChange) => void> = new Set();

    private constructor (
        opts? : TinyFSOptions
    )
    {
        this.block_size = opts?.block_size ?? BLOCK_SIZE;
        this.max_fd     = opts?.max_fd     ?? MAX_FD;
        this.fd_table   = new Array(this.max_fd);

        for (let i = 0; i < this.max_fd; i++)
            this.fd_table[i] = { inode_id: 0, offset: -1, flags: 0, used: false };
    }

    async lockFd (
        fd : int
    ) : Promise<() => void>
    {
        const queue : FdLockEntry[] = this.fd_mutex[fd] || (this.fd_mutex[fd] = []);

        let resolve: () => void;

        const promise = new Promise<void>(r => { resolve = r; });

        if (queue.length === 0)
        {
            queue.push({ resolve: () => {}, promise: new Promise(() => {}) });
            queue.push({ resolve: resolve!, promise });

            return () => this.unlockFd(fd);
        }

        queue.push({ resolve: resolve!, promise });

        await queue[queue.length - 2]!.promise;

        return () => this.unlockFd(fd);
    }

    unlockFd (fd : int) : void
    {
        const queue = this.fd_mutex[fd];

        if (queue === undefined || queue.length === 0)
            return;

        queue.shift();

        if (queue.length > 0)
            queue[0]!.resolve();
        else
            this.fd_mutex[fd] = undefined;
    }

    /**
     * Opens or creates an IndexedDB database and ensures a root directory
     * exists.
     *
     * The caller supplies the database name as the first argument, so multiple
     * filesystem instances (or test isolation) use independent databases.
     *
     * Must be called once before any other filesystem operation.
     * Calling again after a successful init is safe and returns 0.
     *
     * @param db_name  Name of the IndexedDB database to open / create.
     *
     * @returns 0 on success, -1 on failure.
     */

    static async create (
        db_name : string,
        opts?   : TinyFSOptions
    ) : Promise<TinyFS>
    {
        const fs = new TinyFS(opts);

        await new Promise<int>((resolve, reject) => {
            function handleUpgrade (
                e : IDBVersionChangeEvent
            ) : void
            {
                const db : IDBDatabase = (e.target as IDBOpenDBRequest).result;

                if (e.oldVersion < 1)
                {
                    db.createObjectStore(STORE_INODES, { keyPath: "id", autoIncrement: true });
                    db.createObjectStore(STORE_BLOCKS, { keyPath: [ "inode_id", "block_index" ] });
                }
            }

            function handleSuccess (
                e : Event
            ) : void
            {
                fs.fs_db = (e.target as IDBOpenDBRequest).result;

                const tx       : IDBTransaction                = fs.fs_db.transaction([STORE_INODES], TX_READ_WRITE);
                const store    : IDBObjectStore                = tx.objectStore(STORE_INODES);
                const root_req : IDBRequest<INode | undefined> = store.get(ROOT_INODE);

                root_req.onsuccess = handleRootSuccess;
                root_req.onerror   = handleError;

                function handleRootSuccess () : void
                {
                    if (root_req.result === undefined)
                    {
                        const now = Date.now();
                        const root_inode =  {
                              mode:    O.TYPE_DIR | 0o755,
                              nlink:   1,
                              size:    0,
                              entries: {},
                              atimeMs: now,
                              mtimeMs: now,
                              ctimeMs: now,
                              uid:     DEFAULT_UID,
                              gid:     DEFAULT_GID,
                              version: 1,
                        };

                        const add_req           = store.add(root_inode) as IDBRequest<IDBValidKey>;
                              add_req.onsuccess = () : void => resolve(0);
                              add_req.onerror   = handleError;
                    }
                    else
                    {
                        resolve(0);
                    }
                }
            }

            function handleError() : void
            {
                reject(-1);
            }

            const req                 = indexedDB.open(db_name, DB_VERSION);
                  req.onupgradeneeded = handleUpgrade;
                  req.onsuccess       = handleSuccess;
                  req.onerror         = handleError;
                  req.onblocked       = handleError;
        });

        return fs;
    }

    /**
     * Reads an inode by ID.
     *
     * @returns The inode, or null if it does not exist.
     */

    async _getInode (
        tx : IDBTransaction,
        id : int
    ) : Promise<INode | null>
    {
        const store : IDBObjectStore    = tx.objectStore(STORE_INODES);
        const inode : INode | undefined = await _idbRequest<INode | undefined>(store.get(id));

        return inode === undefined ? null : inode;
    }

    /**
     * Writes an inode to the store. Replaces an existing inode with
     * the same id or creates a new entry.
     *
     * @returns The inode id.
     */

    _putInode (
        tx    : IDBTransaction,
        inode : INode
    ) : Promise<INodeID>
    {
        const store : IDBObjectStore = tx.objectStore(STORE_INODES);
        return _idbRequest(store.put(inode)) as Promise<INodeID>;
    }

    /**
     * Deletes an inode by id.
     */

    _deleteInode (
        tx : IDBTransaction,
        id : INodeID
    ) : Promise<void>
    {
        const store : IDBObjectStore = tx.objectStore(STORE_INODES);
        return _idbRequest(store.delete(id));
    }

    /**
     * Creates a new inode in the store.
     *
     * The id is assigned by IndexedDB's autoIncrement generator. Directories
     * receive an empty entries map; regular files get entries set to undefined.
     *
     * @returns The newly created inode with its assigned id populated.
     */

    async _createInode (
        tx   : IDBTransaction,
        mode : int
    ) : Promise<INode>
    {
        const now = Date.now();
        const inode : Partial<INode> = {
            mode:    mode,
            nlink:   1,
            size:    0,
            atimeMs: now,
            mtimeMs: now,
            ctimeMs: now,
            uid:     DEFAULT_UID,
            gid:     DEFAULT_GID,
            version: 1,
        };

        if ((mode & O.TYPE_MASK) === O.TYPE_DIR)
            inode.entries = {};

        const store : IDBObjectStore = tx.objectStore(STORE_INODES);

        inode.id = await _idbRequest(store.add(inode)) as int;

        return inode as INode;
    }

    _ensureTimes (inode : INode) : void
    {
        if (inode.atimeMs === undefined) inode.atimeMs = 0;
        if (inode.mtimeMs === undefined) inode.mtimeMs = 0;
        if (inode.ctimeMs === undefined) inode.ctimeMs = 0;
        if (inode.uid === undefined)     inode.uid     = DEFAULT_UID;
        if (inode.gid === undefined)     inode.gid     = DEFAULT_GID;
        if (inode.version === undefined) inode.version = 1;
    }

    _touch (inode : INode, data = true) : void
    {
        this._ensureTimes(inode);

        const now = Math.max(Date.now(), inode.ctimeMs! + 1);

        if (data)
        {
            inode.mtimeMs = now;
            inode.atimeMs = now;
        }

        inode.ctimeMs = now;
        inode.version = (inode.version ?? 0) + 1;
    }

    onChange (listener : (c : TinyFSChange) => void) : () => void
    {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    _notify (type : string, path? : string, inode_id? : int) : void
    {
        const change : TinyFSChange = { type, path, inode_id };

        for (const listener of this.listeners)
        {
            try { listener(change); } catch { /* listeners must not break fs ops */ }
        }
    }

    async _writeInodeData (
        tx    : IDBTransaction,
        inode : INode,
        data  : Uint8Array
    ) : Promise<void>
    {
        const id = inode.id!;
        await this._deleteBlocks(tx, id);

        let offset = 0;
        let block_index = 0;

        while (offset < data.length)
        {
            const chunk = data.subarray(offset, offset + this.block_size);
            const block = new Uint8Array(this.block_size);
            block.set(chunk);
            await this._putBlock(tx, id, block_index, block);
            offset += chunk.length;
            block_index++;
        }

        inode.size = data.length;
    }

    async _readInodeData (
        tx    : IDBTransaction,
        inode : INode
    ) : Promise<Uint8Array>
    {
        const out = new Uint8Array(inode.size);
        let offset = 0;
        let block_index = 0;

        while (offset < inode.size)
        {
            const block = await this._getBlock(tx, inode.id!, block_index);
            const chunk = Math.min(this.block_size, inode.size - offset);

            if (block !== null)
                out.set(block.subarray(0, chunk), offset);
            else
                out.fill(0, offset, offset + chunk);

            offset += chunk;
            block_index++;
        }

        return out;
    }

    /**
     * Reads a data block for a file.
     *
     * @returns The block data, or null if no block exists at that index.
     */

    async _getBlock (
        tx          : IDBTransaction,
        inode_id    : int,
        block_index : uint
    ) : Promise<Uint8Array | null>
    {
        const store : IDBObjectStore = tx.objectStore(STORE_BLOCKS);
        const d     : any = await _idbRequest(store.get([inode_id, block_index]));

        return d ? d.data : null;
    }

    /**
     * Writes a data block to the store. Replaces an existing block at the same
     * (inode_id, block_index) or creates a new entry.
     */

    _putBlock (
        tx          : IDBTransaction,
        inode_id    : int,
        block_index : uint,
        data        : Uint8Array
    ) : Promise<IDBValidKey>
    {
        const store : IDBObjectStore = tx.objectStore(STORE_BLOCKS);

        const block : FileBlock = {
            inode_id:    inode_id,
            block_index: block_index,
            data:        data,
        };

        return _idbRequest(store.put(block));
    }

    /**
     * Deletes all data blocks belonging to an inode.
     */

    _deleteBlocks (
        tx       : IDBTransaction,
        inode_id : int
    ) : Promise<void>
    {
        const store : IDBObjectStore = tx.objectStore(STORE_BLOCKS);
        const range : IDBKeyRange    = IDBKeyRange.bound([inode_id, 0], [inode_id, Number.MAX_SAFE_INTEGER]);

        return _idbRequest(store.delete(range));
    }

    /**
     * Resolves a path string to an inode id.
     *
     * Paths are normalised via the URL API, which handles ".", "..", and
     * multiple consecutive slashes. An in-memory directory cache is checked
     * first to avoid redundant database lookups; newly resolved segments are
     * written back to the cache.
     *
     * When parent_only is true, the last path component is not resolved and is
     * returned in the PathResolution name instead.
     *
     * @returns A PathResolution with id = -1 if the path could not be resolved.
     */

    _normalizePath (path : string) : string | null
    {
        try
        {
            const url = new URL(path, "file:///");
            const p = url.href.slice(7);
            return p.startsWith("/") ? p : null;
        }
        catch
        {
            return null;
        }
    }

    _resolvePath (
        tx          : IDBTransaction,
        path        : string,
        parent_only : boolean
    ) : Promise<PathResolution>
    {
        const result : PathResolution = { id: 0, name: "" };

        let normalized_path: string = "";

        try
        {
            const url : URL = new URL(path, "file:///");
            normalized_path = url.href.slice(7); // For "file://".
        }
        catch
        {
            return Promise.resolve(result);
        }

        if (normalized_path === "/")
        {
            result.id   = 1;
            result.name = "";

            return Promise.resolve(result);
        }

        const parts : string[] = normalized_path.split('/').slice(1);

        let target_parts: string[] = [];

        if (parent_only === true)
            target_parts = parts.slice(0, -1);
        else
            target_parts = parts;

        const last_name = parts[parts.length - 1];

        let current_id   : int     = 1;
        let current_path : string  = "";
        let match_idx    : int     = -1;

        for (let i : uint = target_parts.length - 1; i >= 0; i--)
        {
            const test_path = "/" + target_parts.slice(0, i + 1).join("/");

            if (this.dcache.has(test_path))
            {
                current_id   = this.dcache.get(test_path)!;
                current_path = test_path;
                match_idx    = i;
                break;
            }
        }

        const walker = async () : Promise<PathResolution> =>
        {
            for (let i : int = match_idx + 1; i < target_parts.length; i++)
            {
                const comp  : string       = target_parts[i]!;
                const inode : INode | null = await this._getInode(tx, current_id);

                if (inode === null || (inode.mode & O.TYPE_MASK) !== O.TYPE_DIR || !inode.entries)
                {
                    result.id = -1;
                    return result;
                }

                const next_id = inode.entries[comp];
                if (next_id === undefined)
                {
                    result.id = -1;
                    return result;
                }

                current_id = next_id;
                current_path = current_path === "/" ? "/" + comp : current_path + "/" + comp;

                this.dcache.set(current_path, current_id);
            }

            result.id = current_id;

            if (parent_only === true && last_name !== undefined)
                result.name = last_name;

            if (!parent_only && match_idx === target_parts.length - 1 && current_id > 0)
            {
                const verify : INode | null = await this._getInode(tx, current_id);

                if (verify === null)
                {
                    this.dcache.delete(current_path);
                    return this._resolvePath(tx, path, parent_only);
                }
            }

            return result;
        };

        return walker();
    }

    /**
     * Returns metadata for the file or directory at `path`.
     *
     * On success fills `stat_buf` with the inode's size, mode, and link count,
     *
     * @returns 0 on success; -1 if the path does not exist or if an ancestor
     * is not a directory.
     */

    async stat (
        path     : string,
        stat_buf : StatBuf
    ) : Promise<int>
    {
        try
        {
            const tx  : IDBTransaction = this.fs_db!.transaction([STORE_INODES], TX_READ_ONLY);
            const res : PathResolution = await this._resolvePath(tx, path, false);

            if (res.id < 0)
                return -1;

            const inode : INode | null = await this._getInode(tx, res.id);

            if (inode === null)
                return -1;

            this._ensureTimes(inode);

            stat_buf.size     = inode.size;
            stat_buf.mode     = inode.mode;
            stat_buf.nlink    = inode.nlink;
            stat_buf.atimeMs  = inode.atimeMs;
            stat_buf.mtimeMs  = inode.mtimeMs;
            stat_buf.ctimeMs  = inode.ctimeMs;
            stat_buf.uid      = inode.uid;
            stat_buf.gid      = inode.gid;
            stat_buf.ino      = res.id;
            stat_buf.version  = inode.version;

            return 0;
        }
        catch
        {
            return -1;
        }
    }

    async lstat (
        path     : string,
        stat_buf : StatBuf
    ) : Promise<int>
    {
        return this.stat(path, stat_buf);
    }

    async chmod (
        path : string,
        mode : int
    ) : Promise<int>
    {
        try
        {
            const tx  : IDBTransaction = this.fs_db!.transaction([STORE_INODES], TX_READ_WRITE);
            const res : PathResolution = await this._resolvePath(tx, path, false);

            if (res.id < 0)
                return -1;

            const inode : INode | null = await this._getInode(tx, res.id);

            if (inode === null)
                return -1;

            inode.mode = (inode.mode & O.TYPE_MASK) | (mode & 0o7777);
            this._touch(inode, false);
            await this._putInode(tx, inode);

            this._notify("chmod", path, res.id);
            return 0;
        }
        catch
        {
            return -1;
        }
    }

    async fchmod (
        fd   : int,
        mode : int
    ) : Promise<int>
    {
        if (fd < 0 || fd >= this.max_fd || !this.fd_table[fd]!.used)
            return -1;

        try
        {
            const inode_id : int            = this.fd_table[fd]!.inode_id;
            const tx       : IDBTransaction = this.fs_db!.transaction([STORE_INODES], TX_READ_WRITE);
            const inode    : INode | null   = await this._getInode(tx, inode_id);

            if (inode === null)
                return -1;

            inode.mode = (inode.mode & O.TYPE_MASK) | (mode & 0o7777);
            this._touch(inode, false);
            await this._putInode(tx, inode);
            return 0;
        }
        catch
        {
            return -1;
        }
    }

    async fstat (
        fd       : int,
        stat_buf : StatBuf
    ) : Promise<int>
    {
        if (fd < 0 || fd >= this.max_fd || !this.fd_table[fd]!.used)
            return -1;

        try
        {
            const inode_id : int            = this.fd_table[fd]!.inode_id;
            const tx       : IDBTransaction = this.fs_db!.transaction([STORE_INODES], TX_READ_ONLY);
            const inode    : INode | null   = await this._getInode(tx, inode_id);

            if (inode === null)
                return -1;

            this._ensureTimes(inode);
            stat_buf.size    = inode.size;
            stat_buf.mode    = inode.mode;
            stat_buf.nlink   = inode.nlink;
            stat_buf.atimeMs = inode.atimeMs;
            stat_buf.mtimeMs = inode.mtimeMs;
            stat_buf.ctimeMs = inode.ctimeMs;
            stat_buf.uid     = inode.uid;
            stat_buf.gid     = inode.gid;
            stat_buf.ino     = inode.id;
            stat_buf.version = inode.version;
            return 0;
        }
        catch
        {
            return -1;
        }
    }

    async ftruncate (
        fd   : int,
        size : uint
    ) : Promise<int>
    {
        if (fd < 0 || fd >= this.max_fd || !this.fd_table[fd]!.used)
            return -1;

        try
        {
            const inode_id : int            = this.fd_table[fd]!.inode_id;
            const tx       : IDBTransaction = this.fs_db!.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
            const inode    : INode | null   = await this._getInode(tx, inode_id);

            if (inode === null)
                return -1;

            const first_removed_block = Math.ceil(size / this.block_size);
            const last_block          = Math.ceil(inode.size / this.block_size);

            if (size < inode.size)
            {
                const store = tx.objectStore(STORE_BLOCKS);

                for (let i = first_removed_block; i < last_block; i++)
                    store.delete([inode_id, i]);
            }

            inode.size = size;
            this._touch(inode);
            await this._putInode(tx, inode);
            return 0;
        }
        catch
        {
            return -1;
        }
    }

    async futimes (
        fd      : int,
        atimeMs : number,
        mtimeMs : number
    ) : Promise<int>
    {
        if (fd < 0 || fd >= this.max_fd || !this.fd_table[fd]!.used)
            return -1;

        try
        {
            const inode_id : int            = this.fd_table[fd]!.inode_id;
            const tx       : IDBTransaction = this.fs_db!.transaction([STORE_INODES], TX_READ_WRITE);
            const inode    : INode | null   = await this._getInode(tx, inode_id);

            if (inode === null)
                return -1;

            this._ensureTimes(inode);
            inode.atimeMs = atimeMs;
            inode.mtimeMs = mtimeMs;
            this._touch(inode, false);
            await this._putInode(tx, inode);
            return 0;
        }
        catch
        {
            return -1;
        }
    }

    async utimes (
        path     : string,
        atimeMs  : number,
        mtimeMs  : number
    ) : Promise<int>
    {
        try
        {
            const tx  : IDBTransaction = this.fs_db!.transaction([STORE_INODES], TX_READ_WRITE);
            const res : PathResolution = await this._resolvePath(tx, path, false);

            if (res.id < 0)
                return -1;

            const inode : INode | null = await this._getInode(tx, res.id);

            if (inode === null)
                return -1;

            this._ensureTimes(inode);
            inode.atimeMs = atimeMs;
            inode.mtimeMs = mtimeMs;
            this._touch(inode, false);
            await this._putInode(tx, inode);

            this._notify("utimes", path, res.id);
            return 0;
        }
        catch
        {
            return -1;
        }
    }

    async symlink (
        target : string,
        path   : string
    ) : Promise<int>
    {
        try
        {
            const tx  : IDBTransaction = this.fs_db!.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
            const res : PathResolution = await this._resolvePath(tx, path, true);

            if (res.id < 0 || res.name === "")
                return -1;

            const parent : INode | null = await this._getInode(tx, res.id);

            if (parent === null || (parent.mode & O.TYPE_MASK) !== O.TYPE_DIR || parent.entries === undefined)
                return -1;

            if (parent.entries[res.name] !== undefined)
                return -1;

            const inode : INode = await this._createInode(tx, O.TYPE_LINK | 0o777);
            await this._writeInodeData(tx, inode, this.encoder.encode(target));
            await this._putInode(tx, inode);

            parent.entries[res.name] = inode.id!;
            this._touch(parent);
            await this._putInode(tx, parent);

            this.dcache.clear();
            this._notify("symlink", path, inode.id);
            return 0;
        }
        catch
        {
            return -1;
        }
    }

    async readlink (
        path : string
    ) : Promise<string | null>
    {
        try
        {
            const tx  : IDBTransaction = this.fs_db!.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_ONLY);
            const res : PathResolution = await this._resolvePath(tx, path, false);

            if (res.id < 0)
                return null;

            const inode : INode | null = await this._getInode(tx, res.id);

            if (inode === null || (inode.mode & O.TYPE_MASK) !== O.TYPE_LINK)
                return null;

            const data = await this._readInodeData(tx, inode);
            return this.decoder.decode(data);
        }
        catch
        {
            return null;
        }
    }

    async readFile (
        path : string
    ) : Promise<Uint8Array | null>
    {
        const fd = await this.open(path, O.READ);

        if (fd < 0)
            return null;

        try
        {
            const sb : StatBuf = { size: 0, mode: 0, nlink: 0 };

            if (await this.stat(path, sb) !== 0)
                return null;

            const out = new Uint8Array(sb.size);
            let offset = 0;

            while (offset < out.length)
            {
                const n = await this.read(fd, out.subarray(offset), out.length - offset);

                if (n <= 0)
                    break;

                offset += n;
            }

            return offset === out.length ? out : out.subarray(0, offset);
        }
        finally
        {
            this.close(fd);
        }
    }

    async writeFile (
        path : string,
        data : Uint8Array
    ) : Promise<int>
    {
        const fd = await this.open(path, O.CREATE | O.TRUNCATE | O.WRITE);

        if (fd < 0)
            return -1;

        try
        {
            let offset = 0;

            while (offset < data.length)
            {
                const n = await this.write(fd, data.subarray(offset), data.length - offset);

                if (n <= 0)
                    return -1;

                offset += n;
            }

            return 0;
        }
        finally
        {
            this.close(fd);
        }
    }

    /**
     * Creates a hard link `newpath` pointing to the same inode as `oldpath`.
     *
     * The old path must be a regular file. The new path must not already exist.
     *
     * @returns 0 on success, -1 on failure.
     */

    async link (
        oldpath : string,
        newpath : string
    ) : Promise<int>
    {
        try
        {
            const tx      : IDBTransaction = this.fs_db!.transaction([STORE_INODES], TX_READ_WRITE);
            const old_res : PathResolution = await this._resolvePath(tx, oldpath, false);

            if (old_res.id < 0)
                return -1;

            const new_res : PathResolution = await this._resolvePath(tx, newpath, true);

            if (new_res.id < 0 || new_res.name === "")
                return -1;

            const parent_inode : INode | null = await this._getInode(tx, new_res.id);

            if (parent_inode === null || (parent_inode.mode & O.TYPE_MASK) !== O.TYPE_DIR || parent_inode.entries === undefined)
                return -1;

            if (parent_inode.entries[new_res.name] !== undefined)
                return -1;

            const old_inode : INode | null = await this._getInode(tx, old_res.id);

            if (old_inode === null || (old_inode.mode & O.TYPE_MASK) === O.TYPE_DIR)
                return -1;

            old_inode.nlink++;
            parent_inode.entries[new_res.name] = old_res.id;

            this._touch(old_inode, false);
            this._touch(parent_inode);

            await this._putInode(tx, old_inode);
            await this._putInode(tx, parent_inode);

            this.dcache.clear();
            this._notify("link", newpath, old_res.id);
            return 0;
        }
        catch
        {
            return -1;
        }
    }

    /**
     * Removes a name from the filesystem.
     *
     * The path must refer to a regular file. If the link count drops to 0, then
     * the inode and all associated data blocks are deleted.
     *
     * Directories must be removed with rmdir, not unlink.
     *
     * @returns 0 on success, -1 on failure.
     */

    async unlink (
        path : string
    ) : Promise<int>
    {
        try
        {
            const tx  : IDBTransaction = this.fs_db!.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
            const res : PathResolution = await this._resolvePath(tx, path, true);

            if (res.id < 0 || res.name === "")
                return -1;

            const parent_inode : INode | null = await this._getInode(tx, res.id);

            if (parent_inode === null || (parent_inode.mode & O.TYPE_MASK) !== O.TYPE_DIR || parent_inode.entries === undefined)
                return -1;

            const child_id : int | undefined = parent_inode.entries[res.name];

            if (child_id === undefined)
                return -1;

            const child_inode : INode | null = await this._getInode(tx, child_id);

            if (child_inode === null || (child_inode.mode & O.TYPE_MASK) === O.TYPE_DIR)
                return -1;

            if ((child_inode.mode & O.TYPE_MASK) === O.TYPE_DIR)
                return -1;

            delete parent_inode.entries[res.name];
            child_inode.nlink--;

            this._touch(parent_inode);
            this._touch(child_inode, false);

            await this._putInode(tx, parent_inode);

            if (child_inode.nlink <= 0)
            {
                if ((this.open_counts.get(child_id) ?? 0) > 0)
                {
                    child_inode.orphan = true;
                    await this._putInode(tx, child_inode);
                }
                else
                {
                    await this._deleteInode(tx, child_id);
                    await this._deleteBlocks(tx, child_id);
                }
            }
            else
            {
                await this._putInode(tx, child_inode);
            }

            this.dcache.clear();
            this._notify("remove", path, child_id);
            return 0;
        }
        catch
        {
            return -1;
        }
    }

    /**
     * Conditional unlink used by sync: removes the file only if the inode id
     * and version still match. Returns 0 on success, -1 on an ordinary error
     * (missing, directory), or -2 if the target changed concurrently.
     */

    async unlinkChecked (
        path             : string,
        expected_ino     : int,
        expected_version : uint
    ) : Promise<int>
    {
        try
        {
            const tx  : IDBTransaction = this.fs_db!.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
            const res : PathResolution = await this._resolvePath(tx, path, true);

            if (res.id < 0 || res.name === "")
                return -1;

            const parent_inode : INode | null = await this._getInode(tx, res.id);

            if (parent_inode === null || (parent_inode.mode & O.TYPE_MASK) !== O.TYPE_DIR || parent_inode.entries === undefined)
                return -1;

            const child_id : int | undefined = parent_inode.entries[res.name];

            if (child_id === undefined)
                return -1;

            const child_inode : INode | null = await this._getInode(tx, child_id);

            if (child_inode === null || (child_inode.mode & O.TYPE_MASK) === O.TYPE_DIR)
                return -1;

            this._ensureTimes(child_inode);

            if (child_id !== expected_ino || child_inode.version !== expected_version)
                return -2;

            delete parent_inode.entries[res.name];
            child_inode.nlink--;

            this._touch(parent_inode);
            this._touch(child_inode, false);

            await this._putInode(tx, parent_inode);

            if (child_inode.nlink <= 0)
            {
                if ((this.open_counts.get(child_id) ?? 0) > 0)
                {
                    child_inode.orphan = true;
                    await this._putInode(tx, child_inode);
                }
                else
                {
                    await this._deleteInode(tx, child_id);
                    await this._deleteBlocks(tx, child_id);
                }
            }
            else
            {
                await this._putInode(tx, child_inode);
            }

            this.dcache.clear();
            this._notify("remove", path, child_id);
            return 0;
        }
        catch
        {
            return -1;
        }
    }

    async rmdirChecked (
        path             : string,
        expected_ino     : int,
        expected_version : uint
    ) : Promise<int>
    {
        try
        {
            const tx  : IDBTransaction = this.fs_db!.transaction([STORE_INODES], TX_READ_WRITE);
            const res : PathResolution = await this._resolvePath(tx, path, true);

            if (res.id < 0 || res.name === "")
                return -1;

            const parent_inode : INode | null = await this._getInode(tx, res.id);

            if (parent_inode === null || (parent_inode.mode & O.TYPE_MASK) !== O.TYPE_DIR || parent_inode.entries === undefined)
                return -1;

            const child_id : int | undefined = parent_inode.entries[res.name];

            if (child_id === undefined)
                return -1;

            const child_inode : INode | null = await this._getInode(tx, child_id);

            if (child_inode === null || (child_inode.mode & O.TYPE_MASK) !== O.TYPE_DIR || child_inode.entries === undefined)
                return -1;

            this._ensureTimes(child_inode);

            if (child_id !== expected_ino || child_inode.version !== expected_version)
                return -2;

            if (Object.keys(child_inode.entries).length > 0)
                return -1;

            delete parent_inode.entries[res.name];

            this._touch(parent_inode, false);
            await this._putInode(tx, parent_inode);
            await this._deleteInode(tx, child_id);

            this.dcache.clear();
            this._notify("rmdir", path, child_id);
            return 0;
        }
        catch
        {
            return -1;
        }
    }

    /**
     * Conditional rename used by sync commits: move oldpath to newpath only if
     * the source inode and the destination state still match. expected_new_ino
     * of 0 means "destination must be absent"; otherwise the destination must
     * exist with that inode and expected_new_version.
     *
     * Returns 0 on success, -1 on ordinary failure, -2 on concurrent change.
     */

    async renameChecked (
        oldpath              : string,
        newpath              : string,
        expected_old_ino     : int,
        expected_old_version : uint,
        expected_new_ino     : int,
        expected_new_version : uint
    ) : Promise<int>
    {
        try
        {
            const old_norm = this._normalizePath(oldpath);
            const new_norm = this._normalizePath(newpath);

            if (old_norm === null || new_norm === null || old_norm === "/" || new_norm === "/")
                return -1;

            if (old_norm === new_norm)
                return -1;

            if (new_norm.startsWith(old_norm + "/"))
                return -1;

            const tx      : IDBTransaction = this.fs_db!.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
            const old_res : PathResolution = await this._resolvePath(tx, oldpath, false);

            if (old_res.id < 0)
                return -1;

            const old_inode : INode | null = await this._getInode(tx, old_res.id);

            if (old_inode === null)
                return -1;

            this._ensureTimes(old_inode);

            if (old_res.id !== expected_old_ino || old_inode.version !== expected_old_version)
                return -2;

            const old_is_dir = (old_inode.mode & O.TYPE_MASK) === O.TYPE_DIR;

            const old_parent_res : PathResolution = await this._resolvePath(tx, oldpath, true);
            const new_res        : PathResolution = await this._resolvePath(tx, newpath, true);

            if (old_parent_res.id < 0 || old_parent_res.name === "" ||
                new_res.id < 0        || new_res.name === "")
                return -1;

            const old_parent : INode | null = await this._getInode(tx, old_parent_res.id);

            if (old_parent === null || (old_parent.mode & O.TYPE_MASK) !== O.TYPE_DIR || old_parent.entries === undefined)
                return -1;

            const new_parent : INode | null = old_parent_res.id === new_res.id
                ? old_parent
                : await this._getInode(tx, new_res.id);

            if (new_parent === null || (new_parent.mode & O.TYPE_MASK) !== O.TYPE_DIR || new_parent.entries === undefined)
                return -1;

            const existing_id : int | undefined = new_parent.entries[new_res.name];

            if (expected_new_ino === 0)
            {
                if (existing_id !== undefined)
                    return -2;
            }
            else
            {
                if (existing_id !== expected_new_ino)
                    return -2;

                const existing_inode : INode | null = await this._getInode(tx, existing_id);

                if (existing_inode === null)
                    return -1;

                this._ensureTimes(existing_inode);

                if (existing_inode.version !== expected_new_version)
                    return -2;

                const existing_is_dir = (existing_inode.mode & O.TYPE_MASK) === O.TYPE_DIR;

                if (existing_is_dir)
                {
                    if (!old_is_dir || Object.keys(existing_inode.entries ?? {}).length > 0)
                        return -1;
                }
                else if (old_is_dir)
                {
                    return -1;
                }

                existing_inode.nlink--;
                this._touch(existing_inode, false);

                if (existing_inode.nlink <= 0)
                {
                    if (!existing_is_dir && (this.open_counts.get(existing_id) ?? 0) > 0)
                    {
                        existing_inode.orphan = true;
                        await this._putInode(tx, existing_inode);
                    }
                    else
                    {
                        await this._deleteInode(tx, existing_id);

                        if (!existing_is_dir)
                            await this._deleteBlocks(tx, existing_id);
                    }
                }
                else
                {
                    await this._putInode(tx, existing_inode);
                }
            }

            delete old_parent.entries[old_parent_res.name];
            new_parent.entries[new_res.name] = old_res.id;

            this._touch(old_parent);
            this._touch(old_inode, false);

            if (new_parent !== old_parent)
                this._touch(new_parent);

            await this._putInode(tx, old_inode);
            await this._putInode(tx, old_parent);

            if (new_parent !== old_parent)
                await this._putInode(tx, new_parent);

            this.dcache.clear();
            this._notify("rename", newpath, old_res.id);
            return 0;
        }
        catch
        {
            return -1;
        }
    }

    /**
     * Removes an empty directory.
     *
     * @returns 0 on success, -1 if the path is not a directory, is not empty,
     * or does not exist.
     */

    async rmdir (
        path : string
    ) : Promise<int>
    {
        try
        {
            const tx  : IDBTransaction = this.fs_db!.transaction([STORE_INODES], TX_READ_WRITE);
            const res : PathResolution = await this._resolvePath(tx, path, true);

            if (res.id < 0 || res.name === "")
                return -1;

            const parent_inode : INode | null = await this._getInode(tx, res.id);

            if (parent_inode === null || (parent_inode.mode & O.TYPE_MASK) !== O.TYPE_DIR || parent_inode.entries === undefined)
                return -1;

            const child_id : int | undefined = parent_inode.entries[res.name];

            if (child_id === undefined)
                return -1;

            const child_inode : INode | null = await this._getInode(tx, child_id);

            if (child_inode === null || (child_inode.mode & O.TYPE_MASK) !== O.TYPE_DIR || child_inode.entries === undefined)
                return -1;

            if (Object.keys(child_inode.entries).length > 0)
                return -1;

            delete parent_inode.entries[res.name];

            this._touch(parent_inode, false);
            await this._putInode(tx, parent_inode);
            await this._deleteInode(tx, child_id);

            this.dcache.clear();
            this._notify("rmdir", path, child_id);
            return 0;
        }
        catch
        {
            return -1;
        }
    }

    /**
     * Creates a directory at `path`.
     *
     * The parent directory must exist.
     *
     * @returns 0 on success, -1 if the path already exists or the parent
     * cannot be resolved.
     */

    async mkdir (
        path : string
    ) : Promise<int>
    {
        try
        {
            const tx  : IDBTransaction = this.fs_db!.transaction([STORE_INODES], TX_READ_WRITE);
            const res : PathResolution = await this._resolvePath(tx, path, true);

            if (res.id < 0 || res.name === "")
                return -1;

            const parent_inode : INode | null = await this._getInode(tx, res.id);

            if (parent_inode === null || (parent_inode.mode & O.TYPE_MASK) !== O.TYPE_DIR || parent_inode.entries === undefined)
                return -1;

            if (parent_inode.entries[res.name] !== undefined)
                return -1;

            const child_inode : INode = await this._createInode(tx, O.TYPE_DIR | 0o755);

            parent_inode.entries[res.name] = child_inode.id!;

            this._touch(parent_inode, false);
            await this._putInode(tx, parent_inode);

            this.dcache.clear();
            this._notify("mkdir", path, child_inode.id);
            return 0;
        }
        catch
        {
            return -1;
        }
    }

    /**
     * Opens or creates a file and returns a file descriptor.
     *
     * The behaviour depends on `flags`:
     * - O.CREATE: create the file if it does not exist.
     * - O.EXCLUSIVE:  fail if O.CREATE is set and the file exists.
     * - O.TRUNCATE: truncate the file to length 0 on open.
     * - O.APPEND: all writes are appended to the end.
     *
     * The access mode (READ, WRITE, O.READ_WRITE) selects read, write, or both.
     * Directories can only be opened for reading.
     *
     * @returns A non-negative fd on success, or -1 on failure.
     */

    async open (
        path  : string,
        flags : int
    ) : Promise<int>
    {
        try
        {
            const acc       : int            = flags & O.ACCESS_MODE;
            const read_only : boolean        = acc === O.READ && !(flags & O.CREATE) && !(flags & O.TRUNCATE);
            const stores    : string[]       = (flags & O.TRUNCATE) ? [STORE_INODES, STORE_BLOCKS] : [STORE_INODES];
            const tx        : IDBTransaction = this.fs_db!.transaction(stores, read_only ? TX_READ_ONLY : TX_READ_WRITE);
            const res       : PathResolution = await this._resolvePath(tx, path, false);

            let target_id : int = res.id;

            if (target_id < 0)
            {
                if (flags & O.CREATE)
                {
                    const parent_res : PathResolution = await this._resolvePath(tx, path, true);

                    if (parent_res.id < 0 || parent_res.name === "")
                        return -1;

                    const parent_inode : INode | null = await this._getInode(tx, parent_res.id);

                    if (parent_inode === null || (parent_inode.mode & O.TYPE_MASK) !== O.TYPE_DIR || parent_inode.entries === undefined)
                        return -1;

                    const new_inode : INode = await this._createInode(tx, O.TYPE_FILE | 0o644);

                    parent_inode.entries[parent_res.name] = new_inode.id!;

                    this._touch(parent_inode);
                    await this._putInode(tx, parent_inode);

                    target_id = new_inode.id!;

                    this.dcache.clear();
                    this._notify("create", path, target_id);
                }
                else
                {
                    return -1;
                }
            }
            else if ((flags & O.CREATE) && (flags & O.EXCLUSIVE))
            {
                return -1;
            }

            const inode : INode | null = await this._getInode(tx, target_id);

            if (inode === null)
                return -1;

            this._ensureTimes(inode);

            const type = inode.mode & O.TYPE_MASK;

            if (type === O.TYPE_LINK)
                return -1;

            if (type === O.TYPE_DIR && ((flags & O.ACCESS_MODE) === O.WRITE || (flags & O.ACCESS_MODE) === O.READ_WRITE))
                return -1;

            if ((flags & O.TRUNCATE) && ((flags & O.ACCESS_MODE) === O.WRITE || (flags & O.ACCESS_MODE) === O.READ_WRITE))
            {
                inode.size = 0;
                this._touch(inode);

                await this._putInode(tx, inode);
                await this._deleteBlocks(tx, inode.id!);
                this._notify("truncate", path, inode.id);
            }

            for (let i : int = 0; i < this.max_fd; i++)
            {
                if (this.fd_table[i]!.used === false)
                {
                    this.fd_table[i]!.used     = true;
                    this.fd_table[i]!.inode_id = target_id;
                    this.fd_table[i]!.offset   = (flags & O.APPEND) ? inode.size : 0;
                    this.fd_table[i]!.flags    = flags;
                    this.fd_table[i]!.path     = path;

                    this.open_counts.set(target_id, (this.open_counts.get(target_id) ?? 0) + 1);

                    return i;
                }
            }

            return -1;
        }
        catch
        {
            return -1;
        }
    }

    /**
     * Closes a file descriptor.
     *
     * @returns 0 on success, -1 if the fd is out of range or not in use.
     */

    close (
        fd : int
    ) : int
    {
        if (fd < 0 || fd >= this.max_fd || this.fd_table[fd]!.used === false)
            return -1;

        const f_obj    : FileDescriptor = this.fd_table[fd]!;
        const inode_id : int            = f_obj.inode_id;

        f_obj.used = false;
        f_obj.path = undefined;

        const remaining = Math.max(0, (this.open_counts.get(inode_id) ?? 1) - 1);

        if (remaining === 0)
        {
            this.open_counts.delete(inode_id);
            void this._reapOrphan(inode_id);
        }
        else
        {
            this.open_counts.set(inode_id, remaining);
        }

        return 0;
    }

    async _reapOrphan (inode_id : int) : Promise<void>
    {
        if (this.fs_db === null)
            return;

        try
        {
            const tx    : IDBTransaction = this.fs_db.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
            const inode : INode | null   = await this._getInode(tx, inode_id);

            if (inode === null)
                return;

            if (inode.nlink <= 0 && (this.open_counts.get(inode_id) ?? 0) === 0)
            {
                await this._deleteInode(tx, inode_id);
                await this._deleteBlocks(tx, inode_id);
            }
        }
        catch
        {
            // Best-effort cleanup; the inode stays orphaned and is retried on next close/export.
        }
    }

    /**
     * Reads up to `length` bytes from the open file descriptor `fd` into
     * `buffer`.
     *
     * The read starts at the current file offset, which is advanced by the
     * number of bytes read.
     *
     * @returns The number of bytes read, 0 at EOF, or -1 on error.
     */

    async read (
        fd     : int,
        buffer : Uint8Array,
        length : uint
    ) : Promise<int>
    {
        if (fd < 0 || fd >= this.max_fd || !this.fd_table[fd]!.used)
            return -1;

        const f_obj    : FileDescriptor = this.fd_table[fd]!;
        const flags    : int            = f_obj.flags;
        const inode_id : int            = f_obj.inode_id;

        if ((flags & O.ACCESS_MODE) === O.WRITE)
            return -1;

        const release : () => void = await this.lockFd(fd);

        try
        {
            const tx    : IDBTransaction = this.fs_db!.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_ONLY);
            const inode : INode | null   = await this._getInode(tx, inode_id);

            if (inode === null)
                return -1;

            if ((inode.mode & O.TYPE_MASK) === O.TYPE_DIR)
                return -1;

            let file_offset : int = f_obj.offset;

            if (file_offset >= inode.size)
                return 0;

            const available  : uint = inode.size - file_offset;
            const to_read    : uint = Math.min(length, available);
            let   bytes_read : uint = 0;

            while (bytes_read < to_read)
            {
                const current_offset : int  = file_offset + bytes_read;
                const block_index    : uint = Math.floor(current_offset / this.block_size);
                const block_offset   : int  = current_offset % this.block_size;
                const chunk_size     : uint = Math.min(this.block_size - block_offset, to_read - bytes_read);

                const block : Uint8Array | null = await this._getBlock(tx, inode.id!, block_index);

                if (block !== null)
                    buffer.set(block.subarray(block_offset, block_offset + chunk_size), bytes_read);
                else
                    buffer.fill(0, bytes_read, bytes_read + chunk_size);

                bytes_read += chunk_size;
            }

            if (f_obj.inode_id === inode_id)
                f_obj.offset = file_offset + bytes_read;

            return bytes_read;
        }
        catch
        {
            return -1;
        }
        finally
        {
            release();
        }
    }

    /**
     * Writes up to `length` bytes from `buffer` to the file descriptor `fd`.
     * The file descriptor must be open.
     *
     * The write starts at the current file offset, which is advanced by the
     * number of bytes written. If O.APPEND is set on the fd, the offset is first
     * moved to the end of the file.
     *
     * If the write extends past the end of the file, the file size is updated.
     *
     * @returns The number of bytes written, or -1 on error.
     */

    async write (
        fd     : int,
        buffer : Uint8Array,
        length : uint
    ) : Promise<int>
    {
        if (fd < 0 || fd >= this.max_fd || this.fd_table[fd]!.used === false)
            return -1;

        const f_obj    : FileDescriptor = this.fd_table[fd]!;
        const flags    : int            = f_obj.flags;
        const inode_id : int            = f_obj.inode_id;

        if ((flags & O.ACCESS_MODE) === O.READ)
            return -1;

        const release : () => void = await this.lockFd(fd);

        try
        {
            const tx    : IDBTransaction = this.fs_db!.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
            const inode : INode | null   = await this._getInode(tx, inode_id);

            if (inode === null)
                return -1;

            let file_offset : int = f_obj.offset;

            if (flags & O.APPEND)
                file_offset = inode.size;

            let bytes_written : uint = 0;

            while (bytes_written < length)
            {
                const current_offset : int  = file_offset + bytes_written;
                const block_index    : uint = Math.floor(current_offset / this.block_size);
                const block_offset   : int  = current_offset % this.block_size;
                const chunk_size     : uint = Math.min(this.block_size - block_offset, length - bytes_written);

                let block_data : Uint8Array;

                if (chunk_size === this.block_size)
                {
                    block_data = new Uint8Array(this.block_size);
                }
                else
                {
                    const existing_block : Uint8Array | null = await this._getBlock(tx, inode.id!, block_index);

                    if (existing_block !== null)
                        block_data = existing_block;
                    else
                        block_data = new Uint8Array(this.block_size);
                }

                block_data.set(buffer.subarray(bytes_written, bytes_written + chunk_size), block_offset);
                await this._putBlock(tx, inode.id!, block_index, block_data);

                bytes_written += chunk_size;
            }

            const final_offset : int = file_offset + bytes_written;

            if (f_obj.inode_id === inode_id)
                f_obj.offset = final_offset;

            if (final_offset > inode.size)
                inode.size = final_offset;

            this._touch(inode);
            await this._putInode(tx, inode);
            this._notify("write", f_obj.path, inode_id);

            return bytes_written;
        }
        catch
        {
            return -1;
        }
        finally
        {
            release();
        }
    }

    /**
     * Repositions the file offset for the open file descriptor `fd`.
     *
     * Whence values:
     *   - SET: offset from the beginning of the file.
     *   - CURRENT: offset relative to the current position.
     *   - END: offset relative to the end of the file (requires a
     *     database read to obtain the file size).
     *
     * @returns The new offset on success, or -1 if the fd is invalid
     *          or whence is unrecognised.
     */

    async lseek (
        fd     : int,
        offset : int,
        whence : int
    ) : Promise<int>
    {
        try
        {
            if (fd < 0 || fd >= this.max_fd || this.fd_table[fd]!.used === false)
                return -1;

            const f_obj    : FileDescriptor = this.fd_table[fd]!;
            const inode_id : int            = f_obj.inode_id;

            let new_offset : int = 0;

            if (whence === O.SET)
            {
                new_offset = offset;
            }
            else if (whence === O.CURRENT)
            {
                new_offset = f_obj.offset + offset;
            }
            else if (whence === O.END)
            {
                const tx    : IDBTransaction = this.fs_db!.transaction([STORE_INODES], TX_READ_ONLY);
                const inode : INode | null   = await this._getInode(tx, inode_id);

                if (inode === null)
                    return -1;

                new_offset = inode.size + offset;
            }
            else
                return -1;

            if (f_obj.inode_id === inode_id)
                f_obj.offset = new_offset;

            return new_offset;
        }
        catch
        {
            return -1;
        }
    }

    /**
     * Lists the entries in a directory.
     *
     * @returns An array of DirEnt on success, or -1 if the path does
     *          not exist or is not a directory.
     */

    async readdir (
        path : string
    ) : Promise<DirEnt[] | int>
    {
        try
        {
            const tx  : IDBTransaction = this.fs_db!.transaction([STORE_INODES], TX_READ_ONLY);
            const res : PathResolution = await this._resolvePath(tx, path, false);

            if (res.id < 0)
                return -1;

            const inode : INode | null = await this._getInode(tx, res.id);

            if (inode === null || (inode.mode & O.TYPE_MASK) !== O.TYPE_DIR || inode.entries === undefined)
                return -1;

            const names : string[] = Object.keys(inode.entries);
            const out   : DirEnt[] = [];

            for (const name of names)
            {
                const child_id : int = inode.entries[name]!;

                out.push({ id: child_id, name: name });
            }

            return out;
        }
        catch
        {
            return -1;
        }
    }

    /**
     * Renames a file, symlink, or directory from oldpath to newpath.
     *
     * If newpath already exists it is replaced (an existing directory must be
     * empty, and a directory cannot be replaced by a non-directory).
     *
     * @returns 0 on success, or -1 on error.
     */

    async rename (
        oldpath : string,
        newpath : string
    ) : Promise<int>
    {
        try
        {
            const old_norm = this._normalizePath(oldpath);
            const new_norm = this._normalizePath(newpath);

            if (old_norm === null || new_norm === null || old_norm === "/" || new_norm === "/")
                return -1;

            if (old_norm === new_norm)
                return 0;

            if (new_norm.startsWith(old_norm + "/"))
                return -1;

            const tx      : IDBTransaction = this.fs_db!.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
            const old_res : PathResolution = await this._resolvePath(tx, oldpath, false);

            if (old_res.id < 0)
                return -1;

            const old_inode : INode | null = await this._getInode(tx, old_res.id);

            if (old_inode === null)
                return -1;

            const old_is_dir = (old_inode.mode & O.TYPE_MASK) === O.TYPE_DIR;

            const old_parent_res : PathResolution = await this._resolvePath(tx, oldpath, true);
            const new_res        : PathResolution = await this._resolvePath(tx, newpath, true);

            if (old_parent_res.id < 0 || old_parent_res.name === "" ||
                new_res.id < 0        || new_res.name === "")
                return -1;

            const old_parent : INode | null = await this._getInode(tx, old_parent_res.id);

            if (old_parent === null || (old_parent.mode & O.TYPE_MASK) !== O.TYPE_DIR || old_parent.entries === undefined)
                return -1;

            let new_parent : INode | null = old_parent_res.id === new_res.id
                ? old_parent
                : await this._getInode(tx, new_res.id);

            if (new_parent === null || (new_parent.mode & O.TYPE_MASK) !== O.TYPE_DIR || new_parent.entries === undefined)
                return -1;

            const existing_id : int | undefined = new_parent.entries[new_res.name];

            if (existing_id === old_res.id)
                return 0;

            if (existing_id !== undefined)
            {
                const existing_inode : INode | null = await this._getInode(tx, existing_id);

                if (existing_inode === null)
                    return -1;

                const existing_is_dir = (existing_inode.mode & O.TYPE_MASK) === O.TYPE_DIR;

                if (existing_is_dir)
                {
                    if (!old_is_dir || Object.keys(existing_inode.entries ?? {}).length > 0)
                        return -1;
                }
                else if (old_is_dir)
                {
                    return -1;
                }

                this._ensureTimes(existing_inode);
                existing_inode.nlink--;
                this._touch(existing_inode, false);

                if (existing_inode.nlink <= 0)
                {
                    if (!existing_is_dir && (this.open_counts.get(existing_id) ?? 0) > 0)
                    {
                        existing_inode.orphan = true;
                        await this._putInode(tx, existing_inode);
                    }
                    else
                    {
                        await this._deleteInode(tx, existing_id);

                        if (!existing_is_dir)
                            await this._deleteBlocks(tx, existing_id);
                    }
                }
                else
                {
                    await this._putInode(tx, existing_inode);
                }
            }

            delete old_parent.entries[old_parent_res.name];
            new_parent.entries[new_res.name] = old_res.id;

            this._touch(old_parent);
            this._touch(old_inode, false);

            if (new_parent !== old_parent)
                this._touch(new_parent);

            await this._putInode(tx, old_inode);
            await this._putInode(tx, old_parent);

            if (new_parent !== old_parent)
                await this._putInode(tx, new_parent);

            this.dcache.clear();
            this._notify("rename", newpath, old_res.id);
            return 0;
        }
        catch
        {
            return -1;
        }
    }

    /**
     * Closes the IndexedDB connection and releases resources.
     *
     * Call this before deleting the database or when the filesystem is no longer
     * needed. After shutdown() the filesystem must be re-initialized with init()
     * before further operations.
     */

    shutdown () : void
    {
        if (this.fs_db !== null)
        {
            this.fs_db.close();
            this.fs_db = null;
        }
    }

    /**
     * Serializes the entire filesystem into an ArrayBuffer for backup or
     * transfer. The filesystem remains usable during export.
     *
     * @returns An ArrayBuffer containing the serialized filesystem.
     */

    async export () : Promise<ArrayBuffer>
    {
        const tx     : IDBTransaction = this.fs_db!.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_ONLY);
        const is     : IDBObjectStore = tx.objectStore(STORE_INODES);
        const bs     : IDBObjectStore = tx.objectStore(STORE_BLOCKS);
        const inodes : INode[]        = await _idbRequest<INode[]>(is.getAll());
        const blocks : FileBlock[]    = await _idbRequest<FileBlock[]>(bs.getAll());

        let size : uint = TinyFS.HEADER_SIZE;

        for (const inode of inodes)
        {
            size += 54;

            if (inode.entries !== undefined)
            {
                for (const name of Object.keys(inode.entries))
                    size += 2 + this.encoder.encode(name).length + 4;
            }
        }

        for (const block of blocks)
            size += 12 + block.data.length;

        const buf    : ArrayBuffer = new ArrayBuffer(size);
        const view   : DataView    = new DataView(buf);
        let   offset : uint        = 0;

        for (let i = 0; i < 8; i++)
            view.setUint8(offset++, TinyFS.MAGIC[i]!);

        view.setUint32(offset, FORMAT_VERSION, true);
        offset += 4;

        view.setUint32(offset, inodes.length, true);
        offset += 4;

        view.setUint32(offset, blocks.length, true);
        offset += 4;

        for (const inode of inodes)
        {
            view.setInt32(offset, inode.id!, true);
            offset += 4;

            view.setInt32(offset, inode.mode, true);
            offset += 4;

            view.setUint32(offset, inode.nlink, true);
            offset += 4;

            view.setUint32(offset, inode.size, true);
            offset += 4;

            view.setFloat64(offset, inode.atimeMs ?? 0, true);
            offset += 8;

            view.setFloat64(offset, inode.mtimeMs ?? 0, true);
            offset += 8;

            view.setFloat64(offset, inode.ctimeMs ?? 0, true);
            offset += 8;

            view.setUint32(offset, inode.uid ?? DEFAULT_UID, true);
            offset += 4;

            view.setUint32(offset, inode.gid ?? DEFAULT_GID, true);
            offset += 4;

            view.setUint32(offset, inode.version ?? 1, true);
            offset += 4;

            const names = inode.entries !== undefined ? Object.keys(inode.entries) : [];
            view.setUint16(offset, names.length, true);
            offset += 2;

            for (const name of names)
            {
                const bytes : Uint8Array = this.encoder.encode(name);

                view.setUint16(offset, bytes.length, true);
                offset += 2;

                for (let i = 0; i < bytes.length; i++)
                    view.setUint8(offset++, bytes[i]!);

                view.setInt32(offset, inode.entries![name]!, true);
                offset += 4;
            }
        }

        for (const block of blocks)
        {
            view.setInt32(offset, block.inode_id, true);
            offset += 4;

            view.setUint32(offset, block.block_index, true);
            offset += 4;

            view.setUint32(offset, block.data.length, true);
            offset += 4;

            for (let i = 0; i < block.data.length; i++)
                view.setUint8(offset++, block.data[i]!);
        }

        return buf;
    }

    private static migrate (
        data    : { inodes : INode[]; blocks : FileBlock[] },
        fromVer : uint,
        toVer   : uint
    ) : void
    {
        if (fromVer < 2)
        {
            const now = Date.now();

            for (const inode of data.inodes)
            {
                inode.atimeMs = now;
                inode.mtimeMs = now;
                inode.ctimeMs = now;
                inode.uid = DEFAULT_UID;
                inode.gid = DEFAULT_GID;
                inode.version = 1;
            }
        }
    }

    /**
     * Creates a TinyFS filesystem from a previously exported ArrayBuffer.
     * Any existing data in the database is replaced.
     *
     * @returns A new TinyFS instance populated from the serialized data.
     */

    static async import (
        db_name : string,
        data    : ArrayBufferLike,
        opts?   : TinyFSOptions
    ) : Promise<TinyFS>
    {
        const view   : DataView = new DataView(data);
        let   offset : uint     = 0;

        if (data.byteLength < 8)
            throw new Error("Not a TinyFS blob");

        for (let i = 0; i < 8; i++)
        {
            if (new Uint8Array(data, i, 1)[0] !== TinyFS.MAGIC[i])
                throw new Error("Not a TinyFS blob");
        }

        offset += 8;

        if (data.byteLength < TinyFS.HEADER_SIZE)
            throw new Error("Truncated TinyFS blob: expected header");

        const blobVersion : uint = view.getUint32(offset, true);
        offset += 4;

        if (blobVersion > FORMAT_VERSION)
            throw new Error(`Unsupported TinyFS format version: ${blobVersion}`);

        const inode_count : uint = view.getUint32(offset, true);
        offset += 4;

        const block_count : uint = view.getUint32(offset, true);
        offset += 4;

        const inodes : INode[] = [];

        for (let i = 0; i < inode_count; i++)
        {
            if (offset + 18 > data.byteLength)
                throw new Error("Truncated TinyFS blob");

            const id : int = view.getInt32(offset, true);
            offset += 4;

            const mode : int = view.getInt32(offset, true);
            offset += 4;

            const nlink : uint = view.getUint32(offset, true);
            offset += 4;

            const size : uint = view.getUint32(offset, true);
            offset += 4;

            let atimeMs = 0, mtimeMs = 0, ctimeMs = 0;
            let uid : uint = DEFAULT_UID, gid : uint = DEFAULT_GID, version : uint = 1;

            if (blobVersion >= 2)
            {
                if (offset + 36 > data.byteLength)
                    throw new Error("Truncated TinyFS blob");

                atimeMs = view.getFloat64(offset, true);
                offset += 8;

                mtimeMs = view.getFloat64(offset, true);
                offset += 8;

                ctimeMs = view.getFloat64(offset, true);
                offset += 8;

                uid = view.getUint32(offset, true);
                offset += 4;

                gid = view.getUint32(offset, true);
                offset += 4;

                version = view.getUint32(offset, true);
                offset += 4;
            }

            const ecount : uint = view.getUint16(offset, true);
            offset += 2;

            if (ecount > inode_count)
                throw new Error("Malformed TinyFS blob: entry count exceeds inode count");

            let entries : Record<string, int> | undefined;

            if (ecount > 0)
            {
                entries = {};

                for (let j = 0; j < ecount; j++)
                {
                    if (offset + 2 > data.byteLength)
                        throw new Error("Truncated TinyFS blob");

                    const nlen : uint = view.getUint16(offset, true);
                    offset += 2;

                    if (offset + nlen + 4 > data.byteLength)
                        throw new Error("Truncated TinyFS blob");

                    const nbytes : Uint8Array = new Uint8Array(data, offset, nlen);
                    offset += nlen;

                    const name    : string = new TextDecoder().decode(nbytes);
                    const childId : int    = view.getInt32(offset, true);
                    offset += 4;

                    entries[name] = childId;
                }
            }

            inodes.push({ id, mode, nlink, size, entries, atimeMs, mtimeMs, ctimeMs, uid, gid, version });
        }

        const blocks : FileBlock[] = [];

        for (let i = 0; i < block_count; i++)
        {
            if (offset + 12 > data.byteLength)
                throw new Error("Truncated TinyFS blob");

            const inode_id : int  = view.getInt32(offset, true);
            offset += 4;

            const block_index : uint = view.getUint32(offset, true);
            offset += 4;

            const dlen : uint = view.getUint32(offset, true);
            offset += 4;

            if (offset + dlen > data.byteLength)
                throw new Error("Truncated TinyFS blob");

            const data_arr : Uint8Array = new Uint8Array(data, offset, dlen);
            offset += dlen;

            blocks.push({ inode_id, block_index, data: data_arr });
        }

        if (blobVersion < FORMAT_VERSION)
            TinyFS.migrate({ inodes, blocks }, blobVersion, FORMAT_VERSION);

        const fs = new TinyFS(opts);

        await new Promise<void>((resolve, reject) => {
            const req : IDBOpenDBRequest = indexedDB.open(db_name, DB_VERSION);

            req.onupgradeneeded = (e : IDBVersionChangeEvent) : void => {
                const db : IDBDatabase = (e.target as IDBOpenDBRequest).result;

                if (e.oldVersion < 1)
                {
                    db.createObjectStore(STORE_INODES, { keyPath: "id", autoIncrement: true });
                    db.createObjectStore(STORE_BLOCKS, { keyPath: [ "inode_id", "block_index" ] });
                }
            }

            req.onsuccess = (e : Event) : void => {
                fs.fs_db = (e.target as IDBOpenDBRequest).result;

                const tx : IDBTransaction = fs.fs_db.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);

                tx.objectStore(STORE_INODES).clear();
                tx.objectStore(STORE_BLOCKS).clear();

                const is : IDBObjectStore = tx.objectStore(STORE_INODES);
                for (const inode of inodes)
                    is.add(inode);

                const bs : IDBObjectStore = tx.objectStore(STORE_BLOCKS);
                for (const block of blocks)
                    bs.add(block);

                tx.oncomplete = () : void => resolve();
                tx.onerror    = () : void => reject(-1);
            }

            req.onerror   = () : void => reject(-1);
            req.onblocked = () : void => reject(-1);
        });

        return fs;
    }
}

export default TinyFS;
