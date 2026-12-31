var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __hasOwnProp = Object.prototype.hasOwnProperty;
function __accessProp(key) {
  return this[key];
}
var __toCommonJS = (from) => {
  var entry = (__moduleCache ??= new WeakMap).get(from), desc;
  if (entry)
    return entry;
  entry = __defProp({}, "__esModule", { value: true });
  if (from && typeof from === "object" || typeof from === "function") {
    for (var key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(entry, key))
        __defProp(entry, key, {
          get: __accessProp.bind(from, key),
          enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
        });
  }
  __moduleCache.set(from, entry);
  return entry;
};
var __moduleCache;
var __returnValue = (v) => v;
function __exportSetter(name, newValue) {
  this[name] = __returnValue.bind(null, newValue);
}
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true,
      set: __exportSetter.bind(all, name)
    });
};

// src/unkernel.ts
var exports_unkernel = {};
__export(exports_unkernel, {
  ERRNO: () => ERRNO,
  FsError: () => FsError,
  createUnkernelFs: () => createUnkernelFs,
  default: () => unkernel_default
});
module.exports = __toCommonJS(exports_unkernel);
var ERRNO = {
  EPERM: 1,
  ENOENT: 2,
  EIO: 5,
  EBADF: 9,
  EACCES: 13,
  EEXIST: 17,
  ENOTDIR: 20,
  EISDIR: 21,
  EINVAL: 22,
  ENOSPC: 28,
  EROFS: 30,
  ENOTEMPTY: 39,
  ELOOP: 40,
  ETIMEDOUT: 110,
  EOPNOTSUPP: 95
};

class FsError extends Error {
  code;
  errno;
  constructor(code, message) {
    super(message === undefined || message === code ? code : `${code}: ${message}`);
    this.name = "FsError";
    this.code = code;
    this.errno = ERRNO[code] ?? ERRNO.EIO;
  }
}
var DEV = 1;
function checkPath(path) {
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("\x00"))
    throw new FsError("EINVAL", `bad path ${JSON.stringify(path)}`);
  const parts = path.split("/");
  for (const part of parts) {
    if (part === "." || part === "..")
      throw new FsError("EINVAL", `bad path ${JSON.stringify(path)}`);
  }
  if (path.length > 1 && path.endsWith("/"))
    return path.slice(0, -1);
  return path;
}
function typeOfInode(mode) {
  const t = mode & 61440 /* TYPE_MASK */;
  if (t === 16384 /* TYPE_DIR */)
    return "dir";
  if (t === 40960 /* TYPE_LINK */)
    return "symlink";
  return "file";
}
function attrOf(sb, ino) {
  return {
    type: typeOfInode(sb.mode),
    mode: sb.mode & 4095,
    size: sb.size,
    uid: sb.uid ?? 1000,
    gid: sb.gid ?? 1000,
    nlink: sb.nlink,
    atimeMs: sb.atimeMs ?? 0,
    mtimeMs: sb.mtimeMs ?? 0,
    ctimeMs: sb.ctimeMs ?? 0,
    ino,
    dev: DEV,
    version: sb.version ?? 0
  };
}
function createUnkernelFs(tfs) {
  async function statOrThrow(path) {
    const sb = { size: 0, mode: 0, nlink: 0 };
    if (await tfs.lstat(path, sb) !== 0)
      throw new FsError("ENOENT", path);
    return sb;
  }
  async function openFd(path, flags, mode) {
    const fd = await tfs.open(path, flags);
    if (fd < 0) {
      const sb = { size: 0, mode: 0, nlink: 0 };
      if (await tfs.lstat(path, sb) === 0) {
        const type = sb.mode & 61440 /* TYPE_MASK */;
        if (type === 16384 /* TYPE_DIR */)
          throw new FsError("EISDIR", path);
        if (flags & 64 /* CREATE */ && flags & 128 /* EXCLUSIVE */)
          throw new FsError("EEXIST", path);
        throw new FsError("EACCES", path);
      }
      if (flags & 64 /* CREATE */)
        throw new FsError("ENOENT", path);
      throw new FsError("ENOENT", path);
    }
    if (mode !== undefined)
      await tfs.fchmod(fd, mode);
    return fd;
  }
  function makeFile(fd, writable, path) {
    let closed = false;
    const check = (flags = 2 /* READ_WRITE */) => {
      if (closed)
        throw new FsError("EBADF", "file closed");
      if (flags === 0 /* READ */ && (tfs.fd_table[fd].flags & 3 /* ACCESS_MODE */) === 1 /* WRITE */)
        throw new FsError("EBADF", path);
    };
    const file = {
      async read(offset, length) {
        check();
        const buf = new Uint8Array(length);
        let got = 0;
        while (got < length) {
          if (await tfs.lseek(fd, offset + got, 0 /* SET */) < 0)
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
      write: writable ? async (offset, data) => {
        check();
        let written = 0;
        while (written < data.length) {
          if (await tfs.lseek(fd, offset + written, 0 /* SET */) < 0)
            throw new FsError("EIO", path);
          const n = await tfs.write(fd, data.subarray(written), data.length - written);
          if (n <= 0)
            throw new FsError("EIO", path);
          written += n;
        }
        return written;
      } : undefined,
      async getattr() {
        check();
        const sb = { size: 0, mode: 0, nlink: 0 };
        if (await tfs.fstat(fd, sb) !== 0)
          throw new FsError("EBADF", path);
        return attrOf(sb, sb.ino ?? 0);
      },
      async setattr(attr) {
        check();
        if (attr.size !== undefined) {
          if (!writable)
            throw new FsError("EBADF", path);
          if (await tfs.ftruncate(fd, attr.size) !== 0)
            throw new FsError("EIO", path);
        }
        if (attr.mode !== undefined)
          await tfs.fchmod(fd, attr.mode);
        if (attr.atimeMs !== undefined || attr.mtimeMs !== undefined) {
          const sb = { size: 0, mode: 0, nlink: 0 };
          if (await tfs.fstat(fd, sb) !== 0)
            throw new FsError("EBADF", path);
          await tfs.futimes(fd, attr.atimeMs ?? sb.atimeMs ?? 0, attr.mtimeMs ?? sb.mtimeMs ?? 0);
        }
      },
      async fsync() {
        check();
      },
      close() {
        if (closed)
          return;
        closed = true;
        tfs.close(fd);
      }
    };
    return file;
  }
  async function setattrPath(path, attr) {
    const sb = await statOrThrow(path);
    const type = sb.mode & 61440 /* TYPE_MASK */;
    if (type === 40960 /* TYPE_LINK */) {
      if (attr.size !== undefined)
        throw new FsError("EINVAL", path);
      if (attr.atimeMs !== undefined || attr.mtimeMs !== undefined) {
        if (await tfs.utimes(path, attr.atimeMs ?? sb.atimeMs ?? 0, attr.mtimeMs ?? sb.mtimeMs ?? 0) !== 0)
          throw new FsError("EIO", path);
      }
      return;
    }
    if (attr.size !== undefined) {
      const fd = await openFd(path, 1 /* WRITE */);
      try {
        if (await tfs.ftruncate(fd, attr.size) !== 0)
          throw new FsError("EIO", path);
      } finally {
        tfs.close(fd);
      }
    }
    if (attr.mode !== undefined) {
      if (await tfs.chmod(path, attr.mode) !== 0)
        throw new FsError("EIO", path);
    }
    if (attr.atimeMs !== undefined || attr.mtimeMs !== undefined) {
      if (await tfs.utimes(path, attr.atimeMs ?? sb.atimeMs ?? 0, attr.mtimeMs ?? sb.mtimeMs ?? 0) !== 0)
        throw new FsError("EIO", path);
    }
  }
  return {
    async getattr(path) {
      const p = checkPath(path);
      const sb = await statOrThrow(p);
      return attrOf(sb, sb.ino ?? 0);
    },
    async readdir(path) {
      const p = checkPath(path);
      const sb = await statOrThrow(p);
      if ((sb.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */)
        throw new FsError("ENOTDIR", p);
      const entries = await tfs.readdir(p);
      if (!Array.isArray(entries))
        throw new FsError("ENOENT", p);
      const out = [];
      for (const entry of entries) {
        const child_sb = { size: 0, mode: 0, nlink: 0 };
        const child_path = p === "/" ? "/" + entry.name : p + "/" + entry.name;
        if (await tfs.lstat(child_path, child_sb) !== 0)
          continue;
        out.push({
          name: entry.name,
          type: typeOfInode(child_sb.mode),
          ino: child_sb.ino ?? entry.id,
          dev: DEV
        });
      }
      return out;
    },
    async open(path, flags) {
      const p = checkPath(path);
      let oflags = flags.write ? flags.read ? 2 /* READ_WRITE */ : 1 /* WRITE */ : 0 /* READ */;
      if (flags.truncate)
        oflags |= 512 /* TRUNCATE */;
      if (flags.append)
        oflags |= 1024 /* APPEND */;
      const fd = await openFd(p, oflags);
      return makeFile(fd, flags.write, p);
    },
    async create(path, mode, flags) {
      const p = checkPath(path);
      const oflags = 64 /* CREATE */ | 128 /* EXCLUSIVE */ | 2 /* READ_WRITE */ | (flags?.append ? 1024 /* APPEND */ : 0);
      const fd = await openFd(p, oflags, mode);
      return makeFile(fd, true, p);
    },
    async mkdir(path, mode) {
      const p = checkPath(path);
      if (await tfs.mkdir(p) !== 0) {
        const sb = { size: 0, mode: 0, nlink: 0 };
        if (await tfs.lstat(p, sb) === 0)
          throw new FsError("EEXIST", p);
        throw new FsError("ENOENT", p);
      }
      if (await tfs.chmod(p, mode) !== 0)
        throw new FsError("EIO", p);
    },
    async symlink(path, target) {
      const p = checkPath(path);
      if (await tfs.symlink(target, p) !== 0) {
        const sb = { size: 0, mode: 0, nlink: 0 };
        if (await tfs.lstat(p, sb) === 0)
          throw new FsError("EEXIST", p);
        throw new FsError("ENOENT", p);
      }
    },
    async readlink(path) {
      const p = checkPath(path);
      const sb = await statOrThrow(p);
      if ((sb.mode & 61440 /* TYPE_MASK */) !== 40960 /* TYPE_LINK */)
        throw new FsError("EINVAL", p);
      const target = await tfs.readlink(p);
      if (target === null)
        throw new FsError("ENOENT", p);
      return target;
    },
    async remove(path, dir) {
      const p = checkPath(path);
      const sb = await statOrThrow(p);
      if (dir) {
        if ((sb.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */)
          throw new FsError("ENOTDIR", p);
        if (await tfs.rmdir(p) !== 0)
          throw new FsError("ENOTEMPTY", p);
      } else {
        if ((sb.mode & 61440 /* TYPE_MASK */) === 16384 /* TYPE_DIR */)
          throw new FsError("EISDIR", p);
        if (await tfs.unlink(p) !== 0)
          throw new FsError("EIO", p);
      }
    },
    async rename(from, to) {
      const f = checkPath(from);
      const t = checkPath(to);
      await statOrThrow(f);
      if (await tfs.rename(f, t) !== 0)
        throw new FsError("EIO", `${f} -> ${t}`);
    },
    async link(target, path) {
      const t = checkPath(target);
      const p = checkPath(path);
      const sb = await statOrThrow(t);
      if ((sb.mode & 61440 /* TYPE_MASK */) !== 32768 /* TYPE_FILE */)
        throw new FsError("EPERM", t);
      if (await tfs.link(t, p) !== 0) {
        const existing = { size: 0, mode: 0, nlink: 0 };
        if (await tfs.lstat(p, existing) === 0)
          throw new FsError("EEXIST", p);
        throw new FsError("ENOENT", p);
      }
    },
    setattr(path, attr) {
      return setattrPath(checkPath(path), attr);
    },
    statfs() {
      return {
        bsize: tfs.block_size,
        blocks: 0,
        bfree: 0,
        files: 0,
        namelen: 255
      };
    }
  };
}
var unkernel_default = createUnkernelFs;

//# debugId=FF79339C42E708F764756E2164756E21
//# sourceMappingURL=unkernel.cjs.map
