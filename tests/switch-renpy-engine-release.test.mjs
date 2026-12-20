import test from 'node:test';
import assert from 'node:assert/strict';
import { rewritePackManifestEngine, sha256Hex } from '../scripts/switch-renpy-engine-release.mjs';

test('rewritePackManifestEngine deterministically replaces engineResources while preserving packs and entries', () => {
  const original = JSON.stringify({
    schema: 1,
    format: 'wvn-pack-manifest-v1',
    pilot: 'renpy-v1286-1',
    versionId: 'legacy-2bc9744f4a39fda45c162027',
    inventorySha256: 'b'.repeat(64),
    resourceOrigin: 'https://wvn-s3-zi0.saop.cc',
    mimeTable: ['application/zip'],
    engineResources: {
      id: 'renpy-old',
      files: [{ path: 'renpy.data', key: 'k-old', url: 'https://wvn-s3-zi0.saop.cc/old.bin', sha256: '1'.repeat(64), bytes: 10, contentType: 'application/octet-stream' }],
    },
    packs: [{ sha256: 'p'.repeat(64), bytes: 100 }],
    entries: [['game.zip', 0, 50, 'z'.repeat(64), 1]],
  });

  const engineFiles = [
    { path: 'renpy-pre.js', key: 'k1', sha256: 'a'.repeat(64), bytes: 100, contentType: 'text/javascript; charset=utf-8' },
    { path: 'renpy.js', key: 'k2', sha256: 'b'.repeat(64), bytes: 200, contentType: 'text/javascript; charset=utf-8' },
    { path: 'renpy.wasm', key: 'k3', sha256: 'c'.repeat(64), bytes: 300, contentType: 'application/wasm' },
    { path: 'renpy.data', key: 'k4', sha256: 'd'.repeat(64), bytes: 400, contentType: 'application/octet-stream' },
  ];
  const targetReleaseId = 'renpy-' + 'e'.repeat(64);
  const res = rewritePackManifestEngine(original, { targetReleaseId, engineFiles });
  assert.equal(res.previousReleaseId, 'renpy-old');
  assert.equal(res.nextReleaseId, targetReleaseId);
  assert.equal(res.unchanged, false);
  assert.equal(res.slimApplied, false);
  assert.equal(res.manifestSha256, sha256Hex(Buffer.from(res.body, 'utf8')));
  assert.equal(res.bytes, Buffer.byteLength(res.body, 'utf8'));

  const parsed = JSON.parse(res.body);
  assert.equal(parsed.engineResources.id, targetReleaseId);
  assert.deepEqual(parsed.engineResources.files.map(f => f.path), ['renpy-pre.js', 'renpy.js', 'renpy.wasm', 'renpy.data']);
  assert.deepEqual(parsed.packs, [{ sha256: 'p'.repeat(64), bytes: 100 }]);
  assert.deepEqual(parsed.entries, [['game.zip', 0, 50, 'z'.repeat(64), 1]]);

  const res2 = rewritePackManifestEngine(res.body, { targetReleaseId, engineFiles });
  assert.equal(res2.unchanged, true);
  assert.equal(res2.manifestSha256, res.manifestSha256);
});

test('rewritePackManifestEngine applies slimmed game.zip and sorted externalized entries idempotently', () => {
  const original = JSON.stringify({
    schema: 1,
    format: 'wvn-pack-manifest-v1',
    pilot: 'renpy-v1286-1',
    versionId: 'legacy-2bc9744f4a39fda45c162027',
    inventorySha256: 'b'.repeat(64),
    resourceOrigin: 'https://wvn-s3-zi0.saop.cc',
    mimeTable: ['application/zip', 'image/png'],
    engineResources: { id: 'renpy-old', files: [] },
    packs: [{ sha256: 'p'.repeat(64), bytes: 100 }],
    entries: [
      ['game.zip', 0, 500, '0'.repeat(64), 1],
      ['icons/icon-72x72.png', 1, 20, '2'.repeat(64), 1],
    ],
  });
  const engineFiles = [
    { path: 'renpy-pre.js', key: 'k1', sha256: 'a'.repeat(64), bytes: 100, contentType: 'text/javascript; charset=utf-8' },
    { path: 'renpy.js', key: 'k2', sha256: 'b'.repeat(64), bytes: 200, contentType: 'text/javascript; charset=utf-8' },
    { path: 'renpy.wasm', key: 'k3', sha256: 'c'.repeat(64), bytes: 300, contentType: 'application/wasm' },
    { path: 'renpy.data', key: 'k4', sha256: 'd'.repeat(64), bytes: 400, contentType: 'application/octet-stream' },
  ];
  const slim = {
    gameZip: { sha256: '9'.repeat(64), bytes: 123, contentType: 'application/zip' },
    externalized: [
      { path: 'game/bgm/a.wav', sha256: '8'.repeat(64), bytes: 456, contentType: 'audio/wav' },
      { path: 'game/audio/b.ogg', sha256: '7'.repeat(64), bytes: 789, contentType: 'audio/ogg' },
    ],
  };
  const targetReleaseId = 'renpy-' + 'e'.repeat(64);
  const res = rewritePackManifestEngine(original, { targetReleaseId, engineFiles, slim });
  assert.equal(res.slimApplied, true);
  assert.equal(res.extAdded, 2);
  assert.equal(res.entryCount, 4);

  const parsed = JSON.parse(res.body);
  assert.deepEqual(parsed.mimeTable, ['application/zip', 'image/png', 'audio/wav', 'audio/ogg']);
  assert.deepEqual(parsed.entries.map(e => e[0]), [
    'game.zip',
    'game/audio/b.ogg',
    'game/bgm/a.wav',
    'icons/icon-72x72.png',
  ]);
  assert.deepEqual(parsed.entries[0], ['game.zip', 0, 123, '9'.repeat(64), 1]);
  assert.deepEqual(parsed.entries[1], ['game/audio/b.ogg', 3, 789, '7'.repeat(64), 1]);
  assert.deepEqual(parsed.entries[2], ['game/bgm/a.wav', 2, 456, '8'.repeat(64), 1]);
  assert.deepEqual(parsed.packs, [{ sha256: 'p'.repeat(64), bytes: 100 }]);

  const res2 = rewritePackManifestEngine(res.body, { targetReleaseId, engineFiles, slim });
  assert.equal(res2.unchanged, true);
  assert.equal(res2.manifestSha256, res.manifestSha256);
});
