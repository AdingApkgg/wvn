// 离线混合 Packfile 拼包与静态版本清单生成器；支持默认只读预演、幂等 --apply 与独立逐字节 --verify。
// 大文件保持单对象直读零重传；Pack 本体无二次压缩以对齐 CDN 字节 Range 偏移。
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, realpath, open, mkdir, mkdtemp, link, unlink, rm, readFile, writeFile } from 'node:fs/promises';
import { resolve, relative, isAbsolute, dirname, basename, join, sep, extname } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { findPilot } from '../../public/ons/registry.mjs';
import {
  casOrigin,
  PACK_MANIFEST_FORMAT,
  DEFAULT_PAGE_BYTES,
  DEFAULT_SMALL_FILE_MAX_BYTES,
  DEFAULT_BOOT_PACK_MAX_BYTES,
  DEFAULT_STREAM_PACK_MAX_BYTES,
  MAX_PACK_BYTES,
  MIN_PAGE_BYTES,
  MAX_PAGE_BYTES,
  EMPTY_SHA256,
  validatePackManifest,
} from '../../public/player/pack-manifest.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8', '.cfg': 'text/plain; charset=utf-8', '.dat': 'application/octet-stream',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp',
  '.ico': 'image/x-icon', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav', '.flac': 'audio/flac', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.ogv': 'video/ogg', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.otf': 'font/otf', '.zip': 'application/zip',
};
const naturalCompare = new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare;

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}
function contains(root, target) {
  const rel = relative(root, target);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
}
async function canonical(target) {
  try { return await realpath(target); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return join(await canonical(dirname(target)), basename(target));
  }
}
async function noSymlink(target) {
  try { if ((await lstat(target)).isSymbolicLink()) throw Error('不接受符号链接：' + target); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
async function readVerifiedSourceFile(filePath) {
  const handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) throw Error('资源不是普通文件：' + filePath);
    const data = await handle.readFile();
    const after = await handle.stat({ bigint: true });
    if (before.size !== BigInt(data.byteLength) || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      throw Error('读取期间源文件发生变化：' + filePath);
    }
    return { data, bytes: data.byteLength, sha256: sha256Hex(data) };
  } finally { await handle.close(); }
}
async function publishImmutable(staged, destination, expectedSha, expectedBytes) {
  try {
    await link(staged, destination);
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const info = await lstat(destination);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== expectedBytes) {
      throw Error('已有 CAS 对象大小或类型不符，未覆盖：' + expectedSha);
    }
    const existing = await readVerifiedSourceFile(destination);
    if (existing.sha256 !== expectedSha || existing.bytes !== expectedBytes) {
      throw Error('已有 CAS 对象摘要校验失败，未覆盖：' + expectedSha);
    }
    return false;
  }
}

const NON_PACKABLE_EXTS = new Set(['.js', '.mjs', '.cjs', '.html', '.htm', '.wasm', '.svg', '.py', '.exe', '.ps1']);

function assetCategory(path) {
  const ext = extname(path).toLowerCase();
  if (['.ogg', '.opus', '.mp3', '.wav', '.flac', '.sli'].includes(ext)) return 0; // 高密度语音/音效及其 .sli 伴随元数据优先聚簇
  if (['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.avif'].includes(ext)) return 1; // 立绘差分与背景
  return 2;
}
function directoryOf(path) {
  const slash = path.lastIndexOf('/');
  return slash >= 0 ? path.slice(0, slash) : '';
}

/** 按冷启动/流式与目录局部性自然排序，保障连续语音落入相邻页；可执行脚本与大文件始终直读。 */
export function classifyAndOrderEntries(items, { smallFileMaxBytes = DEFAULT_SMALL_FILE_MAX_BYTES } = {}) {
  const bootSmall = [], streamSmall = [], direct = [];
  for (const item of items) {
    const ext = extname(item.path).toLowerCase();
    const isBoot = !item.lazyload || item.path.toLowerCase() === 'envdata';
    if (item.bytes === 0 || item.bytes > smallFileMaxBytes || NON_PACKABLE_EXTS.has(ext)) {
      direct.push(item);
    } else if (isBoot) {
      bootSmall.push(item);
    } else {
      streamSmall.push(item);
    }
  }
  const byLocality = (a, b) => {
    const catDiff = assetCategory(a.path) - assetCategory(b.path);
    if (catDiff !== 0) return catDiff;
    const dirDiff = naturalCompare(directoryOf(a.path), directoryOf(b.path));
    if (dirDiff !== 0) return dirDiff;
    const natDiff = naturalCompare(a.path, b.path);
    if (natDiff !== 0) return natDiff;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  };
  bootSmall.sort(byLocality);
  streamSmall.sort(byLocality);
  direct.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { bootSmall, streamSmall, direct };
}

function packGroup(items, kind, maxPackBytes, pageBytes, startIndex) {
  const packs = [];
  const placements = new Map(); // path -> { packIndex, offset }
  const dedupInKind = new Map(); // sha256 -> { packIndex, offset }
  let currentBuffers = [], currentSize = 0, currentIndex = startIndex;

  function flush() {
    if (!currentBuffers.length) return;
    const bytes = Buffer.concat(currentBuffers, currentSize);
    const sha256 = sha256Hex(bytes);
    const pageHashes = [];
    for (let at = 0; at < bytes.byteLength; at += pageBytes) {
      pageHashes.push(sha256Hex(bytes.subarray(at, Math.min(bytes.byteLength, at + pageBytes))));
    }
    const id = `${kind}-${packs.length}`;
    packs.push({
      descriptor: {
        id,
        kind,
        sha256,
        bytes: bytes.byteLength,
        url: `${casOrigin}/${sha256}.bin`,
        pageBytes,
        pageHashes,
      },
      data: bytes,
    });
    currentBuffers = [];
    currentSize = 0;
    currentIndex++;
  }

  for (const item of items) {
    const existing = dedupInKind.get(item.sha256);
    if (existing) {
      // 同类 Pack 内相同内容字节去重复用，但每个逻辑路径仍独立保留自己的 MIME 与路径。
      placements.set(item.path, existing);
      continue;
    }
    if (currentBuffers.length && currentSize + item.bytes > maxPackBytes) {
      flush();
    }
    const placement = { packIndex: currentIndex, offset: currentSize };
    currentBuffers.push(item.data);
    currentSize += item.bytes;
    placements.set(item.path, placement);
    dedupInKind.set(item.sha256, placement);
  }
  flush();
  return { packs, placements };
}

function validateConfig({ pageBytes, smallFileMaxBytes, bootPackMaxBytes, streamPackMaxBytes }) {
  if (!Number.isSafeInteger(pageBytes) || pageBytes < MIN_PAGE_BYTES || pageBytes > MAX_PAGE_BYTES || (pageBytes & (pageBytes - 1)) !== 0) {
    throw Error('pageBytes 必须为 [64 KiB, 4 MiB] 内的 2 的幂');
  }
  if (!Number.isSafeInteger(smallFileMaxBytes) || smallFileMaxBytes < 1024 || smallFileMaxBytes > MAX_PAGE_BYTES) {
    throw Error('smallFileMaxBytes 必须在 [1 KiB, 4 MiB] 之间');
  }
  if (!Number.isSafeInteger(bootPackMaxBytes) || bootPackMaxBytes < smallFileMaxBytes || bootPackMaxBytes > MAX_PACK_BYTES) {
    throw Error('bootPackMaxBytes 必须 >= smallFileMaxBytes 且 <= 32 MiB');
  }
  if (!Number.isSafeInteger(streamPackMaxBytes) || streamPackMaxBytes < smallFileMaxBytes || streamPackMaxBytes > MAX_PACK_BYTES) {
    throw Error('streamPackMaxBytes 必须 >= smallFileMaxBytes 且 <= 32 MiB');
  }
}

/**
 * 构建混合 Packfile + 静态版本清单。
 * 支持直接从源目录或内存条目构建；默认 dry-run 不写盘，apply=true 幂等写入 {sha256}.bin。
 */
export async function buildHybridPacks(options) {
  const {
    pilot,
    versionId,
    inventorySha256,
    title,
    engine,
    engineResources,
    runtimeKind = 'ONS',
    source,
    objects,
    indexFile,
    items: providedItems,
    apply = false,
    pageBytes = DEFAULT_PAGE_BYTES,
    smallFileMaxBytes = DEFAULT_SMALL_FILE_MAX_BYTES,
    bootPackMaxBytes = DEFAULT_BOOT_PACK_MAX_BYTES,
    streamPackMaxBytes = DEFAULT_STREAM_PACK_MAX_BYTES,
  } = options;

  if (!['ONS','Artemis','Tyrano','RenPy'].includes(runtimeKind)) throw Error('Invalid runtimeKind');
  if (runtimeKind !== 'ONS' && !engineResources) throw Error('非ONS打包必须提供 engineResources');
  if (runtimeKind !== 'ONS' && !Array.isArray(providedItems) && !indexFile) throw Error('非ONS打包必须显式提供 index 文件');
  validateConfig({ pageBytes, smallFileMaxBytes, bootPackMaxBytes, streamPackMaxBytes });
  const registryPilot = findPilot(pilot);
  const resolvedTitle = title ?? registryPilot?.title;
  const resolvedVersionId = versionId ?? registryPilot?.versionId;
  const resolvedEngine = engine ?? engineResources?.id ?? registryPilot?.engine;
  if (!pilot || !resolvedTitle || !resolvedVersionId || !resolvedEngine || !/^[a-f0-9]{64}$/.test(inventorySha256 ?? '')) {
    throw Error('缺少有效的 pilot/versionId/inventorySha256/engine 参数');
  }

  let resolvedObjects = objects ? resolve(objects) : null;
  let resolvedSource = source ? resolve(source) : null;
  if (resolvedSource) {
    await noSymlink(resolvedSource);
    resolvedSource = await canonical(resolvedSource);
    if (!(await lstat(resolvedSource)).isDirectory()) throw Error('源路径必须是目录');
  }
  if (resolvedObjects) {
    await noSymlink(resolvedObjects);
    resolvedObjects = await canonical(resolvedObjects);
    if (resolvedSource && (contains(resolvedSource, resolvedObjects) || contains(resolvedObjects, resolvedSource))) {
      throw Error('源目录与对象目录不能重叠');
    }
  }
  if (apply && !resolvedObjects) throw Error('--apply 模式必须提供 --objects 输出目录');

  let loadedItems;
  if (Array.isArray(providedItems)) {
    loadedItems = providedItems.map(item => {
      const data = item.data instanceof Uint8Array ? Buffer.from(item.data) : Buffer.from(item.data ?? []);
      const sha256 = item.sha256 ?? sha256Hex(data);
      const bytes = item.bytes ?? data.byteLength;
      if (bytes !== data.byteLength) throw Error('条目大小与字节长度不一致：' + item.path);
      return {
        path: item.path,
        lazyload: item.lazyload !== false,
        contentType: item.contentType ?? (MIME[extname(item.path).toLowerCase()] ?? 'application/octet-stream'),
        bytes,
        sha256,
        data,
      };
    });
  } else {
    if (!resolvedSource) throw Error('必须提供 --source 目录或内存条目');
    const manifestPath = indexFile ? resolve(indexFile) : join(resolvedSource, 'onsyuri_index.json');
    const raw = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (!Array.isArray(raw.files) || !raw.files.length) throw Error('资源索引缺少有效的 files 列表');
    loadedItems = [];
    const seen = new Set();
    for (const file of raw.files) {
      if (typeof file?.path !== 'string' || /(^|\/)\.nomedia$/.test(file.path)) continue;
      if (seen.has(file.path)) throw Error('清单存在重复路径：' + file.path);
      seen.add(file.path);
      const fullPath = resolve(resolvedSource, file.path);
      if (!contains(resolvedSource, fullPath)) throw Error('资源路径越界：' + file.path);
      const read = await readVerifiedSourceFile(fullPath);
      loadedItems.push({
        path: file.path,
        lazyload: file.lazyload !== false,
        contentType: file.contentType ?? (MIME[extname(file.path).toLowerCase()] ?? 'application/octet-stream'),
        bytes: read.bytes,
        sha256: read.sha256,
        data: read.data,
      });
    }
  }

  const resolvedEngineResources = engineResources ?? {
    id: resolvedEngine,
    files: [
      { path: 'onsyuri.js', key: 'engine:onsyuri.js', url: `${casOrigin}/${resolvedEngine}.bin`, sha256: resolvedEngine, bytes: 0, contentType: 'text/javascript; charset=utf-8' },
      { path: 'onsyuri.wasm', key: 'engine:onsyuri.wasm', url: `${casOrigin}/${resolvedEngine}.bin`, sha256: resolvedEngine, bytes: 0, contentType: 'application/wasm' },
    ],
  };

  const { bootSmall, streamSmall, direct } = classifyAndOrderEntries(loadedItems, { smallFileMaxBytes });
  const bootResult = packGroup(bootSmall, 'boot', bootPackMaxBytes, pageBytes, 0);
  const streamResult = packGroup(streamSmall, 'stream', streamPackMaxBytes, pageBytes, bootResult.packs.length);
  const allPacks = [...bootResult.packs, ...streamResult.packs];
  if (!allPacks.length) throw Error('没有可打包的小文件；请核对 smallFileMaxBytes 阈值或版本资源');

  const mimeIndexByType = new Map();
  const mimeTable = [];
  const internMime = type => {
    let idx = mimeIndexByType.get(type);
    if (idx === undefined) {
      idx = mimeTable.length;
      mimeIndexByType.set(type, idx);
      mimeTable.push(type);
    }
    return idx;
  };

  // 按原始清单顺序构建紧凑 entries 元组，同时保留每个逻辑路径的精确 MIME。
  const entries = loadedItems.map(item => {
    const mimeIdx = internMime(item.contentType);
    const lazyFlag = item.lazyload ? 1 : 0;
    const placed = bootResult.placements.get(item.path) ?? streamResult.placements.get(item.path);
    if (placed) {
      return [item.path, mimeIdx, item.bytes, item.sha256, lazyFlag, placed.packIndex, placed.offset];
    }
    return [item.path, mimeIdx, item.bytes, item.sha256, lazyFlag];
  });

  const manifestDoc = {
    schema: 1,
    format: PACK_MANIFEST_FORMAT,
    pilot,
    versionId: resolvedVersionId,
    inventorySha256,
    resourceOrigin: casOrigin,
    pageBytes,
    smallFileMaxBytes,
    mimeTable,
    packs: allPacks.map(p => p.descriptor),
    entries,
    engineResources: resolvedEngineResources,
    ...(runtimeKind === 'ONS' ? {ons: {
      pilot,
      title: resolvedTitle,
      versionId: resolvedVersionId,
      engine: resolvedEngine,
      gamedir: '/game',
      savedir: '/save',
      args: [],
    }} : {}),
  };

  // 落盘前通过浏览器同款校验器自检静态清单合法性。
  validatePackManifest(manifestDoc, { pilot, versionId: resolvedVersionId, inventorySha256, pageBytes, smallFileMaxBytes });
  const manifestBytesBuf = Buffer.from(JSON.stringify(manifestDoc), 'utf8');
  const manifestSha256 = sha256Hex(manifestBytesBuf);

  let writtenObjects = 0, reusedObjects = 0;
  let staging;
  if (apply) {
    try {
      await mkdir(resolvedObjects, { recursive: true });
      staging = await mkdtemp(join(resolvedObjects, '.pack-cas-'));
      for (const pack of allPacks) {
        const temp = join(staging, randomUUID());
        await writeFile(temp, pack.data, { flag: 'wx', mode: 0o644 });
        const created = await publishImmutable(temp, join(resolvedObjects, `${pack.descriptor.sha256}.bin`), pack.descriptor.sha256, pack.descriptor.bytes);
        await unlink(temp);
        if (created) writtenObjects++; else reusedObjects++;
      }
      const tempManifest = join(staging, randomUUID());
      await writeFile(tempManifest, manifestBytesBuf, { flag: 'wx', mode: 0o644 });
      const createdManifest = await publishImmutable(tempManifest, join(resolvedObjects, `${manifestSha256}.bin`), manifestSha256, manifestBytesBuf.byteLength);
      await unlink(tempManifest);
      if (createdManifest) writtenObjects++; else reusedObjects++;
    } finally {
      if (staging) await rm(staging, { recursive: true, force: true });
    }
  }

  const originalUniqueObjects = new Set(loadedItems.map(i => i.sha256)).size;
  const directLargeObjects = new Set(direct.filter(i => i.bytes > 0).map(i => i.sha256)).size;
  const newObjectsTotal = allPacks.length + 1 + directLargeObjects; // packs + static manifest + untouched large files
  const packedBytes = allPacks.reduce((s, p) => s + p.descriptor.bytes, 0);
  const directBytes = direct.reduce((s, i) => s + i.bytes, 0);
  const logicalBytes = loadedItems.reduce((s, i) => s + i.bytes, 0);

  return {
    mode: apply ? 'apply' : 'dry-run',
    pilot,
    versionId: resolvedVersionId,
    inventorySha256,
    manifestSha256,
    manifestBytes: manifestBytesBuf.byteLength,
    manifestUrl: `${casOrigin}/${manifestSha256}.bin`,
    pageBytes,
    smallFileMaxBytes,
    entryCount: loadedItems.length,
    originalUniqueObjects,
    packCount: allPacks.length,
    bootPackCount: bootResult.packs.length,
    streamPackCount: streamResult.packs.length,
    packedEntryCount: bootSmall.length + streamSmall.length,
    directEntryCount: direct.length,
    directLargeObjects,
    totalObjectsAfter: newObjectsTotal,
    objectReductionRatio: Number((1 - newObjectsTotal / Math.max(1, originalUniqueObjects)).toFixed(4)),
    logicalBytes,
    packedBytes,
    directBytes,
    writtenObjects,
    reusedObjects,
    manifest: manifestDoc,
    manifestBuffer: manifestBytesBuf,
    packs: allPacks,
  };
}

/**
 * 独立逐字节完整性核对：读取 {manifestSha256}.bin 与每个 {packSha256}.bin，
 * 验证整包哈希、每页哈希以及所有切片还原文件与清单/原文件的字节级 SHA-256 100% 一致。
 */
export async function verifyHybridPacks({ objects, manifestSha256, source, expected }) {
  if (!objects || !/^[a-f0-9]{64}$/.test(manifestSha256 ?? '')) throw Error('需要有效的 --objects 目录和 --manifest-sha256');
  const resolvedObjects = await canonical(resolve(objects));
  const resolvedSource = source ? await canonical(resolve(source)) : null;
  const manifestFile = await readVerifiedSourceFile(join(resolvedObjects, `${manifestSha256}.bin`));
  if (manifestFile.sha256 !== manifestSha256) throw Error('静态清单文件摘要不匹配');
  const parsed = JSON.parse(manifestFile.data.toString('utf8'));
  const validated = validatePackManifest(parsed, expected);

  const packBuffers = new Map();
  let verifiedPages = 0;
  for (const pack of validated.packs) {
    const file = await readVerifiedSourceFile(join(resolvedObjects, `${pack.sha256}.bin`));
    if (file.bytes !== pack.bytes || file.sha256 !== pack.sha256) {
      throw Error(`Pack 完整性校验失败：${pack.id} (${pack.sha256})`);
    }
    for (let pageIndex = 0; pageIndex < pack.pageHashes.length; pageIndex++) {
      const start = pageIndex * pack.pageBytes;
      const end = Math.min(pack.bytes, start + pack.pageBytes);
      const actualHash = sha256Hex(file.data.subarray(start, end));
      if (actualHash !== pack.pageHashes[pageIndex]) {
        throw Error(`Pack 分页摘要不一致：${pack.id} page=${pageIndex}`);
      }
      verifiedPages++;
    }
    packBuffers.set(pack.id, file.data);
  }

  let verifiedPackedEntries = 0, verifiedDirectEntries = 0;
  for (const entry of validated.entries) {
    if (entry.packId !== undefined) {
      const packData = packBuffers.get(entry.packId);
      const sliced = packData.subarray(entry.offset, entry.offset + entry.bytes);
      const slicedHash = sha256Hex(sliced);
      if (sliced.byteLength !== entry.bytes || slicedHash !== entry.sha256) {
        throw Error(`Pack 切片还原校验失败：${entry.path}`);
      }
      if (resolvedSource) {
        const original = await readVerifiedSourceFile(resolve(resolvedSource, entry.path));
        if (original.bytes !== entry.bytes || original.sha256 !== entry.sha256) {
          throw Error(`与源文件逐字节比对失败：${entry.path}`);
        }
      }
      verifiedPackedEntries++;
    } else {
      if (entry.bytes === 0) {
        if (entry.sha256 !== EMPTY_SHA256) throw Error(`空文件摘要异常：${entry.path}`);
      } else if (resolvedSource) {
        const original = await readVerifiedSourceFile(resolve(resolvedSource, entry.path));
        if (original.bytes !== entry.bytes || original.sha256 !== entry.sha256) {
          throw Error(`直读大文件与源文件比对失败：${entry.path}`);
        }
      }
      verifiedDirectEntries++;
    }
  }

  return {
    mode: 'verify',
    pilot: validated.pilot,
    versionId: validated.versionId,
    inventorySha256: validated.inventorySha256,
    manifestSha256,
    manifestBytes: manifestFile.bytes,
    verifiedPacks: validated.packs.length,
    verifiedPages,
    verifiedPackedEntries,
    verifiedDirectEntries,
    mismatches: 0,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      source: { type: 'string' },
      index: { type: 'string' },
      objects: { type: 'string' },
      pilot: { type: 'string' },
      version: { type: 'string' },
      inventory: { type: 'string' },
      title: { type: 'string' },
      engine: { type: 'string' },
      'engine-files': { type: 'string' },
      'runtime-kind': { type: 'string' },
      'small-max': { type: 'string' },
      'page-size': { type: 'string' },
      'boot-pack-max': { type: 'string' },
      'stream-pack-max': { type: 'string' },
      'manifest-sha256': { type: 'string' },
      apply: { type: 'boolean', default: false },
      verify: { type: 'boolean', default: false },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log('用法：bun scripts/migration/pack-cas.mjs --source <源目录> --objects <CAS对象目录> --pilot <pilotId> --inventory <64位SHA256> [--runtime-kind ONS|Artemis|Tyrano|RenPy] [--index <files索引>] [--apply | --verify --manifest-sha256 <64位SHA256>]\n非ONS必须显式提供--index和--engine-files；默认只读预演；--apply 幂等生成 Packfile 与静态版本清单；--verify 独立逐字节核对全部切片。');
    return;
  }
  if (values.apply && values.verify) throw Error('--apply 与 --verify 互斥');
  if (values.verify) {
    const report = await verifyHybridPacks({
      objects: values.objects,
      manifestSha256: values['manifest-sha256'],
      source: values.source,
    });
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (values.apply && !values['engine-files']) {
    throw Error('--apply 模式必须提供 --engine-files（可由 /api/player/<pilot>/resources 导出 .engineResources）');
  }
  let engineResources;
  if (values['engine-files']) {
    engineResources = JSON.parse(await readFile(resolve(values['engine-files']), 'utf8'));
  }
  const report = await buildHybridPacks({
    source: values.source,
    indexFile: values.index,
    objects: values.objects,
    pilot: values.pilot,
    versionId: values.version,
    inventorySha256: values.inventory,
    title: values.title,
    engine: values.engine,
    runtimeKind: values['runtime-kind'],
    engineResources,
    apply: values.apply,
    smallFileMaxBytes: values['small-max'] ? Number(values['small-max']) : undefined,
    pageBytes: values['page-size'] ? Number(values['page-size']) : undefined,
    bootPackMaxBytes: values['boot-pack-max'] ? Number(values['boot-pack-max']) : undefined,
    streamPackMaxBytes: values['stream-pack-max'] ? Number(values['stream-pack-max']) : undefined,
  });
  const { manifest: _m, manifestBuffer: _b, packs: _p, ...summary } = report;
  console.log(JSON.stringify(summary, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
