type int = number;
type uint = number;
export interface INode {
    id: int | undefined;
    mode: int;
    nlink: uint;
    size: uint;
    entries: Record<string, int> | undefined;
    atimeMs?: number;
    mtimeMs?: number;
    ctimeMs?: number;
    uid?: uint;
    gid?: uint;
    version?: uint;
    orphan?: boolean;
}
export interface FileBlock {
    inode_id: int;
    block_index: uint;
    data: Uint8Array;
}
export interface FileDescriptor {
    inode_id: int;
    offset: int;
    flags: int;
    used: boolean;
    path?: string;
}
export interface DirEnt {
    id: int;
    name: string;
}
interface FdLockEntry {
    resolve: () => void;
    promise: Promise<void>;
}
export interface StatBuf {
    size: uint;
    mode: int;
    nlink: uint;
    atimeMs?: number;
    mtimeMs?: number;
    ctimeMs?: number;
    uid?: uint;
    gid?: uint;
    ino?: uint;
    version?: uint;
}
export interface TinyFSChange {
    type: string;
    path?: string;
    inode_id?: int;
}
export interface PathResolution {
    id: int;
    name: string;
}
export interface TinyFSOptions {
    block_size?: uint;
    max_fd?: int;
}
export declare enum O {
    READ = 0,
    WRITE = 1,
    READ_WRITE = 2,
    ACCESS_MODE = 3,
    CREATE = 64,
    EXCLUSIVE = 128,
    TRUNCATE = 512,
    APPEND = 1024,
    SET = 0,
    CURRENT = 1,
    END = 2,
    TYPE_MASK = 61440,
    TYPE_DIR = 16384,
    TYPE_FILE = 32768,
    TYPE_LINK = 40960
}
export declare const DEFAULT_UID: uint;
export declare const DEFAULT_GID: uint;
export declare const BLOCK_SIZE: uint;
export declare const MAX_FD: int;
export declare const ROOT_INODE: IDBValidKey;
export declare const DB_VERSION: uint;
export declare const FORMAT_VERSION: uint;
export declare const STORE_INODES: string;
export declare const STORE_BLOCKS: string;
export type INodeID = uint;
export declare class TinyFS {
    static readonly MAGIC: Uint8Array;
    static readonly HEADER_SIZE: uint;
    readonly block_size: uint;
    readonly max_fd: int;
    readonly encoder: TextEncoder;
    readonly decoder: TextDecoder;
    fs_db: IDBDatabase | null;
    dcache: Map<string, int>;
    fd_table: FileDescriptor[];
    fd_mutex: (FdLockEntry[] | undefined)[];
    open_counts: Map<int, uint>;
    listeners: Set<(c: TinyFSChange) => void>;
    private constructor();
    lockFd(fd: int): Promise<() => void>;
    unlockFd(fd: int): void;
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
    static create(db_name: string, opts?: TinyFSOptions): Promise<TinyFS>;
    /**
     * Reads an inode by ID.
     *
     * @returns The inode, or null if it does not exist.
     */
    _getInode(tx: IDBTransaction, id: int): Promise<INode | null>;
    /**
     * Writes an inode to the store. Replaces an existing inode with
     * the same id or creates a new entry.
     *
     * @returns The inode id.
     */
    _putInode(tx: IDBTransaction, inode: INode): Promise<INodeID>;
    /**
     * Deletes an inode by id.
     */
    _deleteInode(tx: IDBTransaction, id: INodeID): Promise<void>;
    /**
     * Creates a new inode in the store.
     *
     * The id is assigned by IndexedDB's autoIncrement generator. Directories
     * receive an empty entries map; regular files get entries set to undefined.
     *
     * @returns The newly created inode with its assigned id populated.
     */
    _createInode(tx: IDBTransaction, mode: int): Promise<INode>;
    _ensureTimes(inode: INode): void;
    _touch(inode: INode, data?: boolean): void;
    onChange(listener: (c: TinyFSChange) => void): () => void;
    _notify(type: string, path?: string, inode_id?: int): void;
    _writeInodeData(tx: IDBTransaction, inode: INode, data: Uint8Array): Promise<void>;
    _readInodeData(tx: IDBTransaction, inode: INode): Promise<Uint8Array>;
    /**
     * Reads a data block for a file.
     *
     * @returns The block data, or null if no block exists at that index.
     */
    _getBlock(tx: IDBTransaction, inode_id: int, block_index: uint): Promise<Uint8Array | null>;
    /**
     * Writes a data block to the store. Replaces an existing block at the same
     * (inode_id, block_index) or creates a new entry.
     */
    _putBlock(tx: IDBTransaction, inode_id: int, block_index: uint, data: Uint8Array): Promise<IDBValidKey>;
    /**
     * Deletes all data blocks belonging to an inode.
     */
    _deleteBlocks(tx: IDBTransaction, inode_id: int): Promise<void>;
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
    _normalizePath(path: string): string | null;
    _resolvePath(tx: IDBTransaction, path: string, parent_only: boolean): Promise<PathResolution>;
    /**
     * Returns metadata for the file or directory at `path`.
     *
     * On success fills `stat_buf` with the inode's size, mode, and link count,
     *
     * @returns 0 on success; -1 if the path does not exist or if an ancestor
     * is not a directory.
     */
    stat(path: string, stat_buf: StatBuf): Promise<int>;
    lstat(path: string, stat_buf: StatBuf): Promise<int>;
    chmod(path: string, mode: int): Promise<int>;
    fchmod(fd: int, mode: int): Promise<int>;
    fstat(fd: int, stat_buf: StatBuf): Promise<int>;
    ftruncate(fd: int, size: uint): Promise<int>;
    futimes(fd: int, atimeMs: number, mtimeMs: number): Promise<int>;
    utimes(path: string, atimeMs: number, mtimeMs: number): Promise<int>;
    symlink(target: string, path: string): Promise<int>;
    readlink(path: string): Promise<string | null>;
    readFile(path: string): Promise<Uint8Array | null>;
    writeFile(path: string, data: Uint8Array): Promise<int>;
    /**
     * Creates a hard link `newpath` pointing to the same inode as `oldpath`.
     *
     * The old path must be a regular file. The new path must not already exist.
     *
     * @returns 0 on success, -1 on failure.
     */
    link(oldpath: string, newpath: string): Promise<int>;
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
    unlink(path: string): Promise<int>;
    /**
     * Conditional unlink used by sync: removes the file only if the inode id
     * and version still match. Returns 0 on success, -1 on an ordinary error
     * (missing, directory), or -2 if the target changed concurrently.
     */
    unlinkChecked(path: string, expected_ino: int, expected_version: uint): Promise<int>;
    rmdirChecked(path: string, expected_ino: int, expected_version: uint): Promise<int>;
    /**
     * Conditional rename used by sync commits: move oldpath to newpath only if
     * the source inode and the destination state still match. expected_new_ino
     * of 0 means "destination must be absent"; otherwise the destination must
     * exist with that inode and expected_new_version.
     *
     * Returns 0 on success, -1 on ordinary failure, -2 on concurrent change.
     */
    renameChecked(oldpath: string, newpath: string, expected_old_ino: int, expected_old_version: uint, expected_new_ino: int, expected_new_version: uint): Promise<int>;
    /**
     * Removes an empty directory.
     *
     * @returns 0 on success, -1 if the path is not a directory, is not empty,
     * or does not exist.
     */
    rmdir(path: string): Promise<int>;
    /**
     * Creates a directory at `path`.
     *
     * The parent directory must exist.
     *
     * @returns 0 on success, -1 if the path already exists or the parent
     * cannot be resolved.
     */
    mkdir(path: string): Promise<int>;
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
    open(path: string, flags: int): Promise<int>;
    /**
     * Closes a file descriptor.
     *
     * @returns 0 on success, -1 if the fd is out of range or not in use.
     */
    close(fd: int): int;
    _reapOrphan(inode_id: int): Promise<void>;
    /**
     * Reads up to `length` bytes from the open file descriptor `fd` into
     * `buffer`.
     *
     * The read starts at the current file offset, which is advanced by the
     * number of bytes read.
     *
     * @returns The number of bytes read, 0 at EOF, or -1 on error.
     */
    read(fd: int, buffer: Uint8Array, length: uint): Promise<int>;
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
    write(fd: int, buffer: Uint8Array, length: uint): Promise<int>;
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
    lseek(fd: int, offset: int, whence: int): Promise<int>;
    /**
     * Lists the entries in a directory.
     *
     * @returns An array of DirEnt on success, or -1 if the path does
     *          not exist or is not a directory.
     */
    readdir(path: string): Promise<DirEnt[] | int>;
    /**
     * Renames a file, symlink, or directory from oldpath to newpath.
     *
     * If newpath already exists it is replaced (an existing directory must be
     * empty, and a directory cannot be replaced by a non-directory).
     *
     * @returns 0 on success, or -1 on error.
     */
    rename(oldpath: string, newpath: string): Promise<int>;
    /**
     * Closes the IndexedDB connection and releases resources.
     *
     * Call this before deleting the database or when the filesystem is no longer
     * needed. After shutdown() the filesystem must be re-initialized with init()
     * before further operations.
     */
    shutdown(): void;
    /**
     * Serializes the entire filesystem into an ArrayBuffer for backup or
     * transfer. The filesystem remains usable during export.
     *
     * @returns An ArrayBuffer containing the serialized filesystem.
     */
    export(): Promise<ArrayBuffer>;
    private static migrate;
    /**
     * Creates a TinyFS filesystem from a previously exported ArrayBuffer.
     * Any existing data in the database is replaced.
     *
     * @returns A new TinyFS instance populated from the serialized data.
     */
    static import(db_name: string, data: ArrayBufferLike, opts?: TinyFSOptions): Promise<TinyFS>;
}
export default TinyFS;
