// 可复现的 ONS 混合 Packfile vs 单文件 CAS 真实 Chromium + IndexedDB 对比基准脚本。
// 仅在本地隔离回环服务与临时 Chromium 上下文运行，不触碰生产数据库或 B2 桶。
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { buildHybridPacks } from './migration/pack-cas.mjs';

const sha = buf => createHash('sha256').update(buf).digest('hex');
function makeBytes(length, seed) {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (i * 37 + seed) & 0xff;
  return out;
}
function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[Math.max(0, idx)].toFixed(2));
}
function chromeLaunchOptions() {
  const opts = { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] };
  const candidate = process.env.WG_CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => existsSync(p));
  if (candidate) opts.executablePath = candidate;
  return opts;
}

const PROFILES = [
  {
    id: 'clannad',
    title: 'CLANNAD（高密度短语音型，匹配线上 20 KiB 语音分布）',
    versionId: 'legacy-a1a835ec6184bfd5142f454f',
    bootSmallCount: 6,
    bootSmallSize: 64 * 1024,
    voiceCount: 120,
    voiceMinBytes: 16 * 1024,
    voiceMaxBytes: 30 * 1024,
    spriteCount: 40,
    spriteBytes: 48 * 1024,
    largeFiles: [{ path: 'bgm/theme.ogg', bytes: 420 * 1024, lazyload: true }],
    networkMissRttMs: 195, // 跨境冷对象回源 RTT（恰好越过 180 ms 顶部加载条阈值）
    readPauseMs: 80,       // 快速连点推剧情时的句间停顿（给空闲下一页预读留出窗口）
  },
  {
    id: 'ons-v1194-1',
    title: '缘之空 ons-v1194-1（中高码率语音 + 频繁立绘差分型）',
    versionId: 'legacy-caa815636729e8cfa7a09a46',
    bootSmallCount: 10,
    bootSmallSize: 80 * 1024,
    voiceCount: 120,
    voiceMinBytes: 50 * 1024,
    voiceMaxBytes: 82 * 1024,
    spriteCount: 40,
    spriteBytes: 85 * 1024,
    largeFiles: [{ path: 'bgm/sora.ogg', bytes: 520 * 1024, lazyload: true }],
    networkMissRttMs: 195,
    readPauseMs: 80,
  },
];

async function runProfile(browser, profile) {
  const root = new URL('../', import.meta.url);
  const pageBytes = 512 * 1024;
  const engineBytes = makeBytes(64 * 1024, 99);
  const engineSha = sha(engineBytes);
  const jsBytes = makeBytes(1024, 88);
  const jsSha = sha(jsBytes);
  const engineResources = {
    id: engineSha,
    files: [
      { path: 'onsyuri.js', key: 'e-js', url: `https://wvn-s3-zi0.saop.cc/${jsSha}.bin`, sha256: jsSha, bytes: jsBytes.byteLength, contentType: 'text/javascript; charset=utf-8' },
      { path: 'onsyuri.wasm', key: 'e-wasm', url: `https://wvn-s3-zi0.saop.cc/${engineSha}.bin`, sha256: engineSha, bytes: engineBytes.byteLength, contentType: 'application/wasm' },
    ],
  };

  const items = [];
  for (let i = 0; i < profile.bootSmallCount; i++) {
    items.push({ path: `sys/boot_${String(i + 1).padStart(2, '0')}.dat`, lazyload: false, data: makeBytes(profile.bootSmallSize, i + 1) });
  }
  for (let i = 0; i < profile.voiceCount; i++) {
    const span = profile.voiceMaxBytes - profile.voiceMinBytes;
    const size = profile.voiceMinBytes + ((i * 7919) % Math.max(1, span));
    items.push({ path: `voice/v_${String(i + 1).padStart(4, '0')}.ogg`, lazyload: true, data: makeBytes(size, 100 + i) });
  }
  for (let i = 0; i < profile.spriteCount; i++) {
    items.push({ path: `cg/sp_${String(i + 1).padStart(3, '0')}.png`, lazyload: true, data: makeBytes(profile.spriteBytes, 500 + i) });
  }
  for (const lf of profile.largeFiles) {
    items.push({ path: lf.path, lazyload: lf.lazyload, data: makeBytes(lf.bytes, 900) });
  }

  const built = await buildHybridPacks({
    pilot: profile.id,
    versionId: profile.versionId,
    inventorySha256: sha(Buffer.from(profile.id + ':bench-v1')),
    engine: engineSha,
    engineResources,
    items,
    pageBytes,
    smallFileMaxBytes: 256 * 1024,
  });

  // Build legacy single-file CAS manifest for apples-to-apples comparison
  const legacyResources = items.map((item, idx) => {
    const h = sha(item.data);
    return {
      path: item.path,
      key: `legacy-key-${idx}`,
      url: `https://wvn-s3-zi0.saop.cc/${h}.bin`,
      sha256: h,
      bytes: item.data.byteLength,
      contentType: item.path.endsWith('.ogg') ? 'audio/ogg' : item.path.endsWith('.png') ? 'image/png' : 'application/octet-stream',
    };
  });
  const legacyManifest = {
    schema: 1,
    delivery: 'cas',
    pilot: profile.id,
    versionId: profile.versionId,
    inventorySha256: built.inventorySha256,
    resourceOrigin: 'https://wvn-s3-zi0.saop.cc',
    resources: legacyResources,
    engineResources,
    ons: {
      pilot: profile.id,
      title: profile.title,
      versionId: profile.versionId,
      engine: engineSha,
      gamedir: '/game',
      savedir: '/save',
      args: [],
      resourceOrigin: 'https://wvn-s3-zi0.saop.cc',
      files: items.map((item, idx) => ({ path: item.path, lazyload: item.lazyload, url: legacyResources[idx].url })),
    },
  };

  const packPointer = {
    schema: 1,
    delivery: 'cas-pack',
    pilot: profile.id,
    versionId: profile.versionId,
    inventorySha256: built.inventorySha256,
    resourceOrigin: 'https://wvn-s3-zi0.saop.cc',
    packManifest: {
      sha256: built.manifestSha256,
      bytes: built.manifestBytes,
      url: built.manifestUrl,
      pageBytes,
      smallFileMaxBytes: 256 * 1024,
      packCount: built.packCount,
      entryCount: built.entryCount,
    },
    engineResources,
  };

  const objects = new Map([
    [built.manifestSha256, built.manifestBuffer],
    [engineSha, engineBytes],
    [jsSha, jsBytes],
  ]);
  for (const item of items) objects.set(sha(item.data), Buffer.from(item.data));
  for (const p of built.packs) objects.set(p.descriptor.sha256, p.data);

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><meta charset="utf-8"><title>WVN Benchmark</title>');
        return;
      }
      if (url.pathname === '/api/legacy') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(legacyManifest));
        return;
      }
      if (url.pathname === '/api/pack') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(packPointer));
        return;
      }
      if (url.pathname.startsWith('/public/') && !url.pathname.includes('..')) {
        const body = await readFile(new URL('.' + url.pathname, root));
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
        res.end(body);
        return;
      }
      res.writeHead(404).end();
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  async function measureMode(mode) {
    const context = await browser.newContext();
    const page = await context.newPage();
    let httpRequests = 0, httpBytes = 0;

    const browserImmutableCache = new Set();
    await page.route('https://wvn-s3-zi0.saop.cc/**', async route => {
      const req = route.request();
      const m = /\/([a-f0-9]{64})\.bin$/.exec(req.url());
      if (!m || !objects.has(m[1])) { await route.fulfill({ status: 404 }); return; }
      const data = objects.get(m[1]);
      const range = req.headers()['range'];
      // Simulate cross-border origin RTT + ~8 MiB/s transfer speed; immutable 200 manifest hits browser HTTP cache on warm restart
      let body = data, status = 200;
      const headers = {
        'access-control-allow-origin': '*',
        'cross-origin-resource-policy': 'cross-origin',
        'cache-control': 'public, max-age=315360000, immutable, no-transform',
        'content-type': 'application/octet-stream',
      };
      if (range) {
        const rm = /^bytes=(\d+)-(\d+)$/.exec(range);
        const start = Number(rm[1]), end = Math.min(data.byteLength - 1, Number(rm[2]));
        body = data.subarray(start, end + 1);
        status = 206;
        headers['content-range'] = `bytes ${start}-${end}/${data.byteLength}`;
        headers['access-control-expose-headers'] = 'ETag, Content-Length, Content-Range, Accept-Ranges';
      }
      headers['content-length'] = String(body.byteLength);
      const isWarmImmutableHit = !range && m[1] === built.manifestSha256 && browserImmutableCache.has(m[1]);
      if (!isWarmImmutableHit) {
        httpRequests++;
        httpBytes += body.byteLength;
        const transferMs = Math.round(profile.networkMissRttMs + (body.byteLength / (8 * 1024 * 1024)) * 1000);
        await new Promise(resolve => setTimeout(resolve, transferMs));
        if (!range && m[1] === built.manifestSha256) browserImmutableCache.add(m[1]);
      }
      await route.fulfill({ status, headers, body: Buffer.from(body) });
    });

    await page.goto(origin + '/');
    const bootKeys = ['engine:wasm', ...items.filter(i => !i.lazyload).map(i => 'game:' + i.path)];
    const dialogueSteps = [];
    for (let i = 0; i < profile.voiceCount; i++) {
      const step = [`game:voice/v_${String(i + 1).padStart(4, '0')}.ogg`];
      if (i % 3 === 0 && i / 3 < profile.spriteCount) {
        step.push(`game:cg/sp_${String(Math.floor(i / 3) + 1).padStart(3, '0')}.png`);
      }
      dialogueSteps.push(step);
    }

    const res = await page.evaluate(async ({ origin, mode, pilotId, versionId, engineSha, bootKeys, dialogueSteps, readPauseMs }) => {
      // Instrument real IDBDatabase.prototype.transaction to count exact IndexedDB transactions
      let idbTxCount = 0;
      const origTx = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (...args) {
        idbTxCount++;
        return origTx.apply(this, args);
      };

      const { readCasManifest } = await import('/public/player/cas-resources.mjs');
      const { createOnsResourcePlan, openResourceCacheStore, createOnsResourceSession } = await import('/public/ons/resource-cache.mjs');
      const pilot = { id: pilotId, versionId, engine: engineSha };
      const apiPath = mode === 'pack' ? '/api/pack' : '/api/legacy';

      // 1. Cold start
      const tCold0 = performance.now();
      const casManifest = await readCasManifest(await fetch(apiPath, { cache: 'no-store' }), pilot);
      const plan = await createOnsResourcePlan(pilot, casManifest.ons, origin, undefined, casManifest);
      const store = await openResourceCacheStore();
      const session = createOnsResourceSession({ plan, store, maxBytes: 256 * 1024 * 1024, idleMs: 25, prefetchBytes: 16 * 1024 * 1024 });
      await Promise.all(bootKeys.map(k => session.load(k)));
      const coldStartMs = performance.now() - tCold0;

      // 2. Gameplay dialogue line stepping (120 sequential lines)
      session.startPrefetch();
      const lineLatencies = [];
      let loadingBarTriggers180ms = 0;
      for (const keys of dialogueSteps) {
        const t0 = performance.now();
        await Promise.all(keys.map(k => session.load(k)));
        const elapsed = performance.now() - t0;
        lineLatencies.push(elapsed);
        if (elapsed >= 180) loadingBarTriggers180ms++;
        if (readPauseMs > 0) await new Promise(r => setTimeout(r, readPauseMs));
      }
      await session.whenIdle();
      const coldStats = session.stats();
      const coldIdbTx = idbTxCount;
      session.close();

      // 3. Warm restart (new session reusing real IndexedDB!)
      const tWarm0 = performance.now();
      const warmManifest = await readCasManifest(await fetch(apiPath, { cache: 'no-store' }), pilot);
      const warmPlan = await createOnsResourcePlan(pilot, warmManifest.ons, origin, undefined, warmManifest);
      const warmSession = createOnsResourceSession({ plan: warmPlan, store, maxBytes: 256 * 1024 * 1024, idleMs: 25 });
      await Promise.all(bootKeys.map(k => warmSession.load(k)));
      const warmStartMs = performance.now() - tWarm0;
      const warmStats = warmSession.stats();
      warmSession.close();
      store.close();
      IDBDatabase.prototype.transaction = origTx;

      return {
        coldStartMs: Number(coldStartMs.toFixed(1)),
        warmStartMs: Number(warmStartMs.toFixed(1)),
        lineLatencies,
        loadingBarTriggers180ms,
        idbTransactions: coldIdbTx,
        coldStats,
        warmStats,
      };
    }, { origin, mode, pilotId: profile.id, versionId: profile.versionId, engineSha, bootKeys, dialogueSteps, readPauseMs: profile.readPauseMs });

    await context.close();
    const sorted = [...res.lineLatencies].sort((a, b) => a - b);
    return {
      mode,
      coldStartMs: res.coldStartMs,
      warmStartMs: res.warmStartMs,
      p50Ms: percentile(sorted, 50),
      p95Ms: percentile(sorted, 95),
      maxMs: percentile(sorted, 100),
      loadingBarTriggers180ms: res.loadingBarTriggers180ms,
      idbTransactions: res.idbTransactions,
      httpRequests,
      httpBytes,
      cacheHits: res.coldStats.hits,
      pageHits: res.coldStats.pageHits,
      pageDownloads: res.coldStats.pageDownloads,
      pagePreloaded: res.coldStats.pagePreloaded,
      warmCacheHits: res.warmStats.hits,
    };
  }

  try {
    const legacy = await measureMode('legacy');
    const pack = await measureMode('pack');
    return {
      pilot: profile.id,
      title: profile.title,
      objectsBefore: built.originalUniqueObjects,
      objectsAfter: built.totalObjectsAfter,
      objectReductionPct: Number((built.objectReductionRatio * 100).toFixed(2)),
      bootPacks: built.bootPackCount,
      streamPacks: built.streamPackCount,
      directLargeObjects: built.directLargeObjects,
      legacy,
      pack,
    };
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

const browser = await chromium.launch(chromeLaunchOptions());
try {
  const results = [];
  for (const profile of PROFILES) {
    results.push(await runProfile(browser, profile));
  }
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), results }, null, 2));
} finally {
  await browser.close();
}
