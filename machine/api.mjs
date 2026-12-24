import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createToolServer } from "./mcp-tools.mjs";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:https";
import { bases, errorCode, fail, need, parse, route } from "./contract.mjs";
import { authorize as authenticate, one, poolFor, sha, transaction } from "./db.mjs";
import { partnerReader } from "./partner.mjs";
import { publishing } from "./publishing.mjs";
import { secret, settings } from "./settings.mjs";

async function body(req, url) {
  if (req.method === "GET") {
    const params = Object.fromEntries(url.searchParams);
    need(
      Object.keys(params).length === url.searchParams.size,
      "DUPLICATE_FIELD",
      400,
    );
    for (const k of ["offset", "limit"])
      if (k in params && /^[0-9]{1,6}$/.test(params[k]))
        params[k] = Number(params[k]);
    return params;
  }
  need(
    /^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? ""),
    "JSON_REQUIRED",
    415,
  );
  let size = 0;
  const parts = [];
  for await (const b of req) {
    size += b.length;
    need(size <= 16384, "TOO_LARGE", 413);
    parts.push(b);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(parts));
  } catch {
    fail("INVALID_JSON", 400);
  }
  need(
    data && typeof data === "object" && !Array.isArray(data),
    "INVALID_BODY",
    400,
  );
  return data;
}
async function publicFile(db, req, res, path) {
  const digest = /^\/catalog\/v1\/([a-f0-9]{64})\.bin$/.exec(path)?.[1];
  need(digest || path === "/catalog/v1/catalog.json", "NOT_FOUND", 404);
  const row = digest
    ? await one(db, "SELECT body FROM manifests WHERE digest=$1", [digest])
    : await one(db, "SELECT body FROM catalog");
  need(row, "NOT_FOUND", 404);
  const etag = `"${sha(row.body)}"`;
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader(
    "Content-Type",
    digest ? "application/octet-stream" : "application/json",
  );
  res.setHeader(
    "Cache-Control",
    digest ? "public, max-age=31536000, immutable" : "no-cache",
  );
  res.setHeader("ETag", etag);
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304);
    res.end();
    return;
  }
  res.setHeader("Content-Length", row.body.length);
  res.end(req.method === "HEAD" ? undefined : row.body);
}
const env = await settings(),
  pool = poolFor(process.env.WVN_MACHINE_PG);
const reader = await partnerReader(env);
// 独立监听器没有主站管理员实时鉴权，不能作为站内令牌的备用入口。
async function authorize(db, auth) {
  const user = await authenticate(db, auth);
  need(user.accountId === null, "FORBIDDEN", 403);
  return user;
}
async function execute(op, p, secret) {
  const auth = { secret, role: op.role, scope: op.scope };
  if (op.role === "partner") {
    await authorize(pool, auth);
    const result = await reader(op.tool, p);
    await authorize(pool, auth);
    return result;
  }
  return transaction(pool, async (db) =>
    publishing(db, await authorize(db, auth), op, p),
  );
}
// 每个 POST 都重新鉴权和筛选工具，不能复用另一身份的会话或工具列表。
async function serveMcp(req, res, url, role, secret) {
  need(!url.search, "INVALID_QUERY", 400);
  const identity = await authorize(pool, { secret, role });
  res.setHeader("Allow", "POST");
  need(req.method === "POST", "POST_REQUIRED", 405);
  const rpc = await body(req, url);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const mcp = createToolServer(role, identity, (op, p) =>
    execute(op, p, secret),
  );
  res.once("close", () => void mcp.close().catch(() => {}));
  await mcp.connect(transport);
  await transport.handleRequest(req, res, rpc);
}
const server = createServer(
  {
    minVersion: "TLSv1.2",
    cert: await readFile(process.env.WVN_TLS_CERT),
    key: await secret(process.env.WVN_TLS_KEY),
    requestTimeout: 15000,
    headersTimeout: 10000,
  },
  async (req, res) => {
    const requestId = randomUUID();
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Request-Id", requestId);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    function send(status, data) {
      res.writeHead(status);
      res.end(JSON.stringify(data));
    }
    try {
      need(
        req.headers.host === new URL(env.api).host && req.url.startsWith("/"),
        "INVALID_HOST",
        400,
      );
      const url = new URL(req.url, env.api);
      need(url.origin === env.api, "INVALID_HOST", 400);
      const path = url.pathname;
      if (
        ["HEAD", "GET"].includes(req.method) &&
        path.startsWith("/catalog/v1/")
      )
        return await publicFile(pool, req, res, path);
      need(
        !["origin", "cookie", "sec-fetch-site"].some((k) => k in req.headers),
        "MACHINE_ONLY",
        403,
      );
      const secret =
        req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1] ?? "";
      const mcpRole = /^\/mcp\/(partner|admin)$/.exec(path)?.[1];
      if (mcpRole) return await serveMcp(req, res, url, mcpRole, secret);
      const role = Object.keys(bases).find(
        (k) => path === `${bases[k]}/identity`,
      );
      if (role && req.method === "GET") {
        const user = await authorize(pool, { secret, role });
        return send(200, { role, scopes: user.scopes });
      }
      const { op, id } = route(req.method, path);
      const auth = { secret, role: op.role, scope: op.scope };
      await authorize(pool, auth);
      need(
        Number(req.headers["content-length"] ?? 0) <= 16384,
        "TOO_LARGE",
        413,
      );
      const data = await body(req, url);
      if (id) {
        need(!("id" in data), "DUPLICATE_FIELD", 400);
        data.id = id;
      }
      if (op.mutates) {
        need(!("idempotencyKey" in data), "DUPLICATE_FIELD", 400);
        data.idempotencyKey = req.headers["idempotency-key"];
      }
      const p = parse(op, data);
      const result = await execute(op, p, secret);
      send(op.mutates && result.jobId ? 202 : 200, result);
    } catch (e) {
      if (res.headersSent || res.destroyed) return res.destroy();
      const conflict = e.code === "23505";
      if (!e.publicCode && !conflict)
        console.error(
          requestId,
          "INTERNAL_ERROR",
          String(e.code ?? "unknown").slice(0, 26),
        );
      send(conflict ? 409 : e.publicCode ? e.status : 500, {
        error: conflict ? "CONFLICT" : errorCode(e),
        requestId,
      });
    }
  },
);
server.listen(Number(new URL(env.api).port || 443), "127.0.0.1", () =>
  console.log("ready"),
);
process.once("SIGTERM", () => {
  server.close(() => pool.end());
  server.closeIdleConnections();
});
