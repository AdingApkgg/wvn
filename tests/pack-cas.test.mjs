import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildHybridPacks, verifyHybridPacks, classifyAndOrderEntries } from '../scripts/migration/pack-cas.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');

test('classifyAndOrderEntries clusters voice + .sli sidecars in natural numeric order and keeps large or executable files direct', () => {
  const items = [
    { path: 'voice/10.ogg', bytes: 1000, lazyload: true },
    { path: 'voice/2.ogg.sli', bytes: 120, lazyload: true },
    { path: 'voice/2.ogg', bytes: 1000, lazyload: true },
    { path: 'voice/1.ogg', bytes: 1000, lazyload: true },
    { path: 'cg/bg1.png', bytes: 2000, lazyload: true },
    { path: 'bgm/big.ogg', bytes: 300000, lazyload: true },
    { path: 'data/others/plugin/live2d.js', bytes: 8000, lazyload: false },
    { path: 'credits.html', bytes: 4000, lazyload: true },
    { path: 'engine.wasm', bytes: 50000, lazyload: false },
    { path: 'envdata', bytes: 128, lazyload: true },
    { path: '0.txt', bytes: 5000, lazyload: false },
  ];
  const { bootSmall, streamSmall, direct } = classifyAndOrderEntries(items, { smallFileMaxBytes: 262144 });
  assert.deepEqual(bootSmall.map(i => i.path), ['0.txt', 'envdata']);
  assert.deepEqual(streamSmall.map(i => i.path), ['voice/1.ogg', 'voice/2.ogg', 'voice/2.ogg.sli', 'voice/10.ogg', 'cg/bg1.png']);
  assert.deepEqual(direct.map(i => i.path), ['bgm/big.ogg', 'credits.html', 'data/others/plugin/live2d.js', 'engine.wasm']);
});

test('buildHybridPacks supports dry-run, idempotent apply, zero large-file reupload, same-SHA distinct MIME, and byte-level verify', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wvn-pack-cas-'));
  const source = join(root, 'game');
  const objects = join(root, 'objects');
  try {
    await mkdir(join(source, 'voice'), { recursive: true });
    await mkdir(join(source, 'meta'), { recursive: true });
    await mkdir(join(source, 'bgm'), { recursive: true });

    const files = [
      { path: '0.txt', lazyload: false, data: Buffer.from('startup-script-content-0001') },
      { path: 'envdata', lazyload: true, data: Buffer.from([1, 2, 3, 4]) },
      { path: 'voice/1.ogg', lazyload: true, data: Buffer.alloc(40000, 0x11) },
      { path: 'voice/2.ogg', lazyload: true, data: Buffer.alloc(45000, 0x22) },
      { path: 'voice/10.ogg', lazyload: true, data: Buffer.alloc(35000, 0x33) },
      // Same bytes, different logical MIME types
      { path: 'meta/info.txt', lazyload: true, data: Buffer.from('{"identical":true}') },
      { path: 'meta/info.json', lazyload: true, data: Buffer.from('{"identical":true}') },
      // Large file (> 256 KiB) -> must NOT be packed or re-uploaded
      { path: 'bgm/main.ogg', lazyload: true, data: Buffer.alloc(300000, 0x77) },
      { path: 'empty.dat', lazyload: true, data: Buffer.alloc(0) },
    ];
    for (const f of files) await writeFile(join(source, f.path), f.data);
    await writeFile(join(source, 'onsyuri_index.json'), JSON.stringify({
      title: 'CLANNAD',
      args: [],
      files: files.map(f => ({ path: f.path, lazyload: f.lazyload })),
    }));

    const common = {
      source,
      objects,
      pilot: 'clannad',
      inventorySha256: 'a'.repeat(64),
      pageBytes: 65536,
      smallFileMaxBytes: 262144,
    };

    // 1. Dry-run writes nothing
    const dry = await buildHybridPacks({ ...common, apply: false });
    assert.equal(dry.mode, 'dry-run');
    assert.equal(dry.writtenObjects, 0);
    assert.equal(dry.bootPackCount, 1);
    assert.equal(dry.streamPackCount, 1);
    assert.equal(dry.directLargeObjects, 1);
    await assert.rejects(readdir(objects));

    // 2. Apply writes ONLY packfiles + static manifest (never re-writes large bgm object)
    const applied = await buildHybridPacks({ ...common, apply: true });
    assert.equal(applied.mode, 'apply');
    assert.equal(applied.manifestSha256, dry.manifestSha256);
    assert.equal(applied.writtenObjects, 3); // boot-0 + stream-0 + manifest
    const writtenNames = (await readdir(objects)).sort();
    assert.equal(writtenNames.length, 3);
    assert(!writtenNames.includes(sha(files.find(f => f.path === 'bgm/main.ogg').data) + '.bin'), 'large file must not be re-emitted');

    // Same-SHA entries share exact same pack offset while keeping distinct logical MIME types
    const manifestJson = JSON.parse(await readFile(join(objects, `${applied.manifestSha256}.bin`), 'utf8'));
    const txtEntry = manifestJson.entries.find(e => e[0] === 'meta/info.txt');
    const jsonEntry = manifestJson.entries.find(e => e[0] === 'meta/info.json');
    assert.equal(txtEntry[5], jsonEntry[5]); // same packIndex
    assert.equal(txtEntry[6], jsonEntry[6]); // same offset (deduplicated)
    assert.equal(manifestJson.mimeTable[txtEntry[1]], 'text/plain; charset=utf-8');
    assert.equal(manifestJson.mimeTable[jsonEntry[1]], 'application/json');

    // 3. Idempotent second apply reuses all 3 objects
    const second = await buildHybridPacks({ ...common, apply: true });
    assert.equal(second.writtenObjects, 0);
    assert.equal(second.reusedObjects, 3);

    // 4. Independent byte-for-byte verify succeeds with 0 mismatches
    const verified = await verifyHybridPacks({ objects, manifestSha256: applied.manifestSha256, source });
    assert.equal(verified.mismatches, 0);
    assert.equal(verified.verifiedPacks, 2);
    assert.equal(verified.verifiedPackedEntries, 7);
    assert.equal(verified.verifiedDirectEntries, 2);

    // 5. Single-byte corruption in packfile is caught by verify AND refuses overwrite on re-apply
    const streamPackSha = manifestJson.packs.find(p => p.kind === 'stream').sha256;
    const packPath = join(objects, `${streamPackSha}.bin`);
    const corrupted = Buffer.from(await readFile(packPath));
    corrupted[123] ^= 0x01;
    await writeFile(packPath, corrupted);
    await assert.rejects(verifyHybridPacks({ objects, manifestSha256: applied.manifestSha256, source }), /完整性校验失败/);
    await assert.rejects(buildHybridPacks({ ...common, apply: true }), /未覆盖/);

    // 6. Symlink source rejected
    const linkPath = join(root, 'link-source');
    await symlink(source, linkPath);
    await assert.rejects(buildHybridPacks({ ...common, source: linkPath }), /符号链接/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
