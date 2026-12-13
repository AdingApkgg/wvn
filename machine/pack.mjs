import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  link,
  lstat,
  readFile,
  realpath,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  casOrigin,
  DEFAULT_STREAM_PACK_MAX_BYTES as packLimit,
  DEFAULT_PAGE_BYTES as pageBytes,
  DEFAULT_SMALL_FILE_MAX_BYTES as smallFileMaxBytes,
  validatePackManifest,
} from "../player-kit/packages/player/runtime/player/pack-manifest.mjs";
import {
  catalogLimit,
  signedBytes,
  validateCatalog,
} from "../player-kit/packages/player/src/static-catalog.mjs";
import { exportCatalog } from "../player-kit/tools/export-catalog.mjs";
import { digest, name, need } from "./contract.mjs";
import { sha } from "./db.mjs";

// 回退快照与在用目录也需要验签，不能把被替换的旧条目重新签成有效数据。
export async function verifiedItems(bytes, env) {
  need(bytes.length <= catalogLimit, "CATALOG_TOO_LARGE");
  const doc = JSON.parse(bytes);
  need(
    typeof doc.signature === "string" &&
      /^[A-Za-z0-9_-]{86}$/.test(doc.signature) &&
      (await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        env.publicKey,
        Buffer.from(doc.signature, "base64url"),
        signedBytes(doc),
      )),
    "INVALID_CATALOG_SIGNATURE",
  );
  validateCatalog(doc);
  need(
    doc.assetOrigins.length === 1 && doc.assetOrigins[0] === env.assets,
    "ORIGIN_CHANGED",
  );
  return doc.items;
}
export async function sign(items, env) {
  const doc = {
    schema: 1,
    format: "wvn-static-catalog-v1",
    generatedAt: new Date().toISOString(),
    assetOrigins: [env.assets],
    objectUrlTemplate: "{origin}/{sha256}.bin",
    items,
  };
  validateCatalog(doc);
  doc.signature = Buffer.from(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      env.key,
      signedBytes(doc),
    ),
  ).toString("base64url");
  const bytes = Buffer.from(`${JSON.stringify(doc)}\n`);
  need(bytes.length <= catalogLimit, "CATALOG_TOO_LARGE");
  return bytes;
}
async function regular(file, length) {
  const stat = await lstat(file);
  need(
    stat.isFile() &&
      stat.size === length &&
      (await realpath(file)) === resolve(file),
    "UNSAFE_OR_CHANGED_FILE",
  );
}
async function fileHash(file) {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest("hex");
}
function objectPath(root, key) {
  need(digest.safeParse(key).success, "INVALID_HASH");
  return join(root, "objects", `${key}.bin`);
}
// 只允许写新摘要。并发写入时用硬链接抢占，已有同名文件必须重新核对。
async function insert(root, row, source) {
  const target = objectPath(root, row.sha256);
  const reuse = async () => {
    await regular(target, row.bytes);
    need((await fileHash(target)) === row.sha256, "EXISTING_OBJECT_MISMATCH");
  };
  try {
    await reuse();
    return 0;
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const tmp = `${target}.${randomUUID()}.partial`;
  try {
    if (typeof source === "string")
      await pipeline(
        createReadStream(source),
        createWriteStream(tmp, { flags: "wx", mode: 0o600 }),
      );
    else await writeFile(tmp, source, { flag: "wx", mode: 0o600 });
    await regular(tmp, row.bytes);
    need((await fileHash(tmp)) === row.sha256, "SOURCE_HASH_MISMATCH");
    try {
      await link(tmp, target);
      return 1;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      await reuse();
      return 0;
    }
  } finally {
    await unlink(tmp).catch(() => {});
  }
}
export async function source(root, work) {
  need(
    name.safeParse(work).success &&
      !["constructor", "prototype", "__proto__"].includes(work),
    "INVALID_WORK",
  );
  const dir = join(root, "inputs", work);
  const file = join(dir, "source.json");
  need(
    (await lstat(file)).size <= 32 * 1024 ** 2 &&
      (await realpath(file)) === resolve(file),
    "INVALID_SOURCE",
  );
  const body = await readFile(file);
  const data = JSON.parse(body);
  need(
    data.workId === work &&
      data.publicDistribution === true &&
      data.entry?.title &&
      name.safeParse(data.entry.versionId).success &&
      Array.isArray(data.files) &&
      data.files.length > 0 &&
      data.files.length <= 60000 &&
      Array.isArray(data.engineResources?.files) &&
      data.engineResources.files.length <= 4,
    "INVALID_RECIPE",
  );
  return { dir, data, recipe: sha(body) };
}
function pathOf(dir, row) {
  need(
    typeof row.path === "string" &&
      !/[\\\p{Cc}]/u.test(row.path) &&
      row.path.split("/").every((s) => s && s !== "." && s !== "..") &&
      Number.isSafeInteger(row.bytes) &&
      row.bytes >= 0 &&
      digest.safeParse(row.sha256).success,
    "INVALID_INPUT_FILE",
  );
  return join(dir, row.path);
}
function pages(body) {
  const list = [];
  for (let i = 0; i < body.length; i += pageBytes)
    list.push(sha(body.subarray(i, i + pageBytes)));
  return list;
}
export async function convert(env, job, expected) {
  const { root, assets } = env;
  const { dir, data, recipe } = await source(root, job.work);
  need(recipe === expected, "RECIPE_CHANGED");
  const { entry, files, engineResources } = data;
  const entries = [],
    packs = [],
    mimeTable = [],
    engines = [];
  let size = 0,
    chunks = [],
    created = 0,
    reused = 0;
  const add = async (row, src) => {
    if (await insert(root, row, src)) created++;
    else reused++;
  };
  async function flush() {
    if (!size) return;
    const body = Buffer.concat(chunks),
      hash = sha(body);
    const pack = {
      id: `p${packs.length}`,
      kind: "stream",
      sha256: hash,
      bytes: size,
      pageBytes,
      pageHashes: pages(body),
      url: `${assets}/${hash}.bin`,
    };
    await add(pack, body);
    packs.push(pack);
    size = 0;
    chunks = [];
  }
  for (const row of files) {
    const file = pathOf(join(dir, "game"), row);
    await regular(file, row.bytes);
    let index = mimeTable.indexOf(row.contentType);
    if (index < 0) index = mimeTable.push(row.contentType) - 1;
    const tuple = [
      row.path,
      index,
      row.bytes,
      row.sha256,
      row.lazyload ? 1 : 0,
    ];
    if (row.bytes > 0 && row.bytes <= smallFileMaxBytes) {
      if (size + row.bytes > packLimit) await flush();
      const body = await readFile(file);
      need(sha(body) === row.sha256, "SOURCE_HASH_MISMATCH");
      tuple.push(packs.length, size);
      chunks.push(body);
      size += row.bytes;
    } else {
      need((await fileHash(file)) === row.sha256, "SOURCE_HASH_MISMATCH");
      await add(row, file);
    }
    entries.push(tuple);
  }
  await flush();
  need(packs.length, "NO_PACKABLE_ASSETS");
  for (const row of engineResources.files) {
    const file = pathOf(join(dir, "engine"), row);
    await regular(file, row.bytes);
    need((await fileHash(file)) === row.sha256, "ENGINE_HASH_MISMATCH");
    await add(row, file);
    engines.push({
      key: row.path,
      path: row.path,
      bytes: row.bytes,
      contentType: row.contentType,
      sha256: row.sha256,
      url: `${assets}/${row.sha256}.bin`,
    });
  }
  const m = {
    schema: 1,
    format: "wvn-pack-manifest-v1",
    pilot: entry.id,
    versionId: entry.versionId,
    inventorySha256: sha(JSON.stringify(entries.map((t) => t.slice(0, 5)))),
    resourceOrigin: assets,
    pageBytes,
    smallFileMaxBytes,
    mimeTable,
    entries,
    packs,
    engineResources: { id: engineResources.id, files: engines },
  };
  if (!entry.runtimeKind)
    m.ons = {
      pilot: m.pilot,
      versionId: m.versionId,
      title: entry.title,
      engine: entry.engine,
      gamedir: "/game",
      savedir: "/save",
      args: [],
    };
  if (entry.converted && m.ons) {
    const release = entry.registeredEngineRelease;
    need(
      release?.id === engineResources.id &&
        release.kind === "ONS" &&
        release.mode === "factory",
      "ENGINE_BINDING_REQUIRED",
    );
    m.ons.engineRelease = {
      id: release.id,
      files: engines.map(({ path, sha256 }) => ({ path, sha256 })),
    };
  }
  const manifest = Buffer.from(JSON.stringify(m)),
    manifestSha256 = sha(manifest);
  const stage = join(root, "drafts", job.id);
  await exportCatalog({
    dir: stage,
    assetOrigins: [assets],
    signingKey: env.key,
    items: [{ ...data, manifest, manifestSha256 }],
  });
  const catalog = await readFile(join(stage, "catalog.json"));
  return {
    recipe,
    manifestSha256,
    artifactDigest: sha(catalog),
    files: entries.length,
    packs: packs.length,
    created,
    reused,
  };
}
export async function verify(env, release) {
  const dir = join(env.root, "drafts", release.conversion);
  const raw = await readFile(join(dir, "catalog.json"));
  need(sha(raw) === release.artifact, "ARTIFACT_CHANGED");
  const items = await verifiedItems(raw, env);
  need(items.length === 1, "REGISTRATION_CHANGED");
  const [item] = items;
  const reg = item.registration;
  need(
    item.workId === release.work &&
      reg.entry.versionId === release.version &&
      reg.manifest.sha256 === release.manifest &&
      reg.manifestOrigin === env.assets,
    "REGISTRATION_CHANGED",
  );
  const manifest = await readFile(join(dir, `${release.manifest}.bin`));
  need(
    manifest.length === reg.manifest.bytes &&
      sha(manifest) === release.manifest,
    "MANIFEST_CHANGED",
  );
  const m = JSON.parse(manifest);
  const packs = new Set();
  for (const row of [...m.packs, ...m.engineResources.files]) {
    need(row.url === `${env.assets}/${row.sha256}.bin`, "ORIGIN_CHANGED");
    row.url = `${casOrigin}/${row.sha256}.bin`;
  }
  m.resourceOrigin = casOrigin;
  validatePackManifest(m, {
    pilot: reg.entry.id,
    versionId: release.version,
    inventorySha256: reg.inventorySha256,
  });
  for (const row of m.packs) {
    const file = objectPath(env.root, row.sha256);
    await regular(file, row.bytes);
    const body = await readFile(file);
    need(
      sha(body) === row.sha256 &&
        JSON.stringify(pages(body)) === JSON.stringify(row.pageHashes),
      "BAD_PACK",
    );
    packs.add(row.sha256);
  }
  const standalone = [...m.engineResources.files];
  // 逐包读取，按条目再核原始文件摘要。不能只核包长或总摘要。
  let previous = -1,
    body;
  for (const [, , bytes, sha256, , index, offset] of m.entries) {
    if (index === undefined) {
      standalone.push({ bytes, sha256 });
      continue;
    }
    if (previous !== index) {
      body = await readFile(objectPath(env.root, m.packs[index].sha256));
      previous = index;
    }
    need(sha(body.subarray(offset, offset + bytes)) === sha256, "BAD_ENTRY");
  }
  for (const row of standalone) {
    const file = objectPath(env.root, row.sha256);
    await regular(file, row.bytes);
    need((await fileHash(file)) === row.sha256, "BAD_OBJECT");
  }
  return { item, manifest, files: m.entries.length, packs: packs.size, dir };
}
