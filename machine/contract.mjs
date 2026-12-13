import { z } from "zod";

export const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/);
export const digest = z.string().regex(/^[0-9a-f]{64}$/);
const id = z.uuid(),
  read = "release:read",
  stage = "release:stage";
const catalog = z.enum(["public", "staging"]).default("public");
const pagination = {
  offset: z.number().int().min(0).max(100000).default(0),
  limit: z.number().int().min(1).max(100).default(20),
};
const switchFields = {
  id,
  expectedRevision: z.number().int().nonnegative(),
  artifactDigest: digest,
  confirm: z.string().max(60),
  reason: z.string().trim().min(3).max(240),
};
const write = { idempotencyKey: z.string().regex(/^[a-zA-Z0-9_-]{12,100}$/) };
const partner = "/partner-api/v1",
  admin = "/api/publishing/v1";
export const bases = { partner, admin };
function op(
  tool,
  description,
  scope,
  method,
  path,
  fields = {},
  mutates = false,
) {
  const role = tool.startsWith("wg_") ? "partner" : "admin";
  return {
    tool,
    description,
    role,
    scope,
    method,
    path: bases[role] + path,
    mutates,
    schema: z.strictObject({ ...fields, ...(mutates ? write : {}) }),
  };
}
const get = (tool, desc, path, fields) =>
  op(tool, desc, read, "GET", path, fields);
const post = (tool, desc, scope, path, fields) =>
  op(tool, desc, scope, "POST", path, fields, true);
export const actions = [
  op(
    "wg_capabilities",
    "查看已授权的目录、引擎和资源节点",
    "catalog:read",
    "GET",
    "/capabilities",
    { catalog },
  ),
  op(
    "wg_list_works",
    "分页搜索已验签的公开作品和版本",
    "catalog:read",
    "GET",
    "/works",
    { catalog, ...pagination, q: z.string().trim().min(1).max(100).optional() },
  ),
  op(
    "wg_resolve_work",
    "精确匹配 workId、vndb、bangumi 或 versionId，返回所有匹配版本",
    "catalog:read",
    "POST",
    "/resolve",
    {
      catalog,
      workId: name.optional(),
      vndb: z
        .string()
        .regex(/^v[1-9][0-9]{0,12}$/)
        .optional(),
      bangumi: z
        .string()
        .regex(/^[1-9][0-9]{0,12}$/)
        .optional(),
      versionId: name.optional(),
      ...pagination,
    },
  ),
  get(
    "wvn_list_works",
    "查看已登记转换源、修订号和当前发布记录",
    "/works",
    pagination,
  ),
  post("wvn_claim_work", "独占认领一个登记的转换源", stage, "/claims", {
    workId: name,
  }),
  post("wvn_renew_claim", "续期未过期的本人认领", stage, "/claims/:id/renew", {
    id,
  }),
  post(
    "wvn_convert_work",
    "将认领的已核验游戏目录转换成静态 Pack，返回 jobId",
    "release:convert",
    "/conversions",
    { claimId: id },
  ),
  get("wvn_get_job", "查询原任务的进度、状态和错误", "/jobs/:id", { id }),
  post(
    "wvn_create_release",
    "使用成功转换的制品和摘要建立不可变草稿",
    stage,
    "/releases",
    { jobId: id, artifactDigest: digest },
  ),
  get(
    "wvn_get_release",
    "查看发布状态、证据、修订和回退基线",
    "/releases/:id",
    { id },
  ),
  post(
    "wvn_validate_release",
    "异步核验清单、正文及原生游玩回执",
    "release:validate",
    "/releases/:id/validate",
    { id },
  ),
  post(
    "wvn_publish_release",
    "发布已经验收的版本。confirm 必须为 publish:加发布 ID",
    "release:publish",
    "/releases/:id/publish",
    switchFields,
  ),
  post(
    "wvn_rollback_release",
    "只撤销当前发布。confirm 必须为 rollback:加发布 ID",
    "release:rollback",
    "/releases/:id/rollback",
    switchFields,
  ),
];
export function fail(code, status = 409) {
  throw Object.assign(new Error(code), { status, publicCode: code });
}
export function need(condition, code, status) {
  if (!condition) fail(code, status);
}
export function errorCode(error) {
  return error?.publicCode ?? "INTERNAL_ERROR";
}
export function route(method, pathname) {
  for (const op of actions) {
    if (op.method !== method) continue;
    const match = new RegExp(
      `^${op.path.replace(":id", "([0-9a-f-]{36})")}$`,
    ).exec(pathname);
    if (match) return { op, id: match[1] };
  }
  fail("NOT_FOUND", 404);
}
export function parse(op, value) {
  const parsed = op.schema.safeParse(value);
  need(parsed.success, "INVALID_INPUT", 422);
  if (op.tool === "wg_resolve_work")
    need(
      ["workId", "vndb", "bangumi", "versionId"].some((k) => parsed.data[k]),
      "MISSING_QUERY",
      422,
    );
  return parsed.data;
}
