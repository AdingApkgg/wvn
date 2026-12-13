import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { actions, parse } from "./contract.mjs";
export function createToolServer(role, identity, invoke) {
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
          const result = await invoke(op, parse(op, params));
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
  return server;
}
