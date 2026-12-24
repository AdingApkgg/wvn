import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import pg from "pg";
import { actions, name, need } from "./contract.mjs";

export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const poolFor = (url) => {
  need(
    url &&
      /^postgres(?:ql)?:/.test(url) &&
      /^\/wvn_machine_[a-z0-9_]+$/.test(new URL(url).pathname),
    "DEDICATED_DATABASE_REQUIRED",
  );
  const uri = new URL(url);
  need(
    !uri.hash &&
      [...uri.searchParams.keys()].every((k) =>
        ["host", "sslmode", "sslrootcert"].includes(k),
      ) &&
      (!uri.searchParams.has("sslmode") ||
        uri.searchParams.get("sslmode") === "verify-full"),
    "DEDICATED_DATABASE_REQUIRED",
  );
  return new pg.Pool({
    connectionString: url,
    max: 10,
    options: "-c search_path=wvn_machine",
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
    lock_timeout: 5000,
  });
};
export async function transaction(pool, fn) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    db.release();
  }
}
export const one = async (db, sql, args = []) =>
  (await db.query(sql, args)).rows[0];
export const audit = (db, principal, action, details) =>
  db.query("INSERT INTO audit(principal,action,details) VALUES($1,$2,$3)", [
    principal,
    action,
    details,
  ]);
// 冒号不在 operator 可指定的 subject 字符集内。相同管理员换令牌可继续原任务，
// 不同作品、版本或登记配方则有独立的认领、回执与幂等记录。
export const dashboardSubject = (accountId, workId, versionId, recipe) =>
  "dash:" + sha(JSON.stringify([accountId, workId, versionId, recipe]));

export async function mintPrincipal(db, audience, subject, scopes, seconds, binding) {
  const valid = new Set(
    actions.filter((a) => a.role === audience).map((a) => a.scope),
  );
  need(
    (binding ? audience === "admin" : name.safeParse(subject).success) &&
      Array.isArray(scopes) &&
      scopes.length &&
      scopes.every((s) => valid.has(s)) &&
      Number.isInteger(seconds) &&
      seconds >= 1 &&
      seconds <= 2592000,
    "INVALID_GRANT",
  );
  const id = randomUUID(),
    token = `wvn_${audience}_${randomBytes(32).toString("base64url")}`;
  const { expires } = await one(
    db,
    `INSERT INTO principals
       (id,subject,audience,scopes,secret_hash,expires,dashboard_account,dashboard_work,dashboard_version,dashboard_recipe)
     VALUES ($1,$2,$3,$4,$5,now()+$6*interval '1 second',$7,$8,$9,$10)
     RETURNING expires`,
    [
      id, subject, audience, scopes, sha(token), seconds,
      binding?.accountId, binding?.workId, binding?.versionId, binding?.recipe,
    ],
  );
  await audit(db, id, "issued", { audience, subject, scopes, seconds, ...binding });
  return { id, token, expires: expires.toISOString() };
}
export async function issue(pool, audience, subject, scopes, seconds, target) {
  return transaction(pool, async (db) => {
    const { id, token } = await mintPrincipal(db, audience, subject, scopes, seconds);
    await writeFile(target, `${token}\n`, { mode: 0o600, flag: "wx" });
    return id;
  });
}
export async function revoke(pool, id) {
  await transaction(pool, async (db) => {
    need(
      (
        await db.query(
          "UPDATE principals SET revoked=now() WHERE id=$1 AND revoked IS NULL",
          [id],
        )
      ).rowCount,
      "NO_SUCH_KEY",
      404,
    );
    await audit(db, id, "revoked", {});
  });
}
export async function authorize(db, { secret, id, role, scope }) {
  const byToken = secret !== undefined;
  if (byToken)
    need(
      /^wvn_(admin|partner)_[A-Za-z0-9_-]{43}$/.test(secret),
      "UNAUTHENTICATED",
      401,
    );
  const user = await one(
    db,
    `SELECT id,subject,scopes,audience,dashboard_account AS "accountId",
      dashboard_work AS "workId",dashboard_version AS "versionId",
      dashboard_recipe AS recipe FROM principals WHERE ` +
      (byToken ? "secret_hash" : "id") +
      "=$1 AND revoked IS NULL AND expires>clock_timestamp() FOR SHARE",
    [byToken ? sha(secret) : id],
  );
  need(user, "UNAUTHENTICATED", 401);
  need(
    user.audience === role && (!scope || user.scopes.includes(scope)),
    "FORBIDDEN",
    403,
  );
  if (user.accountId !== null || user.subject.startsWith("dash:")) {
    const { accountId, workId, versionId, recipe } = user;
    need(
      accountId && user.subject === dashboardSubject(accountId, workId, versionId, recipe),
      "FORBIDDEN",
      403,
    );
    // 在查幂等回执之前、执行器开工和提交时都检查。写操作先锁当前源，
    // 防止 operator 在授权检查与认领之间换掉登记版本。
    const lock = scope && scope !== "release:read" ? "FOR UPDATE" : "FOR SHARE";
    need(
      await one(
        db,
        `SELECT 1 FROM sources WHERE work=$1 AND version=$2 AND recipe=$3 ${lock}`,
        [workId, versionId, recipe],
      ),
      "SOURCE_CHANGED",
    );
  }
  return user;
}
export async function install(pool) {
  await pool.query(
    await readFile(new URL("schema.sql", import.meta.url), "utf8"),
  );
}
