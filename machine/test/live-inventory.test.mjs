import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { players } from "../../public/player/registry.mjs";
import { signedBytes } from "../../player-kit/packages/player/src/static-catalog.mjs";

const cdn = "https://cdn.galgame.ing";
const origin = "https://logical.invalid";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const packInventory = "fbdfcc49da7b16325482f82657cf7720454c43a03e67fed462386ba824daca01";
const player = players.find((p) => p.runtimeKind === "Tyrano");

// 把测试放在一次性发行目录中。正式入口不接受替换公钥、登记表、清单路径的参数。
async function fixture(run, selected = player) {
  const root = await mkdtemp(join(tmpdir(), "wvn-live-fixture-"));
  try {
    const dir = join(root, "build/client/assets/wvn-player/catalog/v1");
    for (const dest of [dir, join(root, "machine"), join(root, "player-kit")])
      await mkdir(dest, { recursive: true });
    for (const name of ["public", "player-kit/packages"])
      await symlink(new URL("../../" + name, import.meta.url), join(root, name));
    for (const name of ["live-inventory.mjs", "local-catalog.mjs"])
      await copyFile(new URL("../" + name, import.meta.url), join(root, "machine", name));
    const { loadLiveInventory } = await import(pathToFileURL(join(root, "machine/live-inventory.mjs")).href);
    const key = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"],
    );
    await writeFile(
      join(root, "player-kit/catalog-public.jwk"),
      JSON.stringify(await crypto.subtle.exportKey("jwk", key.publicKey)),
    );
    const { id, versionId, title, engine, runtimeKind, mount, engineFiles } = selected;
    const hash = sha("x");
    const manifest = {
      schema: 1, format: "wvn-pack-manifest-v1", pilot: id, versionId,
      inventorySha256: selected.converted ? sha("inventory") : packInventory, resourceOrigin: origin,
      pageBytes: 524288, smallFileMaxBytes: 262144, mimeTable: ["text/plain"],
      packs: [{ id: "boot", kind: "boot", sha256: hash, url: origin + "/" + hash + ".bin",
        bytes: 1, pageBytes: 524288, pageHashes: [hash] }],
      entries: [["story.txt", 0, 1, hash, 0, 0, 0]],
      engineResources: { id: engine, files: [] },
    };
    const index = join(dir, "catalog.json");
    async function sign(edit = () => {}) {
      const body = Buffer.from(JSON.stringify(manifest));
      const bin = join(dir, sha(body) + ".bin");
      await writeFile(bin, body);
      const registration = {
        entry: { id, versionId, title, engine, runtimeKind, mount, engineFiles },
        manifest: { sha256: sha(body), bytes: body.length }, manifestOrigin: origin,
        inventorySha256: manifest.inventorySha256, engineReleaseId: manifest.engineResources.id,
        saveCompatibilityId: "wvn-v1-" + versionId, sharedEngine: false,
      };
      const doc = {
        schema: 1, format: "wvn-static-catalog-v1", generatedAt: new Date().toISOString(),
        assetOrigins: [cdn], objectUrlTemplate: "{origin}/{sha256}.bin",
        items: [{ workId: selected.workId, registration }],
      };
      edit(doc, registration);
      const sig = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" }, key.privateKey, signedBytes(doc),
      );
      doc.signature = Buffer.from(sig).toString("base64url");
      await writeFile(index, JSON.stringify(doc));
      return { doc, body, bin };
    }
    const get = async () => (await loadLiveInventory()).get(versionId);
    await run({ get, sign, manifest, index });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

test("正式清单离线复核已签名登记，重签同一登记保持身份稳定", () =>
  fixture(async ({ get, sign, index }) => {
    const { body } = await sign();
    const item = await get();
    assert.equal(item.pilot, player.id);
    assert.equal(item.workId, player.workId);
    assert.equal(item.versionId, player.versionId);
    assert.equal(item.slot, player.slot);
    assert.equal(item.engine, "Tyrano");
    assert.equal(item.namespace, "b2/web-visual-novel/snapshot-20261028");
    assert.equal(item.manifestBytes, body.length);
    assert.equal(item.manifestSha256, sha(body));
    assert.match(item.artifactDigest, /^[0-9a-f]{64}$/);
    const { doc } = await sign();
    assert.equal((await get()).artifactDigest, item.artifactDigest);
    assert.deepEqual(await item.verify(), {
      pageBytes: 524288, smallFileMaxBytes: 262144, packCount: 1, entryCount: 1,
    });
    doc.generatedAt = "2000-01-01T00:00:00.000Z";
    await writeFile(index, JSON.stringify(doc));
    await assert.rejects(item.verify(), /CATALOG_SIGNATURE/);
  }));

test("正式目录拒绝已签名但工作归属、保存分区或来源不匹配的登记", () =>
  fixture(async ({ get, sign }) => {
    await sign((d) => { d.items[0].workId = "v99999"; });
    await assert.rejects(get(), /LIVE_REGISTRATION/);
    await sign((_, r) => { r.saveCompatibilityId = "other-save"; });
    await assert.rejects(get(), /LIVE_REGISTRATION/);
    await sign((_, r) => { r.inventorySha256 = sha("another-snapshot"); });
    await assert.rejects(get(), /LIVE_REGISTRATION/);
    await sign((d) => { d.assetOrigins.push("https://untrusted.invalid"); });
    await assert.rejects(get(), /LIVE_ORIGIN/);
    await sign((d) => { d.objectUrlTemplate = "{origin}/unexpected/{sha256}.bin"; });
    await assert.rejects(get(), /LIVE_ORIGIN/);
  }));

test("所选清单缺失、增大、同长度替换及已签名的越界 Pack 分别拒绝", () =>
  fixture(async ({ get, sign, manifest }) => {
    const { body, bin } = await sign();
    const item = await get();
    await unlink(bin);
    await assert.rejects(item.verify(), /ENOENT/);
    await writeFile(bin, Buffer.concat([body, Buffer.of(32)]));
    await assert.rejects(item.verify(), /LIVE_FILE_SIZE/);
    await writeFile(bin, Buffer.alloc(body.length));
    await assert.rejects(item.verify(), /MANIFEST_INTEGRITY/);
    manifest.entries[0][6] = 1;
    await sign();
    const updated = await get();
    assert.notEqual(updated.artifactDigest, item.artifactDigest);
    await assert.rejects(item.verify(), /LIVE_INVENTORY_CHANGED/);
    await assert.rejects(updated.verify(), /pack/i);
  }));

test("转换 ONS 保留独立 CAS 清单，拒绝登记外的引擎文件", async () => {
  const converted = players.find((p) => p.converted);
  await fixture(async ({ get, sign, manifest }) => {
    function file(path, sha256) {
      return { key: path, path, sha256, url: origin + "/" + sha256 + ".bin",
        contentType: "application/octet-stream", bytes: 1 };
    }
    const engineRelease = converted.registeredEngineRelease;
    const resource = file("0.txt", sha("x"));
    for (const field of ["format", "packs", "mimeTable", "entries", "pageBytes", "smallFileMaxBytes"])
      delete manifest[field];
    Object.assign(manifest, {
      delivery: "cas",
      resources: [resource],
      engineResources: { id: engineRelease.id, files: engineRelease.files.map((f) => file(f.path, f.sha256)) },
      ons: {
        pilot: converted.id, versionId: converted.versionId, title: converted.title,
        engine: converted.engine, engineRelease, resourceOrigin: origin,
        gamedir: "/game", savedir: "/save", args: [],
        files: [{ path: resource.path, url: resource.url, lazyload: true }],
      },
    });
    await sign();
    const item = await get();
    assert.equal(item.converted, true);
    assert.equal(item.namespace, "converted/" + converted.versionId);
    assert.equal(item.engine, "ONS");
    await item.verify();
    manifest.engineResources.files[0] = file("onsyuri.js", sha("tampered"));
    await sign();
    await assert.rejects((await get()).verify(), /LIVE_CONVERTED_ENGINE/);
  }, converted);
});
