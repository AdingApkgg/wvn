import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { actions, parse, route } from "../contract.mjs";
import { poolFor, sha } from "../db.mjs";
import { convert, sign, source, verifiedItems, verify } from "../pack.mjs";
import { origin, secret } from "../settings.mjs";
import { fixture } from "./fixture.mjs";

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "machine-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(`${root}/objects`);
  const meta = await fixture(root);
  const { privateKey: key, publicKey } = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const env = { root, assets: "https://qa.invalid", key, publicKey };
  const job = { work: meta.workId, id: crypto.randomUUID() };
  const { recipe } = await source(root, job.work);
  return { env, job, recipe, meta, root };
}
test("API 与 MCP 复用同一组路径、方法、严格参数", () => {
  const unique = new Set();
  for (const action of actions) {
    assert.equal(
      route(action.method, action.path.replace(":id", crypto.randomUUID())).op,
      action,
    );
    unique.add(action.tool);
    assert.throws(() => parse(action, { path: "/tmp/a" }));
    if (action.role === "partner") assert.equal(action.mutates, false);
  }
  assert.equal(unique.size, 13);
  assert.throws(() => route("GET", "/api/publishing/v1/releases/bad/publish"));
  const resolve = actions.find((a) => a.tool === "wg_resolve_work");
  assert.throws(() => parse(resolve, { vndb: "v0" }));
  assert.equal(parse(resolve, { vndb: "v12" }).catalog, "public");
});
test("禁止非专用库和明文地址", () => {
  assert.throws(() => poolFor("postgres://db/example"));
  assert.throws(() => poolFor("postgres://db/wvn_machine_qa?database=example"));
  assert.throws(() => poolFor("postgres://db/wvn_machine_qa?options=x"));
  for (const value of [
    "http://localhost",
    "https://example.com/path",
    "https://name@example.com",
  ])
    assert.throws(() => origin(value));
});
test("令牌文件宽权限或链接拒绝读取", async (t) => {
  const { root } = await setup(t);
  const file = `${root}/key`;
  await writeFile(file, "placeholder");
  await (await import("node:fs/promises")).chmod(file, 0o644);
  await assert.rejects(secret(file), /PRIVATE_FILE_REQUIRED/);
  await symlink(file, `${file}-link`);
  await assert.rejects(secret(`${file}-link`), /PRIVATE_FILE_REQUIRED/);
});
test("转换原件被替换或指向链接时不接收", async (t) => {
  const { env, job, recipe, root } = await setup(t);
  const f = `${root}/inputs/${job.work}/game/index.html`;
  await writeFile(f, "damaged");
  await assert.rejects(convert(env, job, recipe), /SOURCE_HASH_MISMATCH/);
  await unlink(f);
  await symlink("scene.txt", f);
  await assert.rejects(convert(env, job, recipe), /UNSAFE_OR_CHANGED_FILE/);
  await assert.rejects(convert(env, job, "0".repeat(64)), /RECIPE_CHANGED/);
});
test("按 SHA 复用，旧包损坏时验收和再次转换均拒绝覆盖", async (t) => {
  const { env, job, recipe, meta, root } = await setup(t);
  const res = await convert(env, job, recipe);
  const again = await convert(env, { ...job, id: crypto.randomUUID() }, recipe);
  assert.equal(again.created, 0);
  assert.equal(again.reused, res.created);
  const r = {
    version: meta.entry.versionId,
    work: job.work,
    conversion: job.id,
    manifest: res.manifestSha256,
    artifact: res.artifactDigest,
  };
  const out = await verify(env, r);
  const m = JSON.parse(out.manifest);
  const file = `${root}/objects/${m.packs[0].sha256}.bin`;
  const body = await readFile(file);
  body[1] ^= 1;
  await writeFile(file, body);
  await assert.rejects(verify(env, r), /BAD_PACK/);
  await assert.rejects(
    convert(env, { ...job, id: crypto.randomUUID() }, recipe),
    /EXISTING_OBJECT_MISMATCH/,
  );
  assert.deepEqual(await readFile(file), body);
});

test("发布与回退不接受篡改的旧目录或错误签名方", async (t) => {
  const { env } = await setup(t);
  const data = await sign([], env);
  assert.deepEqual(await verifiedItems(data, env), []);
  const altered = JSON.parse(data);
  altered.generatedAt = "2000-01-01T00:00:00.000Z";
  await assert.rejects(
    verifiedItems(Buffer.from(JSON.stringify(altered)), env),
    /INVALID_CATALOG_SIGNATURE/,
  );
  await assert.rejects(
    verifiedItems(data, (await setup(t)).env),
    /INVALID_CATALOG_SIGNATURE/,
  );
});

test("四引擎合成输入可导出 SDK 目录，ONS 工厂制品须与登记摘要一致", async (t) => {
  for (const engine of ["Tyrano", "RenPy", "Artemis", "ONS"]) {
    const { root, env, job, meta } = await setup(t);
    const path = join(root, "inputs", job.work);
    meta.entry.runtimeKind = engine;
    if (engine === "ONS") {
      delete meta.entry.runtimeKind;
      meta.entry.converted = true;
      meta.entry.engineFiles = {};
      await mkdir(join(path, "engine"));
      for (const file of ["onsyuri.js", "onsyuri.wasm"]) {
        const data = Buffer.from(file);
        await writeFile(join(path, "engine", file), data);
        meta.entry.engineFiles[file] = sha(data);
        meta.engineResources.files.push({
          path: file,
          bytes: data.length,
          contentType: "application/octet-stream",
          sha256: sha(data),
        });
      }
      meta.entry.engine = meta.entry.engineFiles["onsyuri.wasm"];
      meta.entry.registeredEngineRelease = {
        ...meta.engineResources,
        kind: "ONS",
        mode: "factory",
      };
    }
    const save = async () => {
      const raw = JSON.stringify(meta);
      await writeFile(join(path, "source.json"), raw);
      return sha(raw);
    };
    const result = await convert(env, job, await save());
    const registration = await verify(env, {
      version: meta.entry.versionId,
      work: job.work,
      conversion: job.id,
      manifest: result.manifestSha256,
      artifact: result.artifactDigest,
    });
    assert.equal(
      registration.item.registration.entry.runtimeKind ?? "ONS",
      engine,
    );
    if (engine === "ONS") {
      meta.entry.engineFiles["onsyuri.js"] = "0".repeat(64);
      await assert.rejects(
        convert(env, { ...job, id: crypto.randomUUID() }, await save()),
        /CONVERTED_ENGINE_BINDING/,
      );
    }
  }
});
