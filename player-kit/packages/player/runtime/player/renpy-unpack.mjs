// Ren'Py Web 入口在 Python 线程里单线程解包 game.zip（数千个小文件 + deflate，耗时长达数秒）。
// 这里在 fetch('game.zip') 返回后用 JS + 原生 DecompressionStream 并行解压并零拷贝写入 MEMFS，
// 再把空的 22 字节有效 EOCD ZIP 交给上游 unpack_web()；任何异常或不支持压缩方式都无损回退原字节。
export const EMPTY_ZIP = new Uint8Array([
  0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
]);

const SKIPPED_ROOTS = new Set(['renpy', 'pygame_sdl2', 'lib']);
const installed = new WeakSet();
const textDecoder = new TextDecoder('utf-8');

function toUint8Array(input) {
  if (ArrayBuffer.isView(input)) {
    if (input instanceof Uint8Array || Object.prototype.toString.call(input) === '[object Uint8Array]') {
      return input;
    }
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer || Object.prototype.toString.call(input) === '[object ArrayBuffer]') {
    return new Uint8Array(input);
  }
  throw new TypeError('Expected ArrayBuffer or TypedArray');
}

function readZip64Extra(dv, extraOff, extraLen, compSize, uncompSize, localOff) {
  let pos = extraOff;
  const end = extraOff + extraLen;
  while (pos + 4 <= end) {
    const headerId = dv.getUint16(pos, true);
    const dataSize = dv.getUint16(pos + 2, true);
    pos += 4;
    if (pos + dataSize > end) break;
    if (headerId === 0x0001) {
      let cur = pos;
      if (uncompSize === 0xffffffff) {
        if (cur + 8 > pos + dataSize) return null;
        const val = dv.getBigUint64(cur, true);
        if (val > BigInt(Number.MAX_SAFE_INTEGER)) return null;
        uncompSize = Number(val);
        cur += 8;
      }
      if (compSize === 0xffffffff) {
        if (cur + 8 > pos + dataSize) return null;
        const val = dv.getBigUint64(cur, true);
        if (val > BigInt(Number.MAX_SAFE_INTEGER)) return null;
        compSize = Number(val);
        cur += 8;
      }
      if (localOff === 0xffffffff) {
        if (cur + 8 > pos + dataSize) return null;
        const val = dv.getBigUint64(cur, true);
        if (val > BigInt(Number.MAX_SAFE_INTEGER)) return null;
        localOff = Number(val);
        cur += 8;
      }
      break;
    }
    pos += dataSize;
  }
  if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOff === 0xffffffff) return null;
  return { compSize, uncompSize, localOff };
}

function normalizeParts(name) {
  if (name.includes('\\') || name.includes('\0')) return null;
  return name.split('/').filter(part => part && part !== '.' && part !== '..');
}

export function parseZipEntries(buffer) {
  const u8 = toUint8Array(buffer);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.byteLength < 22) return null;

  let eocd = -1;
  const searchFloor = Math.max(0, u8.byteLength - 65557);
  for (let i = u8.byteLength - 22; i >= searchFloor; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      const commentLen = dv.getUint16(i + 20, true);
      if (i + 22 + commentLen === u8.byteLength) {
        eocd = i;
        break;
      }
    }
  }
  if (eocd < 0) return null;

  let cdSize = dv.getUint32(eocd + 12, true);
  let cdOff = dv.getUint32(eocd + 16, true);
  if (cdSize === 0xffffffff || cdOff === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || dv.getUint32(loc, true) !== 0x07064b50) return null;
    const z64OffBig = dv.getBigUint64(loc + 8, true);
    if (z64OffBig > BigInt(u8.byteLength - 56)) return null;
    const z64Off = Number(z64OffBig);
    if (dv.getUint32(z64Off, true) !== 0x06064b50) return null;
    const cdSizeBig = dv.getBigUint64(z64Off + 40, true);
    const cdOffBig = dv.getBigUint64(z64Off + 48, true);
    if (cdSizeBig > BigInt(Number.MAX_SAFE_INTEGER) || cdOffBig > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    cdSize = Number(cdSizeBig);
    cdOff = Number(cdOffBig);
  }
  if (cdOff + cdSize > u8.byteLength) return null;

  const entries = [];
  let skipped = 0;
  let pos = cdOff;
  const end = cdOff + cdSize;
  while (pos < end) {
    if (pos + 46 > end || dv.getUint32(pos, true) !== 0x02014b50) return null;
    const method = dv.getUint16(pos + 10, true);
    let compSize = dv.getUint32(pos + 20, true);
    let uncompSize = dv.getUint32(pos + 24, true);
    const nameLen = dv.getUint16(pos + 28, true);
    const extraLen = dv.getUint16(pos + 30, true);
    const commentLen = dv.getUint16(pos + 32, true);
    let localOff = dv.getUint32(pos + 42, true);
    const extraOff = pos + 46 + nameLen;
    if (extraOff + extraLen + commentLen > end) return null;

    const name = textDecoder.decode(u8.subarray(pos + 46, extraOff));
    pos = extraOff + extraLen + commentLen;

    const parts = normalizeParts(name);
    if (!parts) return null;
    // 与 scripts/lib/renpy-build.py:patch_web_unpack 保持一致：固定引擎目录仍以 renpy.data 为唯一真源。
    if (!parts.length || SKIPPED_ROOTS.has(parts[0])) {
      skipped++;
      continue;
    }

    const isDir = name.endsWith('/');
    if (isDir) {
      entries.push({ fullPath: '/' + parts.join('/'), dirPath: '/' + parts.join('/'), isDir: true, method, compSize: 0, uncompSize: 0, dataOff: 0 });
      continue;
    }
    if (method !== 0 && method !== 8) return null;
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOff === 0xffffffff) {
      const z64 = readZip64Extra(dv, extraOff, extraLen, compSize, uncompSize, localOff);
      if (!z64) return null;
      ({ compSize, uncompSize, localOff } = z64);
    }
    if (localOff + 30 > u8.byteLength || dv.getUint32(localOff, true) !== 0x04034b50) return null;
    const localNameLen = dv.getUint16(localOff + 26, true);
    const localExtraLen = dv.getUint16(localOff + 28, true);
    const dataOff = localOff + 30 + localNameLen + localExtraLen;
    if (dataOff + compSize > u8.byteLength) return null;

    entries.push({
      fullPath: '/' + parts.join('/'),
      dirPath: parts.length > 1 ? '/' + parts.slice(0, -1).join('/') : '/',
      isDir: false,
      method,
      compSize,
      uncompSize,
      dataOff,
    });
  }
  return { entries, skipped };
}

async function defaultInflateRaw(slice) {
  const ds = new globalThis.DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const writing = writer.write(slice).then(() => writer.close());
  writing.catch(() => {});
  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    await writing;
  } catch (error) {
    reader.cancel(error).catch(() => {});
    writer.abort(error).catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function unpackRenpyGameZip(buffer, FS, { concurrency = 8, inflateRaw } = {}) {
  const parsed = parseZipEntries(buffer);
  if (!parsed) return { unpacked: false, reason: 'unsupported-zip' };
  const { entries, skipped } = parsed;
  const hasDeflate = entries.some(entry => !entry.isDir && entry.method === 8);
  const inflate = inflateRaw ?? (typeof globalThis.DecompressionStream === 'function' ? defaultInflateRaw : null);
  if (hasDeflate && !inflate) return { unpacked: false, reason: 'no-decompression-stream' };

  const u8 = toUint8Array(buffer);
  const dirs = new Set(['/']);
  const ensureDir = dir => {
    if (dirs.has(dir)) return;
    const parts = dir.split('/').filter(Boolean);
    let current = '';
    for (const part of parts) {
      current += '/' + part;
      if (!dirs.has(current)) {
        try { FS.mkdir(current); } catch (error) {
          if (error?.errno !== 20 && error?.code !== 'EEXIST') {
            try {
              const stat = FS.stat?.(current);
              if (!stat || (FS.isDir && !FS.isDir(stat.mode))) throw error;
            } catch {
              throw error;
            }
          }
        }
        dirs.add(current);
      }
    }
  };

  const deflateJobs = [];
  let storeCount = 0;
  for (const entry of entries) {
    if (entry.isDir) {
      ensureDir(entry.dirPath);
      continue;
    }
    ensureDir(entry.dirPath);
    const slice = u8.subarray(entry.dataOff, entry.dataOff + entry.compSize);
    if (entry.method === 0) {
      // 复制独立视图，既避免共享底层 ArrayBuffer 被后续原地覆写，也让大包 game.zip 在解包后可被 GC 回收。
      FS.writeFile(entry.fullPath, slice.slice(), { canOwn: true });
      storeCount++;
    } else {
      deflateJobs.push({ entry, slice });
    }
  }

  if (deflateJobs.length) {
    let next = 0;
    const width = Math.min(Math.max(1, Math.trunc(concurrency) || 1), deflateJobs.length);
    await Promise.all(Array.from({ length: width }, async () => {
      while (next < deflateJobs.length) {
        const job = deflateJobs[next++];
        const out = await inflate(job.slice);
        if (out.byteLength !== job.entry.uncompSize) {
          throw Error('ZIP entry size mismatch: ' + job.entry.fullPath);
        }
        FS.writeFile(job.entry.fullPath, out, { canOwn: true });
      }
    }));
  }

  return { unpacked: true, storeCount, deflateCount: deflateJobs.length, skipped };
}

function cloneFallbackResponse(win, response, buffer) {
  const HeadersCtor = win.Headers ?? globalThis.Headers;
  const headers = new HeadersCtor(response.headers);
  headers.delete('content-encoding');
  headers.set('content-length', String(buffer.byteLength));
  return new win.Response(buffer, { status: response.status, statusText: response.statusText, headers });
}

export function installRenpyGameZipUnpack(win, { isGameZip, getFS, onProgress } = {}) {
  if (typeof isGameZip !== 'function' || typeof getFS !== 'function' || installed.has(win)) return false;
  const underlying = win.fetch.bind(win);
  installed.add(win);
  win.fetch = async function (input, options) {
    let matched = false;
    try { matched = Boolean(isGameZip(input)); } catch { matched = false; }
    if (!matched) return underlying(input, options);
    const response = await underlying(input, options);
    if (!response.ok) return response;
    const buffer = await response.arrayBuffer();
    onProgress?.();
    const FS = getFS();
    if (!FS?.writeFile || !FS?.mkdir) {
      return cloneFallbackResponse(win, response, buffer);
    }
    try {
      const result = await unpackRenpyGameZip(buffer, FS);
      if (result.unpacked) {
        onProgress?.();
        return new win.Response(EMPTY_ZIP, {
          status: 200,
          headers: {
            'Content-Type': 'application/zip',
            'Content-Length': String(EMPTY_ZIP.byteLength),
          },
        });
      }
      console.warn('WVN RenPy fast unpack skipped:', result.reason);
    } catch (error) {
      console.warn('WVN RenPy fast unpack fallback:', error?.message ?? error);
    }
    return cloneFallbackResponse(win, response, buffer);
  };
  return true;
}
