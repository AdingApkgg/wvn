import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { EMPTY_ZIP, installRenpyGameZipUnpack, parseZipEntries, unpackRenpyGameZip } from '../runtime/player/renpy-unpack.mjs';

function buildZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '', 'utf8');
    const method = entry.method ?? 0;
    const payload = method === 8 ? deflateRawSync(raw) : raw;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBytes.length, 26);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBytes.length, 28);
    cdh.writeUInt32LE(offset, 42);

    localParts.push(lfh, nameBytes, payload);
    cdParts.push(cdh, nameBytes);
    offset += lfh.length + nameBytes.length + payload.length;
  }
  const cd = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cd, eocd]);
}

function createMockFS() {
  const dirs = new Set(['/']);
  const files = new Map();
  return {
    dirs,
    files,
    mkdir(path) {
      if (dirs.has(path)) {
        const err = new Error('EEXIST');
        err.errno = 20;
        throw err;
      }
      dirs.add(path);
    },
    writeFile(path, data, opts) {
      assert.equal(opts?.canOwn, true);
      files.set(path, Buffer.from(data));
    },
    stat(path) {
      if (dirs.has(path)) return { mode: 0o040755 };
      throw new Error('ENOENT');
    },
    isDir: mode => (mode & 0o170000) === 0o040000,
  };
}

test('unpackRenpyGameZip 解压 STORE/DEFLATE、跳过旧引擎目录并规范化路径', async () => {
  const zip = buildZip([
    { name: 'game/', method: 0 },
    { name: 'game/hello.txt', method: 0, data: 'hello' },
    { name: 'game/scripts/story.rpyc', method: 8, data: 'RENPY'.repeat(100) },
    { name: 'game/../safe.txt', method: 0, data: 'ok' },
    { name: 'renpy/bootstrap.py', method: 0, data: 'legacy' },
    { name: 'pygame_sdl2/init.py', method: 0, data: 'legacy' },
    { name: 'lib/python3.11/os.pyc', method: 0, data: 'legacy' },
  ]);
  const fs = createMockFS();
  const ab = zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength);
  const result = await unpackRenpyGameZip(ab, fs, { concurrency: 4 });
  assert.deepEqual(result, { unpacked: true, storeCount: 2, deflateCount: 1, skipped: 3 });
  assert.equal(fs.files.get('/game/hello.txt').toString('utf8'), 'hello');
  assert.equal(fs.files.get('/game/scripts/story.rpyc').toString('utf8'), 'RENPY'.repeat(100));
  assert.equal(fs.files.get('/game/safe.txt').toString('utf8'), 'ok');
  assert.equal(fs.files.has('/renpy/bootstrap.py'), false);
  assert.equal(fs.files.has('/pygame_sdl2/init.py'), false);
  assert.equal(fs.files.has('/lib/python3.11/os.pyc'), false);
});

test('parseZipEntries 对不支持压缩方式和反斜杠返回 null 触发回退', () => {
  const unsupported = buildZip([{ name: 'game/a.bin', method: 12, data: 'bzip2' }]);
  assert.equal(parseZipEntries(unsupported), null);
  const backslash = buildZip([{ name: 'game\\a.bin', method: 0, data: 'x' }]);
  assert.equal(parseZipEntries(backslash), null);
});

test('STORE 条目写入独立拷贝，不共享原始 game.zip ArrayBuffer', async () => {
  const zip = buildZip([{ name: 'game/a.txt', method: 0, data: 'abcd' }]);
  const written = [];
  const fs = {
    mkdir() {},
    writeFile(path, data) { written.push({ path, data }); },
  };
  const view = new Uint8Array(zip.buffer, zip.byteOffset, zip.byteLength);
  await unpackRenpyGameZip(view, fs);
  assert.equal(written.length, 1);
  assert.notEqual(written[0].data.buffer, view.buffer);
  assert.equal(Buffer.from(written[0].data).toString('utf8'), 'abcd');
});

test('installRenpyGameZipUnpack 拦截 game.zip 返回 EMPTY_ZIP 并在异常时回退原包', async () => {
  const goodZip = buildZip([{ name: 'game/ok.txt', method: 8, data: 'payload'.repeat(20) }]);
  const badZip = buildZip([{ name: 'game/bad.bin', method: 12, data: 'unsupported' }]);
  const fs = createMockFS();
  let mode = 'good';
  let progressTicks = 0;
  const win = {
    Response,
    fetch: async url => {
      if (url === 'other.json') return new Response('{"ok":true}', { status: 200 });
      return new Response(mode === 'good' ? goodZip : badZip, { status: 200 });
    },
  };
  assert.equal(installRenpyGameZipUnpack(win, { isGameZip: u => u === 'game.zip', getFS: () => fs, onProgress: () => progressTicks++ }), true);
  assert.equal(installRenpyGameZipUnpack(win, { isGameZip: u => u === 'game.zip', getFS: () => fs }), false);

  const other = await win.fetch('other.json');
  assert.equal(await other.text(), '{"ok":true}');

  const r1 = await win.fetch('game.zip');
  assert.deepEqual(new Uint8Array(await r1.arrayBuffer()), EMPTY_ZIP);
  assert.equal(fs.files.get('/game/ok.txt').toString('utf8'), 'payload'.repeat(20));
  assert.equal(progressTicks, 2);

  mode = 'bad';
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    const r2 = await win.fetch('game.zip');
    assert.deepEqual(Buffer.from(await r2.arrayBuffer()), badZip);
  } finally {
    console.warn = origWarn;
  }
});

test('installRenpyGameZipUnpack 回退响应移除 Content-Encoding 并修正 Content-Length，损坏 deflate 不产生未处理拒绝', async () => {
  // Construct a ZIP with method=8 and invalid deflate bytes
  const nameBytes = Buffer.from('game/corrupt.txt', 'utf8');
  const badPayload = Buffer.from([0xff, 0xff, 0xff, 0xff]);
  const lfh = Buffer.alloc(30);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(8, 8);
  lfh.writeUInt32LE(badPayload.length, 18);
  lfh.writeUInt32LE(10, 22);
  lfh.writeUInt16LE(nameBytes.length, 26);
  const cdh = Buffer.alloc(46);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(20, 4);
  cdh.writeUInt16LE(20, 6);
  cdh.writeUInt16LE(8, 10);
  cdh.writeUInt32LE(badPayload.length, 20);
  cdh.writeUInt32LE(10, 24);
  cdh.writeUInt16LE(nameBytes.length, 28);
  const cd = Buffer.concat([cdh, nameBytes]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(lfh.length + nameBytes.length + badPayload.length, 16);
  const corruptZip = Buffer.concat([lfh, nameBytes, badPayload, cd, eocd]);

  const fs = createMockFS();
  const win = {
    Response,
    Headers,
    fetch: async () => new Response(corruptZip, {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Encoding': 'gzip',
        'Content-Length': '12',
      },
    }),
  };
  let unhandled = null;
  const onUnhandled = err => { unhandled = err; };
  process.on('unhandledRejection', onUnhandled);
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    installRenpyGameZipUnpack(win, { isGameZip: u => u === 'game.zip', getFS: () => fs });
    const res = await win.fetch('game.zip');
    assert.equal(res.headers.get('content-encoding'), null);
    assert.equal(res.headers.get('content-length'), String(corruptZip.byteLength));
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), corruptZip);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(unhandled, null);
  } finally {
    console.warn = origWarn;
    process.off('unhandledRejection', onUnhandled);
  }
});
