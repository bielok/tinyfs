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

// src/sync.ts
var exports_sync = {};
__export(exports_sync, {
  IndexedDBStateStore: () => IndexedDBStateStore,
  MemoryStateStore: () => MemoryStateStore,
  SyncConcurrentError: () => SyncConcurrentError,
  SyncSafetyError: () => SyncSafetyError,
  SyncVerificationError: () => SyncVerificationError,
  createSyncEngine: () => createSyncEngine,
  createTinyFSReplica: () => createTinyFSReplica,
  default: () => sync_default,
  planSync: () => planSync,
  pruneTrash: () => pruneTrash,
  restoreFromTrash: () => restoreFromTrash,
  sha256Hex: () => sha256Hex,
  trashPathFor: () => trashPathFor
});
module.exports = __toCommonJS(exports_sync);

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
async function sha256Hex(data) {
  const digest = await crypto.subtle.digest("SHA-256", data);
  const bytes = new Uint8Array(digest);
  let out = "";
  for (let i = 0;i < bytes.length; i++)
    out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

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

// src/sync.ts
class MemoryStateStore {
  state = null;
  constructor(initial) {
    this.state = initial ?? null;
  }
  async load() {
    return this.state;
  }
  async save(state) {
    this.state = JSON.parse(JSON.stringify(state));
  }
}

class IndexedDBStateStore {
  dbName;
  key;
  constructor(dbName, key = "state") {
    this.dbName = dbName;
    this.key = key;
  }
  async open() {
    return await new Promise((resolve, reject) => {
      const req = indexedDB.open(this.dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("sync"))
          db.createObjectStore("sync");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error("IndexedDB blocked"));
    });
  }
  async load() {
    const db = await this.open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("sync", "readonly");
        const req = tx.objectStore("sync").get(this.key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  }
  async save(state) {
    const db = await this.open();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction("sync", "readwrite");
        tx.objectStore("sync").put(state, this.key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }
}
var localLocks = new Map;
async function withExclusiveLock(name, fn) {
  const locks = globalThis.navigator?.locks;
  if (locks !== undefined && typeof locks.request === "function")
    return await locks.request(name, { mode: "exclusive" }, fn);
  const prev = localLocks.get(name) ?? Promise.resolve();
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  const next = prev.then(() => gate);
  localLocks.set(name, next);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (localLocks.get(name) === next)
      localLocks.delete(name);
  }
}
var INTERNAL_ROOT = ".tinyfs-sync";
var INTERNAL_TMP = ".tinyfs-sync/tmp";
var INTERNAL_TRASH = ".tinyfs-sync/trash";
var INTERNAL_OWNER = ".tinyfs-sync/owner";
var INTERNAL_MAGIC = "tinyfs-sync-internal-v1";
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
function depthOf(path) {
  let d = 0;
  for (let i = 0;i < path.length; i++)
    if (path.charCodeAt(i) === 47)
      d++;
  return d;
}
function isInternalPath(path) {
  return path.split("/")[0] === INTERNAL_ROOT;
}
function validateRelativePath(path) {
  if (path === "" || path.startsWith("/") || path.endsWith("/") || path.includes("//") || path.includes("\x00"))
    throw new SyncSafetyError(`invalid relative path ${JSON.stringify(path)}`);
  for (const part of path.split("/"))
    if (part === "" || part === "." || part === "..")
      throw new SyncSafetyError(`invalid relative path ${JSON.stringify(path)}`);
  if (isInternalPath(path))
    throw new SyncSafetyError(`refusing to restore into internal path ${JSON.stringify(path)}`);
}
function trashPathFor(hash, path) {
  return joinPath(joinPath(INTERNAL_TRASH, hash), path);
}
async function restoreFromTrash(replica, item, destPath) {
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
  if (existing !== null) {
    if (existing.type === "dir")
      throw new SyncSafetyError(`cannot restore file over directory: ${target}`);
    await replica.preserve(target, existing);
  }
  const token = await replica.stageChunks(target, replica.readChunks(srcPath), item.hash);
  try {
    await replica.commitStage(token, target, item.entry.mode, existing);
  } catch (err) {
    try {
      await replica.discardStage(token);
    } catch {}
    throw err;
  }
  const check = await replica.inspect(target);
  if (check === null || check.hash !== item.hash)
    throw new SyncVerificationError(`restored file failed verification: ${target}`);
}
async function pruneTrash(replica, retention) {
  const items = await replica.listTrash();
  if (items.length === 0)
    return 0;
  const sorted = items.slice().sort((a, b) => b.entry.mtimeMs - a.entry.mtimeMs);
  const remove = new Map;
  const now = Date.now();
  if (retention.maxAgeMs !== undefined) {
    for (const item of sorted)
      if (now - item.entry.mtimeMs > retention.maxAgeMs)
        remove.set(`${item.hash}\x00${item.path}`, item);
  }
  if (retention.keep !== undefined) {
    for (let i = Math.max(0, retention.keep);i < sorted.length; i++) {
      const item = sorted[i];
      remove.set(`${item.hash}\x00${item.path}`, item);
    }
  }
  for (const item of remove.values())
    await replica.removeTrash(item.hash, item.path);
  return remove.size;
}
function entryEqual(a, b) {
  if (a === undefined || b === undefined)
    return a === b;
  if (a.type !== b.type)
    return false;
  if (a.type === "dir")
    return true;
  return a.hash === b.hash;
}
function findExistingConflictCopy(path, hash, manifests) {
  const dir = parentOf(path);
  const name = baseName(path);
  const prefix = `${name}.sync-conflict-`;
  for (const m of manifests) {
    for (const [k, e] of m) {
      if (parentOf(k) === dir && baseName(k).startsWith(prefix) && e.type !== "dir" && e.hash === hash)
        return k;
    }
  }
  return;
}
function conflictPath(path, hash, taken) {
  const dir = parentOf(path);
  const name = baseName(path);
  const tag = hash.slice(0, 8) || "conflict";
  let candidate = joinPath(dir, `${name}.sync-conflict-${tag}`);
  let n = 1;
  while (taken.has(candidate))
    candidate = joinPath(dir, `${name}.sync-conflict-${tag}-${n++}`);
  return candidate;
}
function planSync(base, local, remote, opts) {
  const includeSymlinks = opts?.includeSymlinks ?? false;
  const desired = new Map;
  const sources = new Map;
  const conflicts = [];
  const paths = new Set;
  const taken = new Set;
  for (const p of base.keys())
    paths.add(p);
  for (const p of local.keys())
    paths.add(p);
  for (const p of remote.keys())
    paths.add(p);
  for (const p of paths)
    taken.add(p);
  const sorted = Array.from(paths).sort((a, b) => depthOf(a) - depthOf(b) || a.localeCompare(b));
  const put = (path, entry, side, sourcePath = path) => {
    desired.set(path, entry);
    if (side !== undefined)
      sources.set(path, { side, path: sourcePath });
  };
  for (const p of sorted) {
    const b = base.get(p);
    const l = local.get(p);
    const r = remote.get(p);
    if (!includeSymlinks && (l?.type === "symlink" || r?.type === "symlink" || b?.type === "symlink"))
      continue;
    const lChanged = !entryEqual(l, b);
    const rChanged = !entryEqual(r, b);
    if (!lChanged && !rChanged) {
      if (b !== undefined) {
        if (l !== undefined && entryEqual(l, b))
          put(p, b, "local", p);
        else if (r !== undefined && entryEqual(r, b))
          put(p, b, "remote", p);
        else
          put(p, b);
      }
      continue;
    }
    if (lChanged && !rChanged) {
      if (l !== undefined)
        put(p, l, "local", p);
      continue;
    }
    if (!lChanged && rChanged) {
      if (r !== undefined)
        put(p, r, "remote", p);
      continue;
    }
    if (entryEqual(l, r)) {
      if (l !== undefined)
        put(p, l, "local", p);
      continue;
    }
    if (l === undefined && r !== undefined) {
      put(p, r, "remote", p);
      continue;
    }
    if (r === undefined && l !== undefined) {
      put(p, l, "local", p);
      continue;
    }
    if (l.type === "dir" && r.type === "dir") {
      put(p, l, "local", p);
      continue;
    }
    if (l.type === "dir" || r.type === "dir") {
      const localIsDir = l.type === "dir";
      if (localIsDir) {
        put(p, l, "local", p);
        const copy = findExistingConflictCopy(p, r.hash, [local, remote, base]) ?? conflictPath(p, r.hash, taken);
        taken.add(copy);
        put(copy, r, "remote", p);
        conflicts.push({ path: p, copy });
      } else {
        put(p, r, "remote", p);
        const copy = findExistingConflictCopy(p, l.hash, [local, remote, base]) ?? conflictPath(p, l.hash, taken);
        taken.add(copy);
        put(copy, l, "local", p);
        conflicts.push({ path: p, copy });
      }
      continue;
    }
    if (l.type === "symlink" || r.type === "symlink") {}
    put(p, l, "local", p);
    const copy = findExistingConflictCopy(p, r.hash, [local, remote, base]) ?? conflictPath(p, r.hash, taken);
    taken.add(copy);
    put(copy, r, "remote", p);
    conflicts.push({ path: p, copy });
  }
  const desiredPaths = Array.from(desired.keys()).sort((a, b) => depthOf(a) - depthOf(b));
  for (const p of desiredPaths) {
    const entry = desired.get(p);
    if (entry.type === "dir")
      continue;
    let parent = parentOf(p);
    let blocked = false;
    while (parent !== "") {
      const pe = desired.get(parent);
      if (pe !== undefined && pe.type !== "dir") {
        blocked = true;
        break;
      }
      parent = parentOf(parent);
    }
    if (blocked) {
      desired.delete(p);
      sources.delete(p);
    }
  }
  for (const p of Array.from(desired.keys())) {
    const entry = desired.get(p);
    if (entry.type === "dir")
      continue;
    let parent = parentOf(p);
    while (parent !== "") {
      if (!desired.has(parent)) {
        const fromSide = local.get(parent)?.type === "dir" ? local.get(parent) : remote.get(parent)?.type === "dir" ? remote.get(parent) : base.get(parent)?.type === "dir" ? base.get(parent) : undefined;
        desired.set(parent, fromSide ?? {
          type: "dir",
          size: 0,
          mtimeMs: 0,
          mode: 493,
          hash: ""
        });
      }
      parent = parentOf(parent);
    }
  }
  return { desired, conflicts, sources };
}
function validateDesired(desired, replicas) {
  for (const replica of replicas) {
    const c = replica.constraints ?? {};
    const caseSensitive = c.caseSensitive ?? true;
    const normalizeUnicode = c.normalizeUnicode ?? !caseSensitive;
    const maxNameBytes = c.maxNameBytes ?? 255;
    const seen = new Map;
    for (const path of desired.keys()) {
      if (path === "" || path.startsWith("/") || path.endsWith("/") || path.includes("//") || path.includes("\x00"))
        throw new SyncSafetyError(`${replica.id}: invalid path ${JSON.stringify(path)}`);
      for (const part of path.split("/")) {
        if (part === "" || part === "." || part === "..")
          throw new SyncSafetyError(`${replica.id}: invalid path ${JSON.stringify(path)}`);
        if (new TextEncoder().encode(part).length > maxNameBytes)
          throw new SyncSafetyError(`${replica.id}: name too long: ${JSON.stringify(path)}`);
      }
      if (c.windowsNames) {
        for (const part of path.split("/")) {
          if (/[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part))
            throw new SyncSafetyError(`${replica.id}: name is not valid on Windows: ${JSON.stringify(path)}`);
          const stem = part.split(".")[0].toUpperCase();
          if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem))
            throw new SyncSafetyError(`${replica.id}: reserved Windows name: ${JSON.stringify(path)}`);
        }
      }
      let key = path;
      if (normalizeUnicode)
        key = key.normalize("NFD");
      if (!caseSensitive) {
        key = key.toUpperCase().toLowerCase();
      }
      const prev = seen.get(key);
      if (prev !== undefined && prev !== path)
        throw new SyncSafetyError(`${replica.id}: paths collide on this filesystem: ${JSON.stringify(prev)} and ${JSON.stringify(path)}`);
      seen.set(key, path);
    }
  }
}
function planSide(current, desired) {
  const ops = [];
  for (const [path, want] of desired) {
    const have = current.get(path);
    if (entryEqual(have, want))
      continue;
    if (want.type === "dir")
      ops.push({ path, kind: "mkdir", entry: want, current: have });
    else
      ops.push({ path, kind: "write", entry: want, current: have });
  }
  for (const [path, have] of current) {
    if (!desired.has(path))
      ops.push({ path, kind: "delete", entry: have, current: have });
  }
  return ops;
}
function stateToManifest(base) {
  const m = new Map;
  for (const [k, v] of Object.entries(base))
    m.set(k, { ...v });
  return m;
}
function manifestToRecord(m) {
  const out = {};
  for (const [k, v] of m)
    out[k] = { ...v };
  return out;
}
function cacheToRecord(c) {
  const out = {};
  for (const [k, v] of c)
    out[k] = { ...v };
  return out;
}
function recordToCache(r) {
  const c = new Map;
  for (const [k, v] of Object.entries(r ?? {}))
    c.set(k, { ...v });
  return c;
}
function createSyncEngine(opts) {
  const stateStore = opts.state ?? new MemoryStateStore;
  const excludes = opts.exclude ?? [".git"];
  const includeSymlinks = opts.includeSymlinks ?? false;
  const useTrash = opts.trash ?? true;
  const lockName = opts.lockName ?? `tinyfs-sync:${opts.local.id}:${opts.remote.id}`;
  if (opts.local.id === opts.remote.id)
    throw new SyncSafetyError("sync replicas must have distinct ids");
  const isExcluded = (path) => {
    if (isInternalPath(path))
      return true;
    for (const ex of excludes) {
      const e = ex.replace(/^\/+|\/+$/g, "");
      if (e === "")
        continue;
      if (path === e || path.startsWith(e + "/") || path.split("/").includes(e))
        return true;
    }
    return false;
  };
  const freshEntry = async (replica, path) => {
    const e = await replica.inspect(path);
    if (e !== null && e.type === "file" && e.hash === "")
      throw new Error(`replica ${replica.id} returned unhashed entry for ${path}`);
    return e;
  };
  const revalidate = async (replica, scanned, path) => {
    const before = scanned.get(path) ?? null;
    const now = await freshEntry(replica, path);
    if (!entryEqual(before ?? undefined, now ?? undefined))
      throw new SyncConcurrentError(`${replica.id}: ${path} changed during sync (was ${before?.hash ?? "absent"}, now ${now?.hash ?? "absent"})`);
  };
  const doSync = async (refreshCaches = false) => {
    await opts.local.cleanup?.();
    await opts.remote.cleanup?.();
    const prev = await stateStore.load();
    const base = stateToManifest(prev?.base ?? {});
    const localCache = refreshCaches ? new Map : recordToCache(prev?.caches?.[opts.local.id]);
    const remoteCache = refreshCaches ? new Map : recordToCache(prev?.caches?.[opts.remote.id]);
    const local = await opts.local.scan(localCache, isExcluded);
    const remote = await opts.remote.scan(remoteCache, isExcluded);
    if (!includeSymlinks) {
      const dropSymlinks = (m) => {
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
    for (const [p, e] of desired) {
      if (e.type === "symlink")
        throw new SyncSafetyError(`sync: symlink entries are not supported yet: ${p}`);
    }
    const sides = [
      {
        replica: opts.local,
        other: opts.remote,
        current: local,
        otherM: remote,
        ops: planSide(local, desired),
        writes: [],
        deletes: []
      },
      {
        replica: opts.remote,
        other: opts.local,
        current: remote,
        otherM: local,
        ops: planSide(remote, desired),
        writes: [],
        deletes: []
      }
    ];
    const stages = [];
    const preserved = [];
    try {
      for (const side of sides) {
        for (const op of side.ops) {
          if (op.kind !== "write")
            continue;
          const want = op.entry;
          const src = plan.sources.get(op.path);
          if (src === undefined)
            throw new SyncSafetyError(`sync: no source for ${op.path}`);
          const sourceReplica = src.side === "local" ? opts.local : opts.remote;
          const token = await side.replica.stageChunks(op.path, sourceReplica.readChunks(src.path), want.hash);
          stages.push({ replica: side.replica, token, path: op.path, mode: want.mode });
        }
      }
      const tokenFor = new Map;
      for (const s of stages)
        tokenFor.set(`${s.replica.id}\x00${s.path}`, s.token);
      for (const side of sides) {
        const replica = side.replica;
        const toPreserve = [];
        const toDelete = side.ops.filter((o) => o.kind === "delete").sort((a, b) => depthOf(b.path) - depthOf(a.path) || a.path.localeCompare(b.path));
        for (const op of side.ops) {
          if (op.kind === "write")
            toPreserve.push(op.path);
          else if (op.kind === "mkdir" && op.current !== undefined && op.current.type !== "dir")
            toPreserve.push(op.path);
        }
        for (const op of toDelete) {
          if (op.entry.type !== "dir")
            toPreserve.push(op.path);
        }
        const uniquePreserve = Array.from(new Set(toPreserve));
        for (const path of uniquePreserve) {
          const currentEntry = side.current.get(path);
          if (currentEntry === undefined || currentEntry.type === "dir")
            continue;
          await revalidate(replica, side.current, path);
          if (useTrash) {
            await replica.preserve(path, currentEntry);
            preserved.push(`${replica.id}:${path}`);
          }
        }
        for (const op of toDelete)
          await revalidate(replica, side.current, op.path);
        for (const op of side.ops)
          if (op.kind === "mkdir" && op.current === undefined)
            await revalidate(replica, side.current, op.path);
        for (const op of toDelete) {
          if (op.entry.type !== "dir")
            await revalidate(replica, side.current, op.path);
          await replica.remove(op.path, op.entry.type, op.entry ?? null);
          side.deletes.push(op.path);
        }
        const mkdirs = side.ops.filter((o) => o.kind === "mkdir").sort((a, b) => depthOf(a.path) - depthOf(b.path) || a.path.localeCompare(b.path));
        for (const op of mkdirs) {
          if (op.current !== undefined && op.current.type !== "dir") {
            await revalidate(replica, side.current, op.path);
            await replica.remove(op.path, op.current.type, op.current);
          }
          await replica.mkdir(op.path);
          side.writes.push(op.path + "/");
        }
        const writes = side.ops.filter((o) => o.kind === "write").sort((a, b) => depthOf(a.path) - depthOf(b.path) || a.path.localeCompare(b.path));
        for (const op of writes) {
          const currentEntry = op.current;
          let expectedTarget = currentEntry ?? null;
          if (currentEntry !== undefined && currentEntry.type === "dir") {
            await revalidate(replica, side.current, op.path);
            await replica.remove(op.path, "dir", currentEntry);
            expectedTarget = null;
          } else {
            await revalidate(replica, side.current, op.path);
          }
          const token = tokenFor.get(`${replica.id}\x00${op.path}`);
          if (token === undefined)
            throw new SyncVerificationError(`missing staged content for ${op.path}`);
          await replica.commitStage(token, op.path, op.entry.mode, expectedTarget);
          if (replica.setMode !== undefined)
            await replica.setMode(op.path, op.entry.mode);
          if (replica.setTimes !== undefined)
            await replica.setTimes(op.path, op.entry.mtimeMs);
          side.writes.push(op.path);
          const si = stages.findIndex((s) => s.replica === replica && s.token === token);
          if (si >= 0)
            stages.splice(si, 1);
        }
      }
      for (const side of sides) {
        const touched = new Set;
        for (const op of side.ops)
          touched.add(op.path);
        for (const path of touched) {
          const want = desired.get(path);
          const got = await freshEntry(side.replica, path);
          if (!entryEqual(want, got ?? undefined))
            throw new SyncVerificationError(`${side.replica.id}: ${path} failed verification (wanted ${want?.type}:${want?.hash ?? ""}, got ${got?.type ?? "absent"}:${got?.hash ?? ""})`);
        }
      }
      const finalState = {
        base: manifestToRecord(desired),
        caches: {
          [opts.local.id]: cacheToRecord(localCache),
          [opts.remote.id]: cacheToRecord(remoteCache)
        }
      };
      await stateStore.save(finalState);
      if (opts.trashRetention !== undefined) {
        for (const replica of [opts.local, opts.remote]) {
          try {
            await pruneTrash(replica, opts.trashRetention);
          } catch (err) {
            opts.onError?.(err);
          }
        }
      }
      return {
        localWrites: sides[0].writes,
        remoteWrites: sides[1].writes,
        localDeletes: sides[0].deletes,
        remoteDeletes: sides[1].deletes,
        conflicts: plan.conflicts,
        preserved
      };
    } finally {
      for (const s of stages) {
        try {
          await s.replica.discardStage(s.token);
        } catch {}
      }
      await opts.local.cleanup?.().catch(() => {});
      await opts.remote.cleanup?.().catch(() => {});
    }
  };
  let chain = Promise.resolve();
  const sync = () => {
    const run = chain.then(() => withExclusiveLock(lockName, async () => {
      let lastError;
      for (let attempt = 0;attempt < 3; attempt++) {
        try {
          return await doSync(attempt > 0);
        } catch (err) {
          lastError = err;
          if (err instanceof SyncConcurrentError && attempt < 2)
            continue;
          throw err;
        }
      }
      throw lastError;
    }));
    chain = run.then(() => {
      return;
    }, () => {
      return;
    });
    return run;
  };
  let stopAuto = null;
  const stop = () => {
    if (stopAuto !== null) {
      stopAuto();
      stopAuto = null;
    }
  };
  const startAuto = (autoOpts) => {
    stop();
    const pollMs = autoOpts?.pollMs ?? 5000;
    const debounceMs = autoOpts?.debounceMs ?? 150;
    const unsubs = [];
    let timer = null;
    let stopped = false;
    let running = false;
    let pending = false;
    const runAuto = async () => {
      if (stopped)
        return;
      if (running) {
        pending = true;
        return;
      }
      running = true;
      try {
        await sync();
      } catch (err) {
        opts.onError?.(err);
      } finally {
        running = false;
        if (pending && !stopped) {
          pending = false;
          trigger();
        }
      }
    };
    const trigger = () => {
      if (stopped || timer !== null)
        return;
      timer = setTimeout(() => {
        timer = null;
        runAuto();
      }, debounceMs);
    };
    const unLocal = opts.local.onDidChange?.(trigger);
    if (unLocal)
      unsubs.push(unLocal);
    const unRemote = opts.remote.onDidChange?.(trigger);
    if (unRemote)
      unsubs.push(unRemote);
    const interval = setInterval(trigger, pollMs);
    unsubs.push(() => clearInterval(interval));
    stopAuto = () => {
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
function tinyfsAbs(root, rel) {
  if (root === "/")
    return rel === "" ? "/" : "/" + rel;
  return rel === "" ? root : root + "/" + rel;
}
function createTinyFSReplica(tfs, root = "/", id = "tinyfs") {
  const abs = (p) => tinyfsAbs(root, p);
  const encoder = new TextEncoder;
  const decoder = new TextDecoder;
  const CHUNK_SIZE = 256 * 1024;
  let tokenCounter = 0;
  const statRaw = async (rel) => {
    const sb = { size: 0, mode: 0, nlink: 0 };
    return await tfs.lstat(abs(rel), sb) === 0 ? sb : null;
  };
  const toEntry = (sb) => {
    const typeBits = sb.mode & 61440 /* TYPE_MASK */;
    const type = typeBits === 16384 /* TYPE_DIR */ ? "dir" : typeBits === 40960 /* TYPE_LINK */ ? "symlink" : "file";
    return {
      type,
      size: sb.size,
      mtimeMs: sb.mtimeMs ?? 0,
      mode: sb.mode & 4095,
      hash: "",
      ino: sb.ino,
      version: sb.version
    };
  };
  const sameStat = (a, b) => a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.version === b.version;
  const readStable = async (rel) => {
    for (let attempt = 0;attempt < 4; attempt++) {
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
  const hashPathStable = async (rel) => {
    for (let attempt = 0;attempt < 4; attempt++) {
      const before = await statRaw(rel);
      if (before === null)
        throw new SyncConcurrentError(`${id}: ${rel} disappeared while hashing`);
      const fd = await tfs.open(abs(rel), 0 /* READ */);
      if (fd < 0)
        throw new SyncConcurrentError(`${id}: cannot open ${rel}`);
      const hash = new Sha256;
      const buf = new Uint8Array(CHUNK_SIZE);
      try {
        while (true) {
          const n = await tfs.read(fd, buf, CHUNK_SIZE);
          if (n < 0)
            throw new SyncConcurrentError(`${id}: cannot read ${rel}`);
          if (n === 0)
            break;
          hash.update(buf.subarray(0, n));
        }
      } finally {
        tfs.close(fd);
      }
      const after = await statRaw(rel);
      if (after !== null && sameStat(before, after))
        return { hash: hash.digestHex(), sb: after };
    }
    throw new SyncConcurrentError(`${id}: ${rel} kept changing while hashing`);
  };
  const ensureParents = async (rel) => {
    const parent = parentOf(rel);
    if (parent !== "")
      await replica.mkdir(parent);
  };
  const removeInternalTree = async (rel) => {
    const sb = await statRaw(rel);
    if (sb === null)
      return;
    if ((sb.mode & 61440 /* TYPE_MASK */) === 16384 /* TYPE_DIR */) {
      const entries = await tfs.readdir(abs(rel));
      if (Array.isArray(entries)) {
        for (const ent of entries)
          await removeInternalTree(joinPath(rel, ent.name));
      }
      await tfs.rmdir(abs(rel));
    } else {
      await tfs.unlink(abs(rel));
    }
  };
  const ensureInternalRoot = async () => {
    const rootSb = await statRaw(INTERNAL_ROOT);
    if (rootSb === null) {
      await tfs.mkdir(abs(INTERNAL_ROOT));
    } else if ((rootSb.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */) {
      throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} exists and is not a directory`);
    }
    const owner = await tfs.readFile(abs(INTERNAL_OWNER));
    if (owner !== null) {
      if (decoder.decode(owner) !== INTERNAL_MAGIC)
        throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} exists but is not owned by tinyfs sync`);
      return;
    }
    const entries = await tfs.readdir(abs(INTERNAL_ROOT));
    if (!Array.isArray(entries) || entries.length > 0)
      throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} already exists without a tinyfs sync marker`);
    if (await tfs.writeFile(abs(INTERNAL_OWNER), encoder.encode(INTERNAL_MAGIC)) !== 0)
      throw new SyncSafetyError(`${id}: cannot create sync marker`);
  };
  const validateInternalRootIfPresent = async () => {
    const rootSb = await statRaw(INTERNAL_ROOT);
    if (rootSb === null)
      return false;
    if ((rootSb.mode & 61440 /* TYPE_MASK */) !== 16384 /* TYPE_DIR */)
      throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} exists and is not a directory`);
    const owner = await tfs.readFile(abs(INTERNAL_OWNER));
    if (owner === null) {
      const entries = await tfs.readdir(abs(INTERNAL_ROOT));
      if (!Array.isArray(entries) || entries.length > 0)
        throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} already exists without a tinyfs sync marker`);
      return false;
    }
    if (decoder.decode(owner) !== INTERNAL_MAGIC)
      throw new SyncSafetyError(`${id}: ${INTERNAL_ROOT} exists but is not owned by tinyfs sync`);
    return true;
  };
  const replica = {
    id,
    constraints: { caseSensitive: true, normalizeUnicode: false, windowsNames: false },
    async scan(cache, exclude) {
      const manifest = new Map;
      const seen = new Set;
      const walk = async (rel) => {
        const entries = await tfs.readdir(abs(rel));
        if (!Array.isArray(entries))
          return;
        for (const ent of entries) {
          const childRel = joinPath(rel, ent.name);
          if (isInternalPath(childRel) || exclude(childRel))
            continue;
          const sb = await statRaw(childRel);
          if (sb === null)
            continue;
          const entry = toEntry(sb);
          if (entry.type === "dir") {
            manifest.set(childRel, entry);
            await walk(childRel);
            continue;
          }
          if (entry.type === "symlink") {
            const target = await tfs.readlink(abs(childRel));
            entry.hash = await sha256Hex(encoder.encode(target ?? ""));
            manifest.set(childRel, entry);
            continue;
          }
          const cached = cache.get(childRel);
          if (cached !== undefined && cached.size === entry.size && cached.mtimeMs === entry.mtimeMs && cached.version === sb.version && cached.ctimeMs === sb.ctimeMs && cached.ino === sb.ino) {
            entry.hash = cached.hash;
          } else {
            const { hash, sb: after } = await hashPathStable(childRel);
            entry.size = after.size;
            entry.mtimeMs = after.mtimeMs ?? 0;
            entry.hash = hash;
            entry.ino = after.ino;
            entry.version = after.version;
            cache.set(childRel, {
              size: entry.size,
              mtimeMs: entry.mtimeMs,
              hash,
              version: after.version,
              ctimeMs: after.ctimeMs,
              ino: after.ino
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
    async inspect(path) {
      const sb = await statRaw(path);
      if (sb === null)
        return null;
      const entry = toEntry(sb);
      if (entry.type === "symlink") {
        const target = await tfs.readlink(abs(path));
        entry.hash = await sha256Hex(encoder.encode(target ?? ""));
        return entry;
      }
      if (entry.type === "file") {
        const { hash, sb: after } = await hashPathStable(path);
        entry.size = after.size;
        entry.mtimeMs = after.mtimeMs ?? 0;
        entry.hash = hash;
        entry.ino = after.ino;
        entry.version = after.version;
      }
      return entry;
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
      const before = await statRaw(path);
      if (before === null)
        throw new SyncConcurrentError(`${id}: ${path} disappeared while reading`);
      if ((before.mode & 61440 /* TYPE_MASK */) !== 32768 /* TYPE_FILE */)
        throw new SyncConcurrentError(`${id}: ${path} is not a regular file`);
      const fd = await tfs.open(abs(path), 0 /* READ */);
      if (fd < 0)
        throw new SyncConcurrentError(`${id}: cannot open ${path}`);
      try {
        const buf = new Uint8Array(CHUNK_SIZE);
        while (true) {
          const n = await tfs.read(fd, buf, CHUNK_SIZE);
          if (n < 0)
            throw new SyncConcurrentError(`${id}: cannot read ${path}`);
          if (n === 0)
            break;
          yield buf.slice(0, n);
        }
      } finally {
        tfs.close(fd);
      }
      const after = await statRaw(path);
      if (after === null || !sameStat(before, after))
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
      const tmpRel = joinPath(INTERNAL_TMP, token);
      await ensureParents(tmpRel);
      const fd = await tfs.open(abs(tmpRel), 64 /* CREATE */ | 128 /* EXCLUSIVE */ | 1 /* WRITE */);
      if (fd < 0)
        throw new Error(`${id}: cannot stage ${path}`);
      const hasher = new Sha256;
      try {
        for await (const chunk of chunks) {
          hasher.update(chunk);
          let offset = 0;
          while (offset < chunk.length) {
            const n = await tfs.write(fd, chunk.subarray(offset), chunk.length - offset);
            if (n <= 0)
              throw new Error(`${id}: cannot write staged data for ${path}`);
            offset += n;
          }
        }
      } catch (err) {
        tfs.close(fd);
        try {
          await tfs.unlink(abs(tmpRel));
        } catch {}
        throw err;
      }
      tfs.close(fd);
      const got = hasher.digestHex();
      if (got !== hash) {
        try {
          await tfs.unlink(abs(tmpRel));
        } catch {}
        throw new SyncConcurrentError(`${id}: staged content hash mismatch for ${path} (expected ${hash}, got ${got})`);
      }
      return token;
    },
    async commitStage(token, path, mode, expected) {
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
      const ret = await tfs.renameChecked(abs(tmpRel), abs(path), tmpSb.ino, tmpSb.version, expIno, expVer);
      if (ret === -2)
        throw new SyncConcurrentError(`${id}: ${path} changed before commit`);
      if (ret !== 0)
        throw new SyncConcurrentError(`${id}: cannot commit ${path}`);
      if (mode !== undefined)
        await tfs.chmod(abs(path), mode);
    },
    async discardStage(token) {
      const tmpRel = joinPath(INTERNAL_TMP, token);
      if (await statRaw(tmpRel) !== null)
        await tfs.unlink(abs(tmpRel));
    },
    async preserve(path, entry) {
      if (entry.type === "dir")
        return;
      await ensureInternalRoot();
      const trashRel = joinPath(joinPath(INTERNAL_TRASH, entry.hash), path);
      let existingEntry = null;
      const existingSb = await statRaw(trashRel);
      if (existingSb !== null) {
        const existing = await hashPathStable(trashRel);
        if (existing.hash === entry.hash)
          return;
        existingEntry = {
          ...toEntry(existing.sb),
          hash: existing.hash,
          ino: existing.sb.ino,
          version: existing.sb.version
        };
      }
      const token = await replica.stageChunks(trashRel, replica.readChunks(path), entry.hash);
      try {
        await replica.commitStage(token, trashRel, entry.mode, existingEntry);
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
      if (await statRaw(INTERNAL_TRASH) === null)
        return [];
      const out = [];
      const walk = async (dirRel, hash, rel) => {
        const entries = await tfs.readdir(abs(dirRel));
        if (!Array.isArray(entries))
          return;
        for (const ent of entries) {
          const childRel = joinPath(dirRel, ent.name);
          const sb = await statRaw(childRel);
          if (sb === null)
            continue;
          if ((sb.mode & 61440 /* TYPE_MASK */) === 16384 /* TYPE_DIR */) {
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
            entry: { ...toEntry(after), hash: fileHash }
          });
        }
      };
      await walk(INTERNAL_TRASH, "", "");
      return out;
    },
    async removeTrash(hash, path) {
      if (!await validateInternalRootIfPresent())
        return;
      const full = joinPath(joinPath(INTERNAL_TRASH, hash), path);
      if (await statRaw(full) !== null)
        await tfs.unlink(abs(full));
      let relDir = parentOf(full);
      while (relDir !== INTERNAL_TRASH && relDir.startsWith(INTERNAL_TRASH + "/")) {
        if (await statRaw(relDir) === null)
          break;
        if (await tfs.rmdir(abs(relDir)) !== 0)
          break;
        relDir = parentOf(relDir);
      }
    },
    async cleanup() {
      if (!await validateInternalRootIfPresent())
        return;
      await removeInternalTree(INTERNAL_TMP);
    },
    async mkdir(path) {
      if (path === "")
        return;
      const parent = parentOf(path);
      if (parent !== "")
        await replica.mkdir(parent);
      const sb = await statRaw(path);
      if (sb !== null) {
        if ((sb.mode & 61440 /* TYPE_MASK */) === 16384 /* TYPE_DIR */)
          return;
        throw new SyncConcurrentError(`${id}: ${path} exists as a non-directory`);
      }
      if (await tfs.mkdir(abs(path)) !== 0) {
        const sb2 = await statRaw(path);
        if (sb2 !== null && (sb2.mode & 61440 /* TYPE_MASK */) === 16384 /* TYPE_DIR */)
          return;
        throw new Error(`${id}: cannot mkdir ${path}`);
      }
    },
    async remove(path, type, expected) {
      if (expected !== undefined && expected !== null && expected.ino !== undefined && expected.version !== undefined) {
        const ret = type === "dir" ? await tfs.rmdirChecked(abs(path), expected.ino, expected.version) : await tfs.unlinkChecked(abs(path), expected.ino, expected.version);
        if (ret === -2)
          throw new SyncConcurrentError(`${id}: ${path} changed before removal`);
        if (ret !== 0) {
          const sb = await statRaw(path);
          if (sb !== null)
            throw new Error(`${id}: cannot remove ${type === "dir" ? "directory " : ""}${path}`);
        }
        return;
      }
      if (type === "dir") {
        const ret = await tfs.rmdir(abs(path));
        if (ret !== 0) {
          const sb = await statRaw(path);
          if (sb !== null)
            throw new Error(`${id}: cannot remove directory ${path} (not empty?)`);
        }
      } else {
        const ret = await tfs.unlink(abs(path));
        if (ret !== 0) {
          const sb = await statRaw(path);
          if (sb !== null)
            throw new Error(`${id}: cannot remove ${path}`);
        }
      }
    },
    async setMode(path, mode) {
      await tfs.chmod(abs(path), mode);
    },
    async setTimes(path, mtimeMs) {
      if (mtimeMs > 0)
        await tfs.utimes(abs(path), mtimeMs, mtimeMs);
    },
    onDidChange(listener) {
      return tfs.onChange(() => listener());
    }
  };
  return replica;
}
var sync_default = createSyncEngine;

//# debugId=B8A1BF8BDA618E8B64756E2164756E21
//# sourceMappingURL=sync.cjs.map
