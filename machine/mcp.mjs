import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { actions, bases, need, parse } from "./contract.mjs";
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
const server = new McpServer({ name: `wvn-${role}`, version: "0.1.0" });
for (const op of actions) {
  if (op.role !== role || !identity.scopes.includes(op.scope)) continue;
  server.registerTool(
    op.tool,
    {
      description: op.description,
      inputSchema: op.schema,
      annotations: {
        readOnlyHint: !op.mutates,
        destructiveHint: [
          "wvn_publish_release",
          "wvn_rollback_release",
        ].includes(op.tool),
        idempotentHint: true,
        openWorldHint: role === "partner",
      },
    },
    async (params) => {
      try {
        const { id, ...fields } = parse(op, params);
        const result = await query(
          op.method,
          op.path.replace(":id", id),
          fields,
        );
        return {
          structuredContent: result,
          content: [{ type: "text", text: JSON.stringify(result) }],
        };
      } catch (e) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: e.publicCode ?? "TRANSPORT_ERROR_CHECK_ORIGINAL_JOB",
            },
          ],
        };
      }
    },
  );
}
await server.connect(new StdioServerTransport());
