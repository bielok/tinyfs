// unkernel host filesystem adapter.
//
// unkernel mounts a host `Fs` into the guest over 9p (vm.mount('/work', fs)).
// The interface below mirrors unkernel's js/core/fs.ts structurally so this
// module has no dependency on unkernel itself.

import { TinyFS, O } from "./tinyfs.ts";
import type { StatBuf } from "./tinyfs.ts";

type MaybePromise<T> = T | Promise<T>;

export const ERRNO : Readonly<Record<string, number>> = {
    EPERM: 1, ENOENT: 2, EIO: 5, EBADF: 9, EACCES: 13, EEXIST: 17,
    ENOTDIR: 20, EISDIR: 21, EINVAL: 22, ENOSPC: 28, EROFS: 30,
    ENOTEMPTY: 39, ELOOP: 40, ETIMEDOUT: 110, EOPNOTSUPP: 95,
};

export class FsError extends Error
{
    readonly code  : string;
    readonly errno : number;

    constructor (code : string, message? : string)
    {
        super(message === undefined || message === code ? code : `${code}: ${message}`);
        this.name  = "FsError";
        this.code  = code;
        this.errno = ERRNO[code] ?? ERRNO.EIO!;
    }
}

export type FsFileType = "file" | "dir" | "symlink";

export interface FsAttr
{
    type      : FsFileType;
    mode?     : number;
    size?     : number;
    uid?      : number;
    gid?      : number;
    nlink?    : number;
    atimeMs?  : number;
    mtimeMs?  : number;
    ctimeMs?  : number;
    ino?      : number;
    dev?      : number;
    version?  : number;
}

export interface FsDirEntry
{
    name  : string;
    type  : FsFileType;
    ino?  : number;
    dev?  : number;
}

export interface FsSetAttr
{
    mode?    : number;
    uid?     : number;
    gid?     : number;
    size?    : number;
    atimeMs? : number;
    mtimeMs? : number;
}

export interface FsStatFs
{
    bsize?   : number;
    blocks?  : number;
    bfree?   : number;
    bavail?  : number;
    files?   : number;
    ffree?   : number;
    namelen? : number;
}

export interface FsOpenFlags
{
    read     : boolean;
    write    : boolean;
    truncate : boolean;
    append   : boolean;
}

export interface FsFile
{
    read(offset : number, length : number) : MaybePromise<Uint8Array>;
    write?(offset : number, data : Uint8Array) : MaybePromise<number>;
    getattr?() : MaybePromise<FsAttr>;
    setattr?(attr : FsSetAttr) : MaybePromise<void>;
    fsync?() : MaybePromise<void>;
    close?() : MaybePromise<void>;
}

export interface Fs
{
    getattr(path : string) : MaybePromise<FsAttr>;
    readdir(path : string) : MaybePromise<FsDirEntry[]>;
    open(path : string, flags : FsOpenFlags) : MaybePromise<FsFile>;
    create?(path : string, mode : number, flags? : Pick<FsOpenFlags, "append">) : MaybePromise<FsFile>;
    mkdir?(path : string, mode : number) : MaybePromise<void>;
    symlink?(path : string, target : string) : MaybePromise<void>;
    readlink?(path : string) : MaybePromise<string>;
    remove?(path : string, dir : boolean) : MaybePromise<void>;
    rename?(from : string, to : string) : MaybePromise<void>;
    link?(target : string, path : string) : MaybePromise<void>;
    setattr?(path : string, attr : FsSetAttr) : MaybePromise<void>;
    statfs?() : MaybePromise<FsStatFs>;
}

const DEV = 1;

function checkPath (path : string) : string
{
    if (typeof path !== "string" || !path.startsWith("/") || path.includes("\0"))
        throw new FsError("EINVAL", `bad path ${JSON.stringify(path)}`);

    const parts = path.split("/");

    for (const part of parts)
    {
        if (part === "." || part === "..")
            throw new FsError("EINVAL", `bad path ${JSON.stringify(path)}`);
    }

    if (path.length > 1 && path.endsWith("/"))
        return path.slice(0, -1);

    return path;
}

function typeOfInode (mode : number) : FsFileType
{
    const t = mode & O.TYPE_MASK;

    if (t === O.TYPE_DIR)  return "dir";
    if (t === O.TYPE_LINK) return "symlink";
    return "file";
}

function attrOf (sb : StatBuf, ino : number) : FsAttr
{
    return {
        type:     typeOfInode(sb.mode),
        mode:     sb.mode & 0o7777,
        size:     sb.size,
        uid:      sb.uid ?? 1000,
        gid:      sb.gid ?? 1000,
        nlink:    sb.nlink,
        atimeMs:  sb.atimeMs ?? 0,
        mtimeMs:  sb.mtimeMs ?? 0,
        ctimeMs:  sb.ctimeMs ?? 0,
        ino,
        dev:      DEV,
        version:  sb.version ?? 0,
    };
}

export function createUnkernelFs (tfs : TinyFS) : Fs
{
    async function statOrThrow (path : string) : Promise<StatBuf>
    {
        const sb : StatBuf = { size: 0, mode: 0, nlink: 0 };

        if (await tfs.lstat(path, sb) !== 0)
            throw new FsError("ENOENT", path);

        return sb;
    }

    async function openFd (path : string, flags : number, mode? : number) : Promise<number>
    {
        const fd = await tfs.open(path, flags);

        if (fd < 0)
        {
            const sb : StatBuf = { size: 0, mode: 0, nlink: 0 };

            if (await tfs.lstat(path, sb) === 0)
            {
                const type = sb.mode & O.TYPE_MASK;

                if (type === O.TYPE_DIR)
                    throw new FsError("EISDIR", path);

                if ((flags & O.CREATE) && (flags & O.EXCLUSIVE))
                    throw new FsError("EEXIST", path);

                throw new FsError("EACCES", path);
            }

            if (flags & O.CREATE)
                throw new FsError("ENOENT", path);

            throw new FsError("ENOENT", path);
        }

        if (mode !== undefined)
            await tfs.fchmod(fd, mode);

        return fd;
    }

    function makeFile (fd : number, writable : boolean, path : string) : FsFile
    {
        let closed = false;

        const check = (flags : number = O.READ_WRITE) =>
        {
            if (closed)
                throw new FsError("EBADF", "file closed");

            if (flags === O.READ && (tfs.fd_table[fd]!.flags & O.ACCESS_MODE) === O.WRITE)
                throw new FsError("EBADF", path);
        };

        const file : FsFile = {
            async read (offset : number, length : number) : Promise<Uint8Array>
            {
                check();
                const buf = new Uint8Array(length);
                let got = 0;

                while (got < length)
                {
                    if (await tfs.lseek(fd, offset + got, O.SET) < 0)
                        throw new FsError("EIO", path);

                    const n = await tfs.read(fd, buf.subarray(got), length - got);

                    if (n < 0)
                        throw new FsError("EIO", path);

                    if (n === 0)
                        break;

                    got += n;
                }

                return got === length ? buf : buf.subarray(0, got);
            },

            write: writable ? async (offset : number, data : Uint8Array) : Promise<number> =>
            {
                check();
                let written = 0;

                while (written < data.length)
                {
                    if (await tfs.lseek(fd, offset + written, O.SET) < 0)
                        throw new FsError("EIO", path);

                    const n = await tfs.write(fd, data.subarray(written), data.length - written);

                    if (n <= 0)
                        throw new FsError("EIO", path);

                    written += n;
                }

                return written;
            } : undefined,

            async getattr () : Promise<FsAttr>
            {
                check();
                const sb : StatBuf = { size: 0, mode: 0, nlink: 0 };

                if (await tfs.fstat(fd, sb) !== 0)
                    throw new FsError("EBADF", path);

                return attrOf(sb, sb.ino ?? 0);
            },

            async setattr (attr : FsSetAttr) : Promise<void>
            {
                check();

                if (attr.size !== undefined)
                {
                    if (!writable)
                        throw new FsError("EBADF", path);

                    if (await tfs.ftruncate(fd, attr.size) !== 0)
                        throw new FsError("EIO", path);
                }

                if (attr.mode !== undefined)
                    await tfs.fchmod(fd, attr.mode);

                if (attr.atimeMs !== undefined || attr.mtimeMs !== undefined)
                {
                    const sb : StatBuf = { size: 0, mode: 0, nlink: 0 };

                    if (await tfs.fstat(fd, sb) !== 0)
                        throw new FsError("EBADF", path);

                    await tfs.futimes(fd, attr.atimeMs ?? sb.atimeMs ?? 0, attr.mtimeMs ?? sb.mtimeMs ?? 0);
                }
            },

            async fsync () : Promise<void>
            {
                check();
                // IndexedDB transactions are committed before the awaited
                // operation resolves, so there is nothing left to flush.
            },

            close () : void
            {
                if (closed)
                    return;
                closed = true;
                tfs.close(fd);
            },
        };

        return file;
    }

    async function setattrPath (path : string, attr : FsSetAttr) : Promise<void>
    {
        const sb = await statOrThrow(path);
        const type = sb.mode & O.TYPE_MASK;

        if (type === O.TYPE_LINK)
        {
            if (attr.size !== undefined)
                throw new FsError("EINVAL", path);

            if (attr.atimeMs !== undefined || attr.mtimeMs !== undefined)
            {
                if (await tfs.utimes(path, attr.atimeMs ?? sb.atimeMs ?? 0, attr.mtimeMs ?? sb.mtimeMs ?? 0) !== 0)
                    throw new FsError("EIO", path);
            }

            return;
        }

        if (attr.size !== undefined)
        {
            const fd = await openFd(path, O.WRITE);

            try
            {
                if (await tfs.ftruncate(fd, attr.size) !== 0)
                    throw new FsError("EIO", path);
            }
            finally
            {
                tfs.close(fd);
            }
        }

        if (attr.mode !== undefined)
        {
            if (await tfs.chmod(path, attr.mode) !== 0)
                throw new FsError("EIO", path);
        }

        if (attr.atimeMs !== undefined || attr.mtimeMs !== undefined)
        {
            if (await tfs.utimes(path, attr.atimeMs ?? sb.atimeMs ?? 0, attr.mtimeMs ?? sb.mtimeMs ?? 0) !== 0)
                throw new FsError("EIO", path);
        }
    }

    return {
        async getattr (path : string) : Promise<FsAttr>
        {
            const p = checkPath(path);
            const sb = await statOrThrow(p);
            return attrOf(sb, sb.ino ?? 0);
        },

        async readdir (path : string) : Promise<FsDirEntry[]>
        {
            const p = checkPath(path);
            const sb = await statOrThrow(p);

            if ((sb.mode & O.TYPE_MASK) !== O.TYPE_DIR)
                throw new FsError("ENOTDIR", p);

            const entries = await tfs.readdir(p);

            if (!Array.isArray(entries))
                throw new FsError("ENOENT", p);

            const out : FsDirEntry[] = [];

            for (const entry of entries)
            {
                const child_sb : StatBuf = { size: 0, mode: 0, nlink: 0 };
                const child_path = p === "/" ? "/" + entry.name : p + "/" + entry.name;

                if (await tfs.lstat(child_path, child_sb) !== 0)
                    continue;

                out.push({
                    name: entry.name,
                    type: typeOfInode(child_sb.mode),
                    ino:  child_sb.ino ?? entry.id,
                    dev:  DEV,
                });
            }

            return out;
        },

        async open (path : string, flags : FsOpenFlags) : Promise<FsFile>
        {
            const p = checkPath(path);
            let oflags = flags.write ? (flags.read ? O.READ_WRITE : O.WRITE) : O.READ;

            if (flags.truncate) oflags |= O.TRUNCATE;
            if (flags.append)   oflags |= O.APPEND;

            const fd = await openFd(p, oflags);
            return makeFile(fd, flags.write, p);
        },

        async create (path : string, mode : number, flags? : Pick<FsOpenFlags, "append">) : Promise<FsFile>
        {
            const p = checkPath(path);
            const oflags = O.CREATE | O.EXCLUSIVE | O.READ_WRITE | (flags?.append ? O.APPEND : 0);
            const fd = await openFd(p, oflags, mode);
            return makeFile(fd, true, p);
        },

        async mkdir (path : string, mode : number) : Promise<void>
        {
            const p = checkPath(path);

            if (await tfs.mkdir(p) !== 0)
            {
                const sb : StatBuf = { size: 0, mode: 0, nlink: 0 };

                if (await tfs.lstat(p, sb) === 0)
                    throw new FsError("EEXIST", p);

                throw new FsError("ENOENT", p);
            }

            if (await tfs.chmod(p, mode) !== 0)
                throw new FsError("EIO", p);
        },

        async symlink (path : string, target : string) : Promise<void>
        {
            const p = checkPath(path);

            if (await tfs.symlink(target, p) !== 0)
            {
                const sb : StatBuf = { size: 0, mode: 0, nlink: 0 };

                if (await tfs.lstat(p, sb) === 0)
                    throw new FsError("EEXIST", p);

                throw new FsError("ENOENT", p);
            }
        },

        async readlink (path : string) : Promise<string>
        {
            const p = checkPath(path);
            const sb = await statOrThrow(p);

            if ((sb.mode & O.TYPE_MASK) !== O.TYPE_LINK)
                throw new FsError("EINVAL", p);

            const target = await tfs.readlink(p);

            if (target === null)
                throw new FsError("ENOENT", p);

            return target;
        },

        async remove (path : string, dir : boolean) : Promise<void>
        {
            const p = checkPath(path);
            const sb = await statOrThrow(p);

            if (dir)
            {
                if ((sb.mode & O.TYPE_MASK) !== O.TYPE_DIR)
                    throw new FsError("ENOTDIR", p);

                if (await tfs.rmdir(p) !== 0)
                    throw new FsError("ENOTEMPTY", p);
            }
            else
            {
                if ((sb.mode & O.TYPE_MASK) === O.TYPE_DIR)
                    throw new FsError("EISDIR", p);

                if (await tfs.unlink(p) !== 0)
                    throw new FsError("EIO", p);
            }
        },

        async rename (from : string, to : string) : Promise<void>
        {
            const f = checkPath(from);
            const t = checkPath(to);

            await statOrThrow(f);

            if (await tfs.rename(f, t) !== 0)
                throw new FsError("EIO", `${f} -> ${t}`);
        },

        async link (target : string, path : string) : Promise<void>
        {
            const t = checkPath(target);
            const p = checkPath(path);
            const sb = await statOrThrow(t);

            if ((sb.mode & O.TYPE_MASK) !== O.TYPE_FILE)
                throw new FsError("EPERM", t);

            if (await tfs.link(t, p) !== 0)
            {
                const existing : StatBuf = { size: 0, mode: 0, nlink: 0 };

                if (await tfs.lstat(p, existing) === 0)
                    throw new FsError("EEXIST", p);

                throw new FsError("ENOENT", p);
            }
        },

        setattr (path : string, attr : FsSetAttr) : Promise<void>
        {
            return setattrPath(checkPath(path), attr);
        },

        statfs () : FsStatFs
        {
            return {
                bsize:   tfs.block_size,
                blocks:  0,
                bfree:   0,
                files:   0,
                namelen: 255,
            };
        },
    };
}

export default createUnkernelFs;
