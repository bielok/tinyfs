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

// src/fsa.ts
var exports_fsa = {};
__export(exports_fsa, {
  createFSAReplica: () => createFSAReplica,
  default: () => fsa_default,
  ensurePermission: () => ensurePermission,
  loadDirectoryHandle: () => loadDirectoryHandle,
  saveDirectoryHandle: () => saveDirectoryHandle
});
module.exports = __toCommonJS(exports_fsa);

// src/errors.ts
class SyncError extends Error {
  static [Symbol.hasInstance](value) {
    return value instanceof Error && value.name === this.name;
  }
}

class SyncConcurrentError extends SyncError {
  constructor(message) {
    super(message);
    this.name = "SyncConcurrentError";
  }
}

class SyncSafetyError extends SyncError {
  constructor(message) {
    super(message);
    this.name = "SyncSafetyError";
  }
}

class SyncVerificationError extends SyncError {
  constructor(message) {
    super(message);
    this.name = "SyncVerificationError";
  }
}

// src/sha256.ts
var K = new Uint32Array([
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
]);
function rotr(x, n) {
  return x >>> n | x << 32 - n;
}
function compress(state, block, offset) {
  const w = new Uint32Array(64);
  for (let i = 0;i < 16; i++) {
    const o = offset + i * 4;
    w[i] = (block[o] << 24 | block[o + 1] << 16 | block[o + 2] << 8 | block[o + 3]) >>> 0;
  }
  for (let i = 16;i < 64; i++) {
    const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ w[i - 15] >>> 3) >>> 0;
    const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ w[i - 2] >>> 10) >>> 0;
    w[i] = w[i - 16] + s0 + w[i - 7] + s1 >>> 0;
  }
  let a = state[0], b = state[1], c = state[2], d = state[3];
  let e = state[4], f = state[5], g = state[6], h = state[7];
  for (let i = 0;i < 64; i++) {
    const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
    const ch = (e & f ^ ~e & g) >>> 0;
    const t1 = h + S1 + ch + K[i] + w[i] >>> 0;
    const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
    const maj = (a & b ^ a & c ^ b & c) >>> 0;
    const t2 = S0 + maj >>> 0;
    h = g;
    g = f;
    f = e;
    e = d + t1 >>> 0;
    d = c;
    c = b;
    b = a;
    a = t1 + t2 >>> 0;
  }
  state[0] = state[0] + a >>> 0;
  state[1] = state[1] + b >>> 0;
  state[2] = state[2] + c >>> 0;
  state[3] = state[3] + d >>> 0;
  state[4] = state[4] + e >>> 0;
  state[5] = state[5] + f >>> 0;
  state[6] = state[6] + g >>> 0;
  state[7] = state[7] + h >>> 0;
}

class Sha256 {
  state = new Uint32Array([
    1779033703,
    3144134277,
    1013904242,
    2773480762,
    1359893119,
    2600822924,
    528734635,
    1541459225
  ]);
  buffer = new Uint8Array(64);
  bufferLength = 0;
  bytesHashed = 0;
  update(data) {
    let offset = 0;
    this.bytesHashed += data.length;
    if (this.bufferLength > 0) {
      const need = 64 - this.bufferLength;
      const take = Math.min(need, data.length);
      this.buffer.set(data.subarray(0, take), this.bufferLength);
      this.bufferLength += take;
      offset = take;
      if (this.bufferLength === 64) {
        compress(this.state, this.buffer, 0);
        this.bufferLength = 0;
      }
    }
    while (offset + 64 <= data.length) {
      compress(this.state, data, offset);
      offset += 64;
    }
    if (offset < data.length) {
      this.buffer.set(data.subarray(offset), 0);
      this.bufferLength = data.length - offset;
    }
    return this;
  }
  digestHex() {
    const state = new Uint32Array(this.state);
    const tail = new Uint8Array(this.bufferLength + 1 + 8 + 64);
    tail.set(this.buffer.subarray(0, this.bufferLength), 0);
    tail[this.bufferLength] = 128;
    const padLen = (56 - (this.bufferLength + 1) % 64 + 64) % 64;
    const total = this.bufferLength + 1 + padLen + 8;
    const lengthOffset = total - 8;
    const bitLenHi = Math.floor(this.bytesHashed / 536870912) >>> 0;
    const bitLenLo = this.bytesHashed << 3 >>> 0;
    tail[lengthOffset] = bitLenHi >>> 24 & 255;
    tail[lengthOffset + 1] = bitLenHi >>> 16 & 255;
    tail[lengthOffset + 2] = bitLenHi >>> 8 & 255;
    tail[lengthOffset + 3] = bitLenHi & 255;
    tail[lengthOffset + 4] = bitLenLo >>> 24 & 255;
    tail[lengthOffset + 5] = bitLenLo >>> 16 & 255;
    tail[lengthOffset + 6] = bitLenLo >>> 8 & 255;
    tail[lengthOffset + 7] = bitLenLo & 255;
    for (let o = 0;o < total; o += 64)
      compress(state, tail, o);
    let out = "";
    for (let i = 0;i < 8; i++)
      out += state[i].toString(16).padStart(8, "0");
    return out;
  }
}

// src/fsa.ts
var INTERNAL_ROOT = ".tinyfs-sync";
var INTERNAL_TMP = ".tinyfs-sync/tmp";
var INTERNAL_TRASH = ".tinyfs-sync/trash";
var INTERNAL_OWNER = ".tinyfs-sync/owner";
var INTERNAL_MAGIC = "tinyfs-sync-internal-v1";
var RACY_WINDOW_MS = 2000;
var CHUNK_SIZE = 256 * 1024;
function parentOf(path) {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "" : path.slice(0, i);
}
function baseName(path) {
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1);
}
function joinPath(parent, name) {
  return parent === "" ? name : parent + "/" + name;
}
function splitPath(path) {
  return path === "" ? [] : path.split("/");
}
function isNotFound(err) {
  if (typeof DOMException !== "undefined" && err instanceof DOMException)
    return err.name === "NotFoundError";
  return err?.name === "NotFoundError";
}
function isWrongType(err) {
  return err?.name === "TypeMismatchError";
}
async function resolveDir(root, path, create = false) {
  let dir = root;
  for (const part of splitPath(path))
    dir = await dir.getDirectoryHandle(part, { create });
  return dir;
}
async function resolveParent(root, path, create = false) {
  return resolveDir(root, parentOf(path), create);
}
async function writeFileAt(root, path, data) {
  const parent = await resolveParent(root, path, true);
  const handle = await parent.getFileHandle(baseName(path), { create: true });
  const writable = await handle.createWritable();
  await writable.write(data);
  await writable.close();
}
async function* fileChunks(file) {
  const stream = file.stream;
  if (typeof stream === "function") {
    const reader = file.stream().getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done)
          break;
        if (value !== undefined)
          yield value instanceof Uint8Array ? value : new Uint8Array(value);
      }
    } finally {
      reader.releaseLock();
    }
    return;
  }
  yield new Uint8Array(await file.arrayBuffer());
}
function detectWindows() {
  try {
    const nav = globalThis.navigator;
    if (nav === undefined)
      return false;
    return /Win/i.test(nav.userAgentData?.platform ?? nav.platform ?? nav.userAgent ?? "");
  } catch {
    return false;
  }
}
function createFSAReplica(root, opts) {
  const id = opts?.id ?? "fsa";
  const trustFileMetadata = opts?.trustFileMetadata ?? false;
  let tokenCounter = 0;
  const constraints = {
    caseSensitive: opts?.caseSensitive ?? false,
    normalizeUnicode: opts?.normalizeUnicode ?? true,
    windowsNames: opts?.windowsNames ?? detectWindows(),
    maxNameBytes: 255
  };
  const hashFileStable = async (handle, path) => {
    for (let attempt = 0;attempt < 4; attempt++) {
      const file1 = await handle.getFile();
      const size1 = file1.size;
      const mtime1 = file1.lastModified;
      const hasher = new Sha256;
      for await (const chunk of fileChunks(file1))
        hasher.update(chunk);
      const file2 = await handle.getFile();
      if (file2.size !== size1 || file2.lastModified !== mtime1)
        continue;
      return {
        hash: hasher.digestHex(),
        entry: {
          type: "file",
          size: size1,
          mtimeMs: mtime1,
          mode: 420,
          hash: hasher.digestHex()
        }
      };
    }
    throw new SyncConcurrentError(`${id}: ${path} kept changing while reading`);
  };
  const validateInternalRootIfPresent = async () => {
    try {
      await root.getFileHandle(INTERNAL_ROOT, { create: false });
      throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} exists and is not a directory`);
    } catch (err) {
      if (isNotFound(err))
        return false;
      if (!isWrongType(err))
        throw err;
    }
    let dir;
    try {
      dir = await root.getDirectoryHandle(INTERNAL_ROOT, { create: false });
    } catch (err) {
      if (isNotFound(err))
        return false;
      throw err;
    }
    let ownerData = null;
    try {
      const ownerHandle = await dir.getFileHandle(baseName(INTERNAL_OWNER), { create: false });
      const ownerFile = await ownerHandle.getFile();
      ownerData = new Uint8Array(await ownerFile.arrayBuffer());
    } catch (err) {
      if (!isNotFound(err))
        throw err;
    }
    if (ownerData === null) {
      let count = 0;
      for await (const _ of dir.entries())
        count++;
      if (count > 0)
        throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} already exists without a tinyfs sync marker`);
      return false;
    }
    if (new TextDecoder().decode(ownerData) !== INTERNAL_MAGIC)
      throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} exists but is not owned by tinyfs sync`);
    return true;
  };
  const ensureInternalRoot = async () => {
    try {
      await root.getFileHandle(INTERNAL_ROOT, { create: false });
      throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} exists and is not a directory`);
    } catch (err) {
      if (isNotFound(err)) {} else if (!isWrongType(err)) {
        throw err;
      }
    }
    const dir = await root.getDirectoryHandle(INTERNAL_ROOT, { create: true });
    let ownerData = null;
    try {
      const ownerHandle = await dir.getFileHandle(baseName(INTERNAL_OWNER), { create: false });
      const ownerFile = await ownerHandle.getFile();
      ownerData = new Uint8Array(await ownerFile.arrayBuffer());
    } catch (err) {
      if (!isNotFound(err))
        throw err;
    }
    if (ownerData !== null) {
      if (new TextDecoder().decode(ownerData) !== INTERNAL_MAGIC)
        throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} exists but is not owned by tinyfs sync`);
      return;
    }
    let count = 0;
    for await (const _ of dir.entries())
      count++;
    if (count > 0)
      throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} already exists without a tinyfs sync marker`);
    await writeFileAt(root, INTERNAL_OWNER, new TextEncoder().encode(INTERNAL_MAGIC));
  };
  const replica = {
    id,
    constraints,
    async scan(cache, exclude) {
      const manifest = new Map;
      const seen = new Set;
      const walk = async (dir, rel) => {
        for await (const [name, handle] of dir.entries()) {
          const childRel = joinPath(rel, name);
          if (isInternalPath(childRel) || exclude(childRel))
            continue;
          if (handle.kind === "directory") {
            manifest.set(childRel, {
              type: "dir",
              size: 0,
              mtimeMs: 0,
              mode: 493,
              hash: ""
            });
            await walk(handle, childRel);
            continue;
          }
          const fileHandle = handle;
          let file1;
          try {
            file1 = await fileHandle.getFile();
          } catch {
            continue;
          }
          const size = file1.size;
          const mtimeMs = file1.lastModified;
          const entry = {
            type: "file",
            size,
            mtimeMs,
            mode: 420,
            hash: ""
          };
          const cached = cache.get(childRel);
          const cacheSafe = trustFileMetadata && cached !== undefined && cached.size === size && cached.mtimeMs === mtimeMs && Date.now() - mtimeMs > RACY_WINDOW_MS;
          if (cacheSafe) {
            entry.hash = cached.hash;
          } else {
            const { entry: fresh } = await hashFileStable(fileHandle, childRel);
            entry.size = fresh.size;
            entry.mtimeMs = fresh.mtimeMs;
            entry.hash = fresh.hash;
            cache.set(childRel, {
              size: entry.size,
              mtimeMs: entry.mtimeMs,
              hash: entry.hash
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
    async inspect(path) {
      const parent = await resolveParent(root, path, false).catch((err) => {
        if (isNotFound(err))
          return null;
        throw err;
      });
      if (parent === null)
        return null;
      const name = baseName(path);
      try {
        const fh = await parent.getFileHandle(name, { create: false });
        const { entry } = await hashFileStable(fh, path);
        return entry;
      } catch (err) {
        if (!isNotFound(err) && !isWrongType(err))
          throw err;
      }
      try {
        await parent.getDirectoryHandle(name, { create: false });
        return { type: "dir", size: 0, mtimeMs: 0, mode: 493, hash: "" };
      } catch (err) {
        if (isNotFound(err))
          return null;
        throw err;
      }
    },
    async read(path) {
      const parts = [];
      let total = 0;
      for await (const chunk of replica.readChunks(path)) {
        parts.push(chunk);
        total += chunk.length;
      }
      const out = new Uint8Array(total);
      let offset = 0;
      for (const p of parts) {
        out.set(p, offset);
        offset += p.length;
      }
      return out;
    },
    async* readChunks(path) {
      const parent = await resolveParent(root, path, false);
      const handle = await parent.getFileHandle(baseName(path), { create: false });
      const file1 = await handle.getFile();
      const size1 = file1.size;
      const mtime1 = file1.lastModified;
      for await (const chunk of fileChunks(file1))
        yield chunk;
      const file2 = await handle.getFile();
      if (file2.size !== size1 || file2.lastModified !== mtime1)
        throw new SyncConcurrentError(`${id}: ${path} changed while reading`);
    },
    async stage(path, data, hash) {
      async function* one() {
        yield data;
      }
      return await replica.stageChunks(path, one(), hash);
    },
    async stageChunks(path, chunks, hash) {
      await ensureInternalRoot();
      const token = `${Date.now().toString(36)}-${(++tokenCounter).toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      const tmp = joinPath(INTERNAL_TMP, token);
      const parent = await resolveParent(root, tmp, true);
      const handle = await parent.getFileHandle(baseName(tmp), { create: true });
      const writable = await handle.createWritable();
      const hasher = new Sha256;
      try {
        for await (const chunk of chunks) {
          hasher.update(chunk);
          await writable.write(chunk);
        }
        await writable.close();
      } catch (err) {
        try {
          await writable.abort?.();
        } catch {}
        try {
          await removeFileAt(root, tmp);
        } catch {}
        throw err;
      }
      const got = hasher.digestHex();
      if (got !== hash) {
        try {
          await removeFileAt(root, tmp);
        } catch {}
        throw new SyncConcurrentError(`${id}: staged content hash mismatch for ${path} (expected ${hash}, got ${got})`);
      }
      return token;
    },
    async commitStage(token, path, _mode, expected) {
      const fresh = await replica.inspect(path).catch(() => {
        return;
      });
      const exp = expected ?? null;
      if (fresh === undefined)
        throw new SyncConcurrentError(`${id}: ${path} could not be inspected before commit`);
      if (!entryEqualForReplica(exp, fresh))
        throw new SyncConcurrentError(`${id}: ${path} changed before commit`);
      const tmp = joinPath(INTERNAL_TMP, token);
      let tempParent;
      try {
        tempParent = await resolveParent(root, tmp, false);
      } catch (err) {
        if (isNotFound(err))
          throw new SyncVerificationError(`${id}: staged content missing for ${path}`);
        throw err;
      }
      let tempHandle;
      try {
        tempHandle = await tempParent.getFileHandle(baseName(tmp), { create: false });
      } catch (err) {
        if (isNotFound(err))
          throw new SyncVerificationError(`${id}: staged content missing for ${path}`);
        throw err;
      }
      const tempFile = await tempHandle.getFile();
      const targetParent = await resolveParent(root, path, true);
      const targetHandle = await targetParent.getFileHandle(baseName(path), { create: true });
      const writable = await targetHandle.createWritable();
      try {
        for await (const chunk of fileChunks(tempFile))
          await writable.write(chunk);
        await writable.close();
      } catch (err) {
        try {
          await writable.abort?.();
        } catch {}
        throw err;
      }
      try {
        await removeFileAt(root, tmp);
      } catch {}
    },
    async discardStage(token) {
      const tmp = joinPath(INTERNAL_TMP, token);
      try {
        await removeFileAt(root, tmp);
      } catch {}
    },
    async preserve(path, entry) {
      if (entry.type === "dir")
        return;
      await ensureInternalRoot();
      const trashPath = joinPath(joinPath(INTERNAL_TRASH, entry.hash), path);
      const existing = await replica.inspect(trashPath).catch(() => null);
      if (existing !== null && existing.hash === entry.hash)
        return;
      const token = await replica.stageChunks(trashPath, replica.readChunks(path), entry.hash);
      try {
        await replica.commitStage(token, trashPath, entry.mode, existing);
      } catch (err) {
        try {
          await replica.discardStage(token);
        } catch {}
        throw err;
      }
    },
    async listTrash() {
      if (!await validateInternalRootIfPresent())
        return [];
      let trashDir;
      try {
        trashDir = await resolveDir(root, INTERNAL_TRASH, false);
      } catch (err) {
        if (isNotFound(err))
          return [];
        throw err;
      }
      const out = [];
      const walk = async (dir, hash, rel) => {
        for await (const [name, handle] of dir.entries()) {
          if (handle.kind === "directory") {
            const nextHash = hash === "" ? name : hash;
            const nextRel = hash === "" ? "" : joinPath(rel, name);
            await walk(handle, nextHash, nextRel);
            continue;
          }
          if (hash === "")
            continue;
          const childRel = joinPath(rel, name);
          const fileHandle = handle;
          const { entry } = await hashFileStable(fileHandle, childRel);
          out.push({ hash, path: childRel, entry });
        }
      };
      await walk(trashDir, "", "");
      return out;
    },
    async removeTrash(hash, path) {
      if (!await validateInternalRootIfPresent())
        return;
      const full = joinPath(joinPath(INTERNAL_TRASH, hash), path);
      try {
        await removeFileAt(root, full);
      } catch (err) {
        if (!isNotFound(err))
          throw err;
      }
      let relDir = parentOf(full);
      while (relDir !== INTERNAL_TRASH && relDir.startsWith(INTERNAL_TRASH + "/")) {
        const parent = await resolveParent(root, relDir, false);
        const name = baseName(relDir);
        try {
          await parent.removeEntry(name, { recursive: false });
        } catch (err) {
          if (!isNotFound(err))
            break;
        }
        relDir = parentOf(relDir);
      }
    },
    async cleanup() {
      if (!await validateInternalRootIfPresent())
        return;
      try {
        const internalDir = await root.getDirectoryHandle(INTERNAL_ROOT, { create: false });
        await internalDir.removeEntry(baseName(INTERNAL_TMP), { recursive: true });
      } catch (err) {
        if (!isNotFound(err))
          throw err;
      }
    },
    async mkdir(path) {
      if (path === "")
        return;
      await resolveDir(root, path, true);
    },
    async remove(path, _type, expected) {
      if (expected !== undefined) {
        const fresh = await replica.inspect(path).catch(() => {
          return;
        });
        if (fresh === undefined)
          throw new SyncConcurrentError(`${id}: ${path} could not be inspected before removal`);
        if (!entryEqualForReplica(expected, fresh))
          throw new SyncConcurrentError(`${id}: ${path} changed before removal`);
      }
      const parent = await resolveParent(root, path, false);
      await parent.removeEntry(baseName(path), { recursive: false });
    },
    onDidChange(listener) {
      const Observer = globalThis.FileSystemObserver;
      if (typeof Observer !== "function")
        return null;
      try {
        const observer = new Observer(() => listener());
        observer.observe(root, { recursive: true });
        return () => {
          try {
            observer.disconnect();
          } catch {}
        };
      } catch {
        return null;
      }
    }
  };
  return replica;
}
function entryEqualForReplica(a, b) {
  if (a === null || a === undefined || b === null || b === undefined)
    return (a ?? null) === (b ?? null);
  if (a.type !== b.type)
    return false;
  if (a.type === "dir")
    return true;
  return a.hash === b.hash;
}
function isInternalPath(path) {
  return path.split("/")[0] === INTERNAL_ROOT;
}
async function removeFileAt(root, path) {
  const parent = await resolveParent(root, path, false);
  await parent.removeEntry(baseName(path), { recursive: false });
}
async function ensurePermission(handle, mode = "readwrite") {
  const anyHandle = handle;
  if (typeof anyHandle.queryPermission === "function") {
    const state = await anyHandle.queryPermission({ mode });
    if (state === "granted")
      return true;
  }
  if (typeof anyHandle.requestPermission === "function") {
    const state = await anyHandle.requestPermission({ mode });
    return state === "granted";
  }
  return true;
}
var HANDLE_DB = "tinyfs-fsa-handles";
var HANDLE_STORE = "handles";
function openHandleDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(HANDLE_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(HANDLE_STORE))
        req.result.createObjectStore(HANDLE_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function saveDirectoryHandle(key, handle) {
  const db = await openHandleDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE, "readwrite");
      tx.objectStore(HANDLE_STORE).put(handle, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
async function loadDirectoryHandle(key) {
  const db = await openHandleDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE, "readonly");
      const req = tx.objectStore(HANDLE_STORE).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}
var fsa_default = createFSAReplica;

//# debugId=8776142006734C7864756E2164756E21
//# sourceMappingURL=fsa.cjs.map
