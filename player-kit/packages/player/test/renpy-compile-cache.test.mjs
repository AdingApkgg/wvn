import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  EXPORT_BYTECODE_PY,
  MAX_RENPY_CACHE_BYTES,
  applyRenpyCompileCache,
  decodeCommonBundle,
  encodeCommonBundle,
} from '../runtime/player/renpy-compile-cache.mjs';
import { createPlayer } from '../src/index.mjs';
import { bytesOf } from '../src/bytes.mjs';

const hex = bytes => createHash('sha256').update(bytes).digest('hex');

test('encodeCommonBundle / decodeCommonBundle 往返一致并拒绝非法载荷与越界路径', () => {
  const b1 = new Uint8Array([1, 2, 3, 4]);
  const b2 = new Uint8Array([10, 20, 30]);
  const encoded = encodeCommonBundle([
    { relPath: '00start.rpyc', bytes: b1 },
    { relPath: 'tl/chinese/common.rpymc', bytes: b2 },
    { relPath: '../evil.rpyc', bytes: b1 },
    { relPath: 'bad.txt', bytes: b1 },
    { relPath: '/abs.rpyc', bytes: b1 },
  ]);
  assert(encoded instanceof Uint8Array);
  const decoded = decodeCommonBundle(encoded);
  assert.equal(decoded.length, 2);
  assert.equal(decoded[0].relPath, '00start.rpyc');
  assert.deepEqual(Array.from(decoded[0].bytes), [1, 2, 3, 4]);
  assert.equal(decoded[1].relPath, 'tl/chinese/common.rpymc');
  assert.deepEqual(Array.from(decoded[1].bytes), [10, 20, 30]);

  assert.equal(decodeCommonBundle(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])), null);
  const corrupt = encoded.slice();
  corrupt[corrupt.length - 1] ^= 0xff;
  assert.deepEqual(Array.from(decodeCommonBundle(corrupt)[1].bytes), [10, 20, 30 ^ 0xff]);
  assert.equal(decodeCommonBundle(encoded.subarray(0, encoded.length - 1)), null);
});

test('applyRenpyCompileCache 跳过已预编译文件并写入 /game/cache/bytecode-311.rpyb', () => {
  const files = new Map([['/renpy/common/00start.rpyc', new Uint8Array([99])]]);
  const dirs = new Set(['/', '/renpy', '/renpy/common']);
  const FS = {
    stat(p) {
      if (!files.has(p) && !dirs.has(p)) throw Error('ENOENT');
      return {};
    },
    mkdirTree(d) { dirs.add(d); },
    writeFile(p, data, opts) {
      assert.equal(opts?.canOwn, true);
      files.set(p, new Uint8Array(data));
    },
  };
  const commonBundle = encodeCommonBundle([
    { relPath: '00start.rpyc', bytes: new Uint8Array([1, 2]) },
    { relPath: '00gui.rpyc', bytes: new Uint8Array([3, 4]) },
    { relPath: 'tl/en/common.rpymc', bytes: new Uint8Array([5]) },
  ]);
  const bytecode = new Uint8Array([7, 8, 9]);
  const res = applyRenpyCompileCache({ FS }, { commonBundle, bytecode });
  assert.deepEqual(res, { commonApplied: 2, bytecodeApplied: true });
  assert.deepEqual(Array.from(files.get('/renpy/common/00start.rpyc')), [99]);
  assert.deepEqual(Array.from(files.get('/renpy/common/00gui.rpyc')), [3, 4]);
  assert.deepEqual(Array.from(files.get('/renpy/common/tl/en/common.rpymc')), [5]);
  assert.deepEqual(Array.from(files.get('/game/cache/bytecode-311.rpyb')), [7, 8, 9]);
  assert(dirs.has('/game/cache'));
});

test('applyRenpyCompileCache 捕获写入异常而不中断启动', () => {
  const FS = {
    stat() { throw Error('ENOENT'); },
    mkdirTree() {},
    writeFile() { throw Error('ENOSPC'); },
  };
  const commonBundle = encodeCommonBundle([{ relPath: '00start.rpyc', bytes: new Uint8Array([1, 2]) }]);
  const res = applyRenpyCompileCache({ FS }, { commonBundle, bytecode: new Uint8Array([3, 4]) });
  assert.deepEqual(res, { commonApplied: 0, bytecodeApplied: false });
});

test('EXPORT_BYTECODE_PY 导出合法 rpyb 且不向执行命名空间泄漏任何变量', () => {
  const pyCheck = `
import builtins, io, marshal, pickle, sys, types, zlib

store_buf = io.BytesIO()
class _FakeWriter:
    def write(self, data):
        return store_buf.write(data)
    def __enter__(self):
        return self
    def __exit__(self, *args):
        return False

orig_open = builtins.open
def fake_open(path, mode='r', *args, **kwargs):
    if path == '/tmp/_wvn_bc_export.rpyb' and 'w' in mode:
        store_buf.seek(0)
        store_buf.truncate(0)
        return _FakeWriter()
    return orig_open(path, mode, *args, **kwargs)

code_obj = compile('1 + 1', '<test>', 'eval')
fake_script = types.SimpleNamespace(
    bytecode_oldcache={b'old': marshal.dumps(code_obj)},
    _wvn_bc_objs={b'new': code_obj},
)
fake_renpy = types.ModuleType('renpy')
fake_renpy.game = types.SimpleNamespace(script=fake_script)
fake_renpy.python = types.SimpleNamespace(py_compile_cache={b'py': code_obj})
fake_renpy.compat = types.SimpleNamespace(pickle=pickle)
fake_renpy.script = types.SimpleNamespace(BYTECODE_VERSION=42)

sys.modules['renpy'] = fake_renpy
builtins.open = fake_open
ns = {'__builtins__': builtins}
try:
    exec(${JSON.stringify(EXPORT_BYTECODE_PY)}, ns)
finally:
    builtins.open = orig_open

leaked = set(ns.keys()) - {'__builtins__', 'result'}
assert ns.get('result') is True, ns
assert not leaked, f'Leaked keys: {leaked}'
ver, merged = pickle.loads(zlib.decompress(store_buf.getvalue()))
assert ver == 42
assert set(merged.keys()) == {b'old', b'new', b'py'}
assert eval(marshal.loads(merged[b'new'])) == 2
print('EXPORT_OK')
`;
  const out = execFileSync('python3', ['-c', pyCheck], { encoding: 'utf8' });
  assert.equal(out.trim(), 'EXPORT_OK');
});

test('createPlayer 将 renpy-compile-cache 写入 Cache API 并在下次 prepare 零拷贝交付', async t => {
  const versionId = 'legacy-' + 'b'.repeat(24);
  const origin = 'https://old.example', cdn = 'https://assets.example';
  const makeRes = (path, content, contentType = 'application/octet-stream') => {
    const bytes = typeof content === 'string' ? bytesOf(content) : content;
    const sha256 = hex(bytes);
    return { path, key: path, sha256, url: origin + '/' + sha256 + '.bin', bytes: bytes.length, contentType, payload: bytes };
  };
  const html = makeRes('index.html', '<!doctype html><html><body>ok</body></html>', 'text/html');
  const zip = makeRes('game.zip', new Uint8Array([0x50, 0x4b, 0x05, 0x06]), 'application/zip');
  const wasm = makeRes('renpy.wasm', 'wasm', 'application/wasm');
  const doc = {
    schema: 1,
    delivery: 'cas',
    pilot: 'demo-renpy',
    versionId,
    resourceOrigin: origin,
    inventorySha256: '1'.repeat(64),
    engineResources: { id: 'renpy-eng', files: [{ path: wasm.path, key: wasm.key, sha256: wasm.sha256, url: wasm.url, bytes: wasm.bytes, contentType: wasm.contentType }] },
    resources: [html, zip].map(({ payload, ...r }) => r),
  };
  const manifest = bytesOf(JSON.stringify(doc));
  const reg = {
    entry: { id: 'demo-renpy', versionId, runtimeKind: 'RenPy' },
    manifest: { sha256: hex(manifest), bytes: manifest.length },
    manifestOrigin: origin,
    inventorySha256: '1'.repeat(64),
    engineReleaseId: 'renpy-eng',
    saveCompatibilityId: 'v1',
    sharedEngine: true,
  };
  const payloads = new Map([[html.sha256, html.payload], [zip.sha256, zip.payload], [wasm.sha256, wasm.payload]]);
  const cacheStore = new Map();
  let putCount = 0;
  const openCache = name => ({
    async match(key) {
      if (name !== 'wvn-kit-renpy-cache-v1') return undefined;
      const val = cacheStore.get(String(key));
      return val ? new Response(val) : undefined;
    },
    async put(key, res) {
      if (name !== 'wvn-kit-renpy-cache-v1') return;
      putCount++;
      cacheStore.set(String(key), new Uint8Array(await res.arrayBuffer()));
    },
    async delete(key) { if (name === 'wvn-kit-renpy-cache-v1') cacheStore.delete(String(key)); },
  });
  const db = {
    close() {},
    transaction() {
      const store = {
        get() { const req = {}; queueMicrotask(() => { req.onsuccess?.(); tx.oncomplete?.(); }); return req; },
        put() {},
        add() {},
      };
      const tx = { objectStore: () => store };
      return tx;
    },
  };
  const mocks = {
    navigator: { userAgent: 'Mozilla/5.0 Chrome/152.0.0.0' },
    location: new URL('https://host.example/'),
    caches: { async open(name) { return openCache(name); } },
    indexedDB: { open() { const req = { result: db }; queueMicrotask(() => req.onsuccess?.()); return req; } },
    fetch: async url => {
      const h = new URL(String(url)).pathname.slice(1).replace(/\.bin$/, '');
      return new Response(payloads.get(h), { status: 200 });
    },
  };
  for (const [k, v] of Object.entries(mocks)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { configurable: true, value: v });
    t.after(() => { if (old) Object.defineProperty(globalThis, k, old); else delete globalThis[k]; });
  }

  async function bootPlayer() {
    let message, input;
    const frame = { addEventListener(_, fn) { this.load = fn; }, remove() {}, inert: false, contentWindow: { postMessage(v) { message = v; } } };
    const oldDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const oldMC = Object.getOwnPropertyDescriptor(globalThis, 'MessageChannel');
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => frame } });
    Object.defineProperty(globalThis, 'MessageChannel', { configurable: true, value: class { port1 = input = { close() {}, postMessage() {} }; port2 = {}; } });
    const container = { ownerDocument: globalThis.document, append() { frame.load?.(); } };
    const player = createPlayer(container, {
      mode: 'demand',
      policy: { versions: [reg], runtimeBase: '/player/', assetOrigins: [cdn], cache: true },
      objects: { locate: ({ sha256 }) => cdn + '/' + sha256 + '.bin' },
      catalog: {
        async resolve() { return { versionId, profileKey: 'test', manifestSha256: reg.manifest.sha256, expiresAt: new Date(Date.now() + 60000).toISOString() }; },
        async readManifest() { return manifest; },
      },
    });
    await player.prepare({ versionId });
    const sp = player.start();
    const msg = message;
    input.onmessage({ data: { type: 'started', pilot: msg.pilot, nonce: msg.nonce } });
    await sp;
    return {
      player,
      msg,
      send: data => input.onmessage({ data: { ...data, pilot: msg.pilot, nonce: msg.nonce } }),
      restore() {
        if (oldDoc) Object.defineProperty(globalThis, 'document', oldDoc); else delete globalThis.document;
        if (oldMC) Object.defineProperty(globalThis, 'MessageChannel', oldMC); else delete globalThis.MessageChannel;
      },
    };
  }

  // First boot: no cache yet, stores first message, ignores duplicate and oversized payloads
  const b1 = await bootPlayer();
  assert.equal(b1.msg.renpyCompileCache, undefined);
  const common = encodeCommonBundle([{ relPath: '00start.rpyc', bytes: new Uint8Array([1, 2, 3]) }]);
  const bc = new Uint8Array([4, 5, 6]);
  b1.send({ type: 'renpy-compile-cache', commonBundle: common, bytecode: bc });
  b1.send({ type: 'renpy-compile-cache', commonBundle: new Uint8Array(MAX_RENPY_CACHE_BYTES + 1) });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(putCount, 2);
  b1.restore();

  // Second boot: prepare() loads both blobs and delivers them in init.renpyCompileCache
  const b2 = await bootPlayer();
  assert.deepEqual(Array.from(b2.msg.renpyCompileCache.commonBundle), Array.from(common));
  assert.deepEqual(Array.from(b2.msg.renpyCompileCache.bytecode), Array.from(bc));
  b2.restore();
});
