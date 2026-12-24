// 仅由 machine/test/dashboard.sh 启动。真实的管理员会话、两个临时库、MCP 与执行器，合成游玩回执。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { Hono } from "hono";
import { Client } from "pg";
import { mountDashboard } from "../src/accounts/dashboard.server.ts";
import { AccountError } from "../src/accounts/errors.server.ts";
import { createSitePublishing } from "../src/accounts/publishing.server.ts";
import {
  buildPublishingPrompt,
  type PublishingPromptInput,
} from "../src/accounts/publishing-prompt.ts";
import { planPublishingTask } from "../src/accounts/publishing-task.ts";
import { shareHttpFixture } from "./helpers/share-http.ts";

test("管理员从复制的提示词通过 MCP 验收、发布和回退，令牌与角色都可撤销", {
  timeout: 80_000,
}, async (t) => {
  const pg = new URL(process.env.WVN_MACHINE_PG ?? "");
  const socket = pg.searchParams.get("host");
  assert.ok(
    process.env.WVN_QA_DESTRUCTIVE_FIXTURE === "synthetic-only" &&
      pg.pathname === "/wvn_machine_qa" &&
      socket?.startsWith("/tmp/wvn-pub.") &&
      process.env.WVN_MACHINE_ROOT === `${socket}/sandbox` &&
      new URL(process.env.WVN_TEST_DATABASE_URL ?? "").searchParams.get(
        "host",
      ) === socket,
  );
  const f = await shareHttpFixture();
  t.after(() => f.close());
  const owner = await f.register("Owner");
  const admin = await f.register("Editor");
  const ownerMe = await (await f.api("/api/me", owner)).json();
  const me = await (await f.api("/api/me", admin)).json();
  f.service.config.adminUserIds = [ownerMe.user.id];
  f.service.app = new Hono()
    .route("/", f.service.app)
    .onError((e, c) =>
      c.json(
        { code: e instanceof AccountError ? e.code : "ERROR" },
        e instanceof AccountError ? e.status : 500,
      ),
    );
  const pub = await createSitePublishing(f.service, pg.href);
  assert.ok(pub);
  t.after(() => pub.close());
  mountDashboard(f.service, undefined, pub);
  const browser =
    process.env.WVN_PUBLISHING_BROWSER === "1"
      ? await import("./helpers/publishing-browser.ts")
      : undefined;
  await browser?.mountPublishingPage(f.service);

  const origin = "https://accounts.wg.test";
  const dash = "/api/dash/publishing";
  const identity = (token?: string) =>
    pub.fetch(
      new Request(`${origin}/api/publishing/v1/identity`, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      }),
    );
  const role = (action: "grant" | "revoke", revision: number) =>
    f.api(
      `/api/dash/users/${me.user.uid}/admin`,
      owner,
      { action, revision, reason: "隔离发布验收" },
      ownerMe.binding,
    );
  const state = async () => {
    const res = await f.api(dash, admin);
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.ok(!text.includes("wvn_admin_"));
    const data = JSON.parse(text);
    assert.ok(data.enabled && !data.busy && data.items.length === 1);
    return data;
  };
  assert.equal((await f.api(dash, admin)).status, 403);
  assert.equal((await role("grant", 0)).status, 200);
  assert.equal((await identity()).status, 401);
  const ui = await browser?.openPublishingPage(f.service, admin);
  if (ui) t.after(() => ui.close());
  const initial = await state();
  const { workId, versionId, recipe } = initial.items[0];
  assert.equal(workId, "v112233");
  const validate = {
    workId,
    versionId,
    recipe,
    revision: 0,
    mode: "validate",
    seconds: 3600,
  };
  assert.equal(
    (await f.api(`${dash}/tokens`, admin, validate, "wrong")).status,
    409,
  );

  for (const [patch, status] of [
    [{ recipe: "f".repeat(64) }, 409],
    [{ revision: 2 }, 409],
    [{ mode: "rollback" }, 409],
    [{ scopes: ["release:publish"] }, 400],
  ] as const) {
    assert.equal(
      (
        await f.api(
          `${dash}/tokens`,
          admin,
          { ...validate, ...patch },
          me.binding,
        )
      ).status,
      status,
    );
  }
  let token = "",
    id = "",
    sequence = 0;
  async function rpc(method: string, params: object) {
    const response = await pub.fetch(
      new Request(`${origin}/mcp/admin`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: ++sequence,
          method,
          params,
        }),
      }),
    );
    assert.equal(response.status, 200, method);
    const json = await response.json();
    assert.ok(json.result && !json.result.isError, method);
    return json.result;
  }
  const call = async (name: string, args: object = {}) =>
    (await rpc("tools/call", { name, arguments: args })).structuredContent;
  const vars: Record<string, string> = {};
  for (const mode of ["validate", "publish", "rollback"] as const) {
    if (!ui && mode === "publish") {
      // 模拟认领过期且目录已有新修订。不得重做转换、重建发行或直接发布旧回执。
      const client = new Client({ connectionString: pg.href });
      await client.connect();
      try {
        await client.query(
          "UPDATE wvn_machine.sources SET until_at=now() WHERE work=$1",
          [workId],
        );
        await client.query(
          "UPDATE wvn_machine.catalog SET revision=revision+1",
        );
      } finally {
        await client.end();
      }
    }
    const snapshot = await state();
    const revision = snapshot.revision;
    const task = planPublishingTask(snapshot, snapshot.items[0], mode);
    assert.ok(!task.blocked);
    if (!ui && mode === "publish")
      assert.equal(task.resume, "claim-and-validate");
    const grant = await f.api(
      `${dash}/tokens`,
      admin,
      { ...validate, mode, revision },
      me.binding,
    );
    assert.ok(grant.ok, `${mode} HTTP ${grant.status}`);
    ({ token, id } = await grant.json());
    assert.ok(typeof token === "string" && token.startsWith("wvn_admin_"));
    const who = await identity(token);
    const rest = async (path: string, init: RequestInit = {}) =>
      pub.fetch(
        new Request(`${origin}/api/publishing/v1/${path}`, {
          ...init,
          headers: { authorization: `Bearer ${token}`, ...init.headers },
        }),
      );
    assert.equal((await rest("works?offset=0&offset=1")).status, 400);
    assert.equal(
      (await rest("works", { headers: { cookie: "fake-cookie=1" } })).status,
      403,
    );
    const works = await rest("works?limit=1");
    assert.equal(works.status, 200);
    assert.equal((await works.json()).items[0].work, workId);
    if (mode === "validate") {
      const forbidden = await rest(`releases/${randomUUID()}/publish`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": randomUUID(),
        },
        body: JSON.stringify({
          confirm: "publish:test",
          expectedRevision: 0,
          artifactDigest: recipe,
          reason: "无权限测试",
        }),
      });
      assert.equal(forbidden.status, 403);
    }
    assert.equal(who.status, 200);
    const profile = await who.json();
    assert.ok(
      profile.workId === workId &&
        profile.versionId === versionId &&
        profile.target === "staging",
    );
    assert.equal(
      (
        await pub.fetch(
          new Request(`${origin}/api/publishing/v1/identity`, {
            headers: { authorization: `Bearer ${token}`, origin },
          }),
        )
      ).status,
      403,
    );
    const tools = (await rpc("tools/list", {})).tools.map(
      (tool: { name: string }) => tool.name,
    );
    assert.equal(tools.includes("wvn_publish_release"), mode === "publish");
    assert.equal(tools.includes("wvn_rollback_release"), mode === "rollback");
    const current = await call("wvn_list_works");
    assert.ok(
      !current.busy &&
        current.revision === revision &&
        current.items[0].work === workId &&
        current.items[0].version === versionId,
    );

    const input: PublishingPromptInput = {
      workId,
      versionId,
      revision,
      mode,
      requestId: randomUUID(),
      resume: task.resume,
    };
    if (mode !== "validate") {
      const item = (await state()).items[0];
      const receipt = mode === "publish" ? item.release : item.headRelease;
      assert.equal(receipt.releaseId, vars.releaseId);
      assert.equal(receipt.artifactDigest, vars.artifactDigest);
      input.releaseId = receipt.releaseId;
      input.artifactDigest = receipt.artifactDigest;
    }
    const prompt = ui ? await ui.prompt(mode) : buildPublishingPrompt(input);
    assert.ok(!prompt.includes(token));
    const writes = [...prompt.matchAll(/^(wvn_\w+) (\{.*\})$/gm)];
    assert.equal(
      writes.length,
      mode === "validate" ? 4 : task.resume === "claim-and-validate" ? 3 : 1,
    );
    for (const [, tool, json] of writes) {
      const args = JSON.parse(
        json.replace(/\$(\w+)/g, (_, key) => {
          assert.ok(vars[key]);
          return vars[key];
        }),
      );
      const result = await call(tool, args);
      // 同一提示词重复提交须复用原回执。
      assert.ok(isDeepStrictEqual(await call(tool, args), result), tool);
      for (const key of ["claimId", "jobId", "releaseId"])
        if (result[key]) vars[key] = result[key];
      if (!result.jobId) continue;
      let job = await call("wvn_get_job", { id: result.jobId });
      while (["queued", "running", "verifying"].includes(job.status)) {
        await sleep(180);
        job = await call("wvn_get_job", { id: result.jobId });
      }
      assert.equal(job.status, "succeeded", `${tool} ${job.error}`);
      if (job.kind === "convert") {
        assert.ok(job.result.created > 0);
        vars.artifactDigest = job.result.artifactDigest;
        vars.manifestSha256 = job.result.manifestSha256;
      }
    }
    const release = await call("wvn_get_release", { id: vars.releaseId });
    assert.equal(
      release.status,
      { validate: "ready", publish: "published", rollback: "rolled-back" }[
        mode
      ],
    );
    assert.equal(release.versionId, versionId);
    assert.equal(release.artifactDigest, vars.artifactDigest);
    assert.equal(release.manifestSha256, vars.manifestSha256);
    const evidence =
      mode === "publish" ? release.verification : release.validation;
    assert.equal(evidence.artifactDigest, vars.artifactDigest);
    assert.equal(evidence.manifestSha256, vars.manifestSha256);
    assert.deepEqual(evidence.checks, [
      "loaded",
      "advanced",
      "saved",
      "reentered",
      "restored",
      "errorFree",
    ]);
    const after = await state();
    assert.equal(after.revision, mode === "validate" ? 0 : revision + 1);
    assert.equal(
      after.items[0].head,
      mode === "publish" ? vars.releaseId : null,
    );
    if (mode !== "rollback") {
      assert.ok(
        (await f.api(`${dash}/tokens/${id}/revoke`, admin, {}, me.binding)).ok,
      );
      assert.equal((await identity(token)).status, 401);
    }
  }
  assert.equal((await role("revoke", 1)).status, 200);
  assert.equal((await f.api(dash, admin)).status, 403);
  assert.ok([401, 403].includes((await identity(token)).status));
  assert.ok(
    !(await (await f.api("/api/dash/audit", owner)).text()).includes(
      "wvn_admin_",
    ),
  );
});
