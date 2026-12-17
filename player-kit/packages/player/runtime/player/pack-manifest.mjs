export const casOrigin = 'https://objects.wvn.invalid';
export const PACK_MANIFEST_FORMAT = 'wvn-pack-manifest-v1';
export const DEFAULT_PAGE_BYTES = 512 * 1024;
export const DEFAULT_SMALL_FILE_MAX_BYTES = 256 * 1024;
export const DEFAULT_BOOT_PACK_MAX_BYTES = 4 * 1024 * 1024;
export const DEFAULT_STREAM_PACK_MAX_BYTES = 16 * 1024 * 1024;
export const MAX_PACK_BYTES = 32 * 1024 * 1024;
export const MIN_PAGE_BYTES = 64 * 1024;
export const MAX_PAGE_BYTES = 4 * 1024 * 1024;
export const MAX_PACKS = 4096;
export const MAX_ENTRIES = 60000;
export const MAX_MANIFEST_BYTES = 32 * 1024 * 1024;
export const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

const SHA256 = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const LEGACY_VERSION = /^legacy-[a-f0-9]{24}$/;
const PACK_ID = /^[a-z0-9_-]{1,64}$/;
const MIME = /^[-\w!#$&^.+]+\/[-\w!#$&^.+]+(?:;[^\r\n]*)?$/;

function hasControlChar(value) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}
function validMime(value) {
  return typeof value === 'string' && value.length <= 512 && MIME.test(value) && !value.includes('\0');
}
function validVersionId(value) {
  return typeof value === 'string' && (UUID.test(value) || LEGACY_VERSION.test(value));
}
function validPath(path) {
  return typeof path === 'string' && path.length > 0 && path.length <= 12288
    && !path.includes('\\') && !hasControlChar(path)
    && path.split('/').every(part => part && part !== '.' && part !== '..');
}
function isPowerOfTwo(value) {
  return Number.isSafeInteger(value) && value > 0 && (value & (value - 1)) === 0;
}
async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function validatePackPointer(pointer, entry) {
  if (pointer?.schema !== 1 || pointer.delivery !== 'cas-pack'
    || pointer.pilot !== entry.id || pointer.versionId !== entry.versionId
    || !validVersionId(pointer.versionId) || !SHA256.test(pointer.inventorySha256)
    || pointer.resourceOrigin !== casOrigin) {
    throw Error('Invalid CAS pack pointer');
  }
  const meta = pointer.packManifest;
  if (!meta || typeof meta !== 'object' || !SHA256.test(meta.sha256)
    || !Number.isSafeInteger(meta.bytes) || meta.bytes < 1 || meta.bytes > MAX_MANIFEST_BYTES
    || (meta.url !== casOrigin + '/' + meta.sha256 + '.bin' && meta.url !== '/api/player/'+encodeURIComponent(pointer.pilot)+'/pack-manifest/'+meta.sha256)
    || !isPowerOfTwo(meta.pageBytes) || meta.pageBytes < MIN_PAGE_BYTES || meta.pageBytes > MAX_PAGE_BYTES
    || !Number.isSafeInteger(meta.smallFileMaxBytes) || meta.smallFileMaxBytes < 1024 || meta.smallFileMaxBytes > MAX_PAGE_BYTES
    || !Number.isSafeInteger(meta.packCount) || meta.packCount < 1 || meta.packCount > MAX_PACKS
    || !Number.isSafeInteger(meta.entryCount) || meta.entryCount < 1 || meta.entryCount > MAX_ENTRIES) {
    throw Error('Invalid CAS pack manifest metadata');
  }
  if (!pointer.engineResources || typeof pointer.engineResources.id !== 'string' || !Array.isArray(pointer.engineResources.files) || pointer.engineResources.files.length > 4) {
    throw Error('Invalid CAS pack engine metadata');
  }
  for (const row of pointer.engineResources.files) {
    if (!validPath(row?.path) || typeof row.key !== 'string' || !row.key || !SHA256.test(row.sha256)
      || row.url !== casOrigin + '/' + row.sha256 + '.bin'
      || !Number.isSafeInteger(row.bytes) || row.bytes < 0
      || !validMime(row.contentType)) {
      throw Error('Invalid CAS pack engine file');
    }
  }
  return pointer;
}

export function validatePackManifest(manifest, expected) {
  if (!manifest || typeof manifest !== 'object' || manifest.schema !== 1 || manifest.format !== PACK_MANIFEST_FORMAT) {
    throw Error('Invalid pack manifest schema');
  }
  if (expected) {
    if (manifest.pilot !== expected.pilot || manifest.versionId !== expected.versionId
      || manifest.inventorySha256 !== expected.inventorySha256) {
      throw Error('Pack manifest identity mismatch');
    }
    if (expected.pageBytes !== undefined && manifest.pageBytes !== expected.pageBytes) {
      throw Error('Pack manifest pageBytes mismatch');
    }
    if (expected.smallFileMaxBytes !== undefined && manifest.smallFileMaxBytes !== expected.smallFileMaxBytes) {
      throw Error('Pack manifest smallFileMaxBytes mismatch');
    }
  }
  if (typeof manifest.pilot !== 'string' || !/^[a-z0-9-]{1,100}$/.test(manifest.pilot)
    || !validVersionId(manifest.versionId) || !SHA256.test(manifest.inventorySha256)
    || manifest.resourceOrigin !== casOrigin) {
    throw Error('Invalid pack manifest identity');
  }
  const { pageBytes, smallFileMaxBytes } = manifest;
  if (!isPowerOfTwo(pageBytes) || pageBytes < MIN_PAGE_BYTES || pageBytes > MAX_PAGE_BYTES) {
    throw Error('Invalid pack pageBytes');
  }
  if (!Number.isSafeInteger(smallFileMaxBytes) || smallFileMaxBytes < 1024 || smallFileMaxBytes > MAX_PAGE_BYTES) {
    throw Error('Invalid pack smallFileMaxBytes');
  }
  if (!Array.isArray(manifest.mimeTable) || manifest.mimeTable.length < 1 || manifest.mimeTable.length > 4096) {
    throw Error('Invalid pack mimeTable');
  }
  for (const type of manifest.mimeTable) {
    if (!validMime(type)) throw Error('Invalid pack MIME type');
  }
  if (!Array.isArray(manifest.packs) || manifest.packs.length < 1 || manifest.packs.length > MAX_PACKS) {
    throw Error('Invalid pack list');
  }
  if (expected?.packCount !== undefined && manifest.packs.length !== expected.packCount) {
    throw Error('Pack count mismatch');
  }
  const packIds = new Set();
  const packs = manifest.packs.map(pack => {
    if (!pack || typeof pack !== 'object' || !PACK_ID.test(pack.id) || packIds.has(pack.id)
      || (pack.kind !== 'boot' && pack.kind !== 'stream')
      || !SHA256.test(pack.sha256) || pack.url !== casOrigin + '/' + pack.sha256 + '.bin'
      || !Number.isSafeInteger(pack.bytes) || pack.bytes < 1 || pack.bytes > MAX_PACK_BYTES
      || pack.pageBytes !== pageBytes) {
      throw Error('Invalid pack descriptor');
    }
    const pageCount = Math.ceil(pack.bytes / pageBytes);
    if (!Array.isArray(pack.pageHashes) || pack.pageHashes.length !== pageCount || pack.pageHashes.some(h => !SHA256.test(h))) {
      throw Error('Invalid pack pageHashes');
    }
    packIds.add(pack.id);
    return Object.freeze({
      id: pack.id,
      kind: pack.kind,
      sha256: pack.sha256,
      bytes: pack.bytes,
      url: pack.url,
      pageBytes: pack.pageBytes,
      pageHashes: Object.freeze([...pack.pageHashes]),
    });
  });

  if (!Array.isArray(manifest.entries) || manifest.entries.length < 1 || manifest.entries.length > MAX_ENTRIES) {
    throw Error('Invalid pack entries');
  }
  if (expected?.entryCount !== undefined && manifest.entries.length !== expected.entryCount) {
    throw Error('Pack entry count mismatch');
  }
  const seenPaths = new Set();
  const entries = manifest.entries.map(row => {
    if (!Array.isArray(row) || (row.length !== 5 && row.length !== 7)) throw Error('Invalid pack entry tuple');
    const [path, mimeIndex, bytes, sha256, lazy, packIndex, offset] = row;
    if (!validPath(path) || seenPaths.has(path)
      || !Number.isSafeInteger(mimeIndex) || mimeIndex < 0 || mimeIndex >= manifest.mimeTable.length
      || !Number.isSafeInteger(bytes) || bytes < 0
      || !SHA256.test(sha256)
      || (lazy !== 0 && lazy !== 1)) {
      throw Error('Invalid pack entry fields');
    }
    if (bytes === 0 && sha256 !== EMPTY_SHA256) throw Error('Invalid empty entry checksum');
    seenPaths.add(path);
    const contentType = manifest.mimeTable[mimeIndex];
    const base = { path, contentType, bytes, sha256, lazyload: lazy === 1 };
    if (row.length === 7) {
      if (!Number.isSafeInteger(packIndex) || packIndex < 0 || packIndex >= packs.length) {
        throw Error('Invalid pack index');
      }
      const pack = packs[packIndex];
      if (!Number.isSafeInteger(offset) || offset < 0 || offset + bytes > pack.bytes) {
        throw Error('Pack entry exceeds pack bounds');
      }
      return Object.freeze({ ...base, packIndex, packId: pack.id, offset });
    }
    return Object.freeze(base);
  });

  if (!manifest.engineResources || typeof manifest.engineResources.id !== 'string'
    || !Array.isArray(manifest.engineResources.files) || manifest.engineResources.files.length > 4) {
    throw Error('Invalid pack engineResources');
  }
  const enginePaths = new Set();
  const engineFiles = manifest.engineResources.files.map(row => {
    if (!validPath(row?.path) || enginePaths.has(row.path) || typeof row.key !== 'string' || !row.key
      || !SHA256.test(row.sha256) || row.url !== casOrigin + '/' + row.sha256 + '.bin'
      || !Number.isSafeInteger(row.bytes) || row.bytes < 0
      || !validMime(row.contentType)) {
      throw Error('Invalid pack engine file');
    }
    enginePaths.add(row.path);
    return Object.freeze({ path: row.path, key: row.key, url: row.url, sha256: row.sha256, bytes: row.bytes, contentType: row.contentType });
  });

  let ons;
  if (manifest.ons !== undefined) {
    const o = manifest.ons;
    if (!o || typeof o !== 'object' || o.pilot !== manifest.pilot || o.versionId !== manifest.versionId
      || typeof o.title !== 'string' || !o.title || !SHA256.test(o.engine)
      || o.gamedir !== '/game' || o.savedir !== '/save' || !Array.isArray(o.args) || o.args.length !== 0) {
      throw Error('Invalid pack ONS header');
    }
    const wasm = engineFiles.find(file => file.path === 'onsyuri.wasm');
    if (!wasm || wasm.sha256 !== o.engine) throw Error('Pack ONS engine mismatch');
    ons = Object.freeze({ pilot: o.pilot, title: o.title, versionId: o.versionId, engine: o.engine, gamedir: o.gamedir, savedir: o.savedir, args: Object.freeze([]) });
  }

  return Object.freeze({
    schema: 1,
    format: PACK_MANIFEST_FORMAT,
    pilot: manifest.pilot,
    versionId: manifest.versionId,
    inventorySha256: manifest.inventorySha256,
    resourceOrigin: casOrigin,
    pageBytes,
    smallFileMaxBytes,
    mimeTable: Object.freeze([...manifest.mimeTable]),
    packs: Object.freeze(packs),
    entries: Object.freeze(entries),
    engineResources: Object.freeze({ id: manifest.engineResources.id, files: Object.freeze(engineFiles) }),
    ...(ons ? { ons } : {}),
  });
}

/** 将静态 Pack 清单水合为与既有 CasManifest 兼容的运行期结构，同时附带 packManifest 供页级缓存使用。 */
const hydratedPackManifests = new WeakSet();
export function isHydratedPackManifest(manifest) {
  return hydratedPackManifests.has(manifest);
}

export function hydrateCasManifestFromPack(validated, manifestSha256) {
  const resources = validated.entries.map(entry => ({
    path: entry.path,
    key: 'pack:' + validated.inventorySha256.slice(0, 16) + ':' + entry.path,
    url: casOrigin + '/' + entry.sha256 + '.bin',
    sha256: entry.sha256,
    bytes: entry.bytes,
    contentType: entry.contentType,
    ...(entry.packIndex !== undefined ? { pack: { id: entry.packId, index: entry.packIndex, offset: entry.offset } } : {}),
  }));
  const ons = validated.ons ? {
    pilot: validated.ons.pilot,
    title: validated.ons.title,
    versionId: validated.ons.versionId,
    engine: validated.ons.engine,
    gamedir: validated.ons.gamedir,
    savedir: validated.ons.savedir,
    args: [],
    resourceOrigin: casOrigin,
    files: validated.entries.map(entry => ({
      path: entry.path,
      lazyload: entry.lazyload,
      url: casOrigin + '/' + entry.sha256 + '.bin',
    })),
  } : undefined;
  const hydrated = {
    schema: 1,
    delivery: 'cas',
    pilot: validated.pilot,
    versionId: validated.versionId,
    inventorySha256: validated.inventorySha256,
    resourceOrigin: casOrigin,
    resources,
    engineResources: {
      id: validated.engineResources.id,
      files: validated.engineResources.files.map(file => ({ ...file })),
    },
    ...(ons ? { ons } : {}),
    packManifest: {
      sha256: manifestSha256 ?? null,
      pageBytes: validated.pageBytes,
      smallFileMaxBytes: validated.smallFileMaxBytes,
      packs: validated.packs,
    },
  };
  hydratedPackManifests.add(hydrated);
  return hydrated;
}

export async function loadPackManifest(pointer, entry, { fetcher = globalThis.fetch, signal } = {}) {
  validatePackPointer(pointer, entry);
  signal?.throwIfAborted();
  const meta = pointer.packManifest;
  const response = await fetcher(meta.url, { credentials: meta.url.startsWith('/api/player/') ? 'same-origin' : 'omit', redirect: 'error', cache: meta.url.startsWith('/api/player/') ? 'no-store' : 'force-cache', signal });
  signal?.throwIfAborted();
  if (response.status !== 200 || response.headers.has('content-range')) {
    throw Error('Pack manifest download failed ' + response.status);
  }
  const encoded = response.headers.get('content-encoding')?.trim().toLowerCase();
  const rawLength = response.headers.get('content-length');
  if ((!encoded || encoded === 'identity') && rawLength !== null && /^\d+$/.test(rawLength) && Number(rawLength) !== meta.bytes) {
    throw Error('Pack manifest length differs');
  }
  let bytes;
  if (response.body?.getReader) {
    const reader = response.body.getReader(), chunks = [];
    let received = 0;
    try {
      for (;;) {
        signal?.throwIfAborted();
        const part = await reader.read();
        if (part.done) break;
        received += part.value.byteLength;
        if (received > meta.bytes) { await reader.cancel().catch(() => {}); throw Error('Pack manifest exceeds declared size'); }
        chunks.push(part.value);
      }
    } finally { reader.releaseLock(); }
    if (received !== meta.bytes) throw Error('Pack manifest truncated');
    bytes = new Uint8Array(received);
    let at = 0;
    for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
  } else {
    bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength !== meta.bytes) throw Error('Pack manifest length differs');
  }
  signal?.throwIfAborted();
  if (await sha256Hex(bytes) !== meta.sha256) throw Error('Pack manifest checksum differs');
  const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const validated = validatePackManifest(parsed, {
    pilot: pointer.pilot,
    versionId: pointer.versionId,
    inventorySha256: pointer.inventorySha256,
    pageBytes: meta.pageBytes,
    smallFileMaxBytes: meta.smallFileMaxBytes,
    packCount: meta.packCount,
    entryCount: meta.entryCount,
  });
  // 以服务端受控指针中的共享引擎元数据为准校验一致性，防止静态清单与当前注册引擎漂移。
  if (validated.engineResources.id !== pointer.engineResources.id
    || validated.engineResources.files.length !== pointer.engineResources.files.length
    || validated.engineResources.files.some((file, index) => {
      const expected = pointer.engineResources.files[index];
      return file.path !== expected.path || file.sha256 !== expected.sha256 || file.bytes !== expected.bytes || file.url !== expected.url;
    })) {
    throw Error('Pack manifest engine mismatch');
  }
  return hydrateCasManifestFromPack(validated, meta.sha256);
}

/** 计算给定文件片段 [offset, offset + bytes) 在页对齐 Pack 中跨越的所有页与精确切片区间。 */
export function computePageSpans(offset, bytes, pageBytes, packBytes) {
  if (!Number.isSafeInteger(offset) || offset < 0
    || !Number.isSafeInteger(bytes) || bytes < 0
    || !isPowerOfTwo(pageBytes) || pageBytes < 1
    || !Number.isSafeInteger(packBytes) || packBytes < 1
    || offset + bytes > packBytes) {
    throw Error('Invalid pack slice bounds');
  }
  if (bytes === 0) return [];
  const firstPage = Math.floor(offset / pageBytes);
  const lastPage = Math.floor((offset + bytes - 1) / pageBytes);
  const spans = [];
  let destOffset = 0;
  for (let pageIndex = firstPage; pageIndex <= lastPage; pageIndex++) {
    const pageStart = pageIndex * pageBytes;
    const pageEnd = Math.min(packBytes - 1, pageStart + pageBytes - 1);
    const pageLength = pageEnd - pageStart + 1;
    const sliceStart = Math.max(offset, pageStart) - pageStart;
    const sliceEnd = Math.min(offset + bytes, pageEnd + 1) - pageStart;
    const copyLength = sliceEnd - sliceStart;
    spans.push({ pageIndex, pageStart, pageEnd, pageLength, sliceStart, sliceEnd, destOffset, copyLength });
    destOffset += copyLength;
  }
  return spans;
}

/** 严格校验 206 Partial Content 的 Content-Range 头，拒绝多范围、未知总长或偏移不符响应。 */
export function parseStrictContentRange(header, expectedStart, expectedEnd, expectedTotal) {
  if (typeof header !== 'string') return null;
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(header.trim());
  if (!match) return null;
  const start = Number(match[1]), end = Number(match[2]), total = Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(total)) return null;
  if (start !== expectedStart || end !== expectedEnd || total !== expectedTotal || start > end || end >= total) return null;
  return { start, end, total, length: end - start + 1 };
}
