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
export async function issue(pool, audience, subject, scopes, seconds, target) {
  const valid = new Set(
    actions.filter((a) => a.role === audience).map((a) => a.scope),
  );
  need(
    name.safeParse(subject).success &&
      scopes.length &&
      scopes.every((s) => valid.has(s)) &&
      Number.isInteger(seconds) &&
      seconds >= 1 &&
      seconds <= 2592000,
    "INVALID_GRANT",
  );
  const id = randomUUID(),
    secret = `wvn_${audience}_${randomBytes(32).toString("base64url")}`;
  await transaction(pool, async (db) => {
    await db.query(
      "INSERT INTO principals VALUES($1,$2,$3,$4,$5,now()+$6*interval '1 second',NULL)",
      [id, subject, audience, scopes, sha(secret), seconds],
    );
    await audit(db, id, "issued", { audience, subject, scopes, seconds });
    await writeFile(target, `${secret}\n`, { mode: 0o600, flag: "wx" });
  });
  return id;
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
    "SELECT id,subject,scopes,audience FROM principals WHERE " +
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
  return user;
}
export async function install(pool) {
  await pool.query(
    await readFile(new URL("schema.sql", import.meta.url), "utf8"),
  );
}
