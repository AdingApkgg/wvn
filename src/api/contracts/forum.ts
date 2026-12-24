import { z } from "zod";
import { endpoint } from "../endpoint.ts";

export const forumPageSize = 12;
export const reviewThreshold = 5;
const uid = z.string().refine(s => /^[1-9]\d{0,18}$/.test(s) && BigInt(s) <= 9223372036854775807n);
const id = z.string().uuid();
const text = (max:number, min=1) => z.string().trim().min(min).max(max)
  .refine(s => !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s.replaceAll("\n","")));
const work = text(128);
const revision = z.number().int().min(1).max(2147483646);
const title = text(80).refine(s => !s.includes("\n"));
const body = text(4000);
const spoiler = z.boolean();
const score = z.number().int().min(1).max(10);
const kind = z.enum(["post","review"]);
const progress = z.enum(["wanted","playing","paused","cleared","completed","dropped"]);
const page = z.string().regex(/^[1-9]\d{0,5}$/).optional();
const feed = z.enum(["all","following","mine"]);
const baseQuery = {page, work:work.optional(), feed:feed.optional(), search:text(60,0).optional()};
export const forumQuery = z.object({
  ...baseQuery, topic:id.optional(), sort:z.enum(["active","new","likes"]).optional(),
}).strict();
export const reviewQuery = z.object({...baseQuery, sort:z.enum(["new","high","low"]).optional()}).strict();
export const reportQuery = z.object({page, scope:z.enum(["mine","pending","handled"])}).strict();
const outcome = z.enum(["removed","dismissed"]);
export const forumAction = z.discriminatedUnion("action",[
  z.object({action:z.literal("topic"),clientId:id,work:work.nullable(),title,body,spoiler}).strict(),
  z.object({action:z.literal("reply"),clientId:id,topic:id,quote:id.nullable(),body,spoiler}).strict(),
  z.object({action:z.literal("edit"),id,revision,title:title.nullable(),body,spoiler}).strict(),
  z.object({action:z.literal("delete"),id,kind,revision}).strict(),
  z.object({action:z.literal("like"),id,enabled:z.boolean()}).strict(),
  z.object({action:z.literal("follow"),uid,enabled:z.boolean()}).strict(),
  z.object({action:z.literal("report"),kind,id,revision,reason:text(400)}).strict(),
  z.object({action:z.literal("moderate"),id,status:outcome,resolution:text(400)}).strict(),
  z.object({action:z.literal("progress"),work,status:progress.nullable()}).strict(),
  z.object({action:z.literal("review"),work,revision:revision.or(z.literal(0)),score,
    recommended:z.boolean(),body:text(500,0),spoiler}).strict(),
]);
const author = z.object({uid,name:z.string(),following:z.boolean()});
const content = {id,author,revision,body:z.string(),spoiler,created:z.number(),updated:z.number()};
const post = z.object({
  ...content, work:work.nullable(), root:id.nullable(), title:z.string(), likes:z.number(), liked:z.boolean(),
  replies:z.number(), activity:z.number(), replyPage:z.number(),
  quote:z.object({name:z.string(),body:z.string(),spoiler}).nullable(),
});
const review = z.object({...content, work, score, recommended:z.boolean()});
const report = z.object({
  id,kind,work:work.nullable(),reason:z.string(),created:z.number(),status:outcome.or(z.literal("pending")),
  resolution:z.string().nullable(),reviewed:z.number().nullable(),
  evidence:z.object({
    uid,title:z.string().nullable(),body:z.string(),score:score.nullable(),recommended:z.boolean().nullable(),
    spoiler:spoiler.nullable(),revision,changed:z.boolean(),reviewer:uid.nullable(),
  }).nullable(),
});
const ownReply = z.object({id,revision,body:z.string(),created:z.number()}).strict();
const posts = z.object({topic:post.nullable(),rows:z.array(post.or(ownReply)),total:z.number()});
const reviews = z.object({
  rows:z.array(review),total:z.number(),status:progress.nullable(),mine:review.nullable(),
  revision:z.number(),hidden:z.boolean(),
  summary:z.object({count:z.number(),recommended:z.number().nullable(),average:z.number().nullable()}).nullable(),
});
const reports = z.object({rows:z.array(report),total:z.number()});
const authors = z.object({rows:z.array(author),total:z.number()});
export const forumContract = {
  forumPosts:endpoint("GET","/api/me/forum",z.object({query:forumQuery}),posts),
  forumReviews:endpoint("GET","/api/me/forum/reviews",z.object({query:reviewQuery}),reviews),
  forumReports:endpoint("GET","/api/me/forum/reports",z.object({query:reportQuery}),reports),
  forumAuthors:endpoint("GET","/api/me/forum/authors",z.object({query:z.object({page})}),authors),
  forumChange:endpoint("POST","/api/me/forum",z.object({body:forumAction}),z.object({id:id.nullable()})),
};
export type ForumAction = z.infer<typeof forumAction>;
export type ForumQuery = z.infer<typeof forumQuery>;
export type ReviewQuery = z.infer<typeof reviewQuery>;
export type ReportQuery = z.infer<typeof reportQuery>;
export type OwnReply = z.infer<typeof ownReply>;
export type ForumPost = z.infer<typeof post>;
export type ForumReview = z.infer<typeof review>;
export type ForumAuthor = z.infer<typeof author>;
export type ForumReport = z.infer<typeof report>;
export type ForumPosts = z.infer<typeof posts>;
export type ForumReviews = z.infer<typeof reviews>;
export type ForumReports = z.infer<typeof reports>;
export type ForumAuthors = z.infer<typeof authors>;
