// 仅在独立临时库运行，由测试脚本管理生命周期。通过标准协议驱动，不直接调用业务实现。

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { one, poolFor, sha } from "../db.mjs";

const {
  WVN_MACHINE_ORIGIN: base,
  WVN_MACHINE_ROOT: root,
  WVN_MACHINE_PG: conn,
  NODE_EXTRA_CA_CERTS,
} = process.env;
assert(
  base.startsWith("https://127.0.0.1:") &&
    root.endsWith("/sandbox") &&
    new URL(conn).pathname === "/wvn_machine_qa",
);
const useHttp = process.env.WVN_TEST_MCP === "http";
const pool = poolFor(conn),
  clients = [],
  processes = [];
const actor = "qa-team",
  workId = process.env.WVN_TEST_WORK;
const ops = (...args) =>
  JSON.parse(
    execFileSync(process.execPath, ["operator.mjs", ...args], {
      encoding: "utf8",
    }),
  );
function key(role, scopes, subject = actor) {
  const file = `${root}/${randomUUID()}.key`;
  const { id } = ops("issue", role, subject, scopes, "1800", file);
  return { file, id, role };
}
function start(script) {
  const child = spawn(process.execPath, [script], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  processes.push(child);
  return new Promise((res, rej) => {
    child.once("exit", () => rej(Error(`${script} exited early`)));
    child.stdout.once("data", (v) =>
      v.toString().startsWith("ready") ? res() : rej(Error("startup")),
    );
  });
}
async function connect({ role, file }) {
  const client = new Client({ name: "wvn-test", version: "1" });
  const variable =
    role === "partner"
      ? "WG_PARTNER_READ_TOKEN_FILE"
      : "WVN_PUBLISH_TOKEN_FILE";
  const transport = useHttp
    ? new StreamableHTTPClientTransport(new URL("/mcp/" + role, base), {
        requestInit: {
          headers: {
            authorization: "Bearer " + (await readFile(file, "utf8")).trim(),
          },
        },
      })
    : new StdioClientTransport({
        command: process.execPath,
        args: [resolve("mcp.mjs"), role],
        env: {
          WVN_MACHINE_ORIGIN: base,
          [variable]: file,
          NODE_EXTRA_CA_CERTS,
        },
        stderr: "inherit",
      });
  clients.push(client);
  await client.connect(transport);
  const { tools } = await client.listTools();
  const call = async (name, args = {}, expected) => {
    const response = await client.callTool({ name, arguments: args });
    if (expected) {
      assert(response.isError, name);
      if (typeof expected === "string")
        assert.equal(response.content[0].text, expected);
      return;
    }
    assert(
      !response.isError,
      `${name}: ${response.content[0].text.slice(0, 130)}`,
    );
    return response.structuredContent;
  };
  return { tools: tools.map((t) => t.name), call };
}
const next = () => ({ idempotencyKey: randomUUID() });
async function http(key, path, headers = {}) {
  if (key) headers.authorization = `Bearer ${await readFile(key.file, "utf8")}`;
  return (await fetch(base + path, { headers })).status;
}
async function complete(api, jobId, expected = "succeeded") {
  for (let i = 0; i < 1350; i++) {
    const j = await api("wvn_get_job", { id: jobId });
    if (!["queued", "running", "verifying"].includes(j.status)) {
      console.log(
        "job",
        j.kind,
        j.status,
        j.error,
        j.result?.compensation ?? "",
      );
      assert.equal(j.status, expected);
      return j;
    }
    await sleep(500);
  }
  throw Error("JOB_TIMEOUT");
}
async function run() {
  let siteError;
  ops("init");
  const recipe = sha(await readFile(`${root}/inputs/${workId}/source.json`));
  ops("register", workId, recipe);
  const partner = key("partner", "catalog:read", "partner-1");
  const admin = key(
    "admin",
    "release:read,release:stage,release:convert,release:validate,release:publish,release:rollback",
  );
  const secondary = key("admin", "release:read,release:stage", "other");
  const revoked = key("admin", "release:convert");
  await start("api.mjs");
  assert.equal(await http(null, "/mcp/admin"), 401);
  assert.equal(await http(partner, "/mcp/admin"), 403);
  assert.equal(await http(admin, "/mcp/partner"), 403);
  assert.equal(await http(admin, "/mcp/admin"), 405);
  assert.equal(await http(admin, "/mcp/admin?secret=test"), 400);
  assert.equal(await http(partner, "/mcp/partner", { cookie: "x=1" }), 403);
  assert.equal(
    await http(admin, "/mcp/admin", { origin: "https://other.invalid" }),
    403,
  );
  const a = await connect(admin),
    b = await connect(partner),
    limited = await connect(secondary),
    short = await connect(revoked);
  const call = a.call,
    query = b.call;
  console.log("tools", a.tools, b.tools);
  assert.equal(a.tools.length, 10);
  await limited.call("wvn_publish_release", {}, true);
  assert.equal((await a.call("wvn_list_works")).items.length, 1);
  assert.equal(b.tools.length, 3);
  assert(!limited.tools.includes("wvn_publish_release"));
  const api = "/api/publishing/v1/works",
    cap = "/partner-api/v1/capabilities";
  assert.equal(await http(null, api), 401);
  assert.equal(await http(admin, cap), 403);
  assert.equal(await http(partner, api), 403);
  const deniedApi = await fetch(`${base}/api/publishing/v1/conversions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${(await readFile(secondary.file, "utf8")).trim()}`,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  assert.equal(deniedApi.status, 403);
  assert.equal(await http(admin, `${api}?limit=1&limit=2`), 400);
  assert.equal(await http(admin, api, { cookie: "a=1" }), 403);
  assert.equal(
    await http(admin, api, { origin: "https://other.invalid" }),
    403,
  );
  await query("wg_resolve_work", { catalog: "staging" }, "MISSING_QUERY");
  await query(
    "wg_list_works",
    { catalog: "staging", url: "https://bad.invalid" },
    true,
  );
  if (process.env.WVN_QA_CHECK_PUBLIC === "yes") {
    const info = await query("wg_capabilities");
    assert(info.count > 0);
    const items = await query("wg_resolve_work", { vndb: "v49795" });
    assert(
      items.items.every((i) => i.externalIds.vndb === "v49795") &&
        items.total > 0,
    );
    console.log("signed-public", info.count, info.engines, items.total);
  }
  const stage = () => query("wg_list_works", { catalog: "staging" });
  assert.equal((await stage()).total, 0);
  const p = { workId, ...next() };
  const claim = await call("wvn_claim_work", p);
  assert.deepEqual(await call("wvn_claim_work", p), claim);
  await call(
    "wvn_claim_work",
    { ...p, workId: "v222" },
    "IDEMPOTENCY_CONFLICT",
  );
  await limited.call(
    "wvn_claim_work",
    { ...p, ...next() },
    "CLAIM_UNAVAILABLE",
  );
  const { claimId } = claim;
  await call("wvn_renew_claim", { id: claimId, ...next() });
  const denied = await short.call("wvn_convert_work", { claimId, ...next() });
  ops("revoke", revoked.id);
  if (useHttp)
    await assert.rejects(
      short.call("wvn_convert_work", { claimId, ...next() }),
      /401|UNAUTHENTICATED/,
    );
  else
    await short.call(
      "wvn_convert_work",
      { claimId, ...next() },
      "UNAUTHENTICATED",
    );
  const checkGrants =
    process.env.WVN_QA_DESTRUCTIVE_FIXTURE === "synthetic-only" &&
    !process.env.WVN_QA_EXPECT_STOP
      ? await (await import("./dashboard-grants.mjs")).checkDashboardGrants(pool, base)
      : null;
  await start("worker.mjs");
  assert.equal(
    (await complete(call, denied.jobId, "failed")).error,
    "UNAUTHENTICATED",
  );
  console.log("isolation, revocation, idempotency, lease OK");
  const conversion = { claimId, ...next() };
  const { jobId } = await call("wvn_convert_work", conversion);
  assert.equal((await call("wvn_convert_work", conversion)).jobId, jobId);
  await limited.call("wvn_get_job", { id: jobId }, "NOT_FOUND");
  const { result } = await complete(call, jobId);
  await checkGrants?.();
  assert(result.created > 0 && result.files > 0 && result.packs > 0);
  console.log("conversion", result.files, result.packs, result.created);
  const second = await complete(
    call,
    (await call("wvn_convert_work", { claimId, ...next() })).jobId,
  );
  assert.equal(second.result.created, 0);
  assert.equal(second.result.manifestSha256, result.manifestSha256);
  const { artifactDigest } = result;
  await call(
    "wvn_create_release",
    { jobId, artifactDigest: "0".repeat(64), ...next() },
    "CONVERSION_MISMATCH",
  );
  const { releaseId: id } = await call("wvn_create_release", {
    jobId,
    artifactDigest,
    ...next(),
  });
  const check = () => call("wvn_get_release", { id });
  const change = (verb, expectedRevision) => ({
    id,
    artifactDigest,
    expectedRevision,
    ...next(),
    reason: "isolated acceptance",
    confirm: `${verb}:${id}`,
  });
  const publish = change("publish", 0);
  await call("wvn_publish_release", publish, "NOT_READY_OR_STALE");
  const validate = () => call("wvn_validate_release", { id, ...next() });
  if (process.env.WVN_QA_DESTRUCTIVE_FIXTURE === "synthetic-only") {
    assert.equal(workId, "v112233");
    const path = `${root}/drafts/${jobId}/${result.manifestSha256}.bin`;
    const original = await readFile(path);
    await writeFile(path, "broken");
    assert.equal(
      (await complete(call, (await validate()).jobId, "failed")).error,
      "MANIFEST_CHANGED",
    );
    await writeFile(path, original);
  }
  await complete(call, (await validate()).jobId);
  assert.equal((await check()).status, "ready");
  assert.equal((await stage()).total, 0);
  await call(
    "wvn_publish_release",
    { ...publish, expectedRevision: 8, ...next() },
    "REVISION_CONFLICT",
  );
  await call(
    "wvn_publish_release",
    { ...publish, confirm: "publish:wrong", ...next() },
    "CONFIRMATION_REQUIRED",
  );
  const pub = await call("wvn_publish_release", publish);
  assert.equal((await call("wvn_publish_release", publish)).jobId, pub.jobId);
  if (process.env.WVN_QA_EXPECT_STOP) {
    const stopped = await complete(call, pub.jobId, "stopped");
    assert.equal(stopped.result.compensation, "rolled-back");
    assert.equal(stopped.error, `UPSTREAM_${process.env.WVN_QA_EXPECT_STOP}`);
    assert.equal((await stage()).total, 0);
    assert.equal(
      (
        await one(
          pool,
          "SELECT count(*)::int AS n FROM jobs WHERE kind='publish'",
        )
      ).n,
      1,
    );
  } else {
    await complete(call, pub.jobId);
    const published = await check();
    assert.equal(published.status, "published");
    assert.equal(published.currentRevision, 1);
    const list = await query("wg_resolve_work", {
      catalog: "staging",
      workId,
      versionId: published.versionId,
    });
    assert.equal(list.total, 1);
    if (process.env.WVN_TEST_SITES === "yes") {
      const { checkSites } = await import("./partner-sites.mjs");
      try {
        await checkSites({
          base,
          root,
          versionId: published.versionId,
          manifestSha256: result.manifestSha256,
        });
      } catch (error) {
        siteError = error;
      }
    }
    assert.equal(
      (
        await query("wg_list_works", {
          catalog: "staging",
          q: list.items[0].title,
        })
      ).total,
      1,
    );
    const res = await fetch(`${base}/catalog/v1/${result.manifestSha256}.bin`);
    assert.equal(res.status, 200);
    assert.equal(
      sha(Buffer.from(await res.arrayBuffer())),
      result.manifestSha256,
    );
    if (process.env.WVN_QA_DESTRUCTIVE_FIXTURE === "synthetic-only") {
      const path = `${root}/inputs/${workId}/source.json`;
      const meta = JSON.parse(await readFile(path));
      meta.entry.versionId = randomUUID();
      await writeFile(path, JSON.stringify(meta));
      ops("register", workId, sha(await readFile(path)));
      const claim2 = await call("wvn_claim_work", { workId, ...next() });
      const conv2 = await complete(
        call,
        (await call("wvn_convert_work", { claimId: claim2.claimId, ...next() }))
          .jobId,
      );
      const hash = conv2.result.artifactDigest;
      const release2 = await call("wvn_create_release", {
        jobId: conv2.jobId,
        artifactDigest: hash,
        ...next(),
      });
      const id2 = release2.releaseId;
      await complete(
        call,
        (await call("wvn_validate_release", { id: id2, ...next() })).jobId,
      );
      const switch2 = (verb, rev) => ({
        ...change(verb, rev),
        id: id2,
        confirm: `${verb}:${id2}`,
        artifactDigest: hash,
      });
      await complete(
        call,
        (await call("wvn_publish_release", switch2("publish", 1))).jobId,
      );
      assert.equal((await stage()).total, 2);
      await call(
        "wvn_rollback_release",
        change("rollback", 2),
        "NOT_CURRENT_RELEASE",
      );
      await complete(
        call,
        (await call("wvn_rollback_release", switch2("rollback", 2))).jobId,
      );
      assert.equal((await stage()).items[0].versionId, published.versionId);
      assert.equal((await check()).status, "published");
      console.log("multi-edition sequencing OK");
    }
    await call(
      "wvn_rollback_release",
      change("rollback", 0),
      "REVISION_CONFLICT",
    );
    await complete(
      call,
      (
        await call(
          "wvn_rollback_release",
          change("rollback", (await check()).currentRevision),
        )
      ).jobId,
    );
    assert.equal(
      (await check()).currentRevision,
      process.env.WVN_QA_DESTRUCTIVE_FIXTURE ? 4 : 2,
    );
    assert.equal((await stage()).total, 0);
  }
  assert.equal((await check()).status, "rolled-back");
  assert.equal(
    (await one(pool, "SELECT count(*)::int AS n FROM manifests")).n,
    process.env.WVN_QA_DESTRUCTIVE_FIXTURE && !process.env.WVN_QA_EXPECT_STOP
      ? 2
      : 1,
  );
  console.log(
    "rollback OK; audit events",
    (await one(pool, "SELECT count(*)::int AS n FROM audit")).n,
  );
  if (siteError) throw siteError;
}
try {
  await run();
} finally {
  for (const c of clients) await c.close();
  for (const proc of processes.reverse())
    if (proc.exitCode === null) {
      const pending = once(proc, "exit");
      proc.kill();
      await pending;
    }
  await pool.end();
}
