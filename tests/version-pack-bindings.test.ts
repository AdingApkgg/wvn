import {players as productionPlayers} from '../public/player/registry.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { postgresFixture } from './helpers/postgres.ts';
import { Store } from '../src/server/store.ts';
import { migrate } from '../src/database/migrations.ts';
import { resourceMigrations, ResourceRepository } from '../src/resources/index.ts';
import { VersionResources } from '../src/platform/version-resources.server.ts';
import { CasManifestService, createCasManifestApp, RENPY_RELEASE } from '../src/player/cas-manifest.server.ts';
import { findPilot } from '../public/ons/registry.mjs';

const runFile = promisify(execFile);

test('PostgreSQL 008-version-pack-bindings supports canary binding, enable/disable rollback, and CLI dry-run/apply', async () => {
  const pg = await postgresFixture();
  try {
    const clannad = findPilot('clannad');
    assert(clannad, 'clannad pilot must exist');
    const catalog = new Store(pg.db);
    await catalog.seed({
      snapshotAt: new Date().toISOString(),
      works: [{ id: 'v4', title: 'CLANNAD', originalTitle: 'CLANNAD', aliases: [], evidence: 'https://vndb.org/v4' }],
      versions: [{ id: clannad.versionId, workId: 'v4', number: 1, title: 'ONS', legacyPath: '/clannad/', engine: 'ONS' }],
    });
    await migrate(pg.db, resourceMigrations);
    const inventory = 'e'.repeat(64);
    const namespace = 'b2/web-visual-novel/snapshot-20261028';
    const jsSha = '334ee32249dce6c8d6cdf7e0c6b68e704129c58efa949336c8fad14742a882c1';
    const fileSha = '1'.repeat(64);
    const manifestSha = '2'.repeat(64);
    const manifestShaNext = '3'.repeat(64);

    await pg.db.prepare(`INSERT INTO wvn_resource_snapshots(namespace,inventory_sha256,published) VALUES($1,$2,true)`).run(namespace, inventory);
    for (const [sha, bytes] of [[fileSha, 1024], [jsSha, 500], [clannad.engine, 4050586]] as const) {
      await pg.db.prepare('INSERT INTO wvn_resource_objects(sha256,bytes) VALUES($1,$2)').run(sha, bytes);
    }
    const seedResources = [
      ['releases/20261027-01/games/clannad/voice/001.ogg', fileSha, 'audio/ogg'],
      ['releases/20261027-01/games/clannad/onsyuri.js', jsSha, 'text/javascript; charset=utf-8'],
      ['releases/20261027-01/games/clannad/onsyuri.wasm', clannad.engine, 'application/wasm'],
    ];
    for (const [path, sha, mime] of seedResources) {
      await pg.db.prepare(`INSERT INTO wvn_resources(key,namespace,original_path,sha256,content_type,source_file_id,target_file_id,content_sha1)
        VALUES($1,$2,$3,$4,$5,'src','dst',$6)`).run(randomUUID(), namespace, path, sha, mime, 'a'.repeat(40));
    }

    const repo = new ResourceRepository(pg.db);
    const versions = new VersionResources(catalog, repo);
    await versions.bind({ versionId: clannad.versionId, namespace, inventorySha256: inventory, prefix: 'releases/20261027-01/games/clannad/' });

    // Bind pack disabled by default (canary staged, not active yet)
    const staged = await versions.bindPack({
      versionId: clannad.versionId,
      namespace,
      inventorySha256: inventory,
      manifestSha256: manifestSha,
      manifestBytes: 4096,
      pageBytes: 524288,
      smallFileMaxBytes: 262144,
      packCount: 2,
      entryCount: 1,
      enabled: false,
    });
    assert.equal(staged.enabled, false);
    assert.equal(await versions.findPackBinding(clannad.versionId), undefined);

    // Idempotent re-bind succeeds; conflicting manifest without replaceManifest fails
    await versions.bindPack({
      versionId: clannad.versionId, namespace, inventorySha256: inventory,
      manifestSha256: manifestSha, manifestBytes: 4096, pageBytes: 524288, smallFileMaxBytes: 262144, packCount: 2, entryCount: 1,
    });
    await assert.rejects(versions.bindPack({
      versionId: clannad.versionId, namespace, inventorySha256: inventory,
      manifestSha256: manifestShaNext, manifestBytes: 4096, pageBytes: 524288, smallFileMaxBytes: 262144, packCount: 2, entryCount: 1,
    }), /conflict/i);

    // Enable pack via VersionResources -> CasManifestService returns delivery='cas-pack'
    await versions.setPackEnabled(clannad.versionId, true);
    const active = await versions.findPackBinding(clannad.versionId);
    assert.equal(active?.manifestSha256, manifestSha);

    const onsSource = JSON.stringify({ args: [], files: [{ path: 'voice/001.ogg', lazyload: true }] });
    const controlDoc = { schema: 1, entries: { clannad: { source: onsSource, bytes: Buffer.byteLength(onsSource), sha1: createHash('sha1').update(onsSource).digest('hex') } } };
    const app = createCasManifestApp(fixtureService(versions, repo, {
      document: controlDoc, namespace, inventorySha256: inventory, engineReleaseId: RENPY_RELEASE,
    }));

    const packRes = await app.request('/api/player/clannad/resources');
    assert.equal(packRes.status, 200);
    const packBody = await packRes.json();
    assert.equal(packBody.delivery, 'cas-pack');
    assert.equal(packBody.packManifest.sha256, manifestSha);
    assert.equal(packBody.packManifest.pageBytes, 524288);

    // CLI dry-run disable does not change DB
    const cliEnv = { ...process.env, WG_DATABASE_URL: process.env.WVN_TEST_DATABASE_URL, WG_RESOURCE_DATABASE_URL: process.env.WVN_TEST_DATABASE_URL };
    const dryDisable = await runFile(process.execPath, [
      'scripts/bind-version-packs.ts',
      '--version', clannad.versionId, '--catalog-schema', pg.schema, '--resource-schema', pg.schema, '--disable',
    ], { env: cliEnv });
    assert.equal(JSON.parse(dryDisable.stdout).status, 'dry-run');
    assert.equal((await versions.findPackBinding(clannad.versionId))?.enabled, true);

    // CLI --disable --apply immediately rolls back to delivery='cas'
    const appliedDisable = await runFile(process.execPath, [
      'scripts/bind-version-packs.ts',
      '--version', clannad.versionId, '--catalog-schema', pg.schema, '--resource-schema', pg.schema, '--disable', '--apply',
    ], { env: cliEnv });
    assert.equal(JSON.parse(appliedDisable.stdout).status, 'disabled');
    assert.equal(await versions.findPackBinding(clannad.versionId), undefined);

    const legacyRes = await app.request('/api/player/clannad/resources');
    assert.equal(legacyRes.status, 200);
    assert.equal((await legacyRes.json()).delivery, 'cas');

    // Re-enable via CLI and verify hiding catalog version hides pack binding too
    await runFile(process.execPath, [
      'scripts/bind-version-packs.ts',
      '--version', clannad.versionId, '--catalog-schema', pg.schema, '--resource-schema', pg.schema, '--enable', '--apply',
    ], { env: cliEnv });
    assert.equal((await versions.findPackBinding(clannad.versionId))?.enabled, true);

    // 同一版本原样导入清单正文；不修改或上传Pack正文。
    const dbDoc={schema:1,format:'wvn-pack-manifest-v1',pilot:'clannad',versionId:clannad.versionId,inventorySha256:inventory,resourceOrigin:'https://wvn-s3-zi0.saop.cc',pageBytes:524288,smallFileMaxBytes:262144,mimeTable:['audio/ogg'],packs:[{id:'stream-0',kind:'stream',sha256:fileSha,bytes:1024,url:`https://wvn-s3-zi0.saop.cc/${fileSha}.bin`,pageBytes:524288,pageHashes:[fileSha]}],entries:[['voice/001.ogg',0,1024,fileSha,1,0,0]],engineResources:{id:clannad.engine,files:[]}};
    const dbBody=JSON.stringify(dbDoc),dbSha=createHash('sha256').update(dbBody).digest('hex');
    const dbInput={versionId:clannad.versionId,namespace,inventorySha256:inventory,manifestSha256:dbSha,manifestBytes:Buffer.byteLength(dbBody),pageBytes:524288,smallFileMaxBytes:262144,packCount:1,entryCount:1,replaceManifest:true,manifestBody:dbBody};
    await versions.bindPack(dbInput);assert.equal((await versions.findPackBinding(clannad.versionId))?.manifestInDatabase,true);assert.equal(await versions.packManifestBody(dbSha),dbBody);
    await versions.bindPack(dbInput);await assert.rejects(versions.bindPack({...dbInput,manifestBody:dbBody+' '}),/size mismatch/);
    const dbPointer=await(await app.request('/api/player/clannad/resources')).json();assert.equal(dbPointer.packManifest.url,`/api/player/clannad/pack-manifest/${dbSha}`);
    const dbResponse=await app.request(dbPointer.packManifest.url);assert.equal(dbResponse.status,200);assert.equal(await dbResponse.text(),dbBody);
    const work = await catalog.get('v4', true);
    assert(work, 'seeded work must exist');
    await catalog.editWork('v4', work.revision, { defaultVersionId: null });
    const ver = await catalog.raw(clannad.versionId);
    assert(ver, 'seeded version must exist');
    await catalog.editVersion(ver.id, ver.revision, { status: 'hidden' });
    assert.equal(await versions.findPackBinding(clannad.versionId), undefined);
    assert.equal((await app.request('/api/player/clannad/resources')).status, 404);
  } finally {
    await pg.close();
  }
});

function fixtureService(v:ConstructorParameters<typeof CasManifestService>[0],r:ConstructorParameters<typeof CasManifestService>[1],o:ConstructorParameters<typeof CasManifestService>[2]){return new CasManifestService(v,r,o,productionPlayers.filter(p=>!('converted' in p&&p.converted)));}
