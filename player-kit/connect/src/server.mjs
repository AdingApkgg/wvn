import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { partition } from "@web-visual-novel/player/saves";
import { encodeSnapshot, verifySnapshot } from "./cloud.mjs";

const sha = /^[a-f0-9]{64}$/;
function requireThat(ok, status = 400) {
  if (!ok) throw Object.assign(Error("REJECTED"), { httpStatus: status });
}
function previous(c) {
  requireThat(
    c &&
      typeof c.partition === "string" &&
      Number.isSafeInteger(c.generation) &&
      c.generation >= 0 &&
      (c.generation === 0
        ? c.head === null && c.digest === null
        : typeof c.head === "string" &&
          c.head.length === 36 &&
          sha.test(c.digest)),
  );
  return JSON.stringify([c.partition, c.generation, c.head, c.digest]);
}
async function readBody(req, limit) {
  requireThat(Number(req.headers["content-length"] ?? 0) <= limit, 413);
  let total = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    total += chunk.length;
    requireThat(total <= limit, 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    requireThat(false);
  }
}

export function saveKeyFor(catalog, profileKey, versionId) {
  const v = catalog.source.policy.versions.find(
    (x) => x.entry.versionId === versionId,
  );
  if (!v || !profileKey) return null;
  return {
    profileKey,
    versionId,
    pilotId: v.entry.id,
    engineReleaseId: v.engineReleaseId,
    saveCompatibilityId: v.saveCompatibilityId,
  };
}

// authorize 由宿主按会话与版本权限返回完整 SaveKey。分区和文件路径均不能用于鉴权。
export function createCloudHandler({
  filename,
  origin,
  authorize,
  maxRevisions = 5000,
}) {
  requireThat(
    new URL(origin).origin === origin &&
      typeof authorize === "function" &&
      Number.isSafeInteger(maxRevisions) &&
      maxRevisions > 0,
  );
  const db = new DatabaseSync(filename);
  db.exec(
    "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;" +
      "CREATE TABLE IF NOT EXISTS snapshots(digest TEXT PRIMARY KEY,body TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS revisions(partition TEXT NOT NULL,generation INTEGER NOT NULL,head TEXT NOT NULL UNIQUE,digest TEXT NOT NULL REFERENCES snapshots(digest),capture TEXT NOT NULL,base TEXT NOT NULL,PRIMARY KEY(partition,generation),UNIQUE(partition,capture));",
  );
  const last = db.prepare(
    "SELECT partition,generation,head,digest FROM revisions WHERE partition=? ORDER BY generation DESC LIMIT 1",
  );
  const seen = db.prepare(
    "SELECT partition,generation,head,digest,base FROM revisions WHERE partition=? AND capture=?",
  );
  const get = db.prepare(
    "SELECT partition,generation,head,digest,body FROM revisions JOIN snapshots USING(digest) WHERE partition=? AND head=?",
  );
  const put = db.prepare(
    "INSERT INTO snapshots VALUES(?,?) ON CONFLICT(digest) DO NOTHING",
  );
  const add = db.prepare("INSERT INTO revisions VALUES(?,?,?,?,?,?)");
  const head = (id) =>
    last.get(id) ?? { partition: id, generation: 0, head: null, digest: null };

  function commit(id, { expected, captureId, digest }, body) {
    const base = previous(expected);
    requireThat(expected.partition === id);
    db.exec("BEGIN IMMEDIATE");
    try {
      const prior = seen.get(id, captureId);
      if (prior) {
        requireThat(prior.digest === digest && prior.base === base, 409);
        delete prior.base;
        db.exec("COMMIT");
        return { status: "committed", cursor: prior };
      }
      const current = head(id);
      if (previous(current) !== base) {
        db.exec("ROLLBACK");
        return { status: "conflict", current };
      }
      requireThat(current.generation < maxRevisions, 507);
      const cursor = {
        partition: id,
        generation: current.generation + 1,
        head: randomUUID(),
        digest,
      };
      put.run(digest, body);
      add.run(id, cursor.generation, cursor.head, digest, captureId, base);
      db.exec("COMMIT");
      return { status: "committed", cursor };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  async function dispatch(req) {
    requireThat(req.method === "POST", 405);
    requireThat(
      req.headers.origin === origin &&
        req.headers.host === new URL(origin).host,
      403,
    );
    requireThat(
      /^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? ""),
      415,
    );
    const action = /^\/_wvn\/(head|read|commit)$/.exec(req.url)?.[1];
    requireThat(action, 404);
    const header = req.headers["x-wvn-version"];
    requireThat(typeof header === "string" && header.length <= 3200);
    let version;
    try {
      version = decodeURIComponent(header);
    } catch {
      requireThat(false);
    }
    async function allowed() {
      const key = await authorize(req, version);
      requireThat(key && key.versionId === version, 403);
      return key;
    }
    const key = await allowed(),
      id = partition(key);
    const data = await readBody(
      req,
      action === "commit" ? 90 * 1024 * 1024 : 16384,
    );
    requireThat(
      Object.entries(key).every(([k, v]) => v === data?.key?.[k]),
      403,
    );
    if (action === "head") return head(id);
    if (action === "read") {
      requireThat(typeof data.id === "string" && data.id.length === 36);
      const row = get.get(id, data.id);
      requireThat(row, 404);
      const { body, ...cursor } = row;
      const snapshot = JSON.parse(body);
      await verifySnapshot(snapshot, key, cursor.digest);
      return { cursor, snapshot };
    }
    requireThat(
      typeof data.captureId === "string" &&
        sha.test(data.captureId) &&
        typeof data.digest === "string" &&
        sha.test(data.digest),
    );
    let checked;
    try {
      checked = await verifySnapshot(data.snapshot, key, data.digest);
    } catch {
      requireThat(false, 422);
    }
    const body = JSON.stringify(encodeSnapshot(checked));
    // 摘要验证期间可能已退出登录或被撤销。
    requireThat(partition(await allowed()) === id, 403);
    return commit(id, data, body);
  }
  async function handle(req, res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json");
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      res.end(JSON.stringify(await dispatch(req)));
    } catch (e) {
      if (!req.complete) res.setHeader("Connection", "close");
      res.statusCode = e.httpStatus ?? 500;
      res.end(JSON.stringify({ error: "CLOUD_REJECTED" }));
    }
  }
  return { handle, close: () => db.close() };
}
