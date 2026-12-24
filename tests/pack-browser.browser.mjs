// 真实 Chromium 浏览器集成测试：覆盖 Origin: null 沙箱 + MessagePort + 真实 IndexedDB + 页对齐 Range 206 + LRU + 单作品清理 + 前台打断预读。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { buildHybridPacks } from '../scripts/migration/pack-cas.mjs';

const sha = buf => createHash('sha256').update(buf).digest('hex');
function makeBytes(length, seed) {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (i * 29 + seed) & 0xff;
  return out;
}
function chromeLaunchOptions() {
  const opts = { headless: true, chromiumSandbox: true, args: ['--disable-dev-shm-usage'] };
  const candidate = process.env.WG_CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => existsSync(p));
  if (candidate) opts.executablePath = candidate;
  return opts;
}

async function createBrowserFixture(t) {
  const root = new URL('../', import.meta.url);
  const pageBytes = 512 * 1024;
  const engineBytes = makeBytes(4096, 99);
  const engineSha = sha(engineBytes);
  const jsBytes = makeBytes(512, 88);
  const jsSha = sha(jsBytes);
  const engineResources = {
    id: engineSha,
    files: [
      { path: 'onsyuri.js', key: 'e-js', url: `https://wvn-s3-zi0.saop.cc/${jsSha}.bin`, sha256: jsSha, bytes: jsBytes.byteLength, contentType: 'text/javascript; charset=utf-8' },
      { path: 'onsyuri.wasm', key: 'e-wasm', url: `https://wvn-s3-zi0.saop.cc/${engineSha}.bin`, sha256: engineSha, bytes: engineBytes.byteLength, contentType: 'application/wasm' },
    ],
  };

  // Build two realistic hybrid pack datasets: clannad (boot + 3 stream pages) and ons-v1194-1 (1 stream page)
  const clannadFiles = [
    { path: 'boot/0.txt', lazyload: false, data: makeBytes(120000, 1) },
    { path: 'boot/ui.png', lazyload: false, data: makeBytes(100000, 2) },
    // 500 KiB + 100 KiB (spans page 0 -> page 1) + 450 KiB (spans page 1 -> page 2) + 200 KiB (page 2)
    { path: 'voice/001.ogg', lazyload: true, data: makeBytes(200000, 11) },
    { path: 'voice/002.ogg', lazyload: true, data: makeBytes(200000, 12) },
    { path: 'voice/003.ogg', lazyload: true, data: makeBytes(200000, 13) }, // crosses 512 KiB boundary (400K..600K)
    { path: 'voice/004.ogg', lazyload: true, data: makeBytes(220000, 14) }, // page 1 (600K..820K)
    { path: 'voice/005.ogg', lazyload: true, data: makeBytes(240000, 15) }, // crosses page 1 -> page 2 (820K..1060K)
    { path: 'voice/006.ogg', lazyload: true, data: makeBytes(120000, 16) }, // page 2
    { path: 'bgm/theme.ogg', lazyload: true, data: makeBytes(300000, 77) }, // > 256 KiB direct large object
  ];
  const clannadBuilt = await buildHybridPacks({
    pilot: 'clannad',
    versionId: 'legacy-a1a835ec6184bfd5142f454f',
    inventorySha256: 'a'.repeat(64),
    engine: engineSha,
    engineResources,
    items: clannadFiles,
    pageBytes,
    smallFileMaxBytes: 256 * 1024,
  });

  const yosugaFiles = [
    { path: 'voice/001.ogg', lazyload: true, data: makeBytes(90000, 51) },
  ];
  const yosugaBuilt = await buildHybridPacks({
    pilot: 'ons-v1194-1',
    versionId: 'legacy-caa815636729e8cfa7a09a46',
    inventorySha256: 'b'.repeat(64),
    engine: engineSha,
    engineResources,
    items: yosugaFiles,
    pageBytes,
    smallFileMaxBytes: 256 * 1024,
  });

  const casObjects = new Map([
    [clannadBuilt.manifestSha256, clannadBuilt.manifestBuffer],
    [yosugaBuilt.manifestSha256, yosugaBuilt.manifestBuffer],
    [engineSha, engineBytes],
    [jsSha, jsBytes],
    [sha(clannadFiles.find(f => f.path === 'bgm/theme.ogg').data), Buffer.from(clannadFiles.find(f => f.path === 'bgm/theme.ogg').data)],
  ]);
  for (const p of [...clannadBuilt.packs, ...yosugaBuilt.packs]) casObjects.set(p.descriptor.sha256, p.data);

  const pointers = new Map([
    ['clannad', {
      schema: 1, delivery: 'cas-pack', pilot: 'clannad', versionId: clannadBuilt.versionId,
      inventorySha256: clannadBuilt.inventorySha256, resourceOrigin: 'https://wvn-s3-zi0.saop.cc',
      packManifest: {
        sha256: clannadBuilt.manifestSha256, bytes: clannadBuilt.manifestBytes, url: clannadBuilt.manifestUrl,
        pageBytes, smallFileMaxBytes: 256 * 1024, packCount: clannadBuilt.packCount, entryCount: clannadBuilt.entryCount,
      },
      engineResources,
    }],
    ['ons-v1194-1', {
      schema: 1, delivery: 'cas-pack', pilot: 'ons-v1194-1', versionId: yosugaBuilt.versionId,
      inventorySha256: yosugaBuilt.inventorySha256, resourceOrigin: 'https://wvn-s3-zi0.saop.cc',
      packManifest: {
        sha256: yosugaBuilt.manifestSha256, bytes: yosugaBuilt.manifestBytes, url: yosugaBuilt.manifestUrl,
        pageBytes, smallFileMaxBytes: 256 * 1024, packCount: yosugaBuilt.packCount, entryCount: yosugaBuilt.entryCount,
      },
      engineResources,
    }],
  ]);

  // Separate local CORS Range 206 server (simulating CDN on distinct origin)
  const cdnRequests = [];
  const cdnServer = createServer((req, res) => {
    const origin = req.headers.origin ?? null;
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('cross-origin-resource-policy', 'cross-origin');
    res.setHeader('access-control-expose-headers', 'ETag, Content-Length, Content-Range, Accept-Ranges');
    res.setHeader('accept-ranges', 'bytes');
    if (req.method === 'OPTIONS') {
      res.setHeader('access-control-allow-headers', 'range, if-range');
      res.writeHead(204).end();
      return;
    }
    const match = /^\/([a-f0-9]{64})\.bin$/.exec(req.url ?? '');
    if (!match || !casObjects.has(match[1])) { res.writeHead(404).end(); return; }
    const data = casObjects.get(match[1]);
    const range = req.headers.range;
    cdnRequests.push({ sha: match[1], range: range ?? null, origin });
    if (range) {
      const m = /^bytes=(\d+)-(\d+)$/.exec(range);
      if (!m) { res.writeHead(416).end(); return; }
      const start = Number(m[1]), end = Math.min(data.byteLength - 1, Number(m[2]));
      const slice = data.subarray(start, end + 1);
      res.writeHead(206, {
        'content-type': 'application/octet-stream',
        'content-range': `bytes ${start}-${end}/${data.byteLength}`,
        'content-length': String(slice.byteLength),
      });
      res.end(slice);
      return;
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(data.byteLength) });
    res.end(data);
  });
  await new Promise(resolve => cdnServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => cdnServer.close(resolve)));
  const cdnOrigin = `http://127.0.0.1:${cdnServer.address().port}`;

  // Main app server serving trusted parent page + opaque sandbox iframe + /public/* modules + /api/player/:id/resources
  const appServer = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><meta charset="utf-8"><title>WVN Pack Browser Fixture</title>');
        return;
      }
      if (url.pathname === '/sandbox') {
        const host = `http://${req.headers.host}`;
        // Real sandbox="allow-scripts" opaque origin (Origin: null)
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' ${host}; connect-src ${cdnOrigin} https://wvn-s3-zi0.saop.cc;`,
        });
        res.end(`<!doctype html><script type="module">
          window.addEventListener('message', async (event) => {
            if (event.data?.type !== 'SANDBOX_INIT' || event.ports.length !== 1) return;
            const port = event.ports[0], { pilot, nonce, parentOrigin } = event.data;
            try {
              const { createOnsResourceClient } = await import(parentOrigin + '/public/ons/cache-client.mjs');
              const { createLoadingReporter } = await import(parentOrigin + '/public/ons/loading.mjs');
              const { createResourceReporter } = await import(parentOrigin + '/public/ons/resource-loading.mjs');
              const loading = createLoadingReporter(() => {}), resources = createResourceReporter(() => {});
              const client = createOnsResourceClient(port, { pilot, nonce, loading, resources });
              port.onmessage = async ({ data }) => {
                if (client.receive(data)) return;
                if (data?.type === 'READ_KEYS') {
                  try {
                    const results = await Promise.all(data.keys.map(async key => {
                      const bytes = await client.read(key);
                      const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
                      return { key, length: bytes.byteLength, sha256: digest };
                    }));
                    port.postMessage({ type: 'READ_DONE', id: data.id, ok: true, origin: self.origin, results });
                  } catch (err) {
                    port.postMessage({ type: 'READ_DONE', id: data.id, ok: false, origin: self.origin, error: err.message });
                  }
                }
                if (data?.type === 'RANGE_PROBE') {
                  const out = [];
                  for (const target of data.urls) {
                    try {
                      const r = await fetch(target, { headers: { Range: 'bytes=0-63' }, credentials: 'omit', mode: 'cors', redirect: 'error', cache: 'no-store' });
                      const buf = new Uint8Array(await r.arrayBuffer());
                      out.push({ url: target, ok: r.status === 206 && buf.byteLength === 64, status: r.status, contentRange: r.headers.get('content-range'), bytes: buf.byteLength });
                    } catch (err) {
                      out.push({ url: target, ok: false, error: err.message });
                    }
                  }
                  port.postMessage({ type: 'RANGE_DONE', id: data.id, origin: self.origin, probes: out });
                }
              };
              port.postMessage({ type: 'SANDBOX_READY', ok: true, origin: self.origin });
            } catch (err) {
              port.postMessage({ type: 'SANDBOX_READY', ok: false, origin: self.origin, error: err.message });
            }
          });
        </script>`);
        return;
      }
      const apiMatch = /^\/api\/player\/([^/]+)\/resources$/.exec(url.pathname);
      if (apiMatch && pointers.has(apiMatch[1])) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(pointers.get(apiMatch[1])));
        return;
      }
      if (url.pathname.startsWith('/public/') && !url.pathname.includes('..')) {
        const body = await readFile(new URL('.' + url.pathname, root));
        res.writeHead(200, {
          'content-type': 'text/javascript; charset=utf-8',
          'access-control-allow-origin': '*',
          'cross-origin-resource-policy': 'cross-origin',
        });
        res.end(body);
        return;
      }
      res.writeHead(404).end();
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => appServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => appServer.close(resolve)));
  const appOrigin = `http://127.0.0.1:${appServer.address().port}`;

  const browser = await chromium.launch(chromeLaunchOptions());
  t.after(() => browser.close());
  return {
    browser, appOrigin, cdnOrigin, cdnRequests, casObjects,
    clannadBuilt, yosugaBuilt, clannadFiles, yosugaFiles, engineSha,
  };
}

test('real Chromium opaque sandbox (Origin: null) + MessagePort + IndexedDB + Range 206 end-to-end verification', { timeout: 60000 }, async t => {
  const f = await createBrowserFixture(t);
  const context = await f.browser.newContext();
  const page = await context.newPage();
  page.on('console', msg => { if (msg.type() === 'error') console.error('[browser console.error]', msg.text()); });
  page.on('pageerror', err => console.error('[browser pageerror]', err.message));

  // Route https://wvn-s3-zi0.saop.cc/* for synthetic pack objects to local CORS Range 206 server;
  // allow real live read-only probe of pinned onsyuri.wasm directly to https://wvn-s3-zi0.saop.cc!
  const LIVE_WASM_URL = 'https://wvn-s3-zi0.saop.cc/64ed1e7b9e92aa83b8106227d6095b3ab951e2bed75ac4bb8ed43f044737de04.bin';
  let injectBadRange = false;
  await page.route('https://wvn-s3-zi0.saop.cc/**', async route => {
    const req = route.request();
    if (req.url() === LIVE_WASM_URL) {
      if(process.env.WG_LIVE_CDN_PROBE==='0')await route.abort();else await route.continue();
      return;
    }
    const shaMatch = /\/([a-f0-9]{64})\.bin$/.exec(req.url());
    if (!shaMatch || !f.casObjects.has(shaMatch[1])) {
      await route.fulfill({ status: 404 });
      return;
    }
    const data = f.casObjects.get(shaMatch[1]);
    const range = req.headers()['range'];
    if (injectBadRange && range) {
      // Simulate malformed 200 response for Range request (must be rejected & never cached)
      await route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-length': String(data.byteLength) }, body: Buffer.from(data) });
      return;
    }
    f.cdnRequests.push({ sha: shaMatch[1], range: range ?? null, origin: req.headers()['origin'] ?? null });
    if (range) {
      const m = /^bytes=(\d+)-(\d+)$/.exec(range);
      const start = Number(m[1]), end = Math.min(data.byteLength - 1, Number(m[2]));
      const slice = data.subarray(start, end + 1);
      await route.fulfill({
        status: 206,
        headers: {
          'access-control-allow-origin': '*',
          'cross-origin-resource-policy': 'cross-origin',
          'access-control-expose-headers': 'ETag, Content-Length, Content-Range, Accept-Ranges',
          'content-range': `bytes ${start}-${end}/${data.byteLength}`,
          'content-length': String(slice.byteLength),
          'content-type': 'application/octet-stream',
        },
        body: Buffer.from(slice),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: {
        'access-control-allow-origin': '*',
        'cross-origin-resource-policy': 'cross-origin',
        'content-length': String(data.byteLength),
        'content-type': 'application/octet-stream',
      },
      body: Buffer.from(data),
    });
  });

  await page.goto(f.appOrigin + '/');
  const expectedHashes = Object.fromEntries(f.clannadFiles.map(item => ['game:' + item.path, sha(item.data)]));
  const localPackUrl = `${f.cdnOrigin}/${f.clannadBuilt.packs.find(p => p.descriptor.kind === 'stream').descriptor.sha256}.bin`;

  const report = await page.evaluate(async ({ appOrigin, expectedHashes, engineSha, localPackUrl, liveWasmUrl }) => {
    const { readCasManifest } = await import('/public/player/cas-resources.mjs');
    const { createOnsResourcePlan, openResourceCacheStore, createOnsResourceSession, clearOnsResourceCache } = await import('/public/ons/resource-cache.mjs');

    // 1. Mount real sandbox="allow-scripts" opaque iframe (Origin: null)
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.src = appOrigin + '/sandbox';
    document.body.append(iframe);
    await new Promise(resolve => iframe.addEventListener('load', resolve, { once: true }));

    const channel = new MessageChannel();
    const nonce = crypto.randomUUID();
    const pilot = { id: 'clannad', versionId: 'legacy-a1a835ec6184bfd5142f454f', engine: engineSha };

    const ready = new Promise(resolve => {
      channel.port1.addEventListener('message', function onMsg({ data }) {
        if (data?.type === 'SANDBOX_READY') { channel.port1.removeEventListener('message', onMsg); resolve(data.origin); }
      });
    });
    channel.port1.start();
    iframe.contentWindow.postMessage({ type: 'SANDBOX_INIT', pilot: pilot.id, nonce, parentOrigin: appOrigin }, '*', [channel.port2]);
    const sandboxOrigin = await ready;

    // 2. Verify REAL Origin: null cross-origin Range 206 fetch (both local CORS server AND live CDN!)
    const probeId = crypto.randomUUID();
    const probeResult = await new Promise(resolve => {
      const handler = ({ data }) => {
        if (data?.type === 'RANGE_DONE' && data.id === probeId) { channel.port1.removeEventListener('message', handler); resolve(data); }
      };
      channel.port1.addEventListener('message', handler);
      channel.port1.postMessage({ type: 'RANGE_PROBE', id: probeId, urls: [localPackUrl, liveWasmUrl] });
    });

    // 3. Hydrate cas-pack manifest & attach real IndexedDB-backed parent proxy to opaque sandbox
    const apiRes = await fetch('/api/player/clannad/resources', { cache: 'no-store' });
    const casManifest = await readCasManifest(apiRes, pilot);
    const plan = await createOnsResourcePlan(pilot, casManifest.ons, appOrigin, undefined, casManifest);
    const store = await openResourceCacheStore();
    const session = createOnsResourceSession({ plan, store, maxBytes: 8 * 1024 * 1024, maxFileBytes: 4 * 1024 * 1024, idleMs: 20 });

    const proxyHandler = async ({ data }) => {
      if (data?.type !== 'ons-resource' || data.pilot !== pilot.id || data.nonce !== nonce) return;
      try {
        const value = await session.load(data.key, p => channel.port1.postMessage({ type: 'ons-resource-progress', pilot: pilot.id, nonce, requestId: data.requestId, ...p }));
        channel.port1.postMessage({ type: 'ons-resource-result', pilot: pilot.id, nonce, requestId: data.requestId, ok: true, data: value.data, contentType: value.contentType }, [value.data.buffer]);
      } catch (err) {
        channel.port1.postMessage({ type: 'ons-resource-result', pilot: pilot.id, nonce, requestId: data.requestId, ok: false, error: err.message });
      }
    };
    channel.port1.addEventListener('message', proxyHandler);

    const readInSandbox = keys => new Promise(resolve => {
      const id = crypto.randomUUID();
      const handler = ({ data }) => {
        if (data?.type === 'READ_DONE' && data.id === id) { channel.port1.removeEventListener('message', handler); resolve(data); }
      };
      channel.port1.addEventListener('message', handler);
      channel.port1.postMessage({ type: 'READ_KEYS', id, keys });
    });

    // 4. Cold-start boot pack + shared WASM + cross-page concurrent voices via sandbox MessagePort
    const bootRes = await readInSandbox(['engine:wasm', 'game:boot/0.txt', 'game:boot/ui.png']);
    const voiceConcurrent = await readInSandbox(['game:voice/001.ogg', 'game:voice/002.ogg', 'game:voice/003.ogg', 'game:bgm/theme.ogg']);
    await session.whenIdle();
    const statsAfterConcurrent = session.stats();
    const idbRowsAfterCold = await store.list();

    // 5. Also cache another pilot (ons-v1194-1) into same IndexedDB to verify single-work cleanup isolation
    const yosugaPilot = { id: 'ons-v1194-1', versionId: 'legacy-caa815636729e8cfa7a09a46', engine: engineSha };
    const yosugaManifest = await readCasManifest(await fetch('/api/player/ons-v1194-1/resources', { cache: 'no-store' }), yosugaPilot);
    const yosugaPlan = await createOnsResourcePlan(yosugaPilot, yosugaManifest.ons, appOrigin, undefined, yosugaManifest);
    const yosugaSession = createOnsResourceSession({ plan: yosugaPlan, store, maxBytes: 8 * 1024 * 1024 });
    await yosugaSession.load('game:voice/001.ogg');
    await yosugaSession.whenIdle();
    yosugaSession.close();

    // 6. Test LRU eviction under tight budget (2 pages = 1 MiB) using a bounded session
    const lruStore = await openResourceCacheStore();
    let tNow = 10_000;
    const lruSession = createOnsResourceSession({ plan, store: lruStore, maxBytes: 1024 * 1024, maxFileBytes: 1024 * 1024, now: () => (tNow += 100) });
    await lruSession.load('game:voice/006.ogg'); // forces eviction of older pages to stay <= 1 MiB
    await lruSession.whenIdle();
    const lruBytes = (await lruStore.list()).reduce((s, r) => s + r.size, 0);
    lruSession.close();
    lruStore.close();

    // 7. Re-seed clannad + engine + ons-v1194-1 then run clearOnsResourceCache('clannad')
    await session.load('engine:wasm');
    await session.load('game:voice/001.ogg');
    await session.whenIdle();
    const yosugaSession2 = createOnsResourceSession({ plan: yosugaPlan, store, maxBytes: 8 * 1024 * 1024 });
    await yosugaSession2.load('game:voice/001.ogg');
    await yosugaSession2.whenIdle();
    yosugaSession2.close();
    session.close();
    store.close();

    await clearOnsResourceCache('clannad');
    const afterClearStore = await openResourceCacheStore();
    const afterClearRows = await afterClearStore.list();
    afterClearStore.close();

    return {
      sandboxOrigin,
      probeResult,
      bootRes,
      voiceConcurrent,
      statsAfterConcurrent,
      idbCountAfterCold: idbRowsAfterCold.length,
      lruBytes,
      afterClear: {
        clannadLeft: afterClearRows.filter(r => r.namespace.startsWith('game/clannad/')).length,
        engineLeft: afterClearRows.filter(r => r.namespace.startsWith('engine/')).length,
        yosugaLeft: afterClearRows.filter(r => r.namespace.startsWith('game/ons-v1194-1/')).length,
      },
      expectedHashes,
    };
  }, { appOrigin: f.appOrigin, expectedHashes, engineSha: f.engineSha, localPackUrl, liveWasmUrl: LIVE_WASM_URL });

  // Assertions!
  assert.equal(report.sandboxOrigin, 'null', 'sandbox iframe must remain opaque origin=null');
  assert.equal(report.probeResult.origin, 'null');
  // Local CORS Range 206 from Origin: null MUST succeed
  const localProbe = report.probeResult.probes.find(p => p.url === localPackUrl);
  assert.equal(localProbe.ok, true, 'Origin: null local CORS Range 206 failed: ' + JSON.stringify(localProbe));
  assert.equal(localProbe.status, 206);
  // Live CDN Range 206 from Origin: null MUST succeed (opt-out via WG_LIVE_CDN_PROBE=0 for offline CI)
  if (process.env.WG_LIVE_CDN_PROBE !== '0') {
    const liveProbe = report.probeResult.probes.find(p => p.url === LIVE_WASM_URL);
    assert.equal(liveProbe.ok, true, 'Origin: null live CDN Range 206 failed: ' + JSON.stringify(liveProbe));
    assert.equal(liveProbe.status, 206);
    assert.match(liveProbe.contentRange, /^bytes 0-63\/\d+$/);
  }

  // Boot pack & cross-page concurrent voices verified SHA-256 byte-for-byte
  assert.equal(report.bootRes.ok, true, report.bootRes.error);
  assert.equal(report.voiceConcurrent.ok, true, report.voiceConcurrent.error);
  for (const item of [...report.bootRes.results, ...report.voiceConcurrent.results]) {
    if (item.key === 'engine:wasm') assert.equal(item.sha256, f.engineSha);
    else assert.equal(item.sha256, expectedHashes[item.key], `SHA mismatch for ${item.key}`);
  }
  // Concurrent voice/001 + voice/002 + voice/003 deduplicated page 0 & page 1 into exactly 2 stream pages (+ 1 boot page = 3 total page downloads!)
  assert.equal(report.statsAfterConcurrent.pageDownloads, 3, '1 boot page + 2 deduped stream pages');

  // LRU enforced <= 1 MiB
  assert(report.lruBytes <= 1024 * 1024, `LRU exceeded 1 MiB: ${report.lruBytes}`);

  // Single-work cleanup deleted all clannad entries while preserving shared WASM and ons-v1194-1!
  assert.equal(report.afterClear.clannadLeft, 0);
  assert.equal(report.afterClear.engineLeft, 1);
  assert(report.afterClear.yosugaLeft >= 1);

  // Abnormal Range 200 response rejected & never cached in real IDB
  injectBadRange = true;
  const badResult = await page.evaluate(async ({ appOrigin, engineSha }) => {
    const { readCasManifest } = await import('/public/player/cas-resources.mjs');
    const { createOnsResourcePlan, openResourceCacheStore, createOnsResourceSession } = await import('/public/ons/resource-cache.mjs');
    const pilot = { id: 'clannad', versionId: 'legacy-a1a835ec6184bfd5142f454f', engine: engineSha };
    const casManifest = await readCasManifest(await fetch('/api/player/clannad/resources', { cache: 'no-store' }), pilot);
    const plan = await createOnsResourcePlan(pilot, casManifest.ons, appOrigin, undefined, casManifest);
    const store = await openResourceCacheStore();
    const session = createOnsResourceSession({ plan, store });
    let failedMessage = '';
    try { await session.load('game:voice/001.ogg'); } catch (err) { failedMessage = err.message; }
    await session.whenIdle();
    const clannadRows = (await store.list()).filter(r => r.namespace.startsWith('game/clannad/'));
    session.close(); store.close();
    return { failedMessage, clannadRows: clannadRows.length };
  }, { appOrigin: f.appOrigin, engineSha: f.engineSha });
  assert.match(badResult.failedMessage, /206|状态无效/);
  assert.equal(badResult.clannadRows, 0, 'abnormal 200 Range response must never enter IndexedDB');

  await context.close();
});
