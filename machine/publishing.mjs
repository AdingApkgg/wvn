import { randomUUID } from "node:crypto";
import { need } from "./contract.mjs";
import { audit, one, sha } from "./db.mjs";

const claimWindow = "interval '2 hours'";
const active = "('queued','running','verifying')";
async function owned(db, subject, claimId) {
  const row = await one(
    db,
    "SELECT * FROM sources WHERE owner=$1 AND claim=$2 AND until_at>now() FOR UPDATE",
    [subject, claimId],
  );
  need(row, "INVALID_OR_EXPIRED_CLAIM");
  return row;
}
async function enqueue(db, user, kind, src, claim, release, params) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO jobs(id,kind,work,principal,owner,claim,release,status,request)
    VALUES($1,$2,$3,$4,$5,$6,$7,'queued',$8)`,
    [id, kind, src.work, user.id, user.subject, claim, release, params],
  );
  return { jobId: id, status: "queued", releaseId: release };
}
export async function publishing(db, user, op, input) {
  const { subject } = user;
  if (!op.mutates) {
    if (op.tool === "wvn_list_works") {
      const state = await one(db, "SELECT revision,heads,pending FROM catalog");
      const rows = (
        await db.query(
          `SELECT work,title,version,coalesce(until_at>now(),false) AS claimed
        FROM sources WHERE ($3::text IS NULL OR work=$3)
        ORDER BY work LIMIT $1 OFFSET $2`,
          [input.limit, input.offset, user.workId],
        )
      ).rows;
      return {
        revision: state.revision,
        busy: !!state.pending,
        items: rows.map((row) => ({
          ...row,
          head: state.heads[row.work] ?? null,
        })),
      };
    }
    const table = op.tool === "wvn_get_job" ? "jobs" : "releases";
    const row = await one(
      db,
      `SELECT * FROM ${table} WHERE id=$1 AND owner=$2 AND ($3::text IS NULL OR work=$3)`,
      [input.id, subject, user.workId],
    );
    need(row, "NOT_FOUND", 404);
    if (table === "jobs")
      return {
        jobId: row.id,
        status: row.status,
        kind: row.kind,
        releaseId: row.release,
        submitted: row.submitted,
        started: row.started,
        finished: row.finished,
        error: row.error,
        result: row.result,
      };
    return {
      releaseId: row.id,
      status: row.status,
      workId: row.work,
      versionId: row.version,
      artifactDigest: row.artifact,
      manifestSha256: row.manifest,
      validation: row.validation,
      verification: row.verification,
      baseRevision: row.revision,
      publishedRevision: row.published_revision,
      previous: row.previous,
      currentRevision: (await one(db, "SELECT revision FROM catalog")).revision,
    };
  }
  if (op.tool === "wvn_claim_work" && user.workId)
    need(input.workId === user.workId, "FORBIDDEN", 403);
  const { idempotencyKey: key, ...params } = input;
  const fingerprint = sha(JSON.stringify([op.tool, params]));
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))", [
    subject,
    key,
  ]);
  const cached = await one(
    db,
    "SELECT * FROM idempotency WHERE subject=$1 AND key=$2",
    [subject, key],
  );
  if (cached) {
    need(cached.fingerprint === fingerprint, "IDEMPOTENCY_CONFLICT");
    return cached.result;
  }
  const result = await write(db, user, op.tool, params);
  await db.query("INSERT INTO idempotency VALUES ($1,$2,$3,$4)", [
    subject,
    key,
    fingerprint,
    result,
  ]);
  await audit(db, user.id, op.tool, {
    ...result,
    fingerprint,
    reason: params.reason,
  });
  return result;
}
async function write(db, user, tool, p) {
  const { subject } = user;
  if (tool === "wvn_claim_work" || tool === "wvn_renew_claim") {
    const renewing = tool === "wvn_renew_claim";
    const row = await one(
      db,
      `UPDATE sources SET claim=$1,owner=$2,until_at=now()+${claimWindow}
      WHERE ${
        renewing
          ? "claim=$3 AND owner=$2 AND until_at>now()"
          : "(claim IS NULL OR until_at<=now()) AND work=$3 AND NOT EXISTS(SELECT 1 FROM jobs WHERE work=$3 AND status IN " +
            active +
            ")"
      }
      RETURNING work,claim,until_at`,
      [renewing ? p.id : randomUUID(), subject, renewing ? p.id : p.workId],
    );
    need(row, "CLAIM_UNAVAILABLE");
    return { claimId: row.claim, workId: row.work, expires: row.until_at };
  }
  if (tool === "wvn_convert_work") {
    const src = await owned(db, subject, p.claimId);
    return enqueue(db, user, "convert", src, p.claimId, null, {
      recipe: src.recipe,
    });
  }
  const catalog = await one(
    db,
    "SELECT revision,heads,pending FROM catalog FOR SHARE",
  );
  if (tool === "wvn_create_release") {
    const job = await one(
      db,
      "SELECT * FROM jobs WHERE id=$1 AND owner=$2 AND kind='convert' AND status='succeeded'",
      [p.jobId, subject],
    );
    need(
      job && job.result.artifactDigest === p.artifactDigest,
      "CONVERSION_MISMATCH",
    );
    const src = await owned(db, subject, job.claim);
    need(
      src.recipe === job.result.recipe && src.work === job.work,
      "SOURCE_CHANGED",
    );
    const id = randomUUID();
    await db.query(
      `INSERT INTO releases(id,work,owner,version,conversion,artifact,manifest,status,revision,previous)
      VALUES($1,$2,$3,$4,$5,$6,$7,'draft',$8,$9)`,
      [
        id,
        job.work,
        subject,
        src.version,
        job.id,
        p.artifactDigest,
        job.result.manifestSha256,
        catalog.revision,
        catalog.heads[src.work] ?? null,
      ],
    );
    return { releaseId: id, baseRevision: catalog.revision, status: "draft" };
  }
  const r = await one(
    db,
    "SELECT * FROM releases WHERE id=$1 AND owner=$2 FOR UPDATE",
    [p.id, subject],
  );
  need(r, "NOT_FOUND", 404);
  const kind = {
    wvn_validate_release: "validate",
    wvn_publish_release: "publish",
    wvn_rollback_release: "rollback",
  }[tool];
  need(kind, "UNKNOWN_OPERATION", 404);
  const rollback = kind === "rollback";
  const src = await one(db, "SELECT * FROM sources WHERE work=$1 FOR UPDATE", [
    r.work,
  ]);
  if (!rollback) {
    const job = await one(db, "SELECT claim,result FROM jobs WHERE id=$1", [
      r.conversion,
    ]);
    need(job.result.recipe === src.recipe, "SOURCE_CHANGED");
    if (kind === "validate") {
      need(
        ["draft", "ready", "failed", "stopped"].includes(r.status) &&
          !r.published_revision,
        "NOT_DRAFT",
      );
      need(src.owner === subject, "CLAIM_CHANGED");
      await owned(db, subject, src.claim);
      await db.query(
        "UPDATE releases SET status='validating',validation=NULL,revision=$2,previous=$3 WHERE id=$1",
        [r.id, catalog.revision, catalog.heads[r.work] ?? null],
      );
      return enqueue(db, user, kind, src, src.claim, r.id, {
        revision: catalog.revision,
      });
    }
    need(
      r.status === "ready" &&
        r.validation?.artifactDigest === r.artifact &&
        catalog.revision === r.revision,
      "NOT_READY_OR_STALE",
    );
    await owned(db, subject, src.claim);
  } else
    need(
      r.status === "published" && catalog.heads[r.work] === r.id,
      "NOT_CURRENT_RELEASE",
    );
  need(
    !catalog.pending && p.expectedRevision === catalog.revision,
    "REVISION_CONFLICT",
  );
  need(
    p.confirm === `${kind}:${r.id}` && p.artifactDigest === r.artifact,
    "CONFIRMATION_REQUIRED",
    422,
  );
  await db.query("UPDATE releases SET status=$2 WHERE id=$1", [
    r.id,
    rollback ? "rolling-back" : "publishing",
  ]);
  return enqueue(db, user, kind, src, rollback ? null : src.claim, r.id, p);
}
