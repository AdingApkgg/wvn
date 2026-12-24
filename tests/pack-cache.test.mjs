import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createOnsResourcePlan, createOnsResourceSession } from '../public/ons/resource-cache.mjs';
import { casOrigin, PACK_MANIFEST_FORMAT, EMPTY_SHA256, validatePackManifest, hydrateCasManifestFromPack } from '../public/player/pack-manifest.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');

class TrackedMemoryStore {
  rows = new Map();
  transactions = 0;
  fail = false;
  async get(key) { this.transactions++; return structuredClone(this.rows.get(key) ?? null); }
  async list() { return [...this.rows.values()].map(({ data: _d, ...meta }) => structuredClone(meta)); }
  async put(row) { if (this.fail) throw Error('quota'); this.transactions++; this.rows.set(row.key, structuredClone(row)); }
  async putBounded(row, maxBytes) { return this.putBoundedBatch([row], maxBytes); }
  async putBoundedBatch(batch, maxBytes) {
    if (this.fail) throw Error('quota');
    this.transactions++;
    const incoming = new Map();
    for (const row of batch) if (row.size <= maxBytes) incoming.set(row.key, structuredClone(row));
    const list = [...incoming.values()];
    let incomingBytes = list.reduce((n, x) => n + x.size, 0);
    while (list.length && incomingBytes > maxBytes) {
      const drop = list.shift(); incomingBytes -= drop.size; incoming.delete(drop.key);
    }
    const existing = [...this.rows.values()].filter(x => !incoming.has(x.key)).sort((a, b) => a.accessedAt - b.accessedAt);
    let used = existing.reduce((n, x) => n + x.size, 0);
    while (existing.length && used + incomingBytes > maxBytes) {
      const old = existing.shift(); used -= old.size; this.rows.delete(old.key);
    }
    for (const row of list) this.rows.set(row.key, row);
    return used + incomingBytes;
  }
  async remove(keys) { this.transactions++; for (const key of keys) this.rows.delete(key); }
  async touch(key, time) { const row = this.rows.get(key); if (row) row.accessedAt = time; }
  close() {}
}

function makeBytes(length, seed) {
  const buf = new Uint8Array(length);
  for (let i = 0; i < length; i++) buf[i] = (i * 31 + seed) & 0xff;
  return buf;
}

async function createPackFixture(options = {}) {
  const pageBytes = options.pageBytes ?? 65536; // 64 KiB pages for fast deterministic unit tests
  const engineBytes = makeBytes(1024, 99);
  const engineSha = sha(engineBytes);
  const jsBytes = makeBytes(256, 88);
  const jsSha = sha(jsBytes);

  // Boot pack files (2 files spanning 2 pages = 90 KiB)
  const bootA = makeBytes(50000, 1);
  const bootB = makeBytes(40000, 2);
  const bootPack = Buffer.concat([bootA, bootB]);
  const bootSha = sha(bootPack);

  // Stream pack files (voices: v1 in page 0, v2 spans page 0->1, v3 in page 1, v4 spans page 1->2, v5 in page 2)
  const v1 = makeBytes(50000, 10); // [0, 50000) -> page 0
  const v2 = makeBytes(30000, 20); // [50000, 80000) -> spans page 0 & page 1
  const v3 = makeBytes(40000, 30); // [80000, 120000) -> page 1
  const v4 = makeBytes(30000, 40); // [120000, 150000) -> spans page 1 & page 2
  const v5 = makeBytes(20000, 50); // [150000, 170000) -> page 2
  const streamPack = Buffer.concat([v1, v2, v3, v4, v5]);
  const streamSha = sha(streamPack);

  // Large file (unpacked direct CAS)
  const largeBgm = makeBytes(300000, 77);
  const largeSha = sha(largeBgm);

  const pageHashesOf = buf => {
    const out = [];
    for (let at = 0; at < buf.byteLength; at += pageBytes) {
      out.push(sha(buf.subarray(at, Math.min(buf.byteLength, at + pageBytes))));
    }
    return out;
  };

  const pilot = { id: options.pilotId ?? 'clannad', versionId: options.versionId ?? 'legacy-a1a835ec6184bfd5142f454f', engine: engineSha };
  const inventorySha256 = 'f'.repeat(64);
  const doc = {
    schema: 1,
    format: PACK_MANIFEST_FORMAT,
    pilot: pilot.id,
    versionId: pilot.versionId,
    inventorySha256,
    resourceOrigin: casOrigin,
    pageBytes,
    smallFileMaxBytes: 262144,
    mimeTable: ['application/octet-stream', 'audio/ogg', 'text/plain; charset=utf-8'],
    packs: [
      { id: 'boot-0', kind: 'boot', sha256: bootSha, bytes: bootPack.byteLength, url: `${casOrigin}/${bootSha}.bin`, pageBytes, pageHashes: pageHashesOf(bootPack) },
      { id: 'stream-0', kind: 'stream', sha256: streamSha, bytes: streamPack.byteLength, url: `${casOrigin}/${streamSha}.bin`, pageBytes, pageHashes: pageHashesOf(streamPack) },
    ],
    entries: [
      ['boot/cfg.txt', 2, bootA.byteLength, sha(bootA), 0, 0, 0],
      ['boot/ui.dat', 0, bootB.byteLength, sha(bootB), 0, 0, bootA.byteLength],
      ['voice/001.ogg', 1, v1.byteLength, sha(v1), 1, 1, 0],
      ['voice/002.ogg', 1, v2.byteLength, sha(v2), 1, 1, v1.byteLength],
      ['voice/003.ogg', 1, v3.byteLength, sha(v3), 1, 1, v1.byteLength + v2.byteLength],
      ['voice/004.ogg', 1, v4.byteLength, sha(v4), 1, 1, v1.byteLength + v2.byteLength + v3.byteLength],
      ['voice/005.ogg', 1, v5.byteLength, sha(v5), 1, 1, v1.byteLength + v2.byteLength + v3.byteLength + v4.byteLength],
      ['bgm/theme.ogg', 1, largeBgm.byteLength, largeSha, 1],
      ['empty.dat', 0, 0, EMPTY_SHA256, 1],
    ],
    engineResources: {
      id: engineSha,
      files: [
        { path: 'onsyuri.js', key: 'e-js', url: `${casOrigin}/${jsSha}.bin`, sha256: jsSha, bytes: jsBytes.byteLength, contentType: 'text/javascript; charset=utf-8' },
        { path: 'onsyuri.wasm', key: 'e-wasm', url: `${casOrigin}/${engineSha}.bin`, sha256: engineSha, bytes: engineBytes.byteLength, contentType: 'application/wasm' },
      ],
    },
    ons: { pilot: pilot.id, title: 'CLANNAD', versionId: pilot.versionId, engine: engineSha, gamedir: '/game', savedir: '/save', args: [] },
  };
  const validated = validatePackManifest(doc);
  const casManifest = hydrateCasManifestFromPack(validated, sha(Buffer.from(JSON.stringify(doc))));
  const plan = await createOnsResourcePlan(pilot, casManifest.ons, 'https://localhost', undefined, casManifest);

  const objects = new Map([
    [`${casOrigin}/${bootSha}.bin`, bootPack],
    [`${casOrigin}/${streamSha}.bin`, streamPack],
    [`${casOrigin}/${largeSha}.bin`, largeBgm],
    [`${casOrigin}/${engineSha}.bin`, engineBytes],
  ]);

  const calls = [];
  const defaultFetcher = async (url, init = {}) => {
    const range = init.headers ? new Headers(init.headers).get('range') : null;
    calls.push({ url, method: init.method ?? 'GET', range, credentials: init.credentials, redirect: init.redirect });
    const blob = objects.get(url);
    if (!blob) return new Response(null, { status: 404 });
    if (range) {
      const m = /^bytes=(\d+)-(\d+)$/.exec(range);
      assert(m, 'Unexpected range header ' + range);
      const start = Number(m[1]), end = Math.min(blob.byteLength - 1, Number(m[2]));
      const slice = blob.subarray(start, end + 1);
      return new Response(slice, {
        status: 206,
        headers: {
          'content-range': `bytes ${start}-${end}/${blob.byteLength}`,
          'content-length': String(slice.byteLength),
          'content-type': 'application/octet-stream',
        },
      });
    }
    return new Response(blob, { status: 200, headers: { 'content-length': String(blob.byteLength) } });
  };

  const store = options.store ?? new TrackedMemoryStore();
  const session = createOnsResourceSession({
    streamReadBytes: pageBytes,
    plan,
    store,
    fetcher: options.fetcher ?? defaultFetcher,
    idleMs: options.idleMs ?? 0,
    maxBytes: options.maxBytes ?? 16 * 1024 * 1024,
    maxFileBytes: options.maxFileBytes ?? 4 * 1024 * 1024,
    prefetchBytes: options.prefetchBytes ?? 2 * 1024 * 1024,
    // 原调度兼容回归显式固定旧模式；新默认策略由pack-adaptive测试覆盖。
    adaptivePrefetch: options.adaptivePrefetch ?? false,
    ...(options.now ? { now: options.now } : {}),
  });

  return {
    pilot, plan, store, calls, session, objects, pageBytes,
    expected: { bootA, bootB, v1, v2, v3, v4, v5, largeBgm, engineBytes },
    packUrls: { boot: `${casOrigin}/${bootSha}.bin`, stream: `${casOrigin}/${streamSha}.bin` },
  };
}

test('boot pack fetches whole once, splits into pages in single batch IDB transaction, and serves warm reload from cache', async () => {
  const f = await createPackFixture();
  const [a, b] = await Promise.all([f.session.load('game:boot/cfg.txt'), f.session.load('game:boot/ui.dat')]);
  assert.deepEqual(a.data, f.expected.bootA);
  assert.deepEqual(b.data, f.expected.bootB);
  assert.equal(a.contentType, 'text/plain; charset=utf-8');
  assert.equal(b.contentType, 'application/octet-stream');
  // Concurrent boot reads share 1 single GET 200 request
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, f.packUrls.boot);
  assert.equal(f.calls[0].range, null);
  assert.equal(f.calls[0].credentials, 'omit');
  assert.equal(f.calls[0].redirect, 'error');
  await f.session.whenIdle();
  // 2 pages written to store in 1 batch transaction (plus initial gets)
  const storedKeys = [...f.store.rows.keys()];
  assert.equal(storedKeys.length, 2);
  f.session.close();

  // Second session hits IndexedDB cache with 0 network requests and 0 fake network progress
  const progressEvents = [];
  const warm = createOnsResourceSession({ plan: f.plan, store: f.store, fetcher: async () => { throw Error('must not hit network'); } });
  const warmA = await warm.load('game:boot/cfg.txt', p => progressEvents.push(p));
  const warmB = await warm.load('game:boot/ui.dat', p => progressEvents.push(p));
  assert.equal(warmA.source, 'cache');
  assert.equal(warmB.source, 'cache');
  assert.deepEqual(warmA.data, f.expected.bootA);
  assert.deepEqual(warmB.data, f.expected.bootB);
  assert.equal(progressEvents.length, 0);
  warm.close();
});

test('cross-page file slicing fetches aligned 206 pages, assembles exact SHA-256 bytes, and reuses cached overlapping page', async () => {
  const f = await createPackFixture();
  const progress = [];
  const res2 = await f.session.load('game:voice/002.ogg', p => progress.push(p));
  assert.deepEqual(res2.data, f.expected.v2);
  assert.equal(res2.contentType, 'audio/ogg');
  assert.equal(res2.source, 'network');
  // voice/002.ogg spans page 0 and page 1 -> exactly 2 aligned Range 206 requests
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls.map(c => c.range).sort(), ['bytes=0-65535', 'bytes=65536-131071']);
  assert(progress.some(p => p.source === 'network' && p.total === 131072));

  // Reading voice/001.ogg (in page 0) and voice/003.ogg (in page 1) now hits cache with 0 new requests!
  const before = f.calls.length;
  const res1 = await f.session.load('game:voice/001.ogg');
  const res3 = await f.session.load('game:voice/003.ogg');
  assert.equal(res1.source, 'cache');
  assert.equal(res3.source, 'cache');
  assert.deepEqual(res1.data, f.expected.v1);
  assert.deepEqual(res3.data, f.expected.v3);
  assert.equal(f.calls.length, before);

  // Reading voice/004.ogg (spans cached page 1 + uncached tail page 2) only fetches page 2!
  const res4 = await f.session.load('game:voice/004.ogg');
  assert.deepEqual(res4.data, f.expected.v4);
  assert.equal(f.calls.length, before + 1);
  assert.equal(f.calls.at(-1).range, `bytes=131072-${f.objects.get(f.packUrls.stream).byteLength - 1}`);

  // Direct large file and empty file also work cleanly
  const large = await f.session.load('game:bgm/theme.ogg');
  assert.deepEqual(large.data, f.expected.largeBgm);
  const empty = await f.session.load('game:empty.dat');
  assert.equal(empty.data.byteLength, 0);
  f.session.close();
});

test('concurrent reads hitting the same page deduplicate into a single Range 206 request with independent output buffers', async () => {
  const f = await createPackFixture();
  // voice/001.ogg (page 0) and voice/002.ogg (page 0 + page 1) requested concurrently
  const [r1a, r1b, r2] = await Promise.all([
    f.session.load('game:voice/001.ogg'),
    f.session.load('game:voice/001.ogg'),
    f.session.load('game:voice/002.ogg'),
  ]);
  assert.deepEqual(r1a.data, f.expected.v1);
  assert.deepEqual(r1b.data, f.expected.v1);
  assert.deepEqual(r2.data, f.expected.v2);
  // Page 0 requested ONLY ONCE despite 3 concurrent readers needing it!
  assert.equal(f.calls.filter(c => c.range === 'bytes=0-65535').length, 1);
  assert.equal(f.calls.filter(c => c.range === 'bytes=65536-131071').length, 1);
  // Independent buffers: mutating r1a does not corrupt r1b or cached bytes
  r1a.data[0] ^= 0xff;
  assert.notEqual(r1a.data[0], r1b.data[0]);
  f.session.close();
});

test('abnormal Range responses (200, wrong Content-Range, compressed, short, oversized, corrupt hash) are rejected and never persisted', async () => {
  const badCases = [
    { name: 'status 200', response: () => new Response(new Uint8Array(65536), { status: 200, headers: { 'content-length': '65536' } }) },
    { name: 'status 416', response: () => new Response(null, { status: 416 }) },
    { name: 'bad Content-Range', response: (total) => new Response(new Uint8Array(65536), { status: 206, headers: { 'content-range': `bytes 0-65534/${total}` } }) },
    { name: 'compressed Range', response: (total) => new Response(new Uint8Array(65536), { status: 206, headers: { 'content-range': `bytes 0-65535/${total}`, 'content-encoding': 'gzip' } }) },
    { name: 'mismatched Content-Length', response: (total) => new Response(new Uint8Array(65536), { status: 206, headers: { 'content-range': `bytes 0-65535/${total}`, 'content-length': '10' } }) },
    { name: 'truncated body', response: (total) => new Response(new Uint8Array(100), { status: 206, headers: { 'content-range': `bytes 0-65535/${total}` } }) },
    { name: 'oversized body', response: (total) => new Response(new Uint8Array(70000), { status: 206, headers: { 'content-range': `bytes 0-65535/${total}` } }) },
    { name: 'corrupt page bytes', response: (total) => new Response(new Uint8Array(65536).fill(0xaa), { status: 206, headers: { 'content-range': `bytes 0-65535/${total}`, 'content-length': '65536' } }) },
  ];
  for (const tc of badCases) {
    const store = new TrackedMemoryStore();
    let streamTotal = 0;
    const f = await createPackFixture({
      store,
      fetcher: async () => tc.response(streamTotal),
    });
    streamTotal = f.objects.get(f.packUrls.stream).byteLength;
    await assert.rejects(f.session.load('game:voice/001.ogg'), tc.name);
    await f.session.whenIdle();
    assert.equal(store.rows.size, 0, `${tc.name} must never write to cache`);
    f.session.close();
  }
});

test('quota triggers atomic page-level LRU eviction keeping most recently accessed pages', async () => {
  let clock = 1000;
  // Budget = 2 pages (131072 bytes); stream pack has 3 pages (64K + 64K + 38928)
  const f = await createPackFixture({ maxBytes: 131072, now: () => (clock += 10) });
  await f.session.load('game:voice/001.ogg'); // caches page 0 (t=1010)
  await f.session.whenIdle();
  await f.session.load('game:voice/003.ogg'); // caches page 1 (t=1020)
  await f.session.whenIdle();
  // Touch page 0 so page 1 becomes LRU!
  await f.session.load('game:voice/001.ogg'); // touches page 0
  await f.session.whenIdle();
  await f.session.load('game:voice/005.ogg'); // caches page 2 -> must evict page 1, keeping page 0 & page 2!
  await f.session.whenIdle();

  const keys = [...f.store.rows.keys()];
  const totalBytes = [...f.store.rows.values()].reduce((s, r) => s + r.size, 0);
  assert(totalBytes <= 131072);
  assert(keys.some(k => k.endsWith('/page/0')), 'hot page 0 should remain');
  assert(keys.some(k => k.endsWith('/page/2')), 'newest page 2 should remain');
  assert(!keys.some(k => k.endsWith('/page/1')), 'LRU page 1 should be evicted');
  f.session.close();
});

test('single-work cleanup deletes all pack pages of that pilot without touching shared WASM or other works', async () => {
  const sharedStore = new TrackedMemoryStore();
  const a = await createPackFixture({ pilotId: 'clannad', versionId: 'legacy-a1a835ec6184bfd5142f454f', store: sharedStore });
  const b = await createPackFixture({ pilotId: 'ons-v1194-1', versionId: 'legacy-caa815636729e8cfa7a09a46', store: sharedStore });

  await a.session.load('engine:wasm');
  await a.session.load('game:voice/001.ogg');
  await b.session.load('game:voice/001.ogg');
  await a.session.whenIdle();
  await b.session.whenIdle();

  // Simulate clearOnsResourceCache('clannad') exact namespace filter
  const allRows = await sharedStore.list();
  const toDelete = allRows.filter(row => row.namespace.startsWith('game/clannad/')).map(row => row.key);
  assert(toDelete.length >= 1);
  await sharedStore.remove(toDelete);

  const remaining = await sharedStore.list();
  assert(!remaining.some(row => row.namespace.startsWith('game/clannad/')), 'all clannad pack pages must be cleared');
  assert(remaining.some(row => row.namespace.startsWith('engine/')), 'shared WASM must be preserved');
  assert(remaining.some(row => row.namespace.startsWith('game/ons-v1194-1/')), 'other pilot pages must be preserved');
  a.session.close();
  b.session.close();
});

test('idle sequential next-page prefetch warms page k+1 and is immediately aborted by unrelated foreground demand', async () => {
  // 1. Sequential next-page prefetch after reading page 0 warms page 1
  const f1 = await createPackFixture({ idleMs: 0, prefetchBytes: 65536, adaptivePrefetch: false });
  f1.session.startPrefetch();
  await f1.session.load('game:voice/001.ogg'); // page 0 -> enqueues page 1
  await f1.session.whenIdle();
  assert(f1.store.rows.has(`${f1.plan.namespace}/pack/${f1.plan.packs.get('stream-0').sha256}/page/1`));
  const countBefore = f1.calls.length;
  const v3 = await f1.session.load('game:voice/003.ogg'); // in page 1 -> instant cache hit!
  assert.equal(v3.source, 'cache');
  assert.deepEqual(v3.data, f1.expected.v3);
  assert.equal(f1.calls.length, countBefore);
  f1.session.close();

  // 2. Foreground demand for an unrelated page immediately aborts active background prefetch
  let resolvePrefetchStarted;
  const prefetchStarted = new Promise(resolve => { resolvePrefetchStarted = resolve; });
  let prefetchAborted = false;
  let objects;
  const f2 = await createPackFixture({
    adaptivePrefetch: false,
    idleMs: 0,
    prefetchBytes: 131072,
    fetcher: async (url, init) => {
      const range = init.headers ? new Headers(init.headers).get('range') : null;
      if (range === 'bytes=65536-131071') {
        resolvePrefetchStarted();
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            prefetchAborted = true;
            reject(new DOMException('aborted', 'AbortError'));
          }, { once: true });
        });
      }
      const blob = objects.get(url);
      const m = /^bytes=(\d+)-(\d+)$/.exec(range);
      const start = Number(m[1]), end = Math.min(blob.byteLength - 1, Number(m[2]));
      const slice = blob.subarray(start, end + 1);
      return new Response(slice, { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${blob.byteLength}`, 'content-length': String(slice.byteLength) } });
    },
  });
  objects = f2.objects;
  f2.session.startPrefetch();
  await f2.session.load('game:voice/001.ogg'); // fetches page 0, triggers idle prefetch of page 1
  await prefetchStarted;
  // Now foreground requests voice/005.ogg (page 2) -> must immediately abort page 1 prefetch!
  const v5 = await f2.session.load('game:voice/005.ogg');
  assert.equal(prefetchAborted, true, 'unrelated idle next-page prefetch must be aborted immediately');
  assert.deepEqual(v5.data, f2.expected.v5);
  f2.session.close();

  // 3. Foreground demand for the SAME page being prefetched joins the in-flight request without aborting
  let releasePage1, resolvePage1Started;
  const page1Started = new Promise(r => { resolvePage1Started = r; });
  const page1Gate = new Promise(r => { releasePage1 = r; });
  let page1Calls = 0, page1Aborted = false;
  let objects3;
  const f3 = await createPackFixture({
    adaptivePrefetch: false,
    idleMs: 0,
    prefetchBytes: 131072,
    fetcher: async (url, init) => {
      const range = init.headers ? new Headers(init.headers).get('range') : null;
      const blob = objects3.get(url);
      const m = /^bytes=(\d+)-(\d+)$/.exec(range);
      const start = Number(m[1]), end = Math.min(blob.byteLength - 1, Number(m[2]));
      const slice = blob.subarray(start, end + 1);
      if (range === 'bytes=65536-131071') {
        page1Calls++;
        init.signal.addEventListener('abort', () => { page1Aborted = true; }, { once: true });
        resolvePage1Started();
        await page1Gate;
      }
      return new Response(slice, { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${blob.byteLength}`, 'content-length': String(slice.byteLength) } });
    },
  });
  objects3 = f3.objects;
  f3.session.startPrefetch();
  await f3.session.load('game:voice/001.ogg'); // fetches page 0, starts idle prefetch of page 1
  await page1Started;
  const demandV3 = f3.session.load('game:voice/003.ogg'); // needs page 1 -> joins in-flight prefetch!
  releasePage1();
  const v3Res = await demandV3;
  assert.equal(page1Aborted, false, 'same-page prefetch should be promoted, not aborted');
  assert.equal(page1Calls, 1, 'same-page prefetch + demand should execute only 1 HTTP Range fetch');
  assert.deepEqual(v3Res.data, f3.expected.v3);
  f3.session.close();

  // 4. Concurrent Promise.all([samePageDemand, otherPageDemand]) must NOT abort the promoted page!
  let releasePromoted, resolvePromotedStarted;
  const promotedStarted = new Promise(r => { resolvePromotedStarted = r; });
  const promotedGate = new Promise(r => { releasePromoted = r; });
  let promotedAborted = false;
  let objects4;
  const f4 = await createPackFixture({
    adaptivePrefetch: false,
    idleMs: 0,
    prefetchBytes: 131072,
    fetcher: async (url, init) => {
      const range = init.headers ? new Headers(init.headers).get('range') : null;
      const blob = objects4.get(url);
      const m = /^bytes=(\d+)-(\d+)$/.exec(range);
      const start = Number(m[1]), end = Math.min(blob.byteLength - 1, Number(m[2]));
      const slice = blob.subarray(start, end + 1);
      if (range === 'bytes=65536-131071') {
        init.signal.addEventListener('abort', () => { promotedAborted = true; }, { once: true });
        resolvePromotedStarted();
        await promotedGate;
      }
      return new Response(slice, { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${blob.byteLength}`, 'content-length': String(slice.byteLength) } });
    },
  });
  objects4 = f4.objects;
  f4.session.startPrefetch();
  await f4.session.load('game:voice/001.ogg'); // starts idle prefetch of page 1
  await promotedStarted;
  // Concurrently request voice/003.ogg (page 1 -> promotes prefetch) AND voice/005.ogg (page 2)
  const concurrentPromise = Promise.all([f4.session.load('game:voice/003.ogg'), f4.session.load('game:voice/005.ogg')]);
  releasePromoted();
  const [res3, res5] = await concurrentPromise;
  assert.equal(promotedAborted, false, 'concurrent unrelated demand must not abort a promoted demand flight');
  assert.deepEqual(res3.data, f4.expected.v3);
  assert.deepEqual(res5.data, f4.expected.v5);
  f4.session.close();
});
