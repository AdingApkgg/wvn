import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { actions, parse } from "./contract.mjs";
export function createToolServer(role, identity, invoke) {
  const server = new McpServer({ name: `wvn-${role}`, version: "0.1.0" });
  for (const op of actions) {
    if (op.role !== role || !identity.scopes.includes(op.scope)) continue;
    const live = identity.target === "production";
    if (live && op.tool === "wvn_get_job") continue;
    const description = live
      ? {
          wvn_list_works: "核对令牌绑定的正式目录作品、版本及修订",
          wvn_validate_release:
            "同步校验已登记正式版本的签名、清单、资源绑定和目录状态",
          wvn_publish_release: "上架并设为正式默认版本，需要本令牌的验收回执",
          wvn_rollback_release: "恢复本次正式发行之前的默认版本与可见状态",
        }[op.tool]
      : undefined;
    server.registerTool(
      op.tool,
      {
        description: description ?? op.description,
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
