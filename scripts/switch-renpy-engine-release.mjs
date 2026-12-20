#!/usr/bin/env node
/**
 * Switch all published Ren'Py pack manifests & engine resources to a precompiled release (or roll back).
 *
 * Defaults to --dry-run (read-only). Pass --apply to mutate PostgreSQL in a single transaction.
 * Old wvn_resources and wvn_pack_manifest_documents rows are preserved for instant rollback.
 *
 * Usage:
 *   node scripts/switch-renpy-engine-release.mjs --receipt <receipt.json> [--database-url <url>] [--apply]
 *   node scripts/switch-renpy-engine-release.mjs --rollback <old-engine-release-id> [--database-url <url>] [--apply]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const DEFAULT_NAMESPACE = 'b2/web-visual-novel/snapshot-20261028';
const DEFAULT_RELEASE_PREFIX = 'releases/20261027-01/';
const DEFAULT_CDN_ORIGIN = 'https://cdn.galgame.ing';
const DEFAULT_DB_ORIGIN = 'https://wvn-s3-zi0.saop.cc';
const ENGINE_FILE_ORDER = ['renpy-pre.js', 'renpy.js', 'renpy.wasm', 'renpy.data'];
const ENGINE_CONTENT_TYPES = {
  'renpy-pre.js': 'text/javascript; charset=utf-8',
  'renpy.js': 'text/javascript; charset=utf-8',
  'renpy.wasm': 'application/wasm',
  'renpy.data': 'application/octet-stream',
};

export function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function rewritePackManifestEngine(bodyText, { targetReleaseId, engineFiles }) {
  const doc = JSON.parse(bodyText);
  if (doc.schema !== 1 || doc.format !== 'wvn-pack-manifest-v1') {
    throw Error(`Unexpected pack manifest format: ${doc.pilot ?? 'unknown'}`);
  }
  const previousReleaseId = doc.engineResources?.id ?? null;
  const origin = doc.resourceOrigin ?? DEFAULT_DB_ORIGIN;
  const byPath = new Map(engineFiles.map(f => [f.path, f]));
  const nextFiles = ENGINE_FILE_ORDER.map(name => {
    const file = byPath.get(name);
    if (!file) throw Error(`Missing engine file metadata: ${name}`);
    return {
      path: file.path,
      key: file.key,
      url: `${origin}/${file.sha256}.bin`,
      sha256: file.sha256,
      bytes: Number(file.bytes),
      contentType: file.contentType,
    };
  });
  const nextDoc = {
    ...doc,
    engineResources: {
      id: targetReleaseId,
      files: nextFiles,
    },
  };
  const nextBody = JSON.stringify(nextDoc);
  const buf = Buffer.from(nextBody, 'utf8');
  return {
    previousReleaseId,
    nextReleaseId: targetReleaseId,
    body: nextBody,
    bytes: buf.byteLength,
    manifestSha256: sha256Hex(buf),
    unchanged: nextBody === bodyText,
  };
}

function parseArgs(argv) {
  const args = {
    apply: false,
    skipCdnCheck: false,
    namespace: DEFAULT_NAMESPACE,
    releasePrefix: DEFAULT_RELEASE_PREFIX,
    cdnOrigin: DEFAULT_CDN_ORIGIN,
    databaseUrl: process.env.WG_RESOURCE_DATABASE_URL ?? process.env.DATABASE_URL ?? '',
  };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--apply') args.apply = true;
    else if (key === '--dry-run') args.apply = false;
    else if (key === '--skip-cdn-check') args.skipCdnCheck = true;
    else if (key === '--receipt') args.receipt = argv[++i];
    else if (key === '--rollback') args.rollback = argv[++i];
    else if (key === '--database-url') args.databaseUrl = argv[++i];
    else if (key === '--namespace') args.namespace = argv[++i];
    else if (key === '--release-prefix') args.releasePrefix = argv[++i];
    else if (key === '--cdn-origin') args.cdnOrigin = argv[++i];
    else throw Error(`Unknown argument: ${key}`);
  }
  if ((args.receipt ? 1 : 0) + (args.rollback ? 1 : 0) !== 1) {
    throw Error('Specify exactly one of --receipt <file> or --rollback <old-engine-release-id>');
  }
  if (!args.databaseUrl) {
    throw Error('PostgreSQL URL required via --database-url or WG_RESOURCE_DATABASE_URL');
  }
  return args;
}

async function verifyCdnObjects(cdnOrigin, files) {
  for (const file of files) {
    const url = `${cdnOrigin.replace(/\/$/, '')}/${file.sha256}.bin`;
    const res = await fetch(url);
    if (!res.ok) throw Error(`CDN check failed (${res.status}) for ${file.path}: ${url}`);
    const body = Buffer.from(await res.arrayBuffer());
    const contentLength = res.headers.get('content-length');
    if (contentLength && Number(contentLength) !== Number(file.bytes)) {
      throw Error(`CDN Content-Length mismatch for ${file.path}: ${contentLength} != ${file.bytes}`);
    }
    const actualSha = sha256Hex(body);
    if (actualSha !== file.sha256) {
      throw Error(`CDN SHA-256 mismatch for ${file.path}: ${actualSha} != ${file.sha256}`);
    }
    console.log(`[CDN OK] ${file.path} (${body.byteLength} bytes, ${file.sha256.slice(0, 12)})`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: args.databaseUrl });
  await client.connect();

  try {
    let targetReleaseId;
    let engineFiles;

    if (args.rollback) {
      targetReleaseId = args.rollback;
      const prefix = `${args.releasePrefix}engines/${targetReleaseId}/`;
      const res = await client.query(
        `SELECT r.original_path, r.key, r.sha256, o.bytes, r.content_type
         FROM resources.wvn_resources r
         JOIN resources.wvn_resource_objects o ON o.sha256 = r.sha256
         WHERE r.namespace = $1 AND r.original_path LIKE $2
         ORDER BY r.original_path`,
        [args.namespace, prefix + '%'],
      );
      if (res.rows.length !== ENGINE_FILE_ORDER.length) {
        throw Error(`Expected ${ENGINE_FILE_ORDER.length} resources for rollback release ${targetReleaseId}, found ${res.rows.length}`);
      }
      engineFiles = res.rows.map(r => ({
        path: r.original_path.slice(prefix.length),
        key: String(r.key),
        sha256: String(r.sha256),
        bytes: Number(r.bytes),
        contentType: String(r.content_type),
      }));
    } else {
      const receipt = JSON.parse(fs.readFileSync(args.receipt, 'utf8'));
      targetReleaseId = receipt.engineReleaseId;
      if (!/^renpy-[a-f0-9]{64}$/.test(targetReleaseId)) {
        throw Error(`Invalid engineReleaseId in receipt: ${targetReleaseId}`);
      }
      if (Array.isArray(receipt.errors) && receipt.errors.length > 0) {
        throw Error(`Refusing to switch to receipt with ${receipt.errors.length} error(s)`);
      }
      const existing = await client.query(
        `SELECT r.original_path, r.key, r.sha256, o.bytes, r.content_type
         FROM resources.wvn_resources r
         JOIN resources.wvn_resource_objects o ON o.sha256 = r.sha256
         WHERE r.namespace = $1 AND r.original_path LIKE $2`,
        [args.namespace, `${args.releasePrefix}engines/${targetReleaseId}/%`],
      );
      const existingByPath = new Map(existing.rows.map(r => [r.original_path.split('/').pop(), r]));
      const expectedBytes = {
        'renpy.data': Number(receipt.outputDataBytes),
      };
      engineFiles = [];
      for (const name of ENGINE_FILE_ORDER) {
        const sha = receipt.files[name];
        if (!/^[a-f0-9]{64}$/.test(sha)) throw Error(`Invalid sha256 for ${name}`);
        const objRes = await client.query(
          `SELECT bytes FROM resources.wvn_resource_objects WHERE sha256 = $1`,
          [sha],
        );
        const existingRow = existingByPath.get(name);
        let bytes = objRes.rows[0]?.bytes ?? expectedBytes[name] ?? null;
        if (bytes === null) {
          const head = await fetch(`${args.cdnOrigin.replace(/\/$/, '')}/${sha}.bin`, { method: 'HEAD' });
          if (!head.ok) throw Error(`Unable to determine size for ${name} (${sha}): HEAD ${head.status}`);
          bytes = Number(head.headers.get('content-length'));
          if (!Number.isSafeInteger(bytes) || bytes <= 0) throw Error(`Invalid Content-Length for ${name}`);
        }
        engineFiles.push({
          path: name,
          key: existingRow ? String(existingRow.key) : crypto.randomUUID(),
          sha256: sha,
          bytes: Number(bytes),
          contentType: ENGINE_CONTENT_TYPES[name],
          originalPath: `${args.releasePrefix}engines/${targetReleaseId}/${name}`,
        });
      }
    }

    if (args.apply && !args.skipCdnCheck) {
      await verifyCdnObjects(args.cdnOrigin, engineFiles);
    }

    const bindingsRes = await client.query(
      `SELECT v.id AS version_id, b.namespace, b.inventory_sha256, b.manifest_sha256, b.manifest_bytes, d.body
       FROM catalog.versions v
       JOIN resources.wvn_version_pack_bindings b ON b.version_id = v.id AND b.enabled
       JOIN resources.wvn_pack_manifest_documents d ON d.manifest_sha256 = b.manifest_sha256
       WHERE v.engine = 'RenPy' AND v.status = 'published'
       ORDER BY v.id`,
    );

    const plan = bindingsRes.rows.map(row => {
      const next = rewritePackManifestEngine(row.body, { targetReleaseId, engineFiles });
      return {
        versionId: row.version_id,
        oldManifestSha256: row.manifest_sha256,
        newManifestSha256: next.manifestSha256,
        newBytes: next.bytes,
        body: next.body,
        previousReleaseId: next.previousReleaseId,
        unchanged: next.unchanged,
      };
    });

    console.log(JSON.stringify({
      mode: args.apply ? 'apply' : 'dry-run',
      targetReleaseId,
      engineFiles: engineFiles.map(f => ({ path: f.path, sha256: f.sha256, bytes: f.bytes })),
      versionsMatched: plan.length,
      versionsToUpdate: plan.filter(p => !p.unchanged).length,
      changes: plan.map(p => ({
        versionId: p.versionId,
        fromRelease: p.previousReleaseId,
        oldManifest: p.oldManifestSha256.slice(0, 12),
        newManifest: p.newManifestSha256.slice(0, 12),
        newBytes: p.newBytes,
        unchanged: p.unchanged,
      })),
    }, null, 2));

    if (!args.apply) return;

    await client.query('BEGIN');
    try {
      if (!args.rollback) {
        for (const f of engineFiles) {
          await client.query(
            `INSERT INTO resources.wvn_resource_objects (sha256, bytes)
             VALUES ($1, $2)
             ON CONFLICT (sha256) DO NOTHING`,
            [f.sha256, f.bytes],
          );
          await client.query(
            `INSERT INTO resources.wvn_resources (key, namespace, original_path, sha256, content_type)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (namespace, original_path) DO NOTHING`,
            [f.key, args.namespace, f.originalPath, f.sha256, f.contentType],
          );
        }
      }

      for (const item of plan) {
        if (item.unchanged) continue;
        await client.query(
          `INSERT INTO resources.wvn_pack_manifest_documents (manifest_sha256, body, bytes)
           VALUES ($1, $2, $3)
           ON CONFLICT (manifest_sha256) DO NOTHING`,
          [item.newManifestSha256, item.body, item.newBytes],
        );
        await client.query(
          `UPDATE resources.wvn_version_pack_bindings
           SET manifest_sha256 = $1, manifest_bytes = $2, updated_at = NOW()
           WHERE version_id = $3 AND enabled`,
          [item.newManifestSha256, item.newBytes, item.versionId],
        );
      }
      await client.query('COMMIT');
      console.log('COMMITTED successfully. Next step: run release-catalog.mjs to re-sign catalog.json.');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  } finally {
    await client.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
