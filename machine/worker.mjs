import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { errorCode, fail, need } from "./contract.mjs";
import { audit, authorize, one, poolFor, sha, transaction } from "./db.mjs";
import { checkDashboardAuth } from "./dashboard-auth.mjs";
import { convert, sign, verifiedItems, verify } from "./pack.mjs";
import { settings } from "./settings.mjs";

const env = await settings(true),
  pool = poolFor(process.env.WVN_MACHINE_PG);
const verifier = process.env.WVN_MACHINE_VERIFIER;
need(verifier && isAbsolute(verifier), "FIXED_VERIFIER_REQUIRED");
const ttl = "interval '15 minutes'";
async function gameplay(r, artifact, step) {
  const nonce = randomUUID();
  const args = {
    step,
    nonce,
    releaseId: r.id,
    versionId: r.version,
    manifestSha256: r.manifest,
    artifactDigest: r.artifact,
    workId: r.work,
    dir: artifact.dir,
    assets: env.assets,
    catalogUrl: `${env.api}/catalog/v1/catalog.json`,
  };
  // 固定受信执行器，仅传验证所需的上下文。API 不接收命令、脚本、URL 或通过标志。
  let receipt;
  try {
    const { stdout } = await promisify(execFile)(
      verifier,
      [JSON.stringify(args)],
      {
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TMPDIR: process.env.TMPDIR,
          NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS,
        },
        timeout: 600000,
        killSignal: "SIGKILL",
        maxBuffer: 65536,
      },
    );
    receipt = JSON.parse(stdout);
  } catch {
    fail("VERIFIER_FAILED");
  }
  if ([429, 503].includes(receipt?.status)) fail(`UPSTREAM_${receipt.status}`);
  need([undefined, 200].includes(receipt?.status), "VERIFIER_FAILED");
  const checks = [
    "loaded",
    "advanced",
    "saved",
    "reentered",
    "restored",
    "errorFree",
  ];
  need(
    receipt?.nonce === nonce &&
      receipt.manifestSha256 === r.manifest &&
      receipt.artifactDigest === r.artifact &&
      checks.every((c) => receipt[c] === true),
    "GAMEPLAY_FAILED",
  );
  return {
    artifactDigest: r.artifact,
    manifestSha256: r.manifest,
    files: artifact.files,
    packs: artifact.packs,
    step,
    checks,
    evidenceId: nonce,
    reportSha256: /^[a-f0-9]{64}$/.test(receipt.evidence)
      ? receipt.evidence
      : null,
    evidenceDigest: sha(JSON.stringify(receipt)),
  };
}
async function authorizeJob(db, j) {
  const user = await authorize(db, {
    id: j.principal,
    role: "admin",
    scope: `release:${j.kind}`,
  });
  need(user.subject === j.owner, "OWNER_CHANGED");
  need(!user.workId || user.workId === j.work, "FORBIDDEN", 403);
  if (user.accountId)
    await checkDashboardAuth(process.env.WVN_PUBLISHING_AUTH_SOCKET, user.accountId);
  if (j.claim) {
    const src = await one(
      db,
      "SELECT * FROM sources WHERE work=$1 AND claim=$2 AND owner=$3 AND until_at>clock_timestamp() FOR SHARE",
      [j.work, j.claim, j.owner],
    );
    need(src, "CLAIM_EXPIRED");
  }
}
async function finish(db, j, status, result, error = null) {
  await db.query(
    "UPDATE jobs SET status=$1,finished=clock_timestamp(),result=$2,error=$3,lease=NULL WHERE id=$4",
    [status, result, error, j.id],
  );
  await audit(db, j.principal, `job.${status}`, {
    jobId: j.id,
    releaseId: j.release,
    error,
    kind: j.kind,
  });
}
async function blocked(db, j, code) {
  const stopped = /^UPSTREAM_(429|503)$/.test(code);
  let status = stopped ? "stopped" : "failed",
    compensation = null;
  if (j.release) {
    const c = await one(db, "SELECT * FROM catalog FOR UPDATE");
    const r = await one(db, "SELECT * FROM releases WHERE id=$1 FOR UPDATE", [
      j.release,
    ]);
    let target = j.kind === "rollback" ? "published" : status;
    if (j.status === "verifying") {
      if (
        c.pending === j.id &&
        c.revision === r.published_revision &&
        c.heads[j.work] === r.id &&
        r.previous_body
      ) {
        await restore(db, c, r);
        target = "rolled-back";
        compensation = "rolled-back";
      } else target = status = "needs-attention";
    } else if (j.kind === "publish") target = "ready";
    await db.query("UPDATE releases SET status=$2 WHERE id=$1", [
      j.release,
      target,
    ]);
  }
  await finish(db, j, status, { compensation }, code);
}
async function restore(db, c, r) {
  const heads = { ...c.heads };
  if (r.previous) heads[r.work] = r.previous;
  else delete heads[r.work];
  // 仅在当前目录仍等于本次发布时恢复整份快照，否则只替换本作品，保留他人后续发布。
  let body = r.previous_body;
  const prior = await verifiedItems(body, env);
  if (c.revision !== r.published_revision) {
    const items = (await verifiedItems(c.body, env)).filter(
      (item) => item.workId !== r.work,
    );
    items.push(...prior.filter((item) => item.workId === r.work));
    body = await sign(items, env);
  }
  await db.query(
    "UPDATE catalog SET revision=revision+1,heads=$1,body=$2,pending=NULL",
    [heads, body],
  );
  await db.query("UPDATE releases SET status='rolled-back' WHERE id=$1", [
    r.id,
  ]);
  if (r.previous)
    await db.query("UPDATE releases SET status='published' WHERE id=$1", [
      r.previous,
    ]);
}
async function take() {
  return transaction(pool, async (db) => {
    const stale = await one(
      db,
      "SELECT * FROM jobs WHERE status IN ('running','verifying') AND lease<clock_timestamp() FOR UPDATE SKIP LOCKED LIMIT 1",
    );
    if (stale) await blocked(db, stale, "LEASE_EXPIRED");
    const j = await one(
      db,
      `SELECT * FROM jobs WHERE status='queued' AND NOT EXISTS (SELECT FROM jobs WHERE status IN ('running','verifying'))
      ORDER BY submitted FOR UPDATE SKIP LOCKED LIMIT 1`,
    );
    if (!j) return;
    await db.query(
      "UPDATE jobs SET status='running',started=now(),lease=now()+" +
        ttl +
        " WHERE id=$1",
      [j.id],
    );
    return j;
  });
}
async function lock(db, j, status = "running") {
  const row = await one(
    db,
    "SELECT * FROM jobs WHERE id=$1 AND status=$2 AND lease>clock_timestamp() FOR UPDATE",
    [j.id, status],
  );
  need(row, "LOST_LEASE");
  await authorizeJob(db, j);
}
async function execute(j) {
  await authorizeJob(pool, j);
  if (j.kind === "convert") {
    const result = await convert(env, j, j.request.recipe);
    await transaction(pool, async (db) => {
      await lock(db, j);
      await finish(db, j, "succeeded", result);
    });
    return;
  }
  const r = await one(pool, "SELECT * FROM releases WHERE id=$1", [j.release]);
  if (j.kind === "rollback")
    return transaction(pool, async (db) => {
      await lock(db, j);
      const c = await one(db, "SELECT * FROM catalog FOR UPDATE");
      need(
        !c.pending &&
          c.revision === j.request.expectedRevision &&
          c.heads[r.work] === r.id,
        "REVISION_CONFLICT",
      );
      await restore(db, c, r);
      await finish(db, j, "succeeded", {
        revision: c.revision + 1,
        restored: r.previous,
      });
    });
  const artifact = await verify(env, r);
  if (j.kind === "validate") {
    const evidence = await gameplay(r, artifact, "validate");
    return transaction(pool, async (db) => {
      await lock(db, j);
      const c = await one(db, "SELECT revision,pending FROM catalog FOR SHARE");
      need(c.revision === r.revision && !c.pending, "REVISION_CONFLICT");
      await db.query(
        "UPDATE releases SET status='ready',validation=$1 WHERE id=$2",
        [evidence, r.id],
      );
      await finish(db, j, "succeeded", evidence);
    });
  }
  need(
    j.kind === "publish" &&
      r.validation?.artifactDigest === r.artifact &&
      r.validation.manifestSha256 === r.manifest,
    "VALIDATION_REQUIRED",
  );
  await transaction(pool, async (db) => {
    await lock(db, j);
    const c = await one(db, "SELECT * FROM catalog FOR UPDATE");
    need(
      !c.pending &&
        c.revision === r.revision &&
        c.revision === j.request.expectedRevision,
      "REVISION_CONFLICT",
    );
    const items = await verifiedItems(c.body, env);
    need(
      !items.some((i) => i.registration.entry.versionId === r.version),
      "VERSION_EXISTS",
    );
    const body = await sign([...items, artifact.item], env);
    await db.query(
      "INSERT INTO manifests VALUES ($1,$2) ON CONFLICT DO NOTHING",
      [r.manifest, artifact.manifest],
    );
    need(
      sha(
        (
          await one(db, "SELECT body FROM manifests WHERE digest=$1", [
            r.manifest,
          ])
        ).body,
      ) === r.manifest,
      "MANIFEST_CONFLICT",
    );
    await db.query(
      "UPDATE releases SET previous_body=$1,published_revision=$2 WHERE id=$3",
      [c.body, c.revision + 1, r.id],
    );
    if (r.previous)
      await db.query("UPDATE releases SET status='superseded' WHERE id=$1", [
        r.previous,
      ]);
    await db.query(
      "UPDATE catalog SET revision=revision+1,body=$1,heads=$2,pending=$3",
      [body, { ...c.heads, [r.work]: r.id }, j.id],
    );
    await db.query(
      `UPDATE jobs SET status='verifying',lease=now()+${ttl} WHERE id=$1`,
      [j.id],
    );
  });
  const evidence = await gameplay(r, artifact, "published");
  await verify(env, r);
  await transaction(pool, async (db) => {
    await lock(db, j, "verifying");
    const c = await one(db, "SELECT * FROM catalog FOR UPDATE");
    need(
      c.pending === j.id &&
        c.revision === r.revision + 1 &&
        c.heads[r.work] === r.id,
      "REVISION_CONFLICT",
    );
    await db.query("UPDATE catalog SET pending=NULL");
    await db.query(
      "UPDATE releases SET status='published',verification=$2 WHERE id=$1",
      [r.id, evidence],
    );
    await db.query(
      "UPDATE sources SET claim=NULL,owner=NULL,until_at=NULL WHERE claim=$1",
      [j.claim],
    );
    await finish(db, j, "succeeded", { revision: c.revision, evidence });
  });
}
let stopping = false;
process.on("SIGTERM", () => {
  stopping = true;
});
try {
  // 单独的会话锁限制每个测试库只有一个执行器；断线后旧任务只核对，不重新运行。
  const owner = await pool.connect();
  try {
    need(
      (await one(owner, "SELECT pg_try_advisory_lock(85651014) AS held")).held,
      "WORKER_EXISTS",
    );
    owner.on("error", () => {
      stopping = true;
    });
    console.log("ready");
    do {
      const j = await take();
      if (!j) {
        if (!process.argv.includes("--once")) await sleep(500);
        continue;
      }
      try {
        await execute(j);
      } catch (e) {
        if (!e.publicCode) console.error("job failed", j.id, e.code ?? e.name);
        await transaction(pool, async (db) => {
          const row = await one(
            db,
            "SELECT * FROM jobs WHERE id=$1 AND status IN ('running','verifying') FOR UPDATE",
            [j.id],
          );
          if (row) await blocked(db, row, errorCode(e));
        });
      }
    } while (!stopping && !process.argv.includes("--once"));
  } finally {
    owner.release(true);
  }
} finally {
  await pool.end();
}
