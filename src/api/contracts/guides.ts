import { z } from "zod";
import { endpoint } from "../endpoint.ts";

const id = z.string().uuid();
const key = z.string().min(1).max(128).regex(/^[^\p{Cc}\p{Cs}]+$/u);
const text = (max: number) => z.string().trim().min(1).max(max)
  .refine(s => !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s.replaceAll("\n", "")));
const nodeId = z.string().regex(/^[A-Za-z0-9_-]{1,36}$/);
const choice = z.object({
  label: text(140), to: nodeId, requires: z.array(nodeId).max(24),
}).strict();
const graph = z.object({
  kind: z.literal("guide"), title: text(72),
  nodes: z.array(z.object({
    id: nodeId, text: text(500), ending: z.boolean(), choices: z.array(choice).max(12),
  }).strict()).min(2).max(100),
}).strict();
export type GuideGraph = z.infer<typeof graph>;
export type GuideNode = GuideGraph["nodes"][number];

// 先检查静态图，再按能实际抵达的结局逐轮开锁。仅检查引用存在会漏掉互锁。
export function graphError({nodes}: GuideGraph): string {
  const byId = new Map(nodes.map(n => [n.id,n]));
  if (!nodes.length || byId.size !== nodes.length || nodes[0].ending) return "起点须为选项，节点编号不能重复。";
  const endings = new Set(nodes.filter(n => n.ending).map(n => n.id));
  if (!endings.size) return "请至少添加一个结局。";
  for (const [i,n] of nodes.entries()) {
    const at = "节点 " + (i+1);
    if (n.ending !== !n.choices.length) return at + (n.ending ? " 是结局，不能有选项。" : " 缺少选项。");
    if (new Set(n.choices.map(c => c.label.trim())).size !== n.choices.length) return at + " 的选项文字重复。";
    for (const c of n.choices) {
      if (!byId.has(c.to)) return at + " 缺少有效的下一步。";
      if (new Set(c.requires).size !== c.requires.length || c.requires.some(r => !endings.has(r)))
        return at + " 的前置条件必须是不同的结局。";
    }
  }
  const visiting = new Set<string>(), visited = new Set<string>();
  function cycle(id: string): boolean {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    if (byId.get(id)!.choices.some(c => cycle(c.to))) return true;
    visiting.delete(id);
    visited.add(id);
    return false;
  }
  if (cycle(nodes[0].id)) return "路线不能形成循环，请将重开路线设为结局。";
  if (visited.size !== nodes.length) return "有孤立节点，请从起点连通所有节点。";
  const reached = new Set([nodes[0].id]);
  let count;
  do {
    count = reached.size;
    for (const n of nodes) if (reached.has(n.id)) {
      for (const c of n.choices) if (c.requires.every(r => reached.has(r))) reached.add(c.to);
    }
  } while (reached.size > count);
  return reached.size === nodes.length ? "" : "有路线无法解锁，请检查前置结局是否互相依赖。";
}

const field = z.enum(["aliases","language","tags"]);
const correction = z.object({kind:field, values:z.array(text(64)).max(20)})
  .strict().refine(v => new Set(v.values).size === v.values.length);
export type GuideField = z.infer<typeof field>;
const content = z.union([graph.refine(g => !graphError(g)),correction]);
export type GuideContent = z.infer<typeof content>;
const revision = z.number().int().min(0).max(2147483646);
const base = {id,base:revision};
const scope = z.enum(["mine","pending","history"]);
const page = z.string().regex(/^[1-9]\d{0,5}$/).optional();
const target = {work:key, version:key};
export const guideAction = z.discriminatedUnion("action",[
  z.object({action:z.literal("submit"), ...base, ...target, entry:id.optional(), content, note:text(400)}).strict(),
  z.object({action:z.literal("approve"), ...base, reason:text(400).optional()}).strict(),
  z.object({action:z.literal("reject"), ...base, reason:text(400)}).strict(),
  z.object({action:z.literal("undo"), ...base, reason:text(400)}).strict(),
  z.object({action:z.literal("restore"), ...base, reason:text(400)}).strict(),
]);
const summary = z.object({id, title:z.string(), author:z.string(), name:z.string(), revision});
const view = z.object({
  published:z.boolean(), total:z.number(), guides:z.array(summary),
  selected:summary.extend({content:graph}).nullable(),
  fields:z.array(z.object({kind:field,revision,values:z.array(z.string())})),
});
const record = z.object({
  id, entry:id, work:key, version:key.nullable(), kind:z.enum(["guide","aliases","language","tags"]),
  author:z.string().nullable(), reviewer:z.string().nullable(),
  base:revision, revision:revision.nullable(), current:revision, created:z.number(), decided:z.number().nullable(),
  status:z.enum(["pending","approved","rejected","rollback"]),
  note:z.string(), reason:z.string(), before:content.nullable(), after:content.nullable(), live:content.nullable(),
});
const path = "/api/me/community/guides";
export const guidesContract = {
  guidesRead:endpoint("GET",path,z.object({query:z.object({...target,guide:id.optional(),page})}),view),
  guidesHistory:endpoint("GET",path+"/history",z.object({query:z.object({
    scope, work:key.optional(), version:key.optional(), page,
  })}),z.object({rows:z.array(record),total:z.number()})),
  guidesChange:endpoint("POST",path,z.object({body:guideAction}),z.object({id,entry:id})),
};
export type GuideAction = z.infer<typeof guideAction>;
export type GuideView = z.infer<typeof view>;
export type GuideRecord = z.infer<typeof record>;
export type GuideScope = z.infer<typeof scope>;
