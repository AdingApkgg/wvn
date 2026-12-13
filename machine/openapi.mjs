import { pathToFileURL } from "node:url";
import { z } from "zod";
import { actions, bases } from "./contract.mjs";

const responses = {};
for (const [status, description] of Object.entries({
  400: "请求格式错误",
  401: "令牌失效",
  403: "角色、权限或请求来源不符",
  404: "找不到该记录",
  409: "状态、修订、认领或幂等键冲突",
  413: "请求体过长",
  415: "需要 JSON",
  422: "入参不合法",
  429: "上游限流",
  502: "目录不可用或验签失败",
  503: "上游服务不可用",
  500: "内部错误",
}))
  responses[status] = {
    description,
    content: {
      "application/json": {
        schema: {
          type: "object",
          required: ["error", "requestId"],
          properties: {
            error: { type: "string" },
            requestId: { type: "string", format: "uuid" },
          },
        },
      },
    },
  };
const jsonResponse = (description, schema = { type: "object" }) => ({
  description,
  content: { "application/json": { schema } },
});
const security = (role) => [{ [`${role}Bearer`]: [] }];
const queued = new Set([
  "wvn_convert_work",
  "wvn_validate_release",
  "wvn_publish_release",
  "wvn_rollback_release",
]);

export function spec() {
  const paths = {},
    securitySchemes = {};
  for (const [role, base] of Object.entries(bases)) {
    securitySchemes[`${role}Bearer`] = {
      type: "http",
      scheme: "bearer",
      description: `${role} 专属令牌`,
    };
    paths[`${base}/identity`] = {
      get: {
        operationId: `${role}_identity`,
        tags: [role],
        security: security(role),
        responses: {
          ...responses,
          200: jsonResponse("当前机器身份", {
            type: "object",
            properties: {
              role: { const: role },
              scopes: { type: "array", items: { type: "string" } },
            },
          }),
        },
      },
    };
  }
  for (const op of actions) {
    const path = op.path.replace(":id", "{id}");
    const properties = {},
      required = [],
      parameters = [];
    const source = z.toJSONSchema(op.schema, { io: "input" });
    for (const [key, schema] of Object.entries(source.properties)) {
      const must = source.required?.includes(key) ?? false;
      if (key === "id")
        parameters.push({ name: "id", in: "path", required: true, schema });
      else if (key === "idempotencyKey")
        parameters.push({
          name: "Idempotency-Key",
          in: "header",
          required: true,
          schema,
        });
      else if (op.method === "GET")
        parameters.push({ name: key, in: "query", required: must, schema });
      else {
        properties[key] = schema;
        if (must) required.push(key);
      }
    }
    const post = { type: "object", properties, additionalProperties: false };
    if (required.length) post.required = required;
    if (op.tool === "wg_resolve_work")
      post.anyOf = ["workId", "vndb", "bangumi", "versionId"].map((key) => ({
        required: [key],
      }));
    const accepted = queued.has(op.tool);
    const body = accepted
      ? jsonResponse("已入队，用 wvn_get_job 查询最终结果", {
          type: "object",
          required: ["jobId", "status"],
          properties: {
            jobId: { type: "string", format: "uuid" },
            status: { const: "queued" },
            releaseId: { type: ["string", "null"] },
          },
        })
      : jsonResponse("成功");
    const entry = {
      operationId: op.tool,
      tags: [op.role],
      summary: op.description,
      "x-required-scope": op.scope,
      security: security(op.role),
      parameters,
      responses: { ...responses, [accepted ? 202 : 200]: body },
    };
    if (op.method === "POST")
      entry.requestBody = {
        required: true,
        content: { "application/json": { schema: post } },
      };
    paths[path] ??= {};
    paths[path][op.method.toLowerCase()] = entry;
  }
  return {
    openapi: "3.1.0",
    info: { title: "WVN 机器接口 · 测试环境", version: "0.1.0" },
    paths,
    components: { securitySchemes },
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(spec(), null, 2));
