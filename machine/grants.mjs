// 仅供主站经管理员会话校验后调用。机器令牌不能调用签发和撤销入口。

import { z } from "zod";
import { digest, name, need } from "./contract.mjs";
import {
  audit,
  dashboardSubject,
  mintPrincipal,
  one,
  transaction,
} from "./db.mjs";

function checkAccount(accountId) {
  need(
    typeof accountId === "string" &&
      accountId.length > 0 &&
      accountId.length <= 256,
    "INVALID_ACCOUNT",
    400,
  );
}
export function issueDashboardGrant(
  pool,
  { accountId, workId, versionId, recipe: expected, scopes, seconds },
) {
  checkAccount(accountId);
  need(
    name.safeParse(workId).success && name.safeParse(versionId).success,
    "INVALID_GRANT",
    400,
  );
  return transaction(pool, async (db) => {
    const source = await one(
      db,
      "SELECT recipe FROM sources WHERE work=$1 AND version=$2 FOR SHARE",
      [workId, versionId],
    );
    need(digest.safeParse(source?.recipe).success, "SOURCE_CHANGED");
    const { recipe } = source;
    need(expected === undefined || expected === recipe, "SOURCE_CHANGED");
    return mintPrincipal(
      db,
      "admin",
      dashboardSubject(accountId, workId, versionId, recipe),
      scopes,
      seconds,
      { accountId, workId, versionId, recipe },
    );
  });
}

export async function listDashboardGrants(pool, accountId) {
  checkAccount(accountId);
  const { rows } = await pool.query(
    `SELECT id,dashboard_work AS "workId",dashboard_version AS "versionId",
       dashboard_recipe AS recipe,scopes,expires,revoked FROM principals WHERE dashboard_account=$1
       ORDER BY expires DESC,id`,
    [accountId],
  );
  return rows.map((r) => ({
    ...r,
    expires: r.expires.toISOString(),
    revoked: r.revoked?.toISOString() ?? null,
  }));
}

async function revokeMatching(pool, accountId, id) {
  checkAccount(accountId);
  return transaction(pool, async (db) => {
    const { rows } = await db.query(
      `UPDATE principals SET revoked=clock_timestamp()
       WHERE dashboard_account=$1 AND revoked IS NULL
         AND ($2::uuid IS NULL OR id=$2) RETURNING id`,
      [accountId, id],
    );
    for (const row of rows)
      await audit(db, row.id, "revoked", { accountId, all: id === null });
    return rows.length;
  });
}
export async function revokeDashboardGrant(pool, accountId, id) {
  need(z.uuid().safeParse(id).success, "INVALID_ID", 400);
  need(await revokeMatching(pool, accountId, id), "NO_SUCH_KEY", 404);
  return { revoked: true };
}
export function revokeAccountGrants(pool, accountId) {
  return revokeMatching(pool, accountId, null);
}

export async function listDashboardSources(pool, accountId) {
  checkAccount(accountId);
  // 登记源对管理员可见，只有本人在相同源下的任务才允许续接或回退。
  const { rows } = await pool.query(
    `SELECT c.revision,c.pending IS NOT NULL AS busy,s.work,s.version,s.title,
       s.recipe,s.owner,s.claim,coalesce(s.until_at>clock_timestamp(),false) AS claimed,
       EXISTS(SELECT 1 FROM releases r WHERE r.version=s.version
         AND r.status NOT IN ('failed','rolled-back','stopped')
         AND r.owner IS DISTINCT FROM latest.owner) AS reserved,
       c.heads->>s.work AS head,to_jsonb(latest) AS release,to_jsonb(current_head) AS head_release
     FROM catalog c LEFT JOIN sources s ON true
     LEFT JOIN LATERAL (
       SELECT r.id,r.owner,r.status,r.artifact,r.revision
       FROM releases r JOIN jobs j ON j.id=r.conversion
       WHERE r.work=s.work AND r.version=s.version AND EXISTS (
         SELECT FROM principals p WHERE p.subject=r.owner AND p.dashboard_account=$1
           AND p.dashboard_work=s.work AND p.dashboard_version=s.version AND p.dashboard_recipe=s.recipe
       ) ORDER BY j.submitted DESC,j.id LIMIT 1
     ) latest ON true
     LEFT JOIN LATERAL (
       SELECT id,owner,status,artifact,revision FROM releases
       WHERE id=(c.heads->>s.work)::uuid AND work=s.work AND version=s.version
     ) current_head ON true ORDER BY s.work`,
    [accountId],
  );
  need(rows.length, "CATALOG_NOT_INITIALIZED");
  const { revision, busy } = rows[0];
  const items = rows
    .filter((s) => s.work !== null)
    .map((s) => {
      const subject = dashboardSubject(accountId, s.work, s.version, s.recipe);
      const describe = (r) =>
        r?.owner === subject
          ? {
              releaseId: r.id,
              artifactDigest: r.artifact,
              status: r.status,
              baseRevision: r.revision,
            }
          : null;
      const headRelease = describe(s.head_release);
      return {
        workId: s.work,
        versionId: s.version,
        title: s.title,
        recipe: s.recipe,
        claimed: s.claimed,
        myClaim: s.claimed && s.owner === subject ? s.claim : null,
        head: s.head,
        mine: !!headRelease,
        reservedByOther: s.reserved,
        headRelease,
        release: describe(s.release),
      };
    });
  return { revision, busy, items };
}
