// 只在 isolated.sh 的临时库运行，合成源不能进入实际转换。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actions, parse } from "../contract.mjs";
import { authorize, one, sha, transaction } from "../db.mjs";
import {
  issueDashboardGrant,
  listDashboardGrants,
  listDashboardSources,
  revokeAccountGrants,
  revokeDashboardGrant,
} from "../grants.mjs";
import { publishing } from "../publishing.mjs";

export async function checkDashboardGrants(pool, base) {
  assert.equal(process.env.WVN_QA_DESTRUCTIVE_FIXTURE, "synthetic-only");
  const accountId = "site-admin",
    workId = "v999998",
    other = "v999999",
    recipe = sha("synthetic"),
    versionId = randomUUID(),
    otherVersion = randomUUID();
  await pool.query(
    `INSERT INTO sources(work,recipe,version,title) VALUES
       ($1,$3,$4,'Synthetic A'),($2,$3,$5,'Synthetic B')`,
    [workId, other, recipe, versionId, otherVersion],
  );
  const issue = (override = {}) =>
    issueDashboardGrant(pool, {
      accountId,
      workId,
      recipe,
      versionId,
      seconds: 900,
      scopes: ["release:read", "release:stage", "release:convert"],
      ...override,
    });
  const denied = (op, publicCode) => assert.rejects(op, { publicCode });
  await denied(issue({ versionId: otherVersion }), "SOURCE_CHANGED");
  await denied(issue({ recipe: sha("stale") }), "SOURCE_CHANGED");
  await denied(issue({ scopes: ["catalog:read"] }), "INVALID_GRANT");
  const a = await issue(),
    b = await issue({ workId: other, versionId: otherVersion }),
    read = await issue({ scopes: ["release:read"] }),
    stranger = await issue({ accountId: "second-admin" });
  const listing = await listDashboardGrants(pool, accountId);
  assert.equal(listing.length, 3);
  assert(!JSON.stringify(listing).includes(a.token));
  assert.equal(listing.find((g) => g.id === a.id).recipe, recipe);
  assert.equal(
    (await one(pool, "SELECT secret_hash FROM principals WHERE id=$1", [a.id]))
      .secret_hash,
    sha(a.token),
  );
  for (const path of [
    "/api/publishing/v1/identity",
    "/api/publishing/v1/works",
    "/mcp/admin",
  ]) {
    const response = await fetch(base + path, {
      headers: { authorization: `Bearer ${a.token}` },
    });
    assert.equal(response.status, 403);
    await response.arrayBuffer();
  }
  const call = (grant, tool, args = {}) =>
    transaction(pool, async (db) => {
      const op = actions.find((a) => a.tool === tool);
      const user = await authorize(db, {
        secret: grant.token,
        role: "admin",
        scope: op.scope,
      });
      return publishing(db, user, op, parse(op, args));
    });
  assert.deepEqual(
    (await call(a, "wvn_list_works")).items.map((s) => s.work),
    [workId],
  );
  const idempotencyKey = randomUUID();
  const claim = async (grant, workId) =>
    (await call(grant, "wvn_claim_work", { workId, idempotencyKey })).claimId;
  await denied(claim(read, workId), "FORBIDDEN");
  await denied(claim(a, other), "FORBIDDEN");
  const first = await claim(a, workId),
    second = await claim(b, other);
  assert.equal(await claim(a, workId), first);
  assert.notEqual(second, first);
  await denied(claim(stranger, workId), "CLAIM_UNAVAILABLE");
  const source = async (actor) =>
    (await listDashboardSources(pool, actor)).items.find(
      (r) => r.workId === workId,
    );
  assert.equal((await source(accountId)).myClaim, first);
  assert.equal((await source("second-admin")).myClaim, null);
  const convert = (grant, claimId) =>
    call(grant, "wvn_convert_work", { claimId, idempotencyKey: randomUUID() });
  await denied(convert(b, first), "INVALID_OR_EXPIRED_CLAIM");
  const jobA = await convert(a, first),
    jobB = await convert(b, second);
  const query = (grant, id = jobA.jobId) => call(grant, "wvn_get_job", { id });
  assert.equal((await query(read)).status, "queued");
  await denied(query(b), "NOT_FOUND");
  await denied(query(stranger), "NOT_FOUND");
  await denied(revokeDashboardGrant(pool, "second-admin", a.id), "NO_SUCH_KEY");
  await revokeDashboardGrant(pool, accountId, a.id);
  await denied(query(a), "UNAUTHENTICATED");

  // 换配方后不能复用幂等回执或执行旧任务，新令牌不得继承旧任务。
  const changed = sha("changed");
  await pool.query("UPDATE sources SET recipe=$1 WHERE work=$2", [
    changed,
    other,
  ]);
  await denied(claim(b, other), "SOURCE_CHANGED");
  const fresh = await issue({
    workId: other,
    versionId: otherVersion,
    recipe: changed,
  });
  await denied(query(fresh, jobB.jobId), "NOT_FOUND");
  await pool.query("UPDATE sources SET version=$1 WHERE work=$2", [
    randomUUID(),
    workId,
  ]);
  await denied(query(read), "SOURCE_CHANGED");
  assert.equal(await revokeAccountGrants(pool, "second-admin"), 1);
  await denied(query(stranger), "UNAUTHENTICATED");

  return async () => {
    const { rows } = await pool.query(
      "SELECT work,status,error FROM jobs WHERE id IN ($1,$2) ORDER BY work",
      [jobA.jobId, jobB.jobId],
    );
    assert.deepEqual(rows, [
      { work: workId, status: "failed", error: "UNAUTHENTICATED" },
      { work: other, status: "failed", error: "SOURCE_CHANGED" },
    ]);
    assert.equal(await revokeAccountGrants(pool, accountId), 3);
    await denied(call(fresh, "wvn_list_works"), "UNAUTHENTICATED");
    console.log(
      "dashboard scoped grants, worker recheck and standalone denial OK",
    );
  };
}
