import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Hono } from "hono";
import { postgresFixture } from "./helpers/postgres.ts";
import { shareHttpFixture } from "./helpers/share-http.ts";
import { Store } from "../src/server/store.ts";
import { AccountError } from "../src/accounts/errors.server.ts";
import { mountDashboard } from "../src/accounts/dashboard.server.ts";
import type { SitePublishing } from "../src/accounts/publishing.server.ts";
import { buildPublishingPrompt } from "../src/accounts/publishing-prompt.ts";
import type { RegisteredSources } from "../src/api/contracts/publishing.ts";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const workId = "v112233",
  versionId = "candidate-2",
  origin = "https://accounts.wg.test";
const dash = "/api/dash/publishing";
test(
  "正式目录使用同一主站仓储，校验后切换并精确回退，隔离旧令牌和并发写入",
  {
    timeout: 80000,
  },
  async (t) => {
    const f = await shareHttpFixture(),
      site = await postgresFixture(),
      assets = await postgresFixture();
    t.after(async () => {
      await f.close();
      await site.close();
      await assets.close();
    });
    const store = new Store(site.db);
    const versions = ["original-1", versionId].map((id, index) => ({
      id,
      workId,
      number: index + 1,
      title: id,
      legacyPath: "/" + id + "/",
      engine: "ONS" as const,
    }));
    await store.seed({
      snapshotAt: new Date().toISOString(),
      works: [
        {
          id: workId,
          title: "Fixture",
          originalTitle: "Fixture",
          aliases: [],
          evidence: "https://vndb.org/v112233",
        },
      ],
      versions,
    });
    await store.editVersion(versionId, 1, { status: "hidden" });
    const review = {
      reason: "合成验收",
      source: "manual:qa",
      reviewedAt: "2025-01-01T00:00:00Z",
    };
    for (const v of versions)
      await store.classifications.set("version", v.id, 0, {
        ...review,
        sexualContent: "none",
        titleSafe: true,
      });
    const snap = await store.classifications.reviewWork(workId);
    await store.classifications.set(
      "work",
      workId,
      0,
      { ...review, pageSuitability: "sfw" },
      snap?.reviewFingerprint,
    );
    const ddl = await readFile("machine/live-schema.sql", "utf8");
    await site.db.exec(ddl);
    await site.db.exec(ddl);
    await assets.db.exec(`
    CREATE TABLE wvn_version_resources(version_id text,namespace text,inventory_sha256 text,path_prefix text);
    CREATE TABLE wvn_resource_snapshots(namespace text,inventory_sha256 text,published boolean);
    CREATE TABLE wvn_version_pack_bindings(version_id text,namespace text,inventory_sha256 text,manifest_sha256 text,manifest_bytes int,enabled boolean,
      page_bytes int,small_file_max_bytes int,pack_count int,entry_count int);
    CREATE TABLE wvn_pack_manifest_documents(manifest_sha256 text,body text,bytes int);`);
    let invalid = false;
    const inventory = new Map();
    for (const v of versions) {
      const manifest = hash(v.id);
      await assets.db
        .prepare("INSERT INTO wvn_resource_snapshots VALUES($1,$2,true)")
        .run(v.id, manifest);
      await assets.db
        .prepare("INSERT INTO wvn_version_resources VALUES($1,$1,$2,'game/')")
        .run(v.id, manifest);
      await assets.db
        .prepare(
          "INSERT INTO wvn_version_pack_bindings VALUES($1,$1,$2,$2,$3,true,524288,262144,1,1)",
        )
        .run(v.id, manifest, v.id.length);
      await assets.db
        .prepare("INSERT INTO wvn_pack_manifest_documents VALUES($1,$2,$3)")
        .run(manifest, v.id, v.id.length);
      inventory.set(v.id, {
        workId,
        versionId: v.id,
        engine: v.engine,
        slot: v.number,
        converted: v.number === 1,
        namespace: v.id,
        inventorySha256: manifest,
        manifestSha256: manifest,
        manifestBytes: v.id.length,
        artifactDigest: hash("artifact" + v.id),
        async verify() {
          if (invalid) throw Error("changed");
          return {
            pageBytes: 524288,
            smallFileMaxBytes: 262144,
            packCount: 1,
            entryCount: 1,
          };
        },
      });
    }
    const admin = await f.register("QA"),
      other = await f.register("User");
    const me = await (await f.api("/api/me", admin)).json();
    f.service.config.adminUserIds = [me.user.id];
    f.service.app = new Hono()
      .route("/", f.service.app)
      .onError((e, c) =>
        c.json(
          { code: e instanceof AccountError ? e.code : "ERROR" },
          e instanceof AccountError ? e.status : 500,
        ),
      );
    const path = "../machine/live.mjs";
    const { bindLivePublishing } = await import(path);
    const pub: SitePublishing = await bindLivePublishing(
      { store, resources: assets, service: f.service },
      inventory,
    );
    mountDashboard(f.service, undefined, pub);
    if (process.env.WVN_LIVE_BROWSER === "1") {
      const { mountPublishingPage } =
        await import("./helpers/publishing-browser.ts");
      await mountPublishingPage(f.service);
    }
    const state = async () => {
      const res = await f.api(dash, admin);
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.ok(!text.includes("wvn_admin_"));
      const data: RegisteredSources = JSON.parse(text);
      assert.equal(data.target, "production");
      assert.equal(data.items.length, 2);
      const source = data.items.find((r) => r.versionId === versionId)!;
      return { source, live: source.live!, revision: data.revision };
    };
    const request = async (
      token: string,
      url = "/api/publishing/v1/identity",
      init: RequestInit = {},
    ) =>
      pub.fetch(
        new Request(origin + url, {
          ...init,
          headers: { authorization: "Bearer " + token, ...init.headers },
        }),
      );
    assert.equal((await f.api(dash, other)).status, 403);
    assert.equal((await request("wvn_admin_" + "a".repeat(43))).status, 401);
    const info = await state();
    assert.equal(info.live.status, "hidden");
    const form = (
      s: typeof info,
      mode: "publish" | "validate" | "rollback",
    ) => ({
      workId,
      versionId,
      recipe: s.source.recipe,
      revision: s.revision,
      seconds: 3600,
      target: "production",
      mode,
      ...(mode !== "validate"
        ? { confirmation: mode + ":" + s.live.releaseId }
        : {}),
    });
    const post = (body: object) =>
      f.api(dash + "/tokens", admin, body, me.binding);
    assert.equal(
      (await post({ ...form(info, "publish"), target: "staging" })).status,
      409,
    );
    assert.equal(
      (await post({ ...form(info, "publish"), confirmation: undefined }))
        .status,
      409,
    );
    let clicked = "";
    if (process.env.WVN_LIVE_BROWSER === "1") {
      const { exerciseLivePage } = await import("./helpers/live-browser.ts");

      const ui = await exerciseLivePage(f.service, admin, versionId);
      assert.equal((await request(ui.token)).status, 401);
      clicked = ui.prompt;
    }
    const grant = async (
      s: typeof info,
      mode: "publish" | "validate" | "rollback",
    ) => {
      const response = await post(form(s, mode));
      assert.equal(response.status, 200);
      return (await response.json()).token as string;
    };
    let i = 0;
    const call = async (
      token: string,
      name: string,
      args: object = {},
      err?: string,
    ) => {
      const res = await request(token, "/mcp/admin", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: ++i,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      assert.equal(res.status, 200);
      const r = (await res.json()).result;
      if (err) {
        assert.equal(r?.isError, true);
        assert.equal(r.content[0].text, err);
        return;
      }
      assert.ok(r && !r.isError, r?.content?.[0]?.text ?? name);
      return r.structuredContent;
    };
    function plan(s: typeof info, mode: "publish" | "rollback") {
      const prompt =
        mode === "publish" && s === info && clicked
          ? clicked
          : buildPublishingPrompt({
              workId,
              versionId,
              target: "production",
              mode,
              revision: s.revision,
              recipe: s.source.recipe,
              requestId: randomUUID(),
              releaseId: s.live.releaseId,
              artifactDigest: s.live.artifactDigest,
            });
      return Object.fromEntries(
        prompt
          .split("\n")
          .filter((line) => line.startsWith("wvn_"))
          .map((line) => [
            line.split(" ")[0],
            JSON.parse(line.slice(line.indexOf(" ") + 1)),
          ]),
      );
    }
    const preview = await grant(info, "validate");
    const token = await grant(info, "publish"),
      rival = await grant(info, "publish");
    assert.equal(
      (await request(token, undefined, { headers: { origin } })).status,
      403,
    );
    assert.equal(
      (await request(token, undefined, { headers: { cookie: "blocked" } }))
        .status,
      403,
    );
    assert.equal((await request(token)).status, 200);
    const list = await call(token, "wvn_list_works");
    assert.equal(list.items[0].recipe, info.source.recipe);
    assert.equal(list.items[0].releaseId, info.live.releaseId);
    const validate = "wvn_validate_release",
      publish = "wvn_publish_release",
      rollback = "wvn_rollback_release",
      get = "wvn_get_release";
    const p = plan(info, "publish");
    await call(
      token,
      validate,
      { ...p[validate], id: randomUUID() },
      "NOT_FOUND",
    );
    assert.equal((await call(preview, validate, p[validate])).status, "ready");
    await call(token, publish, p[publish], "VALIDATION_REQUIRED");
    await assets.db
      .prepare(
        "UPDATE wvn_pack_manifest_documents SET body='broken' WHERE body=$1",
      )
      .run(versionId);
    await call(token, validate, p[validate], "PACK_BINDING_MISMATCH");
    await assets.db
      .prepare(
        "UPDATE wvn_pack_manifest_documents SET body=$1 WHERE body='broken'",
      )
      .run(versionId);
    await assets.db.exec(
      "UPDATE wvn_version_pack_bindings SET page_bytes=1048576",
    );
    await call(token, validate, p[validate], "PACK_BINDING_MISMATCH");
    await assets.db.exec(
      "UPDATE wvn_version_pack_bindings SET page_bytes=524288",
    );
    assert.equal((await call(token, validate, p[validate])).status, "ready");
    assert.equal((await call(rival, validate, p[validate])).status, "ready");
    await call(
      token,
      publish,
      { ...p[publish], confirm: "publish:" + randomUUID() },
      "CONFIRMATION_REQUIRED",
    );
    invalid = true;
    await call(token, publish, p[publish], "INVENTORY_CHECK_FAILED");
    invalid = false;
    const original = inventory.get("original-1");
    inventory.delete("original-1");
    await call(token, publish, p[publish], "PREVIOUS_UNAVAILABLE");
    inventory.set("original-1", original);
    assert.equal((await store.get(workId))?.versions.length, 1);
    const first = await call(token, publish, p[publish]);
    assert.equal(first.status, "published");
    assert.deepEqual(await call(token, publish, p[publish]), first);
    await call(
      token,
      publish,
      { ...p[publish], reason: "重复写不同参数" },
      "IDEMPOTENCY_CONFLICT",
    );
    await call(
      rival,
      publish,
      { ...p[publish], idempotencyKey: randomUUID() },
      "SOURCE_CHANGED",
    );
    assert.equal((await store.get(workId))?.defaultVersionId, versionId);
    assert.equal((await store.get(workId))?.versions.length, 2);
    assert.equal(
      (await call(token, get, { id: info.live.releaseId })).changed,
      false,
    );
    const after = await state();
    assert.ok(after.live.canRollback);
    const back = await grant(after, "rollback");
    const q = plan(after, "rollback");
    assert.equal(
      (await call(back, rollback, q[rollback])).status,
      "rolled-back",
    );
    assert.equal(
      (await call(back, get, { id: info.live.releaseId })).defaultVersionId,
      "original-1",
    );
    assert.equal((await store.get(workId))?.versions.length, 1);
    assert.equal((await store.raw(versionId))?.status, "hidden");
    assert.equal((await store.get(workId))?.defaultVersionId, "original-1");
    assert.equal((await state()).revision, 2);
    assert.equal(
      (
        await assets.db
          .prepare("SELECT count(*) n FROM wvn_version_resources")
          .get()
      )?.n,
      2,
    );
    const again = await state();
    const rerun = await grant(again, "publish");
    const inputs = plan(again, "publish");
    await call(rerun, validate, inputs[validate]);
    await call(rerun, publish, inputs[publish]);
    const newest = await state();
    const undo = await grant(newest, "rollback");
    const prior = (await store.raw("original-1"))!;
    await store.editVersion("original-1", prior.revision, {
      notes: "管理员已更新原版",
    });
    await call(
      undo,
      rollback,
      plan(newest, "rollback")[rollback],
      "REVISION_CONFLICT",
    );
    assert.equal((await store.get(workId))?.defaultVersionId, versionId);
    f.service.config.adminUserIds = [];
    assert.equal((await request(back)).status, 403);
  },
);
