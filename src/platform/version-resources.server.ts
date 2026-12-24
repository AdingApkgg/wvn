import {prepareDatabasePackManifest} from '../../scripts/lib/pack-database-manifest.mjs';
import { registerJsonRoute } from "../api/route.server.ts";
import { catalogContract } from "../api/contracts/catalog.ts";
import { Hono } from 'hono';
import { migrate } from '../database/migrations.ts';
import type { Store } from '../server/store.ts';
import { resourceContentTypeProjection, type ResourceRepository } from '../resources/repository.ts';
import { type ResourceMetadata, deliveryResource, publicResource, ResourceRequestError, SHA256, validNamespace } from '../resources/types.ts';

export const versionResourceMigrations = [{ id: '006-version-resource-bindings', sql: `
CREATE TABLE wvn_version_resources(
  version_id text PRIMARY KEY,
  namespace text NOT NULL REFERENCES wvn_resource_snapshots(namespace),
  inventory_sha256 text NOT NULL CHECK(inventory_sha256 ~ '^[0-9a-f]{64}$'),
  path_prefix text COLLATE "C" NOT NULL CHECK(length(path_prefix) BETWEEN 1 AND 4096 AND right(path_prefix,1)='/'),
  created_at timestamptz NOT NULL DEFAULT now()
);
` }, { id: '008-version-pack-bindings', sql: `
CREATE TABLE wvn_version_pack_bindings(
  version_id text PRIMARY KEY REFERENCES wvn_version_resources(version_id),
  namespace text NOT NULL REFERENCES wvn_resource_snapshots(namespace),
  inventory_sha256 text NOT NULL CHECK(inventory_sha256 ~ '^[0-9a-f]{64}$'),
  manifest_sha256 text NOT NULL CHECK(manifest_sha256 ~ '^[0-9a-f]{64}$'),
  manifest_bytes bigint NOT NULL CHECK(manifest_bytes BETWEEN 1 AND 33554432),
  page_bytes integer NOT NULL CHECK(page_bytes BETWEEN 65536 AND 4194304 AND (page_bytes & (page_bytes - 1)) = 0),
  small_file_max_bytes integer NOT NULL CHECK(small_file_max_bytes BETWEEN 1024 AND 4194304),
  pack_count integer NOT NULL CHECK(pack_count BETWEEN 1 AND 4096),
  entry_count integer NOT NULL CHECK(entry_count BETWEEN 1 AND 60000),
  enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
` }, {id:'010-pack-manifest-documents',sql:`
CREATE TABLE wvn_pack_manifest_documents(
 manifest_sha256 text PRIMARY KEY CHECK(manifest_sha256 ~ '^[0-9a-f]{64}$'),
 body text NOT NULL,
 bytes integer NOT NULL CHECK(bytes BETWEEN 1 AND 33554432 AND octet_length(body)=bytes),
 created_at timestamptz NOT NULL DEFAULT now()
);
` }];

type Binding = { versionId: string; namespace: string; inventorySha256: string; prefix: string };
export type VersionPackBinding = {
  versionId: string;
  namespace: string;
  inventorySha256: string;
  manifestSha256: string;
  manifestBytes: number;
  pageBytes: number;
  smallFileMaxBytes: number;
  packCount: number;
  entryCount: number;
  enabled: boolean;
  manifestInDatabase?: boolean;
};
export type BindPackInput = Omit<VersionPackBinding, 'enabled'> & { enabled?: boolean; replaceManifest?: boolean; manifestBody?: string };
const fields = `r.key::text AS key,r.sha256,o.bytes,${resourceContentTypeProjection} AS "contentType",r.original_path AS "originalPath"`;
function isPowerOfTwo(value: number) { return Number.isSafeInteger(value) && value > 0 && (value & (value - 1)) === 0; }
export class VersionResources {
  readonly ready: Promise<void>;
  constructor(private readonly catalog: Store, private readonly resources: ResourceRepository) {
    this.ready = migrate(resources.db, versionResourceMigrations);
  }
  async bind(input: Binding) {
    await this.ready;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(input.versionId) || !validNamespace(input.namespace) || !SHA256.test(input.inventorySha256)
      || !input.prefix || input.prefix.length > 4096 || !input.prefix.endsWith('/') || /[\u0000-\u001f\u007f]/.test(input.prefix)) throw new ResourceRequestError('Invalid version resource binding');
    if ((await this.catalog.raw(input.versionId))?.status !== 'published') throw new ResourceRequestError('Published version required');
    await this.resources.db.transaction(async () => {
      const snapshot = await this.resources.db.prepare('SELECT 1 FROM wvn_resource_snapshots WHERE namespace=$1 AND inventory_sha256=$2 AND published').get(input.namespace, input.inventorySha256);
      if (!snapshot) throw new ResourceRequestError('Published snapshot required');
      await this.resources.db.prepare(`INSERT INTO wvn_version_resources(version_id,namespace,inventory_sha256,path_prefix)
        VALUES($1,$2,$3,$4) ON CONFLICT(version_id) DO NOTHING`).run(input.versionId, input.namespace, input.inventorySha256, input.prefix);
      const actual = await this.resources.db.prepare('SELECT * FROM wvn_version_resources WHERE version_id=$1').get(input.versionId);
      if (actual?.namespace !== input.namespace || actual.inventory_sha256 !== input.inventorySha256 || actual.path_prefix !== input.prefix)
        throw new ResourceRequestError('Version resource binding is immutable');
    });
  }
  async bindPack(input: BindPackInput): Promise<VersionPackBinding> {
    await this.ready;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(input.versionId) || !validNamespace(input.namespace) || !SHA256.test(input.inventorySha256)
      || !SHA256.test(input.manifestSha256) || !Number.isSafeInteger(input.manifestBytes) || input.manifestBytes < 1 || input.manifestBytes > 33554432
      || !isPowerOfTwo(input.pageBytes) || input.pageBytes < 65536 || input.pageBytes > 4194304
      || !Number.isSafeInteger(input.smallFileMaxBytes) || input.smallFileMaxBytes < 1024 || input.smallFileMaxBytes > 4194304
      || !Number.isSafeInteger(input.packCount) || input.packCount < 1 || input.packCount > 4096
      || !Number.isSafeInteger(input.entryCount) || input.entryCount < 1 || input.entryCount > 60000) {
      throw new ResourceRequestError('Invalid version pack binding');
    }
    if ((await this.catalog.raw(input.versionId))?.status !== 'published') throw new ResourceRequestError('Published version required');
    const enabled = input.enabled === true;
    const prepared=input.manifestBody===undefined?undefined:prepareDatabasePackManifest(input.manifestBody,input);
    return this.resources.db.transaction(async () => {
      const base = await this.resources.db.prepare(`SELECT b.namespace,b.inventory_sha256 FROM wvn_version_resources b
        JOIN wvn_resource_snapshots s ON s.namespace=b.namespace AND s.inventory_sha256=b.inventory_sha256 AND s.published
        WHERE b.version_id=$1`).get(input.versionId);
      if (!base || base.namespace !== input.namespace || base.inventory_sha256 !== input.inventorySha256)
        throw new ResourceRequestError('Matching published version resource binding required');
      if(prepared){
        await this.resources.db.prepare('INSERT INTO wvn_pack_manifest_documents(manifest_sha256,body,bytes) VALUES($1,$2,$3) ON CONFLICT DO NOTHING').run(prepared.sha256,prepared.body,prepared.bytes);
        const stored=await this.resources.db.prepare('SELECT body,bytes FROM wvn_pack_manifest_documents WHERE manifest_sha256=$1').get(prepared.sha256);
        if(stored?.body!==prepared.body||Number(stored.bytes)!==prepared.bytes)throw new ResourceRequestError('Stored manifest conflict');
      }
      const existing = await this.resources.db.prepare('SELECT * FROM wvn_version_pack_bindings WHERE version_id=$1').get(input.versionId);
      if (existing) {
        const same = existing.namespace === input.namespace && existing.inventory_sha256 === input.inventorySha256
          && existing.manifest_sha256 === input.manifestSha256 && Number(existing.manifest_bytes) === input.manifestBytes
          && Number(existing.page_bytes) === input.pageBytes && Number(existing.small_file_max_bytes) === input.smallFileMaxBytes
          && Number(existing.pack_count) === input.packCount && Number(existing.entry_count) === input.entryCount;
        if (!same && !input.replaceManifest) throw new ResourceRequestError('Version pack binding conflict');
        const nextEnabled = input.enabled !== undefined ? enabled : Boolean(existing.enabled);
        await this.resources.db.prepare(`UPDATE wvn_version_pack_bindings
          SET manifest_sha256=$2,manifest_bytes=$3,page_bytes=$4,small_file_max_bytes=$5,pack_count=$6,entry_count=$7,enabled=$8,updated_at=now()
          WHERE version_id=$1`).run(input.versionId, input.manifestSha256, input.manifestBytes, input.pageBytes, input.smallFileMaxBytes, input.packCount, input.entryCount, nextEnabled);
        return { versionId: input.versionId, namespace: input.namespace, inventorySha256: input.inventorySha256, manifestSha256: input.manifestSha256, manifestBytes: input.manifestBytes, pageBytes: input.pageBytes, smallFileMaxBytes: input.smallFileMaxBytes, packCount: input.packCount, entryCount: input.entryCount, enabled: nextEnabled };
      }
      await this.resources.db.prepare(`INSERT INTO wvn_version_pack_bindings(version_id,namespace,inventory_sha256,manifest_sha256,manifest_bytes,page_bytes,small_file_max_bytes,pack_count,entry_count,enabled)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`).run(input.versionId, input.namespace, input.inventorySha256, input.manifestSha256, input.manifestBytes, input.pageBytes, input.smallFileMaxBytes, input.packCount, input.entryCount, enabled);
      return { versionId: input.versionId, namespace: input.namespace, inventorySha256: input.inventorySha256, manifestSha256: input.manifestSha256, manifestBytes: input.manifestBytes, pageBytes: input.pageBytes, smallFileMaxBytes: input.smallFileMaxBytes, packCount: input.packCount, entryCount: input.entryCount, enabled };
    });
  }
  async setPackEnabled(versionId: string, enabled: boolean): Promise<VersionPackBinding | undefined> {
    await this.ready;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(versionId)) throw new ResourceRequestError('Invalid version');
    const row = await this.resources.db.prepare(`UPDATE wvn_version_pack_bindings SET enabled=$2,updated_at=now()
      WHERE version_id=$1 RETURNING version_id AS "versionId",namespace,inventory_sha256 AS "inventorySha256",
      manifest_sha256 AS "manifestSha256",manifest_bytes AS "manifestBytes",page_bytes AS "pageBytes",
      small_file_max_bytes AS "smallFileMaxBytes",pack_count AS "packCount",entry_count AS "entryCount",enabled`).get<VersionPackBinding>(versionId, enabled);
    return row ? { ...row, manifestBytes: Number(row.manifestBytes), pageBytes: Number(row.pageBytes), smallFileMaxBytes: Number(row.smallFileMaxBytes), packCount: Number(row.packCount), entryCount: Number(row.entryCount), enabled: Boolean(row.enabled) } : undefined;
  }
  async findPackBinding(versionId: string): Promise<VersionPackBinding | undefined> {
    await this.ready;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(versionId)) throw new ResourceRequestError('Invalid version');
    if ((await this.catalog.raw(versionId))?.status !== 'published') return;
    const row = await this.resources.db.prepare(`SELECT p.version_id AS "versionId",p.namespace,p.inventory_sha256 AS "inventorySha256",
      p.manifest_sha256 AS "manifestSha256",p.manifest_bytes AS "manifestBytes",p.page_bytes AS "pageBytes",
      p.small_file_max_bytes AS "smallFileMaxBytes",p.pack_count AS "packCount",p.entry_count AS "entryCount",p.enabled,EXISTS(SELECT 1 FROM wvn_pack_manifest_documents d WHERE d.manifest_sha256=p.manifest_sha256) AS "manifestInDatabase"
      FROM wvn_version_pack_bindings p
      JOIN wvn_version_resources b ON b.version_id=p.version_id AND b.namespace=p.namespace AND b.inventory_sha256=p.inventory_sha256
      JOIN wvn_resource_snapshots s ON s.namespace=p.namespace AND s.inventory_sha256=p.inventory_sha256 AND s.published
      WHERE p.version_id=$1 AND p.enabled=true`).get<VersionPackBinding>(versionId);
    return row ? { ...row, manifestBytes: Number(row.manifestBytes), pageBytes: Number(row.pageBytes), smallFileMaxBytes: Number(row.smallFileMaxBytes), packCount: Number(row.packCount), entryCount: Number(row.entryCount), enabled: Boolean(row.enabled) } : undefined;
  }
  async packManifestBody(sha256:string):Promise<string|undefined>{
    await this.ready;
    if(!SHA256.test(sha256))throw new ResourceRequestError('Invalid manifest digest');
    const row=await this.resources.db.prepare('SELECT body FROM wvn_pack_manifest_documents WHERE manifest_sha256=$1').get<{body:string}>(sha256);
    return row?.body;
  }
  private async binding(versionId: string) {
    await this.ready;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(versionId)) throw new ResourceRequestError('Invalid version');
    if ((await this.catalog.raw(versionId))?.status !== 'published') return;
    return this.resources.db.prepare(`SELECT b.* FROM wvn_version_resources b JOIN wvn_resource_snapshots s ON s.namespace=b.namespace
      AND s.inventory_sha256=b.inventory_sha256 AND s.published WHERE b.version_id=$1`).get(versionId);
  }
  async find(versionId: string, path: string) {
    if (!path || path.length > 12288 || path.startsWith('/') || /[\\\u0000-\u001f\u007f]/.test(path) || path.split('/').some(p => p === '.' || p === '..'))
      throw new ResourceRequestError('Invalid relative resource path');
    const binding = await this.binding(versionId);
    if (!binding) return;
    return this.resources.findByOriginalPath(binding.namespace, binding.path_prefix + path);
  }
  async manifest(versionId: string, options: { limit?: number; cursor?: string } = {}) {
    const limit = options.limit ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new ResourceRequestError('Invalid manifest limit');
    const binding = await this.binding(versionId);
    if (!binding) return;
    let after = binding.path_prefix;
    if (options.cursor !== undefined) {
      try {
        if (!/^[A-Za-z0-9_-]{1,90000}$/.test(options.cursor)) throw new Error();
        const value = JSON.parse(Buffer.from(options.cursor, 'base64url').toString('utf8'));
        if (value.versionId !== versionId || value.inventory !== binding.inventory_sha256 || typeof value.after !== 'string'
          || !value.after.startsWith(binding.path_prefix) || value.after.length > 16384 || value.after.includes('\0')) throw new Error();
        after = value.after;
      } catch { throw new ResourceRequestError('Invalid scoped manifest cursor'); }
    }
    // 固定前缀以 / 结束；其 C 排序上界为同一字符串末尾的 0，使用现有复合索引限定游戏范围。
    const upper = binding.path_prefix.slice(0, -1) + '0';
    const rows = await this.resources.db.prepare(`SELECT ${fields} FROM wvn_resources r JOIN wvn_resource_objects o ON o.sha256=r.sha256
      WHERE r.namespace=$1 AND r.original_path>$2 COLLATE "C" AND r.original_path<$3 COLLATE "C"
      ORDER BY r.original_path COLLATE "C" LIMIT $4`).all<ResourceMetadata & { originalPath: string }>(binding.namespace, after, upper, limit + 1);
    const selected = rows.slice(0, limit);
    return { versionId, inventorySha256: binding.inventory_sha256,
      resources: selected.map(row => ({ ...publicResource(row), path: row.originalPath.slice(binding.path_prefix.length) })),
      nextCursor: rows.length > limit ? Buffer.from(JSON.stringify({ versionId, inventory: binding.inventory_sha256, after: selected.at(-1)!.originalPath })).toString('base64url') : null };
  }
}

export function createVersionResourceApp(bridge: VersionResources) {
  const app = new Hono();
  app.onError((error, c) => error instanceof ResourceRequestError ? c.json({ error: 'invalid_request' }, 400) : c.json({ error: 'resource_unavailable' }, 503));
  registerJsonRoute(app, catalogContract.versionResources, async c => {
    const query = new URL(c.req.url).searchParams;
    if ([...query.keys()].some(key => !['limit', 'cursor'].includes(key) || query.getAll(key).length !== 1)) throw new ResourceRequestError();
    const limit = query.get('limit');
    if (limit !== null && !/^[1-9]\d{0,2}$/.test(limit)) throw new ResourceRequestError();
    const page = await bridge.manifest(c.req.param('id')!, { limit: limit === null ? undefined : Number(limit), cursor: query.get('cursor') ?? undefined });
    return page ? c.json({ ...page, resources: page.resources.map(deliveryResource) }) : c.json({ error: 'not_found' }, 404);
  }, { invalidResponse: c => c.json({ error: "invalid_request" }, 400) });
  registerJsonRoute(app, catalogContract.versionResource, async c => {
    const query = new URL(c.req.url).searchParams;
    if ([...query.keys()].some(key => key !== 'path') || query.getAll('path').length !== 1) throw new ResourceRequestError();
    const resource = await bridge.find(c.req.param('id')!, query.get('path')!);
    return resource ? c.json(deliveryResource(resource)) : c.json({ error: 'not_found' }, 404);
  }, { invalidResponse: c => c.json({ error: "invalid_request" }, 400) });
  return app;
}
