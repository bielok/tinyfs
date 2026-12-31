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

// src/tinyfs.ts
var exports_tinyfs = {};
__export(exports_tinyfs, {
  BLOCK_SIZE: () => BLOCK_SIZE,
  DB_VERSION: () => DB_VERSION,
  DEFAULT_GID: () => DEFAULT_GID,
  DEFAULT_UID: () => DEFAULT_UID,
  FORMAT_VERSION: () => FORMAT_VERSION,
  MAX_FD: () => MAX_FD,
  O: () => O,
  ROOT_INODE: () => ROOT_INODE,
  STORE_BLOCKS: () => STORE_BLOCKS,
  STORE_INODES: () => STORE_INODES,
  TinyFS: () => TinyFS,
  default: () => tinyfs_default
});
module.exports = __toCommonJS(exports_tinyfs);
var O;
((O2) => {
  O2[O2["READ"] = 0] = "READ";
  O2[O2["WRITE"] = 1] = "WRITE";
  O2[O2["READ_WRITE"] = 2] = "READ_WRITE";
  O2[O2["ACCESS_MODE"] = 3] = "ACCESS_MODE";
  O2[O2["CREATE"] = 64] = "CREATE";
  O2[O2["EXCLUSIVE"] = 128] = "EXCLUSIVE";
  O2[O2["TRUNCATE"] = 512] = "TRUNCATE";
  O2[O2["APPEND"] = 1024] = "APPEND";
  O2[O2["SET"] = 0] = "SET";
  O2[O2["CURRENT"] = 1] = "CURRENT";
  O2[O2["END"] = 2] = "END";
  O2[O2["TYPE_MASK"] = 61440] = "TYPE_MASK";
  O2[O2["TYPE_DIR"] = 16384] = "TYPE_DIR";
  O2[O2["TYPE_FILE"] = 32768] = "TYPE_FILE";
  O2[O2["TYPE_LINK"] = 40960] = "TYPE_LINK";
})(O ||= {});
var DEFAULT_UID = 1000;
var DEFAULT_GID = 1000;
var BLOCK_SIZE = 4096;
var MAX_FD = 256;
var ROOT_INODE = 1;
var DB_VERSION = 1;
var FORMAT_VERSION = 2;
var STORE_INODES = "inodes";
var STORE_BLOCKS = "blocks";
var TX_READ_WRITE = "readwrite";
var TX_READ_ONLY = "readonly";
function _idbRequest(req) {
  function handler(resolve, reject) {
    req.onsuccess = function() {
      resolve(req.result);
    };
    req.onerror = function() {
      reject(req.error);
    };
  }
  return new Promise(handler);
}

class TinyFS {
  static MAGIC = new TextEncoder().encode("_TINYFS_");
  static HEADER_SIZE = 8 + 4 + 4 + 4;
  block_size = BLOCK_SIZE;
  max_fd = MAX_FD;
  encoder = new TextEncoder;
  decoder = new TextDecoder;
  fs_db = null;
  dcache = new Map;
  fd_table = [];
  fd_mutex = [];
  open_counts = new Map;
  listeners = new Set;
  constructor(opts) {
    this.block_size = opts?.block_size ?? BLOCK_SIZE;
    this.max_fd = opts?.max_fd ?? MAX_FD;
    this.fd_table = new Array(this.max_fd);
    for (let i = 0;i < this.max_fd; i++)
      this.fd_table[i] = { inode_id: 0, offset: -1, flags: 0, used: false };
  }
  async lockFd(fd) {
    const queue = this.fd_mutex[fd] || (this.fd_mutex[fd] = []);
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    if (queue.length === 0) {
      queue.push({ resolve: () => {}, promise: new Promise(() => {}) });
      queue.push({ resolve, promise });
      return () => this.unlockFd(fd);
    }
    queue.push({ resolve, promise });
    await queue[queue.length - 2].promise;
    return () => this.unlockFd(fd);
  }
  unlockFd(fd) {
    const queue = this.fd_mutex[fd];
    if (queue === undefined || queue.length === 0)
      return;
    queue.shift();
    if (queue.length > 0)
      queue[0].resolve();
    else
      this.fd_mutex[fd] = undefined;
  }
  static async create(db_name, opts) {
    const fs = new TinyFS(opts);
    await new Promise((resolve, reject) => {
      function handleUpgrade(e) {
        const db = e.target.result;
        if (e.oldVersion < 1) {
          db.createObjectStore(STORE_INODES, { keyPath: "id", autoIncrement: true });
          db.createObjectStore(STORE_BLOCKS, { keyPath: ["inode_id", "block_index"] });
        }
      }
      function handleSuccess(e) {
        fs.fs_db = e.target.result;
        const tx = fs.fs_db.transaction([STORE_INODES], TX_READ_WRITE);
        const store = tx.objectStore(STORE_INODES);
        const root_req = store.get(ROOT_INODE);
        root_req.onsuccess = handleRootSuccess;
        root_req.onerror = handleError;
        function handleRootSuccess() {
          if (root_req.result === undefined) {
            const now = Date.now();
            const root_inode = {
              mode: 16384 /* TYPE_DIR */ | 493,
              nlink: 1,
              size: 0,
              entries: {},
              atimeMs: now,
              mtimeMs: now,
              ctimeMs: now,
              uid: DEFAULT_UID,
              gid: DEFAULT_GID,
              version: 1
            };
            const add_req = store.add(root_inode);
            add_req.onsuccess = () => resolve(0);
            add_req.onerror = handleError;
          } else {
            resolve(0);
          }
        }
      }
      function handleError() {
        reject(-1);
      }
      const req = indexedDB.open(db_name, DB_VERSION);
      req.onupgradeneeded = handleUpgrade;
      req.onsuccess = handleSuccess;
      req.onerror = handleError;
      req.onblocked = handleError;
    });
    return fs;
  }
  async _getInode(tx, id) {
    const store = tx.objectStore(STORE_INODES);
    const inode = await _idbRequest(store.get(id));
    return inode === undefined ? null : inode;
  }
  _putInode(tx, inode) {
    const store = tx.objectStore(STORE_INODES);
    return _idbRequest(store.put(inode));
  }
  _deleteInode(tx, id) {
    const store = tx.objectStore(STORE_INODES);
    return _idbRequest(store.delete(id));
  }
  async _createInode(tx, mode) {
    const now = Date.now();
    const inode = {
      mode,
      nlink: 1,
      size: 0,
      atimeMs: now,
      mtimeMs: now,
      ctimeMs: now,
      uid: DEFAULT_UID,
      gid: DEFAULT_GID,
      version: 1
    };
    if ((mode & 61440 /* TYPE_MASK */) === 16384 /* TYPE_DIR */)
      inode.entries = {};
    const store = tx.objectStore(STORE_INODES);
    inode.id = await _idbRequest(store.add(inode));
    return inode;
  }
  _ensureTimes(inode) {
    if (inode.atimeMs === undefined)
      inode.atimeMs = 0;
    if (inode.mtimeMs === undefined)
      inode.mtimeMs = 0;
    if (inode.ctimeMs === undefined)
      inode.ctimeMs = 0;
    if (inode.uid === undefined)
      inode.uid = DEFAULT_UID;
    if (inode.gid === undefined)
      inode.gid = DEFAULT_GID;
    if (inode.version === undefined)
      inode.version = 1;
  }
  _touch(inode, data = true) {
    this._ensureTimes(inode);
    const now = Math.max(Date.now(), inode.ctimeMs + 1);
    if (data) {
      inode.mtimeMs = now;
      inode.atimeMs = now;
    }
    inode.ctimeMs = now;
    inode.version = (inode.version ?? 0) + 1;
  }
  onChange(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  _notify(type, path, inode_id) {
    const change = { type, path, inode_id };
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch {}
    }
  }
  async _writeInodeData(tx, inode, data) {
    const id = inode.id;
    await this._deleteBlocks(tx, id);
    let offset = 0;
    let block_index = 0;
    while (offset < data.length) {
      const chunk = data.subarray(offset, offset + this.block_size);
      const block = new Uint8Array(this.block_size);
      block.set(chunk);
      await this._putBlock(tx, id, block_index, block);
      offset += chunk.length;
      block_index++;
    }
    inode.size = data.length;
  }
  async _readInodeData(tx, inode) {
    const out = new Uint8Array(inode.size);
    let offset = 0;
    let block_index = 0;
    while (offset < inode.size) {
      const block = await this._getBlock(tx, inode.id, block_index);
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
  async _getBlock(tx, inode_id, block_index) {
    const store = tx.objectStore(STORE_BLOCKS);
    const d = await _idbRequest(store.get([inode_id, block_index]));
    return d ? d.data : null;
  }
  _putBlock(tx, inode_id, block_index, data) {
    const store = tx.objectStore(STORE_BLOCKS);
    const block = {
      inode_id,
      block_index,
      data
    };
    return _idbRequest(store.put(block));
  }
  _deleteBlocks(tx, inode_id) {
    const store = tx.objectStore(STORE_BLOCKS);
    const range = IDBKeyRange.bound([inode_id, 0], [inode_id, Number.MAX_SAFE_INTEGER]);
    return _idbRequest(store.delete(range));
  }
  _normalizePath(path) {
    try {
      const url = new URL(path, "file:///");
      const p = url.href.slice(7);
      return p.startsWith("/") ? p : null;
    } catch {
      return null;
    }
  }
  _resolvePath(tx, path, parent_only) {
    const result = { id: 0, name: "" };
    let normalized_path = "";
    try {
      const url = new URL(path, "file:///");
      normalized_path = url.href.slice(7);
    } catch {
      return Promise.resolve(result);
    }
    if (normalized_path === "/") {
      result.id = 1;
      result.name = "";
      return Promise.resolve(result);
    }
    const parts = normalized_path.split("/").slice(1);
    let target_parts = [];
    if (parent_only === true)
      target_parts = parts.slice(0, -1);
    else
      target_parts = parts;
    const last_name = parts[parts.length - 1];
    let current_id = 1;
    let current_path = "";
    let match_idx = -1;
    for (let i = target_parts.length - 1;i >= 0; i--) {
      const test_path = "/" + target_parts.slice(0, i + 1).join("/");
      if (this.dcache.has(test_path)) {
        current_id = this.dcache.get(test_path);
        current_path = test_path;
        match_idx = i;
        break;
      }
    }
    const walker = async () => {
      for (let i = match_idx + 1;i < target_parts.length; i++) {
        const comp = target_parts[i];
        const inode = await this._getInode(tx, current_id);
        if (inode === null || (inode.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */ || !inode.entries) {
          result.id = -1;
          return result;
        }
        const next_id = inode.entries[comp];
        if (next_id === undefined) {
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
      if (!parent_only && match_idx === target_parts.length - 1 && current_id > 0) {
        const verify = await this._getInode(tx, current_id);
        if (verify === null) {
          this.dcache.delete(current_path);
          return this._resolvePath(tx, path, parent_only);
        }
      }
      return result;
    };
    return walker();
  }
  async stat(path, stat_buf) {
    try {
      const tx = this.fs_db.transaction([STORE_INODES], TX_READ_ONLY);
      const res = await this._resolvePath(tx, path, false);
      if (res.id < 0)
        return -1;
      const inode = await this._getInode(tx, res.id);
      if (inode === null)
        return -1;
      this._ensureTimes(inode);
      stat_buf.size = inode.size;
      stat_buf.mode = inode.mode;
      stat_buf.nlink = inode.nlink;
      stat_buf.atimeMs = inode.atimeMs;
      stat_buf.mtimeMs = inode.mtimeMs;
      stat_buf.ctimeMs = inode.ctimeMs;
      stat_buf.uid = inode.uid;
      stat_buf.gid = inode.gid;
      stat_buf.ino = res.id;
      stat_buf.version = inode.version;
      return 0;
    } catch {
      return -1;
    }
  }
  async lstat(path, stat_buf) {
    return this.stat(path, stat_buf);
  }
  async chmod(path, mode) {
    try {
      const tx = this.fs_db.transaction([STORE_INODES], TX_READ_WRITE);
      const res = await this._resolvePath(tx, path, false);
      if (res.id < 0)
        return -1;
      const inode = await this._getInode(tx, res.id);
      if (inode === null)
        return -1;
      inode.mode = inode.mode & 61440 /* TYPE_MASK */ | mode & 4095;
      this._touch(inode, false);
      await this._putInode(tx, inode);
      this._notify("chmod", path, res.id);
      return 0;
    } catch {
      return -1;
    }
  }
  async fchmod(fd, mode) {
    if (fd < 0 || fd >= this.max_fd || !this.fd_table[fd].used)
      return -1;
    try {
      const inode_id = this.fd_table[fd].inode_id;
      const tx = this.fs_db.transaction([STORE_INODES], TX_READ_WRITE);
      const inode = await this._getInode(tx, inode_id);
      if (inode === null)
        return -1;
      inode.mode = inode.mode & 61440 /* TYPE_MASK */ | mode & 4095;
      this._touch(inode, false);
      await this._putInode(tx, inode);
      return 0;
    } catch {
      return -1;
    }
  }
  async fstat(fd, stat_buf) {
    if (fd < 0 || fd >= this.max_fd || !this.fd_table[fd].used)
      return -1;
    try {
      const inode_id = this.fd_table[fd].inode_id;
      const tx = this.fs_db.transaction([STORE_INODES], TX_READ_ONLY);
      const inode = await this._getInode(tx, inode_id);
      if (inode === null)
        return -1;
      this._ensureTimes(inode);
      stat_buf.size = inode.size;
      stat_buf.mode = inode.mode;
      stat_buf.nlink = inode.nlink;
      stat_buf.atimeMs = inode.atimeMs;
      stat_buf.mtimeMs = inode.mtimeMs;
      stat_buf.ctimeMs = inode.ctimeMs;
      stat_buf.uid = inode.uid;
      stat_buf.gid = inode.gid;
      stat_buf.ino = inode.id;
      stat_buf.version = inode.version;
      return 0;
    } catch {
      return -1;
    }
  }
  async ftruncate(fd, size) {
    if (fd < 0 || fd >= this.max_fd || !this.fd_table[fd].used)
      return -1;
    try {
      const inode_id = this.fd_table[fd].inode_id;
      const tx = this.fs_db.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
      const inode = await this._getInode(tx, inode_id);
      if (inode === null)
        return -1;
      const first_removed_block = Math.ceil(size / this.block_size);
      const last_block = Math.ceil(inode.size / this.block_size);
      if (size < inode.size) {
        const store = tx.objectStore(STORE_BLOCKS);
        for (let i = first_removed_block;i < last_block; i++)
          store.delete([inode_id, i]);
      }
      inode.size = size;
      this._touch(inode);
      await this._putInode(tx, inode);
      return 0;
    } catch {
      return -1;
    }
  }
  async futimes(fd, atimeMs, mtimeMs) {
    if (fd < 0 || fd >= this.max_fd || !this.fd_table[fd].used)
      return -1;
    try {
      const inode_id = this.fd_table[fd].inode_id;
      const tx = this.fs_db.transaction([STORE_INODES], TX_READ_WRITE);
      const inode = await this._getInode(tx, inode_id);
      if (inode === null)
        return -1;
      this._ensureTimes(inode);
      inode.atimeMs = atimeMs;
      inode.mtimeMs = mtimeMs;
      this._touch(inode, false);
      await this._putInode(tx, inode);
      return 0;
    } catch {
      return -1;
    }
  }
  async utimes(path, atimeMs, mtimeMs) {
    try {
      const tx = this.fs_db.transaction([STORE_INODES], TX_READ_WRITE);
      const res = await this._resolvePath(tx, path, false);
      if (res.id < 0)
        return -1;
      const inode = await this._getInode(tx, res.id);
      if (inode === null)
        return -1;
      this._ensureTimes(inode);
      inode.atimeMs = atimeMs;
      inode.mtimeMs = mtimeMs;
      this._touch(inode, false);
      await this._putInode(tx, inode);
      this._notify("utimes", path, res.id);
      return 0;
    } catch {
      return -1;
    }
  }
  async symlink(target, path) {
    try {
      const tx = this.fs_db.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
      const res = await this._resolvePath(tx, path, true);
      if (res.id < 0 || res.name === "")
        return -1;
      const parent = await this._getInode(tx, res.id);
      if (parent === null || (parent.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */ || parent.entries === undefined)
        return -1;
      if (parent.entries[res.name] !== undefined)
        return -1;
      const inode = await this._createInode(tx, 40960 /* TYPE_LINK */ | 511);
      await this._writeInodeData(tx, inode, this.encoder.encode(target));
      await this._putInode(tx, inode);
      parent.entries[res.name] = inode.id;
      this._touch(parent);
      await this._putInode(tx, parent);
      this.dcache.clear();
      this._notify("symlink", path, inode.id);
      return 0;
    } catch {
      return -1;
    }
  }
  async readlink(path) {
    try {
      const tx = this.fs_db.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_ONLY);
      const res = await this._resolvePath(tx, path, false);
      if (res.id < 0)
        return null;
      const inode = await this._getInode(tx, res.id);
      if (inode === null || (inode.mode & 61440 /* TYPE_MASK */) !== 40960 /* TYPE_LINK */)
        return null;
      const data = await this._readInodeData(tx, inode);
      return this.decoder.decode(data);
    } catch {
      return null;
    }
  }
  async readFile(path) {
    const fd = await this.open(path, 0 /* READ */);
    if (fd < 0)
      return null;
    try {
      const sb = { size: 0, mode: 0, nlink: 0 };
      if (await this.stat(path, sb) !== 0)
        return null;
      const out = new Uint8Array(sb.size);
      let offset = 0;
      while (offset < out.length) {
        const n = await this.read(fd, out.subarray(offset), out.length - offset);
        if (n <= 0)
          break;
        offset += n;
      }
      return offset === out.length ? out : out.subarray(0, offset);
    } finally {
      this.close(fd);
    }
  }
  async writeFile(path, data) {
    const fd = await this.open(path, 64 /* CREATE */ | 512 /* TRUNCATE */ | 1 /* WRITE */);
    if (fd < 0)
      return -1;
    try {
      let offset = 0;
      while (offset < data.length) {
        const n = await this.write(fd, data.subarray(offset), data.length - offset);
        if (n <= 0)
          return -1;
        offset += n;
      }
      return 0;
    } finally {
      this.close(fd);
    }
  }
  async link(oldpath, newpath) {
    try {
      const tx = this.fs_db.transaction([STORE_INODES], TX_READ_WRITE);
      const old_res = await this._resolvePath(tx, oldpath, false);
      if (old_res.id < 0)
        return -1;
      const new_res = await this._resolvePath(tx, newpath, true);
      if (new_res.id < 0 || new_res.name === "")
        return -1;
      const parent_inode = await this._getInode(tx, new_res.id);
      if (parent_inode === null || (parent_inode.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */ || parent_inode.entries === undefined)
        return -1;
      if (parent_inode.entries[new_res.name] !== undefined)
        return -1;
      const old_inode = await this._getInode(tx, old_res.id);
      if (old_inode === null || (old_inode.mode & 61440 /* TYPE_MASK */) === 16384 /* TYPE_DIR */)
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
    } catch {
      return -1;
    }
  }
  async unlink(path) {
    try {
      const tx = this.fs_db.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
      const res = await this._resolvePath(tx, path, true);
      if (res.id < 0 || res.name === "")
        return -1;
      const parent_inode = await this._getInode(tx, res.id);
      if (parent_inode === null || (parent_inode.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */ || parent_inode.entries === undefined)
        return -1;
      const child_id = parent_inode.entries[res.name];
      if (child_id === undefined)
        return -1;
      const child_inode = await this._getInode(tx, child_id);
      if (child_inode === null || (child_inode.mode & 61440 /* TYPE_MASK */) === 16384 /* TYPE_DIR */)
        return -1;
      if ((child_inode.mode & 61440 /* TYPE_MASK */) === 16384 /* TYPE_DIR */)
        return -1;
      delete parent_inode.entries[res.name];
      child_inode.nlink--;
      this._touch(parent_inode);
      this._touch(child_inode, false);
      await this._putInode(tx, parent_inode);
      if (child_inode.nlink <= 0) {
        if ((this.open_counts.get(child_id) ?? 0) > 0) {
          child_inode.orphan = true;
          await this._putInode(tx, child_inode);
        } else {
          await this._deleteInode(tx, child_id);
          await this._deleteBlocks(tx, child_id);
        }
      } else {
        await this._putInode(tx, child_inode);
      }
      this.dcache.clear();
      this._notify("remove", path, child_id);
      return 0;
    } catch {
      return -1;
    }
  }
  async unlinkChecked(path, expected_ino, expected_version) {
    try {
      const tx = this.fs_db.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
      const res = await this._resolvePath(tx, path, true);
      if (res.id < 0 || res.name === "")
        return -1;
      const parent_inode = await this._getInode(tx, res.id);
      if (parent_inode === null || (parent_inode.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */ || parent_inode.entries === undefined)
        return -1;
      const child_id = parent_inode.entries[res.name];
      if (child_id === undefined)
        return -1;
      const child_inode = await this._getInode(tx, child_id);
      if (child_inode === null || (child_inode.mode & 61440 /* TYPE_MASK */) === 16384 /* TYPE_DIR */)
        return -1;
      this._ensureTimes(child_inode);
      if (child_id !== expected_ino || child_inode.version !== expected_version)
        return -2;
      delete parent_inode.entries[res.name];
      child_inode.nlink--;
      this._touch(parent_inode);
      this._touch(child_inode, false);
      await this._putInode(tx, parent_inode);
      if (child_inode.nlink <= 0) {
        if ((this.open_counts.get(child_id) ?? 0) > 0) {
          child_inode.orphan = true;
          await this._putInode(tx, child_inode);
        } else {
          await this._deleteInode(tx, child_id);
          await this._deleteBlocks(tx, child_id);
        }
      } else {
        await this._putInode(tx, child_inode);
      }
      this.dcache.clear();
      this._notify("remove", path, child_id);
      return 0;
    } catch {
      return -1;
    }
  }
  async rmdirChecked(path, expected_ino, expected_version) {
    try {
      const tx = this.fs_db.transaction([STORE_INODES], TX_READ_WRITE);
      const res = await this._resolvePath(tx, path, true);
      if (res.id < 0 || res.name === "")
        return -1;
      const parent_inode = await this._getInode(tx, res.id);
      if (parent_inode === null || (parent_inode.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */ || parent_inode.entries === undefined)
        return -1;
      const child_id = parent_inode.entries[res.name];
      if (child_id === undefined)
        return -1;
      const child_inode = await this._getInode(tx, child_id);
      if (child_inode === null || (child_inode.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */ || child_inode.entries === undefined)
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
    } catch {
      return -1;
    }
  }
  async renameChecked(oldpath, newpath, expected_old_ino, expected_old_version, expected_new_ino, expected_new_version) {
    try {
      const old_norm = this._normalizePath(oldpath);
      const new_norm = this._normalizePath(newpath);
      if (old_norm === null || new_norm === null || old_norm === "/" || new_norm === "/")
        return -1;
      if (old_norm === new_norm)
        return -1;
      if (new_norm.startsWith(old_norm + "/"))
        return -1;
      const tx = this.fs_db.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
      const old_res = await this._resolvePath(tx, oldpath, false);
      if (old_res.id < 0)
        return -1;
      const old_inode = await this._getInode(tx, old_res.id);
      if (old_inode === null)
        return -1;
      this._ensureTimes(old_inode);
      if (old_res.id !== expected_old_ino || old_inode.version !== expected_old_version)
        return -2;
      const old_is_dir = (old_inode.mode & 61440 /* TYPE_MASK */) === 16384 /* TYPE_DIR */;
      const old_parent_res = await this._resolvePath(tx, oldpath, true);
      const new_res = await this._resolvePath(tx, newpath, true);
      if (old_parent_res.id < 0 || old_parent_res.name === "" || new_res.id < 0 || new_res.name === "")
        return -1;
      const old_parent = await this._getInode(tx, old_parent_res.id);
      if (old_parent === null || (old_parent.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */ || old_parent.entries === undefined)
        return -1;
      const new_parent = old_parent_res.id === new_res.id ? old_parent : await this._getInode(tx, new_res.id);
      if (new_parent === null || (new_parent.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */ || new_parent.entries === undefined)
        return -1;
      const existing_id = new_parent.entries[new_res.name];
      if (expected_new_ino === 0) {
        if (existing_id !== undefined)
          return -2;
      } else {
        if (existing_id !== expected_new_ino)
          return -2;
        const existing_inode = await this._getInode(tx, existing_id);
        if (existing_inode === null)
          return -1;
        this._ensureTimes(existing_inode);
        if (existing_inode.version !== expected_new_version)
          return -2;
        const existing_is_dir = (existing_inode.mode & 61440 /* TYPE_MASK */) === 16384 /* TYPE_DIR */;
        if (existing_is_dir) {
          if (!old_is_dir || Object.keys(existing_inode.entries ?? {}).length > 0)
            return -1;
        } else if (old_is_dir) {
          return -1;
        }
        existing_inode.nlink--;
        this._touch(existing_inode, false);
        if (existing_inode.nlink <= 0) {
          if (!existing_is_dir && (this.open_counts.get(existing_id) ?? 0) > 0) {
            existing_inode.orphan = true;
            await this._putInode(tx, existing_inode);
          } else {
            await this._deleteInode(tx, existing_id);
            if (!existing_is_dir)
              await this._deleteBlocks(tx, existing_id);
          }
        } else {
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
    } catch {
      return -1;
    }
  }
  async rmdir(path) {
    try {
      const tx = this.fs_db.transaction([STORE_INODES], TX_READ_WRITE);
      const res = await this._resolvePath(tx, path, true);
      if (res.id < 0 || res.name === "")
        return -1;
      const parent_inode = await this._getInode(tx, res.id);
      if (parent_inode === null || (parent_inode.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */ || parent_inode.entries === undefined)
        return -1;
      const child_id = parent_inode.entries[res.name];
      if (child_id === undefined)
        return -1;
      const child_inode = await this._getInode(tx, child_id);
      if (child_inode === null || (child_inode.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */ || child_inode.entries === undefined)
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
    } catch {
      return -1;
    }
  }
  async mkdir(path) {
    try {
      const tx = this.fs_db.transaction([STORE_INODES], TX_READ_WRITE);
      const res = await this._resolvePath(tx, path, true);
      if (res.id < 0 || res.name === "")
        return -1;
      const parent_inode = await this._getInode(tx, res.id);
      if (parent_inode === null || (parent_inode.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */ || parent_inode.entries === undefined)
        return -1;
      if (parent_inode.entries[res.name] !== undefined)
        return -1;
      const child_inode = await this._createInode(tx, 16384 /* TYPE_DIR */ | 493);
      parent_inode.entries[res.name] = child_inode.id;
      this._touch(parent_inode, false);
      await this._putInode(tx, parent_inode);
      this.dcache.clear();
      this._notify("mkdir", path, child_inode.id);
      return 0;
    } catch {
      return -1;
    }
  }
  async open(path, flags) {
    try {
      const acc = flags & 3 /* ACCESS_MODE */;
      const read_only = acc === 0 /* READ */ && !(flags & 64 /* CREATE */) && !(flags & 512 /* TRUNCATE */);
      const stores = flags & 512 /* TRUNCATE */ ? [STORE_INODES, STORE_BLOCKS] : [STORE_INODES];
      const tx = this.fs_db.transaction(stores, read_only ? TX_READ_ONLY : TX_READ_WRITE);
      const res = await this._resolvePath(tx, path, false);
      let target_id = res.id;
      if (target_id < 0) {
        if (flags & 64 /* CREATE */) {
          const parent_res = await this._resolvePath(tx, path, true);
          if (parent_res.id < 0 || parent_res.name === "")
            return -1;
          const parent_inode = await this._getInode(tx, parent_res.id);
          if (parent_inode === null || (parent_inode.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */ || parent_inode.entries === undefined)
            return -1;
          const new_inode = await this._createInode(tx, 32768 /* TYPE_FILE */ | 420);
          parent_inode.entries[parent_res.name] = new_inode.id;
          this._touch(parent_inode);
          await this._putInode(tx, parent_inode);
          target_id = new_inode.id;
          this.dcache.clear();
          this._notify("create", path, target_id);
        } else {
          return -1;
        }
      } else if (flags & 64 /* CREATE */ && flags & 128 /* EXCLUSIVE */) {
        return -1;
      }
      const inode = await this._getInode(tx, target_id);
      if (inode === null)
        return -1;
      this._ensureTimes(inode);
      const type = inode.mode & 61440 /* TYPE_MASK */;
      if (type === 40960 /* TYPE_LINK */)
        return -1;
      if (type === 16384 /* TYPE_DIR */ && ((flags & 3 /* ACCESS_MODE */) === 1 /* WRITE */ || (flags & 3 /* ACCESS_MODE */) === 2 /* READ_WRITE */))
        return -1;
      if (flags & 512 /* TRUNCATE */ && ((flags & 3 /* ACCESS_MODE */) === 1 /* WRITE */ || (flags & 3 /* ACCESS_MODE */) === 2 /* READ_WRITE */)) {
        inode.size = 0;
        this._touch(inode);
        await this._putInode(tx, inode);
        await this._deleteBlocks(tx, inode.id);
        this._notify("truncate", path, inode.id);
      }
      for (let i = 0;i < this.max_fd; i++) {
        if (this.fd_table[i].used === false) {
          this.fd_table[i].used = true;
          this.fd_table[i].inode_id = target_id;
          this.fd_table[i].offset = flags & 1024 /* APPEND */ ? inode.size : 0;
          this.fd_table[i].flags = flags;
          this.fd_table[i].path = path;
          this.open_counts.set(target_id, (this.open_counts.get(target_id) ?? 0) + 1);
          return i;
        }
      }
      return -1;
    } catch {
      return -1;
    }
  }
  close(fd) {
    if (fd < 0 || fd >= this.max_fd || this.fd_table[fd].used === false)
      return -1;
    const f_obj = this.fd_table[fd];
    const inode_id = f_obj.inode_id;
    f_obj.used = false;
    f_obj.path = undefined;
    const remaining = Math.max(0, (this.open_counts.get(inode_id) ?? 1) - 1);
    if (remaining === 0) {
      this.open_counts.delete(inode_id);
      this._reapOrphan(inode_id);
    } else {
      this.open_counts.set(inode_id, remaining);
    }
    return 0;
  }
  async _reapOrphan(inode_id) {
    if (this.fs_db === null)
      return;
    try {
      const tx = this.fs_db.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
      const inode = await this._getInode(tx, inode_id);
      if (inode === null)
        return;
      if (inode.nlink <= 0 && (this.open_counts.get(inode_id) ?? 0) === 0) {
        await this._deleteInode(tx, inode_id);
        await this._deleteBlocks(tx, inode_id);
      }
    } catch {}
  }
  async read(fd, buffer, length) {
    if (fd < 0 || fd >= this.max_fd || !this.fd_table[fd].used)
      return -1;
    const f_obj = this.fd_table[fd];
    const flags = f_obj.flags;
    const inode_id = f_obj.inode_id;
    if ((flags & 3 /* ACCESS_MODE */) === 1 /* WRITE */)
      return -1;
    const release = await this.lockFd(fd);
    try {
      const tx = this.fs_db.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_ONLY);
      const inode = await this._getInode(tx, inode_id);
      if (inode === null)
        return -1;
      if ((inode.mode & 61440 /* TYPE_MASK */) === 16384 /* TYPE_DIR */)
        return -1;
      let file_offset = f_obj.offset;
      if (file_offset >= inode.size)
        return 0;
      const available = inode.size - file_offset;
      const to_read = Math.min(length, available);
      let bytes_read = 0;
      while (bytes_read < to_read) {
        const current_offset = file_offset + bytes_read;
        const block_index = Math.floor(current_offset / this.block_size);
        const block_offset = current_offset % this.block_size;
        const chunk_size = Math.min(this.block_size - block_offset, to_read - bytes_read);
        const block = await this._getBlock(tx, inode.id, block_index);
        if (block !== null)
          buffer.set(block.subarray(block_offset, block_offset + chunk_size), bytes_read);
        else
          buffer.fill(0, bytes_read, bytes_read + chunk_size);
        bytes_read += chunk_size;
      }
      if (f_obj.inode_id === inode_id)
        f_obj.offset = file_offset + bytes_read;
      return bytes_read;
    } catch {
      return -1;
    } finally {
      release();
    }
  }
  async write(fd, buffer, length) {
    if (fd < 0 || fd >= this.max_fd || this.fd_table[fd].used === false)
      return -1;
    const f_obj = this.fd_table[fd];
    const flags = f_obj.flags;
    const inode_id = f_obj.inode_id;
    if ((flags & 3 /* ACCESS_MODE */) === 0 /* READ */)
      return -1;
    const release = await this.lockFd(fd);
    try {
      const tx = this.fs_db.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
      const inode = await this._getInode(tx, inode_id);
      if (inode === null)
        return -1;
      let file_offset = f_obj.offset;
      if (flags & 1024 /* APPEND */)
        file_offset = inode.size;
      let bytes_written = 0;
      while (bytes_written < length) {
        const current_offset = file_offset + bytes_written;
        const block_index = Math.floor(current_offset / this.block_size);
        const block_offset = current_offset % this.block_size;
        const chunk_size = Math.min(this.block_size - block_offset, length - bytes_written);
        let block_data;
        if (chunk_size === this.block_size) {
          block_data = new Uint8Array(this.block_size);
        } else {
          const existing_block = await this._getBlock(tx, inode.id, block_index);
          if (existing_block !== null)
            block_data = existing_block;
          else
            block_data = new Uint8Array(this.block_size);
        }
        block_data.set(buffer.subarray(bytes_written, bytes_written + chunk_size), block_offset);
        await this._putBlock(tx, inode.id, block_index, block_data);
        bytes_written += chunk_size;
      }
      const final_offset = file_offset + bytes_written;
      if (f_obj.inode_id === inode_id)
        f_obj.offset = final_offset;
      if (final_offset > inode.size)
        inode.size = final_offset;
      this._touch(inode);
      await this._putInode(tx, inode);
      this._notify("write", f_obj.path, inode_id);
      return bytes_written;
    } catch {
      return -1;
    } finally {
      release();
    }
  }
  async lseek(fd, offset, whence) {
    try {
      if (fd < 0 || fd >= this.max_fd || this.fd_table[fd].used === false)
        return -1;
      const f_obj = this.fd_table[fd];
      const inode_id = f_obj.inode_id;
      let new_offset = 0;
      if (whence === 0 /* SET */) {
        new_offset = offset;
      } else if (whence === 1 /* CURRENT */) {
        new_offset = f_obj.offset + offset;
      } else if (whence === 2 /* END */) {
        const tx = this.fs_db.transaction([STORE_INODES], TX_READ_ONLY);
        const inode = await this._getInode(tx, inode_id);
        if (inode === null)
          return -1;
        new_offset = inode.size + offset;
      } else
        return -1;
      if (f_obj.inode_id === inode_id)
        f_obj.offset = new_offset;
      return new_offset;
    } catch {
      return -1;
    }
  }
  async readdir(path) {
    try {
      const tx = this.fs_db.transaction([STORE_INODES], TX_READ_ONLY);
      const res = await this._resolvePath(tx, path, false);
      if (res.id < 0)
        return -1;
      const inode = await this._getInode(tx, res.id);
      if (inode === null || (inode.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */ || inode.entries === undefined)
        return -1;
      const names = Object.keys(inode.entries);
      const out = [];
      for (const name of names) {
        const child_id = inode.entries[name];
        out.push({ id: child_id, name });
      }
      return out;
    } catch {
      return -1;
    }
  }
  async rename(oldpath, newpath) {
    try {
      const old_norm = this._normalizePath(oldpath);
      const new_norm = this._normalizePath(newpath);
      if (old_norm === null || new_norm === null || old_norm === "/" || new_norm === "/")
        return -1;
      if (old_norm === new_norm)
        return 0;
      if (new_norm.startsWith(old_norm + "/"))
        return -1;
      const tx = this.fs_db.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
      const old_res = await this._resolvePath(tx, oldpath, false);
      if (old_res.id < 0)
        return -1;
      const old_inode = await this._getInode(tx, old_res.id);
      if (old_inode === null)
        return -1;
      const old_is_dir = (old_inode.mode & 61440 /* TYPE_MASK */) === 16384 /* TYPE_DIR */;
      const old_parent_res = await this._resolvePath(tx, oldpath, true);
      const new_res = await this._resolvePath(tx, newpath, true);
      if (old_parent_res.id < 0 || old_parent_res.name === "" || new_res.id < 0 || new_res.name === "")
        return -1;
      const old_parent = await this._getInode(tx, old_parent_res.id);
      if (old_parent === null || (old_parent.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */ || old_parent.entries === undefined)
        return -1;
      let new_parent = old_parent_res.id === new_res.id ? old_parent : await this._getInode(tx, new_res.id);
      if (new_parent === null || (new_parent.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */ || new_parent.entries === undefined)
        return -1;
      const existing_id = new_parent.entries[new_res.name];
      if (existing_id === old_res.id)
        return 0;
      if (existing_id !== undefined) {
        const existing_inode = await this._getInode(tx, existing_id);
        if (existing_inode === null)
          return -1;
        const existing_is_dir = (existing_inode.mode & 61440 /* TYPE_MASK */) === 16384 /* TYPE_DIR */;
        if (existing_is_dir) {
          if (!old_is_dir || Object.keys(existing_inode.entries ?? {}).length > 0)
            return -1;
        } else if (old_is_dir) {
          return -1;
        }
        this._ensureTimes(existing_inode);
        existing_inode.nlink--;
        this._touch(existing_inode, false);
        if (existing_inode.nlink <= 0) {
          if (!existing_is_dir && (this.open_counts.get(existing_id) ?? 0) > 0) {
            existing_inode.orphan = true;
            await this._putInode(tx, existing_inode);
          } else {
            await this._deleteInode(tx, existing_id);
            if (!existing_is_dir)
              await this._deleteBlocks(tx, existing_id);
          }
        } else {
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
    } catch {
      return -1;
    }
  }
  shutdown() {
    if (this.fs_db !== null) {
      this.fs_db.close();
      this.fs_db = null;
    }
  }
  async export() {
    const tx = this.fs_db.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_ONLY);
    const is = tx.objectStore(STORE_INODES);
    const bs = tx.objectStore(STORE_BLOCKS);
    const inodes = await _idbRequest(is.getAll());
    const blocks = await _idbRequest(bs.getAll());
    let size = TinyFS.HEADER_SIZE;
    for (const inode of inodes) {
      size += 54;
      if (inode.entries !== undefined) {
        for (const name of Object.keys(inode.entries))
          size += 2 + this.encoder.encode(name).length + 4;
      }
    }
    for (const block of blocks)
      size += 12 + block.data.length;
    const buf = new ArrayBuffer(size);
    const view = new DataView(buf);
    let offset = 0;
    for (let i = 0;i < 8; i++)
      view.setUint8(offset++, TinyFS.MAGIC[i]);
    view.setUint32(offset, FORMAT_VERSION, true);
    offset += 4;
    view.setUint32(offset, inodes.length, true);
    offset += 4;
    view.setUint32(offset, blocks.length, true);
    offset += 4;
    for (const inode of inodes) {
      view.setInt32(offset, inode.id, true);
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
      for (const name of names) {
        const bytes = this.encoder.encode(name);
        view.setUint16(offset, bytes.length, true);
        offset += 2;
        for (let i = 0;i < bytes.length; i++)
          view.setUint8(offset++, bytes[i]);
        view.setInt32(offset, inode.entries[name], true);
        offset += 4;
      }
    }
    for (const block of blocks) {
      view.setInt32(offset, block.inode_id, true);
      offset += 4;
      view.setUint32(offset, block.block_index, true);
      offset += 4;
      view.setUint32(offset, block.data.length, true);
      offset += 4;
      for (let i = 0;i < block.data.length; i++)
        view.setUint8(offset++, block.data[i]);
    }
    return buf;
  }
  static migrate(data, fromVer, toVer) {
    if (fromVer < 2) {
      const now = Date.now();
      for (const inode of data.inodes) {
        inode.atimeMs = now;
        inode.mtimeMs = now;
        inode.ctimeMs = now;
        inode.uid = DEFAULT_UID;
        inode.gid = DEFAULT_GID;
        inode.version = 1;
      }
    }
  }
  static async import(db_name, data, opts) {
    const view = new DataView(data);
    let offset = 0;
    if (data.byteLength < 8)
      throw new Error("Not a TinyFS blob");
    for (let i = 0;i < 8; i++) {
      if (new Uint8Array(data, i, 1)[0] !== TinyFS.MAGIC[i])
        throw new Error("Not a TinyFS blob");
    }
    offset += 8;
    if (data.byteLength < TinyFS.HEADER_SIZE)
      throw new Error("Truncated TinyFS blob: expected header");
    const blobVersion = view.getUint32(offset, true);
    offset += 4;
    if (blobVersion > FORMAT_VERSION)
      throw new Error(`Unsupported TinyFS format version: ${blobVersion}`);
    const inode_count = view.getUint32(offset, true);
    offset += 4;
    const block_count = view.getUint32(offset, true);
    offset += 4;
    const inodes = [];
    for (let i = 0;i < inode_count; i++) {
      if (offset + 18 > data.byteLength)
        throw new Error("Truncated TinyFS blob");
      const id = view.getInt32(offset, true);
      offset += 4;
      const mode = view.getInt32(offset, true);
      offset += 4;
      const nlink = view.getUint32(offset, true);
      offset += 4;
      const size = view.getUint32(offset, true);
      offset += 4;
      let atimeMs = 0, mtimeMs = 0, ctimeMs = 0;
      let uid = DEFAULT_UID, gid = DEFAULT_GID, version = 1;
      if (blobVersion >= 2) {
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
      const ecount = view.getUint16(offset, true);
      offset += 2;
      if (ecount > inode_count)
        throw new Error("Malformed TinyFS blob: entry count exceeds inode count");
      let entries;
      if (ecount > 0) {
        entries = {};
        for (let j = 0;j < ecount; j++) {
          if (offset + 2 > data.byteLength)
            throw new Error("Truncated TinyFS blob");
          const nlen = view.getUint16(offset, true);
          offset += 2;
          if (offset + nlen + 4 > data.byteLength)
            throw new Error("Truncated TinyFS blob");
          const nbytes = new Uint8Array(data, offset, nlen);
          offset += nlen;
          const name = new TextDecoder().decode(nbytes);
          const childId = view.getInt32(offset, true);
          offset += 4;
          entries[name] = childId;
        }
      }
      inodes.push({ id, mode, nlink, size, entries, atimeMs, mtimeMs, ctimeMs, uid, gid, version });
    }
    const blocks = [];
    for (let i = 0;i < block_count; i++) {
      if (offset + 12 > data.byteLength)
        throw new Error("Truncated TinyFS blob");
      const inode_id = view.getInt32(offset, true);
      offset += 4;
      const block_index = view.getUint32(offset, true);
      offset += 4;
      const dlen = view.getUint32(offset, true);
      offset += 4;
      if (offset + dlen > data.byteLength)
        throw new Error("Truncated TinyFS blob");
      const data_arr = new Uint8Array(data, offset, dlen);
      offset += dlen;
      blocks.push({ inode_id, block_index, data: data_arr });
    }
    if (blobVersion < FORMAT_VERSION)
      TinyFS.migrate({ inodes, blocks }, blobVersion, FORMAT_VERSION);
    const fs = new TinyFS(opts);
    await new Promise((resolve, reject) => {
      const req = indexedDB.open(db_name, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (e.oldVersion < 1) {
          db.createObjectStore(STORE_INODES, { keyPath: "id", autoIncrement: true });
          db.createObjectStore(STORE_BLOCKS, { keyPath: ["inode_id", "block_index"] });
        }
      };
      req.onsuccess = (e) => {
        fs.fs_db = e.target.result;
        const tx = fs.fs_db.transaction([STORE_INODES, STORE_BLOCKS], TX_READ_WRITE);
        tx.objectStore(STORE_INODES).clear();
        tx.objectStore(STORE_BLOCKS).clear();
        const is = tx.objectStore(STORE_INODES);
        for (const inode of inodes)
          is.add(inode);
        const bs = tx.objectStore(STORE_BLOCKS);
        for (const block of blocks)
          bs.add(block);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(-1);
      };
      req.onerror = () => reject(-1);
      req.onblocked = () => reject(-1);
    });
    return fs;
  }
}
var tinyfs_default = TinyFS;

//# debugId=E5EE75843FB958C264756E2164756E21
//# sourceMappingURL=tinyfs.cjs.map
