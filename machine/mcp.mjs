import { createToolServer } from "./mcp-tools.mjs";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { bases, need } from "./contract.mjs";
import { origin, secret } from "./settings.mjs";

const role = process.argv[2];
need(["partner", "admin"].includes(role), "ROLE_REQUIRED");
const base = origin(process.env.WVN_MACHINE_ORIGIN);
const variable =
  role === "partner" ? "WG_PARTNER_READ_TOKEN" : "WVN_PUBLISH_TOKEN";
const token = process.env[`${variable}_FILE`]
  ? (await secret(process.env[`${variable}_FILE`])).trim()
  : process.env[variable];
need(token?.startsWith(`wvn_${role}_`), "ROLE_KEY_REQUIRED");
async function query(method, path, p = {}) {
  const headers = { authorization: `Bearer ${token}` };
  const url = new URL(path, base);
  const { idempotencyKey, ...params } = p;
  if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
  if (method === "GET") url.search = new URLSearchParams(params);
  else headers["content-type"] = "application/json";
  const response = await fetch(url, {
    method,
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(16000),
    body: method === "GET" ? undefined : JSON.stringify(params),
  });
  const result = await response.json();
  need(
    response.ok,
    /^[A-Z0-9_]{2,64}$/.test(result.error) ? result.error : "API_FAILED",
    response.status,
  );
  return result;
}
const identity = await query("GET", `${bases[role]}/identity`);
need(identity.role === role, "WRONG_AUDIENCE");
const server = createToolServer(role, identity, (op, { id, ...fields }) =>
  query(op.method, op.path.replace(":id", id), fields),
);
await server.connect(new StdioServerTransport());
