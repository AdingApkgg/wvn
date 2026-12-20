// 浏览器端 Ren'Py 编译产物缓存（Plan B）：
// 首次启动后将 /renpy/common/*.rpyc/.rpymc 与本次会话编译的 bytecode-311.rpyb 存入宿主 Cache API，
// 下次启动在 callMain() 前灌回 MEMFS，与预编译共享 renpy.data（Plan A）无缝叠加。
const BUNDLE_MAGIC = [0x57, 0x56, 0x4e, 0x43]; // "WVNC"
export const MAX_RENPY_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_BUNDLE_ENTRIES = 512;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export const isUint8Array = value =>
  value instanceof Uint8Array || Object.prototype.toString.call(value) === '[object Uint8Array]';

function isSafeCommonRelPath(relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.startsWith('/') || relPath.includes('\\') || relPath.includes('\0')) {
    return false;
  }
  if (!relPath.endsWith('.rpyc') && !relPath.endsWith('.rpymc')) return false;
  const parts = relPath.split('/');
  return parts.every(part => part && part !== '.' && part !== '..');
}

export function encodeCommonBundle(entries) {
  if (!Array.isArray(entries) || !entries.length || entries.length > MAX_BUNDLE_ENTRIES) return null;
  const encoded = [];
  let total = 8; // magic(4) + count(4)
  for (const entry of entries) {
    if (!entry || !isSafeCommonRelPath(entry.relPath) || !isUint8Array(entry.bytes)) continue;
    const pathBytes = textEncoder.encode(entry.relPath);
    if (pathBytes.byteLength > 0xffff) continue;
    total += 2 + pathBytes.byteLength + 4 + entry.bytes.byteLength;
    if (total > MAX_RENPY_CACHE_BYTES) return null;
    encoded.push({ pathBytes, bytes: entry.bytes });
  }
  if (!encoded.length) return null;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out.set(BUNDLE_MAGIC, 0);
  dv.setUint32(4, encoded.length, true);
  let offset = 8;
  for (const item of encoded) {
    dv.setUint16(offset, item.pathBytes.byteLength, true);
    offset += 2;
    out.set(item.pathBytes, offset);
    offset += item.pathBytes.byteLength;
    dv.setUint32(offset, item.bytes.byteLength, true);
    offset += 4;
    out.set(item.bytes, offset);
    offset += item.bytes.byteLength;
  }
  return out;
}

export function decodeCommonBundle(buffer) {
  if (!isUint8Array(buffer) || buffer.byteLength < 8 || buffer.byteLength > MAX_RENPY_CACHE_BYTES) return null;
  for (let i = 0; i < 4; i++) if (buffer[i] !== BUNDLE_MAGIC[i]) return null;
  const dv = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const count = dv.getUint32(4, true);
  if (count === 0 || count > MAX_BUNDLE_ENTRIES) return null;
  const entries = [];
  let offset = 8;
  for (let i = 0; i < count; i++) {
    if (offset + 2 > buffer.byteLength) return null;
    const pathLen = dv.getUint16(offset, true);
    offset += 2;
    if (offset + pathLen + 4 > buffer.byteLength) return null;
    let relPath;
    try { relPath = textDecoder.decode(buffer.subarray(offset, offset + pathLen)); } catch { return null; }
    offset += pathLen;
    if (!isSafeCommonRelPath(relPath)) return null;
    const dataLen = dv.getUint32(offset, true);
    offset += 4;
    if (offset + dataLen > buffer.byteLength) return null;
    entries.push({ relPath, bytes: buffer.subarray(offset, offset + dataLen) });
    offset += dataLen;
  }
  if (offset !== buffer.byteLength) return null;
  return entries;
}

function fileExists(FS, path) {
  try {
    FS.stat(path);
    return true;
  } catch {
    return false;
  }
}

function ensureParentDir(FS, fullPath) {
  const slash = fullPath.lastIndexOf('/');
  if (slash <= 0) return;
  const dir = fullPath.slice(0, slash);
  if (typeof FS.mkdirTree === 'function') {
    FS.mkdirTree(dir);
    return;
  }
  const parts = dir.split('/').filter(Boolean);
  let current = '';
  for (const part of parts) {
    current += '/' + part;
    try { FS.mkdir(current); } catch (error) {
      if (error?.errno !== 20 && error?.code !== 'EEXIST') throw error;
    }
  }
}

export function applyRenpyCompileCache(module, cache) {
  const FS = module?.FS ?? globalThis.FS;
  if (!FS?.writeFile || !cache || typeof cache !== 'object') {
    return { commonApplied: 0, bytecodeApplied: false };
  }
  let commonApplied = 0;
  let bytecodeApplied = false;
  try {
    if (isUint8Array(cache.commonBundle) && cache.commonBundle.byteLength <= MAX_RENPY_CACHE_BYTES) {
      const entries = decodeCommonBundle(cache.commonBundle);
      if (entries) {
        for (const entry of entries) {
          const target = '/renpy/common/' + entry.relPath;
          // 预编译 renpy.data 内置的 .rpyc/.rpymc 优先，避免旧本地缓存覆盖新引擎。
          if (fileExists(FS, target)) continue;
          ensureParentDir(FS, target);
          FS.writeFile(target, entry.bytes.slice(), { canOwn: true });
          commonApplied++;
        }
      }
    }
    if (isUint8Array(cache.bytecode) && cache.bytecode.byteLength > 0 && cache.bytecode.byteLength <= MAX_RENPY_CACHE_BYTES) {
      const target = '/game/cache/bytecode-311.rpyb';
      ensureParentDir(FS, target);
      FS.writeFile(target, cache.bytecode.slice(), { canOwn: true });
      bytecodeApplied = true;
    }
  } catch {
    return { commonApplied, bytecodeApplied };
  }
  return { commonApplied, bytecodeApplied };
}

function collectCommonEntries(FS, dir, prefix, out) {
  let names;
  try { names = FS.readdir(dir); } catch { return; }
  for (const name of names) {
    if (name === '.' || name === '..') continue;
    const full = dir + '/' + name;
    const rel = prefix ? prefix + '/' + name : name;
    let stat;
    try { stat = FS.stat(full); } catch { continue; }
    if (FS.isDir?.(stat.mode)) {
      collectCommonEntries(FS, full, rel, out);
    } else if (rel.endsWith('.rpyc') || rel.endsWith('.rpymc')) {
      try {
        const bytes = FS.readFile(full);
        if (isUint8Array(bytes)) out.push({ relPath: rel, bytes });
      } catch { /* ignore unreadable transient file */ }
    }
  }
}

export const EXPORT_BYTECODE_PY = `
def _wvn_export_bytecode():
    import marshal, os, zlib
    import renpy
    script = renpy.game.script
    merged = dict(script.bytecode_oldcache) if script is not None else {}
    added = 0
    if script is not None:
        new_objs = getattr(script, '_wvn_bc_objs', None) or {}
        for k, code in list(new_objs.items()):
            if k not in merged:
                merged[k] = marshal.dumps(code)
                added += 1
    for k, code in list(renpy.python.py_compile_cache.items()):
        if k not in merged:
            merged[k] = marshal.dumps(code)
            added += 1
    if added == 0 and os.path.isfile('/game/cache/bytecode-311.rpyb'):
        return False
    if not merged:
        return False
    blob = zlib.compress(renpy.compat.pickle.dumps((renpy.script.BYTECODE_VERSION, merged)), 3)
    with open('/tmp/_wvn_bc_export.rpyb', 'wb') as f:
        f.write(blob)
    return True
try:
    result = _wvn_export_bytecode()
finally:
    del _wvn_export_bytecode
`;

export async function collectRenpyCompileCache(win, module, { needCommon = false, needBytecode = false } = {}) {
  try {
    const FS = module?.FS ?? globalThis.FS;
    if (!FS?.readdir || !FS?.readFile) return null;
    const out = {};
    if (needCommon) {
      const entries = [];
      collectCommonEntries(FS, '/renpy/common', '', entries);
      const bundle = encodeCommonBundle(entries);
      if (bundle) out.commonBundle = bundle;
    }
    if (needBytecode && typeof win?.renpy_exec === 'function') {
      const exported = await win.renpy_exec(EXPORT_BYTECODE_PY);
      if (exported === true && fileExists(FS, '/tmp/_wvn_bc_export.rpyb')) {
        let raw;
        try {
          raw = FS.readFile('/tmp/_wvn_bc_export.rpyb');
        } finally {
          try { FS.unlink?.('/tmp/_wvn_bc_export.rpyb'); } catch { /* ignore */ }
        }
        if (isUint8Array(raw) && raw.byteLength > 0 && raw.byteLength <= MAX_RENPY_CACHE_BYTES) {
          out.bytecode = raw.slice();
        }
      }
    }
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}
