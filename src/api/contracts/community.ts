import { z } from "zod";
import { endpoint } from "../endpoint.ts";
import { catalogItemSchema } from "./account.ts";

const id=z.string().uuid(), work=z.string().min(1).max(128);
const clean=(n:number)=>z.string().trim().max(n).refine(s=>!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s.replaceAll("\n","")));
const pick=z.object({work,note:clean(280)}).strict();
const list=z.object({
  id, owner:z.string(), name:z.string(), title:z.string(), intro:z.string(),
  revision:z.number(), updated:z.number(), published:z.boolean(), picks:z.array(pick),
  editable:z.boolean(), stars:z.number(), starred:z.boolean()
});
const metric=z.enum(["helpful","guides","lists","reviews"]);
const navigator=z.object({
  works:z.array(catalogItemSchema), shelf:z.array(work), published:z.boolean(), optedIn:z.boolean(),
  following:z.array(work), updates:z.array(work),
  changes:z.array(z.object({key:z.string(),work,version:work,kind:z.enum(['language','tags'])})), admin:z.boolean()
});
const revision=z.number().int().min(0).max(2147483646);
export const communityAction=z.discriminatedUnion("action",[
  z.object({action:z.literal("save"),id,revision,title:clean(50).refine(Boolean),intro:clean(400),published:z.boolean(),picks:z.array(pick).min(1).max(80)}).strict(),
  z.object({action:z.literal("withdraw"),id,revision}).strict(),
  z.object({action:z.literal("delete"),id,revision}).strict(),
  z.object({action:z.literal("star"),id,enabled:z.boolean()}).strict(),
  z.object({action:z.literal("watch"),work,enabled:z.boolean()}).strict(),
  z.object({action:z.literal("seen"),work,versions:z.array(work).max(512),revisions:z.array(z.string().max(80)).max(1024).optional()}).strict(),
  z.object({action:z.literal("checkIn")}).strict(),
  z.object({action:z.literal("optIn"),enabled:z.boolean()}).strict(),
]);
const ranking=z.object({uid:z.string(),name:z.string(),score:z.number(),rank:z.number()});
const achievement=z.object({lists:z.number(),guides:z.number(),helpful:z.number(),reviews:z.number(),
  days:z.number(),streak:z.number(),points:z.number(),checked:z.boolean(),recent:z.array(z.string())});
export type Achievement=z.infer<typeof achievement>;
export const communityContract={
  communityProgress:endpoint("GET","/api/me/community/progress",z.object({}),achievement),
  communityHome:endpoint("GET","/api/me/community",z.object({}),navigator),
  communityLists:endpoint("GET","/api/me/community/lists",z.object({query:z.object({
    id:id.optional(),filter:z.enum(["mine","starred","all"]).optional(),search:z.string().max(60).optional(),page:z.string().regex(/^[1-9]\d{0,5}$/).optional()
  })}),z.object({rows:z.array(list),total:z.number()})),
  communityBoard:endpoint("GET","/api/me/community/board",z.object({query:z.object({metric,period:z.enum(["all","month"]),page:z.string().regex(/^[1-9]\d{0,5}$/)})}),
    z.object({rows:z.array(ranking),self:ranking.nullable(),total:z.number()})),
  communityChange:endpoint("POST","/api/me/community",z.object({body:communityAction}),z.object({ok:z.boolean()}))
};
export type CommunityHome=z.infer<typeof navigator>;
export type SocialList=z.infer<typeof list>;
export type ContributionMetric=z.infer<typeof metric>;
export type BoardRow=z.infer<typeof ranking>;
export type CommunityAction=z.infer<typeof communityAction>;
