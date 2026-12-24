import {readFileSync} from 'node:fs';
import {prepareDatabasePackManifest} from './lib/pack-database-manifest.mjs';
import { PgDatabase } from '../src/database/postgres.ts';
import { Store } from '../src/server/store.ts';
import { ResourceRepository } from '../src/resources/repository.ts';
import { VersionResources } from '../src/platform/version-resources.server.ts';

const args = process.argv.slice(2);
const options: Record<string, string> = {};
let apply = false, enable = false, disable = false, replaceManifest = false;
const valueFlags = new Set([
  '--version', '--namespace', '--inventory', '--manifest-sha256', '--manifest-bytes',
  '--page-bytes', '--small-file-max-bytes', '--pack-count', '--entry-count',
  '--catalog-schema', '--resource-schema', '--manifest-file',
]);
for (let i = 0; i < args.length; i++) {
  const name = args[i];
  if (name === '--apply' && !apply) { apply = true; continue; }
  if (name === '--enable' && !enable) { enable = true; continue; }
  if (name === '--disable' && !disable) { disable = true; continue; }
  if (name === '--replace-manifest' && !replaceManifest) { replaceManifest = true; continue; }
  if (!valueFlags.has(name) || name in options || !args[i + 1] || args[i + 1].startsWith('--')) {
    throw new Error('Invalid version pack binding arguments');
  }
  options[name] = args[++i];
}
if (enable && disable) throw new Error('--enable and --disable are mutually exclusive');
const toggleOnly = (enable || disable) && !options['--manifest-sha256'];
const required = toggleOnly
  ? ['--version', '--catalog-schema', '--resource-schema']
  : ['--version', '--namespace', '--inventory', '--manifest-sha256', '--manifest-bytes', '--pack-count', '--entry-count', '--catalog-schema', '--resource-schema', '--manifest-file'];
if (required.some(name => !options[name])) {
  throw new Error('Required: --version --catalog-schema --resource-schema [--namespace --inventory --manifest-sha256 --manifest-bytes --pack-count --entry-count] [--enable|--disable] [--replace-manifest] [--apply]');
}

const catalogUrl = process.env.WG_DATABASE_URL ?? process.env.DATABASE_URL;
const resourceUrl = process.env.WG_RESOURCE_DATABASE_URL ?? catalogUrl;
if (!catalogUrl || !resourceUrl) throw new Error('Catalog and resource PostgreSQL database URLs are required');

const catalog = new Store(new PgDatabase(catalogUrl, { schema: options['--catalog-schema'] }));
const db = new PgDatabase(resourceUrl, { schema: options['--resource-schema'] });
try {
  await catalog.ready;
  const versionId = options['--version'];
  const version = await catalog.raw(versionId);
  if (version?.status !== 'published') throw new Error('Published catalog version required');

  if (toggleOnly) {
    const existing = await db.prepare('SELECT version_id,manifest_sha256,enabled FROM wvn_version_pack_bindings WHERE version_id=$1').get(versionId);
    if (!existing) throw new Error('Existing version pack binding required for toggle');
    const nextEnabled = enable;
    if (apply) {
      const updated = await new VersionResources(catalog, new ResourceRepository(db)).setPackEnabled(versionId, nextEnabled);
      if (!updated) throw new Error('Failed to update version pack binding');
    }
    console.log(JSON.stringify({ status: apply ? (nextEnabled ? 'enabled' : 'disabled') : 'dry-run', versionId, manifestSha256: existing.manifest_sha256, enabled: nextEnabled }));
  } else {
    const input = {
      versionId,
      namespace: options['--namespace'],
      inventorySha256: options['--inventory'],
      manifestSha256: options['--manifest-sha256'],
      manifestBytes: Number(options['--manifest-bytes']),
      pageBytes: Number(options['--page-bytes'] ?? 524288),
      smallFileMaxBytes: Number(options['--small-file-max-bytes'] ?? 262144),
      packCount: Number(options['--pack-count']),
      entryCount: Number(options['--entry-count']),
      ...(enable ? { enabled: true } : disable ? { enabled: false } : {}),
      ...(replaceManifest ? { replaceManifest: true } : {}),
    };
    const manifestBody=readFileSync(options['--manifest-file'],'utf8');
    prepareDatabasePackManifest(manifestBody,input);
    const base = await db.prepare(`SELECT b.namespace,b.inventory_sha256 FROM wvn_version_resources b
      JOIN wvn_resource_snapshots s ON s.namespace=b.namespace AND s.inventory_sha256=b.inventory_sha256 AND s.published
      WHERE b.version_id=$1`).get(input.versionId);
    if (!base || base.namespace !== input.namespace || base.inventory_sha256 !== input.inventorySha256) {
      throw new Error('Published matching version resource binding required');
    }
    let result: Record<string, unknown> = { status: 'dry-run', ...input, enabled: enable };
    if (apply) {
      const bound = await new VersionResources(catalog, new ResourceRepository(db)).bindPack({...input,manifestBody});
      result = { status: 'bound', ...bound };
    }
    console.log(JSON.stringify(result));
  }
} catch {
  console.error('版本 Pack 绑定失败；请核对公开版本、已发布快照、基础资源绑定及清单摘要，不要覆盖未确认的历史映射。');
  process.exitCode = 1;
} finally {
  await db.close();
  await catalog.close();
}
