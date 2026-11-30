import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  casOrigin,
  PACK_MANIFEST_FORMAT,
  EMPTY_SHA256,
  validatePackPointer,
  validatePackManifest,
  hydrateCasManifestFromPack,
  loadPackManifest,
  computePageSpans,
  parseStrictContentRange,
} from '../public/player/pack-manifest.mjs';
import { readCasManifest, loadCasManifest, createCasResolver } from '../public/player/cas-resources.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');

function buildFixture() {
  const pageBytes = 65536;
  const voice1 = Buffer.alloc(40000, 0x11);
  const voice2 = Buffer.alloc(40000, 0x22); // spans page 0 and page 1
  const sameBytes = Buffer.from('shared-payload-bytes');
  const largeFile = Buffer.alloc(300000, 0x33);
  const packData = Buffer.concat([voice1, voice2, sameBytes]);
  const packSha = sha(packData);
  const pageHashes = [
    sha(packData.subarray(0, pageBytes)),
    sha(packData.subarray(pageBytes)),
  ];
  const engineSha = '64ed1e7b9e92aa83b8106227d6095b3ab951e2bed75ac4bb8ed43f044737de04';
  const jsSha = '334ee32249dce6c8d6cdf7e0c6b68e704129c58efa949336c8fad14742a882c1';
  const engineResources = {
    id: engineSha,
    files: [
      { path: 'onsyuri.js', key: 'e-js', url: `${casOrigin}/${jsSha}.bin`, sha256: jsSha, bytes: 100, contentType: 'text/javascript; charset=utf-8' },
      { path: 'onsyuri.wasm', key: 'e-wasm', url: `${casOrigin}/${engineSha}.bin`, sha256: engineSha, bytes: 200, contentType: 'application/wasm' },
    ],
  };
  const inventorySha256 = 'c'.repeat(64);
  const versionId = 'legacy-a1a835ec6184bfd5142f454f';
  const manifestDoc = {
    schema: 1,
    format: PACK_MANIFEST_FORMAT,
    pilot: 'clannad',
    versionId,
    inventorySha256,
    resourceOrigin: casOrigin,
    pageBytes,
    smallFileMaxBytes: 262144,
    mimeTable: ['audio/ogg', 'text/plain; charset=utf-8', 'application/json', 'application/octet-stream'],
    packs: [{
      id: 'stream-0',
      kind: 'stream',
      sha256: packSha,
      bytes: packData.byteLength,
      url: `${casOrigin}/${packSha}.bin`,
      pageBytes,
      pageHashes,
    }],
    entries: [
      ['voice/001.ogg', 0, voice1.byteLength, sha(voice1), 1, 0, 0],
      ['voice/002.ogg', 0, voice2.byteLength, sha(voice2), 1, 0, voice1.byteLength],
      // 相同字节哈希、不同逻辑路径与精确 MIME 类型
      ['meta/note.txt', 1, sameBytes.byteLength, sha(sameBytes), 1, 0, voice1.byteLength + voice2.byteLength],
      ['meta/note.json', 2, sameBytes.byteLength, sha(sameBytes), 1, 0, voice1.byteLength + voice2.byteLength],
      ['nscript.dat', 3, largeFile.byteLength, sha(largeFile), 0],
      ['empty.dat', 3, 0, EMPTY_SHA256, 1],
    ],
    engineResources,
    ons: { pilot: 'clannad', title: 'CLANNAD', versionId, engine: engineSha, gamedir: '/game', savedir: '/save', args: [] },
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifestDoc), 'utf8');
  const manifestSha = sha(manifestBytes);
  const pointer = {
    schema: 1,
    delivery: 'cas-pack',
    pilot: 'clannad',
    versionId,
    inventorySha256,
    resourceOrigin: casOrigin,
    packManifest: {
      sha256: manifestSha,
      bytes: manifestBytes.byteLength,
      url: `${casOrigin}/${manifestSha}.bin`,
      pageBytes,
      smallFileMaxBytes: 262144,
      packCount: 1,
      entryCount: manifestDoc.entries.length,
    },
    engineResources,
  };
  return { pointer, manifestDoc, manifestBytes, manifestSha, packData, packSha, entry: { id: 'clannad', versionId } };
}

test('computePageSpans calculates single-page, cross-page, multi-page, and empty slices accurately', () => {
  assert.deepEqual(computePageSpans(0, 0, 512 * 1024, 1024 * 1024), []);
  const single = computePageSpans(100, 500, 65536, 200000);
  assert.equal(single.length, 1);
  assert.deepEqual(single[0], { pageIndex: 0, pageStart: 0, pageEnd: 65535, pageLength: 65536, sliceStart: 100, sliceEnd: 600, destOffset: 0, copyLength: 500 });

  // Crosses 3 pages (page 0 tail, full page 1, partial tail page 2)
  const multi = computePageSpans(65500, 65600, 65536, 140000);
  assert.equal(multi.length, 3);
  assert.equal(multi[0].pageIndex, 0);
  assert.equal(multi[0].copyLength, 36);
  assert.equal(multi[1].pageIndex, 1);
  assert.equal(multi[1].copyLength, 65536);
  assert.equal(multi[2].pageIndex, 2);
  assert.equal(multi[2].pageLength, 140000 - 131072);
  assert.equal(multi[2].copyLength, 28);
  assert.equal(multi.reduce((s, x) => s + x.copyLength, 0), 65600);

  assert.throws(() => computePageSpans(100, 100, 65536, 150));
  assert.throws(() => computePageSpans(-1, 10, 65536, 1000));
});

test('parseStrictContentRange rejects malformed, mismatched, multi-range, and unknown-total headers', () => {
  assert.deepEqual(parseStrictContentRange('bytes 0-65535/100000', 0, 65535, 100000), { start: 0, end: 65535, total: 100000, length: 65536 });
  for (const bad of [
    null,
    '',
    'bytes */100000',
    'bytes 0-65535/*',
    'bytes 0-65534/100000',
    'bytes 1-65535/100000',
    'bytes 0-65535/99999',
    'bytes 0-10, 20-30/100000',
    'items 0-65535/100000',
  ]) {
    assert.equal(parseStrictContentRange(bad, 0, 65535, 100000), null, String(bad));
  }
});

test('pack manifest validation & hydration preserve per-path MIME for duplicate hashes and integrate with CasResolver', async () => {
  const f = buildFixture();
  validatePackPointer(f.pointer, f.entry);
  const validated = validatePackManifest(f.manifestDoc, { pilot: 'clannad', versionId: f.entry.versionId, inventorySha256: f.pointer.inventorySha256 });
  const hydrated = hydrateCasManifestFromPack(validated, f.manifestSha);
  const resolver = createCasResolver(hydrated, f.entry);
  assert.equal(resolver.files.get('meta/note.txt').contentType, 'text/plain; charset=utf-8');
  assert.equal(resolver.files.get('meta/note.json').contentType, 'application/json');
  assert.equal(resolver.files.get('meta/note.txt').sha256, resolver.files.get('meta/note.json').sha256);
  assert.equal(resolver.files.get('nscript.dat').pack, undefined);
  assert.equal(resolver.files.get('voice/002.ogg').pack.id, 'stream-0');
  assert.equal(hydrated.packManifest.sha256, f.manifestSha);
  assert.equal(hydrated.ons.files.length, 6);
});

test('readCasManifest & loadCasManifest hydrate delivery="cas-pack" with omit credentials and reject tampered manifests', async () => {
  const f = buildFixture();
  const cdnCalls = [];
  const packFetcher = async (url, init) => {
    cdnCalls.push({ url, credentials: init.credentials, redirect: init.redirect });
    return new Response(f.manifestBytes, { status: 200, headers: { 'content-length': String(f.manifestBytes.byteLength) } });
  };
  const hydrated = await readCasManifest(new Response(JSON.stringify(f.pointer), { status: 200 }), f.entry, { packFetcher });
  assert.equal(hydrated.delivery, 'cas');
  assert.equal(hydrated.packManifest.sha256, f.manifestSha);
  assert.equal(cdnCalls.length, 1);
  assert.equal(cdnCalls[0].url, f.pointer.packManifest.url);
  assert.equal(cdnCalls[0].credentials, 'omit');
  assert.equal(cdnCalls[0].redirect, 'error');

  // loadCasManifest must NOT leak same-origin API credentials fetcher into CDN pack manifest fetch
  const apiCalls = [];
  const loaded = await loadCasManifest(f.entry, {
    fetcher: async (url, init) => { apiCalls.push({ url, init }); return new Response(JSON.stringify(f.pointer), { status: 200 }); },
    packFetcher,
  });
  assert.equal(apiCalls.length, 1);
  assert.equal(loaded.resources.length, 6);

  // Tampered manifest bytes fail checksum
  const tampered = Buffer.from(f.manifestBytes);
  tampered[tampered.length - 1] ^= 0x01;
  await assert.rejects(
    loadPackManifest(f.pointer, f.entry, { fetcher: async () => new Response(tampered, { status: 200 }) }),
    /checksum/i,
  );

  // Non-200 or 206 manifest response rejected
  await assert.rejects(
    loadPackManifest(f.pointer, f.entry, { fetcher: async () => new Response(f.manifestBytes, { status: 206, headers: { 'content-range': `bytes 0-${f.manifestBytes.byteLength - 1}/${f.manifestBytes.byteLength}` } }) }),
    /failed 206/i,
  );

  // Out-of-bounds entry rejected
  const badManifest = structuredClone(f.manifestDoc);
  badManifest.entries[0][6] = f.packData.byteLength; // offset overflow
  assert.throws(() => validatePackManifest(badManifest), /bounds/i);
});
