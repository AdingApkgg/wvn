// 主站只向单个管理员的已登记作品授权，不接受独立 operator 的令牌。
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { bases, errorCode, fail, need, parse, route } from "./contract.mjs";
import { authorize, poolFor, transaction } from "./db.mjs";
import {
  issueDashboardGrant,
  listDashboardGrants,
  listDashboardSources,
  revokeAccountGrants,
  revokeDashboardGrant,
} from "./grants.mjs";
import { createToolServer } from "./mcp-tools.mjs";
import { publishing } from "./publishing.mjs";

const headers = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
};
const json = (body, status = 200) => Response.json(body, { status, headers });

async function readInput(req, url) {
  if (req.method === "GET") {
    const data = Object.fromEntries(url.searchParams);
    need(
      Object.keys(data).length === url.searchParams.size,
      "DUPLICATE_FIELD",
      400,
    );
    for (const key of ["offset", "limit"]) {
      if (key in data && /^[0-9]{1,6}$/.test(data[key]))
        data[key] = Number(data[key]);
    }
    return data;
  }
  need(!url.search, "INVALID_QUERY", 400);
  need(
    /^application\/json(?:;|$)/i.test(req.headers.get("content-type") ?? ""),
    "JSON_REQUIRED",
    415,
  );
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.body ?? []) {
    bytes += chunk.byteLength;
    need(bytes <= 16384, "TOO_LARGE", 413);
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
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

export function adminTransport({ origin, identity, execute, target }) {
  async function handle(req) {
    const url = new URL(req.url);
    need(url.host === new URL(origin).host, "INVALID_HOST", 421);
    need(
      !["origin", "cookie", "sec-fetch-site"].some((name) =>
        req.headers.has(name),
      ),
      "MACHINE_ONLY",
      403,
    );
    const secret =
      req.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1] ?? "";
    const user = await identity(secret);
    const invoke = (op, args) => execute(secret, op, args);
    if (url.pathname === `${bases.admin}/identity` && req.method === "GET") {
      return json({
        role: "admin",
        scopes: user.scopes,
        workId: user.workId,
        versionId: user.versionId,
        target,
      });
    }
    if (url.pathname === "/mcp/admin") {
      need(req.method === "POST", "POST_REQUIRED", 405);
      const parsedBody = await readInput(req, url);
      const server = createToolServer("admin", user, invoke);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      try {
        await server.connect(transport);
        const response = await transport.handleRequest(req, { parsedBody });
        for (const [k, v] of Object.entries(headers))
          response.headers.set(k, v);
        return response;
      } finally {
        await server.close();
      }
    }
    const { op, id } = route(req.method, url.pathname);
    need(op.role === "admin", "NOT_FOUND", 404);
    const data = await readInput(req, url);
    if (id) {
      need(!("id" in data), "DUPLICATE_FIELD", 400);
      data.id = id;
    }
    if (op.mutates) {
      need(!("idempotencyKey" in data), "DUPLICATE_FIELD", 400);
      data.idempotencyKey = req.headers.get("idempotency-key");
    }
    const result = await invoke(op, parse(op, data));
    return json(result, op.mutates && result.jobId ? 202 : 200);
  }
  return {
    async fetch(req) {
      try {
        return await handle(req);
      } catch (error) {
        if (error.code === "23505") return json({ error: "CONFLICT" }, 409);
        return json(
          { error: errorCode(error) },
          error.publicCode ? error.status : 500,
        );
      }
    },
  };
}

export function siteAdmin({ database, origin, active }) {
  const pool = poolFor(database);
  pool.on("error", () => console.error("PUBLISHING_POOL_ERROR"));
  const auth = async (db, secret, scope) => {
    const user = await authorize(db, { secret, role: "admin", scope });
    need(
      user.accountId && (await active(user.accountId)),
      "ADMIN_REQUIRED",
      403,
    );
    return user;
  };
  return {
    ...adminTransport({
      origin,
      target: "staging",
      identity: (secret) => auth(pool, secret),
      execute: (secret, op, args) =>
        transaction(pool, async (db) => {
          need(op.role === "admin", "FORBIDDEN", 403);
          return publishing(db, await auth(db, secret, op.scope), op, args);
        }),
    }),
    sources: (uid) => listDashboardSources(pool, uid),
    grants: (uid) => listDashboardGrants(pool, uid),
    issue: (options) => issueDashboardGrant(pool, options),
    revoke: (uid, id) => revokeDashboardGrant(pool, uid, id),
    revokeAccount: (uid) => revokeAccountGrants(pool, uid),
    close: () => pool.end(),
  };
}
