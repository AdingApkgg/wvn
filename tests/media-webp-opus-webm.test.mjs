import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import vm from 'node:vm';
import {handleB2Asset as rawHandleB2} from '../ops/b2/cdn-worker.mjs';
import {stageResources} from '../scripts/migration/resource-cas.mjs';
import {
 normalizeMime,
 needsPublicFileView,
 publicFileViewReserve,
 createPublicFileView,
 confirmPublicCapacity,
 isVerifiedPublicFile,
 PUBLIC_FILE_VIEW_THRESHOLD,
} from '../public/cache/store.mjs';
import {downloadObject, hashBlob} from '../public/cache/download.mjs';
import {makeResourcePlan} from '../public/cache/plan.mjs';
import {createCasResolver, rewriteCasCssUrls, projectCasCssUrls, rewriteCasCss, rewriteCasCssParts, rewriteCasCssPartsAsync} from '../public/player/cas-resources.mjs';
import {createLocalResources} from '../public/player/local-resources.mjs';
import {createResilientFetch} from '../public/player/resource-download.mjs';
import {prepareWebgalResolver} from '../public/player/webgal-artemis.mjs';
import {memoizePublicBinaryLoader, selectTyranoAudioSource, installTyranoAudioCompatibility, installAnonymousMedia} from '../public/player/adapters.mjs';
import {prepareRenpyAudio} from '../public/player/renpy-audio.mjs';
import {prepareRenpyVideoRuntime} from '../public/player/renpy-resources.mjs';
import {installContentVisibility} from '../public/player/content-visibility.mjs';
import {createOnsResourcePlan} from '../public/ons/resource-cache.mjs';
import {createResourceReporter, observeResourceRequests} from '../public/ons/resource-loading.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const casOrigin = 'https://wvn-s3-zi0.saop.cc';
const renpyRelease = 'renpy-5b572ebfa6248cac249cab61f698c967cac82b7d225da7515971b383d0f0a3cf';

function syncOnlyDirectory() {
 const files = new Map();
 return {
  files,
  async getFileHandle(id, {create} = {}) {
   if (!files.has(id) && !create) throw new DOMException('missing', 'NotFoundError');
   let buffer = new Uint8Array(0);
   return {
    async createSyncAccessHandle() {
     let closed = false, flushed = false;
     return {
      write(data, {at = 0} = {}) {
       if (closed) throw Error('Handle closed');
       const needed = at + data.byteLength;
       if (needed > buffer.byteLength) {
        const next = new Uint8Array(needed);
        next.set(buffer, 0);
        buffer = next;
       }
       buffer.set(data, at);
       return data.byteLength;
      },
      truncate(size) {
       if (closed) throw Error('Handle closed');
       const next = new Uint8Array(size);
       next.set(buffer.subarray(0, Math.min(size, buffer.byteLength)), 0);
       buffer = next;
      },
      flush() { flushed = true; files.set(id, new Blob([buffer])); },
      close() { closed = true; if (!flushed) files.set(id, new Blob([buffer])); },
     };
    },
    async getFile() { return files.get(id) ?? new Blob([]); },
   };
  },
  async removeEntry(id) { files.delete(id); },
 };
}

test('MIME normalization equates RFC-equivalent codec parameters across WebP, Opus and WebM', () => {
 assert.equal(normalizeMime('AUDIO/OGG ; codecs = "opus"'), 'audio/ogg;codecs=opus');
 assert.equal(normalizeMime('audio/ogg; codecs=opus'), 'audio/ogg;codecs=opus');
 assert.equal(normalizeMime('video/webm; codecs="vp9, opus"'), 'video/webm;codecs=vp9,opus');
 assert.equal(normalizeMime(' image/webp '), 'image/webp');
});

test('OPFS file view policy creates contiguous views for >1 MiB WebM/Opus while keeping small WebP/Opus zero-copy', () => {
 const webp = {bytes: 48 * 1024, contentType: 'image/webp'};
 const opusVoice = {bytes: 32 * 1024, contentType: 'audio/ogg; codecs=opus'};
 const opusBgm = {bytes: 4 * 1024 ** 2, contentType: 'audio/ogg; codecs=opus'};
 const webmVideo = {bytes: 12 * 1024 ** 2, contentType: 'video/webm'};
 const smallData = {bytes: 5 * 1024 ** 2, contentType: 'application/octet-stream'};
 const hugeArchive = {bytes: PUBLIC_FILE_VIEW_THRESHOLD, contentType: 'application/zip'};
 assert.equal(needsPublicFileView(webp), false);
 assert.equal(needsPublicFileView(opusVoice), false);
 assert.equal(needsPublicFileView(smallData), false);
 assert.equal(needsPublicFileView(opusBgm), true);
 assert.equal(needsPublicFileView(webmVideo), true);
 assert.equal(needsPublicFileView(hugeArchive), true);
 assert.equal(publicFileViewReserve([webp, opusVoice, opusBgm, webmVideo, smallData, hugeArchive], 'opfs'), opusBgm.bytes + webmVideo.bytes + hugeArchive.bytes);
 assert.equal(publicFileViewReserve([webmVideo, hugeArchive], 'cache-storage'), 0);
});

test('Safari Worker OPFS createSyncAccessHandle path materializes verified WebM views and reserves capacity without createWritable', async () => {
 const dir = syncOnlyDirectory();
 const data = new Uint8Array(600 * 1024);
 for (let i = 0; i < data.length; i++) data[i] = (i * 19 + 5) & 255;
 const sha256 = digest(data);
 const row = {sha256, bytes: data.length, contentType: 'video/webm; codecs="vp9, opus"'};
 const result = await createPublicFileView({
  row,
  directory: dir,
  parts: (async function* () {
   yield {offset: 0, data: new Blob([data.subarray(0, 300 * 1024)])};
   yield {offset: 300 * 1024, data: new Blob([data.subarray(300 * 1024)])};
  })(),
 });
 assert.equal(result.blob.size, data.length);
 assert.equal(normalizeMime(result.blob.type), 'video/webm;codecs=vp9,opus');
 assert.equal(isVerifiedPublicFile(result.blob, row), true);
 assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()), data);

 // Corrupt view must fail closed and delete temporary OPFS file.
 await assert.rejects(createPublicFileView({
  row: {...row, sha256: '0'.repeat(64)},
  directory: dir,
  parts: (async function* () { yield {offset: 0, data: new Blob([data])}; })(),
 }), {name: 'CacheCorruptionError'});
 assert.equal(dir.files.size, 1);

 // confirmPublicCapacity works via createSyncAccessHandle without createWritable.
 let calls = 0;
 const cap = await confirmPublicCapacity({
  directory: dir,
  bytes: 4096,
  storage: {async estimate() { calls++; return {quota: calls === 1 ? 1024 : 1024 * 1024, usage: 0}; }},
 });
 assert.equal(cap.source, 'native-opfs-reservation');
 assert.equal(dir.files.size, 1);
});

test('downloadObject sizes buffers tightly for small WebP/Opus, uses commitSingle, and repairs stale cached MIME', async () => {
 const data = new Uint8Array(4096);
 for (let i = 0; i < data.length; i++) data[i] = (i * 7 + 3) & 255;
 const sha256 = digest(data);
 const row = {sha256, bytes: data.length, contentType: 'audio/ogg; codecs=opus', url: `${casOrigin}/${sha256}.bin`};
 let commitSingleCalls = 0, appendCalls = 0, storedBlob = null, reportedPeak = 0;
 const store = {
  async get(_sha, opts) { return storedBlob ? storedBlob.slice(0, storedBlob.size, opts?.contentType ?? storedBlob.type) : null; },
  async *parts() {},
  async commitSingle(_row, bytes) { commitSingleCalls++; storedBlob = new Blob([bytes], {type: 'application/octet-stream'}); },
  async append() { appendCalls++; },
  async complete() {},
  async remove() { storedBlob = null; },
 };
 const got = await downloadObject(row, {
  store,
  fetcher: async () => new Response(data),
  onProgress: p => { reportedPeak = Math.max(reportedPeak, p.peakBufferBytes ?? 0); },
 });
 assert.equal(commitSingleCalls, 1);
 assert.equal(appendCalls, 0);
 assert.equal(normalizeMime(got.type), 'audio/ogg;codecs=opus');
 assert.equal(isVerifiedPublicFile(got, row), true);
 assert.ok(reportedPeak <= data.length * 2, `Small Opus buffer must not allocate 1 MiB (peak=${reportedPeak})`);

 // Stale MIME in cache (application/octet-stream) is re-typed to manifest MIME without rejecting valid bytes.
 const staleStore = {
  async get() { return new Blob([data], {type: 'application/octet-stream'}); },
  async remove() { throw Error('valid bytes must not be removed'); },
 };
 const recovered = await downloadObject(row, {store: staleStore, fetcher: async () => { throw Error('must hit cache'); }});
 assert.equal(normalizeMime(recovered.type), 'audio/ogg;codecs=opus');
 assert.equal(isVerifiedPublicFile(recovered, row), true);
 assert.equal(await hashBlob(recovered), sha256);

 // Corrupt single-chunk download fails before commitSingle writes to storage.
 let badWrites = 0, removed = 0;
 await assert.rejects(downloadObject(row, {
  retries: 0,
  store: {
   async get() { return null; },
   async *parts() {},
   async commitSingle() { badWrites++; },
   async remove() { removed++; },
  },
  fetcher: async () => new Response(new Uint8Array(4096)),
 }), /checksum/);
 assert.equal(badWrites, 0);
 assert.equal(removed, 1);
});

test('makeResourcePlan prioritizes core assets, then WebP/Opus, then large WebM videos while keeping scene order', () => {
 const entry = {id: 'test-game', versionId: '11111111-1111-4111-8111-111111111111'};
 const mk = (path, hex, bytes, contentType) => ({
  path, key: path, sha256: hex.repeat(64), bytes, contentType, url: `${casOrigin}/${hex.repeat(64)}.bin`,
 });
 const manifest = {
  schema: 1, delivery: 'cas', pilot: entry.id, versionId: entry.versionId,
  inventorySha256: 'f'.repeat(64), resourceOrigin: casOrigin,
  resources: [
   mk('movie/op.webm', '1', 20 * 1024 ** 2, 'video/webm'),
   mk('cg/bg01.webp', '2', 64 * 1024, 'image/webp'),
   mk('voice/v01.opus', '3', 24 * 1024, 'audio/ogg; codecs=opus'),
   mk('script/main.js', '4', 16 * 1024, 'text/javascript; charset=utf-8'),
   mk('cg/bg02.webp', '5', 48 * 1024, 'image/webp'),
  ],
  engineResources: {id: 'engine', files: []},
 };
 const plan = makeResourcePlan(manifest, entry);
 assert.deepEqual(plan.rows.map(r => r.paths[0]), ['script/main.js', 'cg/bg01.webp', 'voice/v01.opus', 'cg/bg02.webp', 'movie/op.webm']);
});

test('local-resources deduplicates prepare and keeps small worker media available for synchronous XHR', async () => {
 const entry = {id: 'test-game', versionId: '11111111-1111-4111-8111-111111111111'};
 const shaOpus = '1'.repeat(64), shaWebp = '2'.repeat(64), shaJs = '3'.repeat(64);
 const manifest = {
  schema: 1, delivery: 'cas', pilot: entry.id, versionId: entry.versionId,
  inventorySha256: 'f'.repeat(64), resourceOrigin: casOrigin,
  resources: [
   {path: 'voice/a.opus', key: 'k1', sha256: shaOpus, bytes: 4, contentType: 'audio/ogg; codecs="opus"', url: `${casOrigin}/${shaOpus}.bin`},
   {path: 'img/a.webp', key: 'k2', sha256: shaWebp, bytes: 4, contentType: 'image/webp', url: `${casOrigin}/${shaWebp}.bin`},
   {path: 'worker.js', key: 'k3', sha256: shaJs, bytes: 5, contentType: 'text/javascript; charset=utf-8', url: `${casOrigin}/${shaJs}.bin`},
   {path: 'big.webm', key: 'k4', sha256: '4'.repeat(64), bytes: 65537, contentType: 'video/webm', url: `${casOrigin}/${'4'.repeat(64)}.bin`},
  ],
  engineResources: {id: 'engine', files: []},
 };
 const resolver = createCasResolver(manifest, entry);
 let loadCalls = 0, releaseLoad;
 const revoked = [];
 let seq = 0;
 const urls = {
  createObjectURL() { return `blob:test/${++seq}`; },
  revokeObjectURL(url) { revoked.push(url); },
 };
 const local = createLocalResources(resolver, [
  {sha256: shaJs, blob: new Blob(['12345'], {type: 'text/javascript; charset=utf-8'})},
 ], {
  urls,
  load: async (sha, signal) => {
   loadCalls++;
   await new Promise((resolve, reject) => {
    releaseLoad = resolve;
    signal?.addEventListener('abort', () => reject(signal.reason), {once: true});
   });
   return {sha256: sha, blob: new Blob(['1234'], {type: sha === shaOpus ? 'audio/ogg; codecs=opus' : 'image/webp'})};
  },
 });

 // Concurrent prepare deduplicates to 1 load; aborting 1 waiter does not abort surviving waiter.
 const c1 = new AbortController();
 const p1 = local.prepare('voice/a.opus', c1.signal);
 const p2 = local.prepare('voice/a.opus');
 assert.equal(loadCalls, 1);
 c1.abort(new DOMException('one cancelled', 'AbortError'));
 await assert.rejects(p1, {name: 'AbortError'});
 releaseLoad();
 await p2;
 assert.equal(local.has('voice/a.opus'), true);
 const mappedURL = local.resolve('voice/a.opus');
 assert.ok(mappedURL.startsWith('blob:'));

 // Temporary engine Blob URLs are revoked; manifest-mapped resource URLs stay alive.
 const tempURL = local.createURL(new Blob(['tmp']));
 local.revokeURL(tempURL);
 assert.deepEqual(revoked, [tempURL]);
 local.revokeURL(mappedURL);
 assert.deepEqual(revoked, [tempURL]);

 // 同步读取不能等待端口，大文件仍走分块读取。
 local.put({sha256: '4'.repeat(64), blob: new Blob([new Uint8Array(65537)], {type:'video/webm'})});
 local.put({sha256: shaWebp, blob: new Blob(['RIFF'], {type: 'image/webp'})});
 const posted = [];
 const fakeWorker = {postMessage(msg, transfer) { posted.push({msg, transfer}); }, terminate() {}, dispatchEvent() {}};
 const wURL = local.workerURL('worker.js');
 local.attachWorker(fakeWorker, wURL);
 await new Promise(r => setTimeout(r, 20));
 assert.equal(posted.length, 1);
 const inlinedUrls = posted[0].msg.config.inline.map(([u]) => u);
 try {
  assert.equal(inlinedUrls[0], local.resolve('worker.js'));
  assert.deepEqual(new Set(inlinedUrls),new Set(['worker.js','voice/a.opus','img/a.webp'].map(p=>local.resolve(p))));
  assert.equal(posted[0].transfer.length, 4);
  const runtime = readFileSync(new URL('../public/player/local-worker.mjs',import.meta.url),'utf8').split('function startLocalWorker')[0];
  const opened = [];
  class XHR {open(...args){opened.push(args)}send(){}abort(){}setRequestHeader(){}getResponseHeader(){}getAllResponseHeaders(){}overrideMimeType(){}}
  const self={fetch:()=>assert.fail('network disabled'),Request,Response,XMLHttpRequest:XHR};
  vm.runInNewContext(runtime+';localWorkerRuntime(config,{},"n","p")',{self,config:posted[0].msg.config,Headers,URL,Map,Set,WeakMap,DOMException});
  new self.XMLHttpRequest().open('GET','voice/a.opus',false);
  assert.equal(opened[0][1],'data:,');
 } finally {local.close();}
});

test('CSS image-set bare strings and url() rewrite WebP candidates without corrupting type() annotations', async () => {
 const entry = {id: 'test-game', versionId: '11111111-1111-4111-8111-111111111111'};
 const shaWebp = 'a'.repeat(64), shaPng = 'b'.repeat(64);
 const manifest = {
  schema: 1, delivery: 'cas', pilot: entry.id, versionId: entry.versionId,
  inventorySha256: 'c'.repeat(64), resourceOrigin: casOrigin,
  resources: [
   {path: 'img/bg.webp', key: 'k1', sha256: shaWebp, bytes: 10, contentType: 'image/webp', url: `${casOrigin}/${shaWebp}.bin`},
   {path: 'img/bg.png', key: 'k2', sha256: shaPng, bytes: 20, contentType: 'image/png', url: `${casOrigin}/${shaPng}.bin`},
  ],
  engineResources: {id: 'engine', files: []},
 };
 const resolver = createCasResolver(manifest, entry);
 const css = `.hero{background-image:image-set("img/bg.webp" type("image/webp"), url("img/bg.png") type("image/png"));content:"img/bg.webp"}`;
 const rewritten = rewriteCasCssUrls(css, 'index.html', resolver);
 assert.ok(rewritten.includes(`"${casOrigin}/${shaWebp}.bin" type("image/webp")`));
 assert.ok(rewritten.includes(`url("${casOrigin}/${shaPng}.bin") type("image/png")`));
 assert.ok(rewritten.includes('content:"img/bg.webp"'));
 assert.throws(() => rewriteCasCssUrls(`.x{background:image-set("missing.webp" 1x)}`, 'index.html', resolver), /Unregistered/);
 const projected = projectCasCssUrls(`.x{background:image-set("blob:1" type("image/webp"))}`, v => v === 'blob:1' ? 'img/bg.webp' : v);
 assert.equal(projected, `.x{background:image-set("img/bg.webp" type("image/webp"))}`);
 assert.equal(await rewriteCasCss(css, 'index.html', resolver, async () => ''), rewritten);
 assert.deepEqual(rewriteCasCssParts(['.x{background:image-set(', '"img/bg.webp" type("image/webp"))}'], 'index.html', resolver), ['.x{background:image-set(', `"${casOrigin}/${shaWebp}.bin" type("image/webp"))}`]);
 assert.deepEqual(await rewriteCasCssPartsAsync(['.x{background:image-set(', '"img/bg.webp" type("image/webp"))}'], 'index.html', resolver, async () => ''), ['.x{background:image-set(', `"${casOrigin}/${shaWebp}.bin" type("image/webp"))}`]);
});

test('createResilientFetch passes through local blob: responses without wrapping in an extra stream', async () => {
 const originalResponse = new Response(new Uint8Array([1, 2, 3, 4]), {headers: {'content-type': 'image/webp', 'content-length': '4'}});
 Object.defineProperty(originalResponse, 'url', {value: 'blob:https://example.test/abc'});
 const wrapped = createResilientFetch({allowed: () => true, fetcher: async () => originalResponse});
 const got = await wrapped('https://wvn-s3-zi0.saop.cc/' + 'a'.repeat(64) + '.bin');
 assert.equal(got, originalResponse);
});

test('WebGAL hashlist resolves extensionless WebP, Opus and WebM aliases safely', async () => {
 const hashlist = [
  'image/bg.webp,' + '1'.repeat(40),
  'bgm/theme.opus,' + '2'.repeat(40),
  'movie/op.webm,' + '3'.repeat(40),
 ].join('\n');
 const bytes = new TextEncoder().encode(hashlist), sha = digest(bytes);
 const row = (path, s, type) => ({path, key: path, sha256: s, bytes: 10, contentType: type, url: `${casOrigin}/${s}.bin`});
 const entry = {id: 'artemis-v27448-2', versionId: 'legacy-' + 'a'.repeat(24)};
 const base = createCasResolver({
  schema: 1, delivery: 'cas', pilot: entry.id, versionId: entry.versionId,
  inventorySha256: 'c'.repeat(64), resourceOrigin: casOrigin,
  resources: [
   {...row('hashlist.txt', sha, 'text/plain'), bytes: bytes.length},
   row('res/image/bg.webp', 'a'.repeat(64), 'image/webp'),
   row('res/bgm/theme.opus', 'b'.repeat(64), 'audio/ogg; codecs=opus'),
   row('res/movie/op.webm', 'd'.repeat(64), 'video/webm'),
  ],
  engineResources: {id: 'engine', files: []},
 }, entry);
 const r = await prepareWebgalResolver(base, {fetcher: async () => new Response(bytes)});
 assert.equal(r.url('res/image/bg'), base.url('res/image/bg.webp'));
 assert.equal(r.url('res/bgm/theme'), base.url('res/bgm/theme.opus'));
 assert.equal(r.url('res/movie/op'), base.url('res/movie/op.webm'));
 assert.equal(r.missingMedia('movie/missing.webm'), true);
});

test('Tyrano audio compatibility selects registered Opus/Ogg/WebM alternatives and memoizePublicBinaryLoader skips WebM caching', async () => {
 const entry = {id: 'tyrano-v36555-1', versionId: '11111111-1111-4111-8111-111111111111'};
 const shaOpus = '1'.repeat(64), shaWebm = '2'.repeat(64), shaOgg = '3'.repeat(64);
 const resolver = createCasResolver({
  schema: 1, delivery: 'cas', pilot: entry.id, versionId: entry.versionId,
  inventorySha256: 'f'.repeat(64), resourceOrigin: casOrigin,
  resources: [
   {path: 'data/bgm/title.opus', key: 'k1', sha256: shaOpus, bytes: 10, contentType: 'audio/ogg; codecs=opus', url: `${casOrigin}/${shaOpus}.bin`},
   {path: 'data/bgm/alt.webm', key: 'k2', sha256: shaWebm, bytes: 10, contentType: 'audio/webm; codecs=opus', url: `${casOrigin}/${shaWebm}.bin`},
   {path: 'data/bgm/legacy.ogg', key: 'k3', sha256: shaOgg, bytes: 10, contentType: 'audio/ogg', url: `${casOrigin}/${shaOgg}.bin`},
  ],
  engineResources: {id: 'engine', files: []},
 }, entry);
 const canPlayOpus = type => type.includes('opus') || type === 'audio/ogg' ? 'probably' : '';
 assert.equal(selectTyranoAudioSource('data/bgm/title.m4a', resolver, canPlayOpus), 'data/bgm/title.opus');
 assert.equal(selectTyranoAudioSource('data/bgm/alt.m4a', resolver, type => type.includes('webm') ? 'probably' : ''), 'data/bgm/alt.webm');
 assert.equal(selectTyranoAudioSource('data/bgm/legacy.m4a', resolver, type => type === 'audio/ogg' ? 'maybe' : ''), 'data/bgm/legacy.ogg');
 // Unregistered target stays untouched.
 assert.equal(selectTyranoAudioSource('data/bgm/missing.m4a', resolver, canPlayOpus), 'data/bgm/missing.m4a');

 // Works across any tyrano-* id.
 const constructed = [];
 class FakeHowl { constructor(opts) { constructed.push(opts); } }
 const win = {Howl: FakeHowl, Audio: class { canPlayType(t) { return canPlayOpus(t); } }};
 installTyranoAudioCompatibility(win, 'tyrano-v36555-1', resolver);
 new win.Howl({src: ['data/bgm/title.m4a']});
 assert.deepEqual(constructed[0].src, ['data/bgm/title.opus']);

 // memoizePublicBinaryLoader skips caching streaming WebM video so hot assets stay resident.
 let calls = 0;
 const read = memoizePublicBinaryLoader((_url, ok) => { calls++; queueMicrotask(() => ok(new Uint8Array([1, 2, 3, 4]).buffer)); }, () => true);
 const get = url => new Promise((yes, no) => read(url, yes, no));
 await get('movie/op.webm');
 await get('movie/op.webm');
 assert.equal(calls, 2);
 assert.equal(read.stats().bytes, 0);
 await get('cg/sprite.webp');
 await get('cg/sprite.webp');
 assert.equal(calls, 3);
 assert.equal(read.stats().bytes, 4);

 // installAnonymousMedia covers HTMLVideoElement.poster too.
 const events = [];
 class Media { set src(v) { events.push({prop: 'src', v, cors: this.crossOrigin}); } get src() { return ''; } setAttribute(n, v) { this[n] = v; } }
 class Video extends Media { set poster(v) { events.push({prop: 'poster', v, cors: this.crossOrigin}); } get poster() { return ''; } }
 class Image extends Media { set srcset(v) { events.push({prop: 'srcset', v, cors: this.crossOrigin}); } get srcset() { return ''; } }
 const w2 = {HTMLImageElement: Image, HTMLMediaElement: Media, HTMLVideoElement: Video, Audio: Media, MutationObserver: class { observe() {} disconnect() {} }, document: {querySelectorAll: () => []}};
 installAnonymousMedia(w2);
 new w2.HTMLVideoElement().poster = 'poster.webp';
 new w2.HTMLImageElement().srcset = 'bg.webp 1x';
 assert.deepEqual(events, [{prop: 'poster', v: 'poster.webp', cors: 'anonymous'}, {prop: 'srcset', v: 'bg.webp 1x', cors: 'anonymous'}]);
});

test('RenPy audio/video patch fixes WebM can_play_types, video_pause, decodeAudioData recovery, and WebGL texSubImage2D reuse', () => {
 let source = readFileSync(new URL('./fixtures/renpy/audio-8.2.1.js', import.meta.url), 'utf8');
 const FS = {readFile: () => source, writeFile: (_p, text) => { source = text; }};
 assert.equal(prepareRenpyAudio({FS}, renpyRelease), true);
 assert.equal(prepareRenpyAudio({FS}, renpyRelease), false);

 // Evaluate can_play_types, video_pause, and read_video in an isolated VM context.
 const videoChecks = [], audioChecks = [], glCalls = [];
 const texA = {id: 'texA'}, texB = {id: 'texB'};
 const channelState = {
  video: true, is_playing: true, paused: false, video_size: [1280, 720],
  video_el: {
   readyState: 1, videoWidth: 1280, videoHeight: 720, currentTime: 0.5, totalFrames: 1, pauseCalls: 0,
   pause() { this.pauseCalls++; },
   getVideoPlaybackQuality() { return {totalVideoFrames: this.totalFrames}; },
  },
  playing: {started: 0.1, file_stats: [0, 0, 0, 0]},
 };
 const sandbox = {
  USE_FRAME_CB: false,
  renpyAudio: {},
  performance: {now: () => 10},
  console: {log() {}, warn() {}},
  document: {
   createElement(tag) {
    return {canPlayType(t) { (tag === 'video' ? videoChecks : audioChecks).push(t); return tag === 'video' && t.startsWith('video/webm') ? 'probably' : tag === 'audio' && t.includes('opus') ? 'probably' : ''; }};
   },
  },
  get_channel: () => channelState,
  GL: {
   textures: {1: texA, 2: texB},
   currentContext: {
    GLctx: {
     TEXTURE_2D: 1, RGBA: 2, UNSIGNED_BYTE: 3, TEXTURE_WRAP_S: 4, TEXTURE_WRAP_T: 5, TEXTURE_MIN_FILTER: 6, CLAMP_TO_EDGE: 7, LINEAR: 8,
     bindTexture() {},
     texImage2D(_t, _l, internalFormat, srcFormat) { glCalls.push(['texImage2D', internalFormat, srcFormat]); },
     texSubImage2D(_t, _l, _x, _y, srcFormat) { glCalls.push(['texSubImage2D', srcFormat]); },
     texParameteri() { glCalls.push(['texParameteri']); },
    },
   },
  },
 };
 const extract = (head, endMarker = '\n};') => {
  const s = source.indexOf(head), e = source.indexOf(endMarker, s) + endMarker.length;
  assert.ok(s >= 0 && e > s, head);
  return source.slice(s, e);
 };
 vm.runInNewContext([
  extract('let video_pause = (c) => {'),
  extract('renpyAudio.can_play_types = (l) => {', '\n}'),
  extract('renpyAudio.read_video = (channel, video_tex, width, height) => {', '\n}'),
  'this.video_pause = video_pause;',
 ].join('\n'), sandbox);

 // 1. can_play_types routes video/webm to <video> and audio/ogg; codecs=opus to <audio>.
 assert.equal(sandbox.renpyAudio.can_play_types(['video/webm; codecs="vp9, opus"', 'audio/ogg; codecs=opus']), 1);
 assert.deepEqual(videoChecks, ['video/webm; codecs="vp9, opus"']);
 assert.deepEqual(audioChecks, ['audio/ogg; codecs=opus']);

 // 2. video_pause no longer throws ReferenceError.
 assert.doesNotThrow(() => sandbox.video_pause(channelState));
 assert.equal(channelState.paused, true);
 assert.equal(channelState.playing.started, null);
 assert.equal(channelState.video_el.pauseCalls, 1);

 // 3. read_video waits for readyState >= 2, uses RGBA texImage2D once (preserving alpha),
 //    never drops frames when totalVideoFrames advances even under quantized currentTime,
 //    skips duplicate polls when neither advances, and uses RGBA texSubImage2D on subsequent frames.
 assert.equal(sandbox.renpyAudio.read_video(0, 1, 1280, 720), 1);
 assert.deepEqual(glCalls, []);
 channelState.video_el.readyState = 2;
 assert.equal(sandbox.renpyAudio.read_video(0, 1, 1280, 720), 0);
 assert.deepEqual(glCalls, [['texImage2D', 2, 2], ['texParameteri'], ['texParameteri'], ['texParameteri']]);
 glCalls.length = 0;
 assert.equal(sandbox.renpyAudio.read_video(0, 1, 1280, 720), 1); // same frame & time -> skipped!
 assert.deepEqual(glCalls, []);
 channelState.video_el.totalFrames = 2; // new decoded frame even if currentTime quantized!
 assert.equal(sandbox.renpyAudio.read_video(0, 1, 1280, 720), 0);
 assert.deepEqual(glCalls, [['texSubImage2D', 2]]);
 glCalls.length = 0;
 assert.equal(sandbox.renpyAudio.read_video(0, 2, 1280, 720), 0); // new WebGLTexture object -> texImage2D!
 assert.deepEqual(glCalls, [['texImage2D', 2, 2], ['texParameteri'], ['texParameteri'], ['texParameteri']]);

 // 4. prepareRenpyVideoRuntime composes cleanly on top of prepareRenpyAudio for ANY renpy-* game.
 assert.equal(prepareRenpyVideoRuntime({FS}, {id: 'renpy-v50789-1', prepare: async () => {}}), true);
 assert.equal(prepareRenpyVideoRuntime({FS: {readFile: () => 'legacy', writeFile() {}}}, {id: 'renpy-v50789-1', prepare: async () => {}}), false);
 assert.throws(() => prepareRenpyVideoRuntime({FS: {readFile: () => 'legacy', writeFile() {}}}, {id: 'renpy-v14240-2', prepare: async () => {}}), /shape/);
});

test('content-visibility releases stopped Opus/WebM media elements and avoids duplicate listeners', async () => {
 let listenerCount = 0;
 class Media extends EventTarget {
  paused = true;
  pause() { this.paused = true; this.dispatchEvent(new Event('pause')); }
  async play() { this.paused = false; }
  addEventListener(...args) { listenerCount++; return super.addEventListener(...args); }
 }
 const scope = {HTMLMediaElement: Media, document: {querySelectorAll: () => [], documentElement: {}}};
 const control = installContentVisibility(scope);
 const voice = new Media();
 await voice.play();
 await voice.play();
 assert.equal(listenerCount, 3); // ended, emptied, pause attached only once!
 voice.pause(); // stopped while visible -> removed from started set
 await control.setVisible(false);
 await control.setVisible(true);
 assert.equal(voice.paused, true); // stayed paused, was not retained/replayed
 control.dispose();
});

test('ONS resource cache allows .opus paths/prefetch without speculatively prefetching .webm, and preload=metadata unblocks foreground', async () => {
 const pilot = {id: 'clannad', versionId: 'legacy-test', engine: 'a'.repeat(64)};
 const files = ['nscript.dat', 'cg/bg.webp', 'se/.hidden.opus', 'se/#hit.opus', 'movie/op.webm'].map((path, i) => ({
  path, url: '/__ons/data/clannad/' + path.split('/').map(encodeURIComponent).join('/'), lazyload: i !== 0,
 }));
 const plan = await createOnsResourcePlan(pilot, {pilot: pilot.id, versionId: pilot.versionId, engine: pilot.engine, files}, 'https://localhost');
 assert.ok(plan.candidates.includes('game:cg/bg.webp'));
 assert.ok(plan.candidates.includes('game:se/.hidden.opus'));
 assert.ok(plan.candidates.includes('game:se/#hit.opus'));
 assert.ok(!plan.candidates.includes('game:movie/op.webm'));

 // preload='metadata' resolves active foreground count on loadedmetadata.
 class Media extends EventTarget { preload = 'metadata'; get src() { return this.url; } set src(v) { this.url = v; } setAttribute(n, v) { this[n] = v; } }
 const events = [], reporter = createResourceReporter(e => events.push(e));
 reporter.activate();
 const stop = observeResourceRequests({HTMLMediaElement: Media}, {phase() {}}, url => url?.startsWith('/game/') ? 'game' : null, reporter);
 const video = new Media();
 video.src = '/game/op.webm';
 assert.equal(events.at(-1).active, 1);
 video.dispatchEvent(new Event('loadedmetadata'));
 assert.equal(events.at(-1).active, 0);
 stop();
});

test('CDN worker serves WebP/Opus/WebM MIME accurately while preserving PG codec parameters and HTML isolation', async () => {
 const sha = 'a'.repeat(64), origin = 'https://wg-b2.saop.cc';
 const cache = () => { const m = new Map(); return {async match(r) { return m.get(r.url)?.clone(); }, async put(r, v) { m.set(r.url, v.clone()); }}; };
 async function getType(relPath, pgContentType) {
  const res = await rawHandleB2(new Request(origin + '/releases/20261027-01/games/test/' + relPath), {
   cache: cache(),
   fetcher: async url => String(url).startsWith('https://wg.saop.cc/')
    ? Response.json({key: '12345678-1234-4234-8234-123456789abc', sha256: sha, bytes: 4, contentType: pgContentType, url: origin + '/' + sha + '.bin'})
    : new Response('data', {headers: {'content-length': '4'}}),
  });
  assert.equal(res.status, 200);
  return res.headers.get('content-type');
 }
 assert.equal(await getType('bg.webp', 'application/octet-stream'), 'image/webp');
 assert.equal(await getType('voice.opus', 'application/octet-stream'), 'audio/ogg; codecs=opus');
 assert.equal(await getType('voice.opus', 'audio/opus'), 'audio/opus');
 assert.equal(await getType('bgm.ogg', 'audio/ogg; codecs=opus'), 'audio/ogg; codecs=opus');
 assert.equal(await getType('bgm.ogg', 'application/octet-stream'), 'audio/ogg');
 assert.equal(await getType('op.webm', 'application/octet-stream'), 'video/webm');
 assert.equal(await getType('op.webm', 'video/webm; codecs="vp9, opus"'), 'video/webm; codecs="vp9, opus"');
 assert.equal(await getType('voice.webm', 'audio/webm; codecs=opus'), 'audio/webm; codecs=opus');
 assert.equal(await getType('index.html', 'text/html'), 'application/octet-stream');
});

test('CAS migration detects WebP, Opus (.opus and Ogg Opus header), and WebM MIME without extra disk reads', async t => {
 const root = await mkdtemp(join(tmpdir(), 'wvn-media-cas-'));
 const source = join(root, 'source'), objects = join(root, 'objects'), database = join(root, 'map.sqlite');
 await mkdir(source);
 const oggOpus = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24), Buffer.from('OpusHead'), Buffer.from('payload')]);
 await writeFile(join(source, 'sprite.webp'), 'RIFFxxxxWEBPVP8 ');
 await writeFile(join(source, 'voice.opus'), oggOpus);
 await writeFile(join(source, 'bgm_opus.ogg'), oggOpus);
 await writeFile(join(source, 'bgm_vorbis.ogg'), 'OggSvorbis');
 await writeFile(join(source, 'movie.webm'), '\x1a\x45\xdf\xa3webm');
 await writeFile(join(source, 'audio.weba'), '\x1a\x45\xdf\xa3weba');
 try {
  await stageResources({source, objects, database, namespace: 'media/v1', apply: true});
  const db = new DatabaseSync(database);
  try {
   const byPath = Object.fromEntries(db.prepare('SELECT original_path, content_type FROM resource_paths').all().map(r => [r.original_path, r.content_type]));
   assert.equal(byPath['sprite.webp'], 'image/webp');
   assert.equal(byPath['voice.opus'], 'audio/ogg; codecs=opus');
   assert.equal(byPath['bgm_opus.ogg'], 'audio/ogg; codecs=opus');
   assert.equal(byPath['bgm_vorbis.ogg'], 'audio/ogg');
   assert.equal(byPath['movie.webm'], 'video/webm');
   assert.equal(byPath['audio.weba'], 'audio/webm');
  } finally { db.close(); }
 } finally { await rm(root, {recursive: true, force: true}); }
});

test('downloadObject rejects oversized responses immediately without infinite loop (single-chunk and exact-multiple-chunk)', async () => {
 for (const [declared, actual, chunkBytes] of [[16, 17, 1024], [64, 65, 64]]) {
  const bytes = new Uint8Array(declared).fill(7);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const row = {path: 'img.webp', sha256: sha, bytes: declared, contentType: 'image/webp', url: `${casOrigin}/${sha}.bin`};
  const store = {
   async get() { return null; },
   async *parts() {},
   async append() {},
   async commitSingle() {},
   async complete() {},
   async remove() {},
  };
  await assert.rejects(
   downloadObject(row, {
    store, chunkBytes, retries: 0,
    fetcher: async () => new Response(new Uint8Array(actual).fill(7), {status: 200}),
   }),
   /Resource exceeds manifest length/,
  );
 }
});

test('RenPy audio patch clears failed decodeAudioData (including same-file queued) and resets video refs on video_stop', () => {
 let source = readFileSync(new URL('./fixtures/renpy/audio-8.2.1.js', import.meta.url), 'utf8');
 const FS = {readFile: () => source, writeFile: (_p, text) => { source = text; }};
 assert.equal(prepareRenpyAudio({FS}, renpyRelease), true);
 const decodeCbs = [];
 const dummyNode = () => ({connect() {}, disconnect() {}, gain: {value: 1, cancelScheduledValues() {}, setValueAtTime() {}}, pan: {value: 0, cancelScheduledValues() {}, setValueAtTime() {}}});
 const sandbox = {
  HTMLVideoElement: {prototype: {}},
  AudioContext: class {
   state = 'running'; currentTime = 0; destination = {};
   resume() { return Promise.resolve(); }
   createStereoPanner() { return dummyNode(); }
   createGain() { return dummyNode(); }
   createBufferSource() { return {connect() {}, disconnect() {}, start() {}, stop() {}}; }
   decodeAudioData(_buf, ok, err) { decodeCbs.push({ok, err}); }
  },
  FS: {readFile: () => new Uint8Array([1, 2, 3, 4])},
  console: {log() {}, debug() {}, warn() {}},
  document: {body: {addEventListener() {}}},
  window: {location: 'https://localhost/'},
 };
 vm.runInNewContext(source, sandbox);
 // Queue same file twice; failing decodeAudioData must clear both playing and same-file queued!
 sandbox.renpyAudio.queue(0, '/bad.opus', 'bad-1', false, 0, false, 0, -1, 1);
 sandbox.renpyAudio.queue(0, '/bad.opus', 'bad-2', false, 0, false, 0, -1, 1);
 assert.equal(sandbox.renpyAudio.queue_depth(0), 2);
 assert.equal(decodeCbs.length, 1);
 decodeCbs[0].err();
 assert.equal(sandbox.renpyAudio.queue_depth(0), 0);
 assert.equal(sandbox.renpyAudio.playing_name(0), '');
 // Pausing before video_start still latches c.paused = true.
 sandbox.renpyAudio.set_video(2, true, false);
 sandbox.renpyAudio.pause(2);
 assert.equal(sandbox.renpyAudio.queue_depth(2), 0);
});

test('local-resources updateWorker keeps delivering cache files after ephemeral Worker Blob URL is revoked', async () => {
 const shaA = '1'.repeat(64), shaB = '2'.repeat(64);
 const entry = {id: 'artemis-v1', versionId: 'legacy-' + 'b'.repeat(24)};
 const resolver = createCasResolver({
  schema: 1, delivery: 'cas', pilot: entry.id, versionId: entry.versionId,
  inventorySha256: '3'.repeat(64), resourceOrigin: casOrigin,
  resources: [
   {path: 'bg/a.webp', key: 'k1', sha256: shaA, bytes: 4, contentType: 'image/webp', url: `${casOrigin}/${shaA}.bin`},
   {path: 'audio/b.opus', key: 'k2', sha256: shaB, bytes: 4, contentType: 'audio/ogg; codecs=opus', url: `${casOrigin}/${shaB}.bin`},
  ],
  engineResources: {id: 'engine', files: []},
 }, entry);
 let seq = 0;
 const local = createLocalResources(resolver, [], {
  create: () => `blob:https://localhost/${++seq}`,
  revoke() {},
  Worker: class {},
 });
 const workerBlobUrl = local.createURL(new Blob(['self.onmessage=()=>{}'], {type: 'text/javascript'}));
 const wrappedUrl = local.workerURL(workerBlobUrl);
 local.revokeURL(workerBlobUrl); // engine revokes ephemeral script blob right after Worker creation
 let port;
 const initDone = new Promise(resolve => {
  const fakeWorker = {postMessage(_msg, transfer) { port = transfer[0]; resolve(); }, dispatchEvent() {}, terminate() {}};
  local.attachWorker(fakeWorker, wrappedUrl);
 });
 try {
  await initDone;
  const updates = [];
  port.onmessage = e => updates.push(e.data);
  local.put({sha256: shaA, blob: new Blob(['RIFF'], {type: 'image/webp'})});
  await new Promise(r => setTimeout(r, 30));
  assert.ok(updates.some(u => u.type === 'files' && u.entries.some(([k]) => k.includes('bg/a.webp'))));
 } finally {
  port?.close();
  local.close();
 }
});

test('Tyrano audio compatibility falls back on application/octet-stream and supplies format for CAS .bin / .ogg(opus) / .weba', () => {
 const shaOpus = '1'.repeat(64), shaOggOpus = '2'.repeat(64), shaWeba = '3'.repeat(64), shaBin = '4'.repeat(64);
 const entry = {id: 'tyrano-v999-1', versionId: 'legacy-' + 'c'.repeat(24)};
 const resolver = createCasResolver({
  schema: 1, delivery: 'cas', pilot: entry.id, versionId: entry.versionId,
  inventorySha256: '5'.repeat(64), resourceOrigin: casOrigin,
  resources: [
   {path: 'data/bgm/raw.opus', key: 'k1', sha256: shaOpus, bytes: 10, contentType: 'application/octet-stream', url: `${casOrigin}/${shaOpus}.bin`},
   {path: 'data/bgm/safari.ogg', key: 'k2', sha256: shaOggOpus, bytes: 10, contentType: 'audio/ogg; codecs=opus', url: `${casOrigin}/${shaOggOpus}.bin`},
   {path: 'data/bgm/track.weba', key: 'k3', sha256: shaWeba, bytes: 10, contentType: 'audio/webm', url: `${casOrigin}/${shaWeba}.bin`},
   {path: 'data/bgm/notaudio.bin', key: 'k4', sha256: shaBin, bytes: 10, contentType: 'application/octet-stream', url: `${casOrigin}/${shaBin}.bin`},
  ],
  engineResources: {id: 'engine', files: []},
 }, entry);
 const opusOnly = t => t.includes('opus') || t.includes('webm') ? 'probably' : '';
 assert.equal(selectTyranoAudioSource('data/bgm/raw.m4a', resolver, opusOnly), 'data/bgm/raw.opus');
 assert.equal(selectTyranoAudioSource('data/bgm/notaudio.bin', resolver, opusOnly), 'data/bgm/notaudio.bin');
 const seen = [];
 class FakeHowl { constructor(opts) { seen.push(opts); } }
 const win = {Howl: FakeHowl, Audio: class { canPlayType(t) { return opusOnly(t); } }};
 installTyranoAudioCompatibility(win, 'tyrano-v999-1', resolver);
 new win.Howl({src: [`${casOrigin}/${shaOpus}.bin`]});
 new win.Howl({src: ['data/bgm/safari.ogg']});
 new win.Howl({src: ['data/bgm/track.weba']});
 assert.deepEqual(seen[0].format, ['opus']);
 assert.deepEqual(seen[1].format, ['opus']);
 assert.deepEqual(seen[2].format, ['webm']);
 const src=[shaOpus,shaOggOpus,shaBin,shaWeba].map(sha=>`${casOrigin}/${sha}.bin`);
 new win.Howl({src});
 assert.deepEqual(seen[3].format,['opus','opus',undefined,'webm']);
 const explicit={src,format:['opus','opus','mp3','webm']};
 new win.Howl(explicit);
 assert.equal(seen[4],explicit);
});

test('CDN worker resists prototype property lookup for unusual file extensions', async () => {
 const sha = 'a'.repeat(64), origin = 'https://wg-b2.saop.cc';
 const m = new Map();
 const cache = {async match(r) { return m.get(r.url)?.clone(); }, async put(r, v) { m.set(r.url, v.clone()); }};
 const res = await rawHandleB2(new Request(origin + '/releases/20261027-01/games/test/file.toString'), {
  cache,
  fetcher: async url => String(url).startsWith('https://wg.saop.cc/')
   ? Response.json({key: '12345678-1234-4234-8234-123456789abc', sha256: sha, bytes: 4, contentType: 'application/octet-stream', url: origin + '/' + sha + '.bin'})
   : new Response('data', {headers: {'content-length': '4'}}),
 });
 assert.equal(res.status, 200);
 assert.equal(res.headers.get('content-type'), 'application/octet-stream');
});
