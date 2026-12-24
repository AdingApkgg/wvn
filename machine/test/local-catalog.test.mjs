import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sha } from "../../player-kit/packages/player/src/bytes.mjs";
import {
  catalogLimit,
  signedBytes,
} from "../../player-kit/packages/player/src/static-catalog.mjs";
import { loadLocalCatalog } from "../local-catalog.mjs";

const cdn = "https://assets.example";
const key = await crypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" },
  true,
  ["sign", "verify"],
);
const publicKey = await crypto.subtle.exportKey("jwk", key.publicKey);
const options = { publicKey, assetOrigins: [cdn] };
const item = {
  workId: "v12",
  externalIds: { vndb: "v12", bangumi: "31" },
  editionLabel: "QA",
  registration: {
    entry: {
      id: "demo",
      versionId: "demo-1",
      title: "Demo",
      engine: "test",
      runtimeKind: "Tyrano",
    },
    manifest: { sha256: "1".repeat(64), bytes: 100 },
    manifestOrigin: cdn,
    inventorySha256: "2".repeat(64),
    engineReleaseId: "trial",
    saveCompatibilityId: "trial-1",
  },
};
async function sign(items) {
  const doc = {
    schema: 1,
    format: "wvn-static-catalog-v1",
    generatedAt: "2026-01-01T00:00:00Z",
    items,
    assetOrigins: [cdn, "https://unused.example"],
    objectUrlTemplate: "{origin}/{sha256}.bin",
  };
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key.privateKey,
    signedBytes(doc),
  );
  return Buffer.from(
    JSON.stringify({
      ...doc,
      signature: Buffer.from(signature).toString("base64url"),
    }),
  );
}

test("本地签名目录按可信节点和多个标识交集查询，禁止返回注册清单", async () => {
  const dir = await mkdtemp(join(tmpdir(), "catalog-query-"));
  try {
    const file = join(dir, "catalog.json");
    const raw = await sign([item]);
    await writeFile(file, raw);
    const catalog = await loadLocalCatalog(file, {
      ...options,
      sha256: sha(raw),
    });
    assert.deepEqual(catalog.origins, [cdn]);
    assert.deepEqual(
      catalog.findAll({
        workId: "v12",
        vndb: "v12",
        bangumi: "31",
        versionId: "demo-1",
      }),
      [
        {
          workId: "v12",
          externalIds: item.externalIds,
          editionLabel: "QA",
          versionId: "demo-1",
          title: "Demo",
          engine: "Tyrano",
        },
      ],
    );
    assert.deepEqual(
      catalog.findAll({ workId: "v12", versionId: "other" }),
      [],
    );
    assert.throws(() => catalog.findAll({ title: "Demo" }), /INVALID_QUERY/);
    assert.throws(() => catalog.findAll({}), /INVALID_QUERY/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("本地签名目录缺失、过大、正文或签名错误一律拒绝，不发网络请求", async () => {
  const dir = await mkdtemp(join(tmpdir(), "catalog-local-"));
  const original = globalThis.fetch;
  let requests = 0;
  try {
    globalThis.fetch = async () => {
      requests++;
      throw Error("unexpected network");
    };
    const file = join(dir, "catalog.json");
    await assert.rejects(loadLocalCatalog(file, options), { code: "ENOENT" });
    await writeFile(file, Buffer.alloc(catalogLimit + 1));
    await assert.rejects(
      loadLocalCatalog(file, options),
      /INVALID_CATALOG_SIZE/,
    );
    const raw = await sign([item]);
    await writeFile(file, raw);
    await assert.rejects(
      loadLocalCatalog(file, {
        ...options,
        publicKey: undefined,
        sha256: sha(raw),
      }),
      /CATALOG_SIGNATURE/,
    );
    await assert.rejects(
      loadLocalCatalog(file, { ...options, sha256: "0".repeat(64) }),
      /CATALOG_DIGEST/,
    );
    await assert.rejects(
      loadLocalCatalog(file, {
        ...options,
        assetOrigins: ["https://other.invalid"],
      }),
      /UNTRUSTED_ORIGIN/,
    );
    await writeFile(file, JSON.stringify({ ...JSON.parse(raw), items: [] }));
    await assert.rejects(loadLocalCatalog(file, options), /CATALOG_SIGNATURE/);
    await writeFile(file, await sign([item, item]));
    await assert.rejects(loadLocalCatalog(file, options), /DUPLICATE_VERSION/);
    assert.equal(requests, 0);
  } finally {
    globalThis.fetch = original;
    await rm(dir, { recursive: true, force: true });
  }
});
