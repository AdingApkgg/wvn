import { z } from "zod";
import { endpoint } from "../endpoint.ts";

const uid = z.string().regex(/^[1-9]\d{0,18}$/);
const id = z.string().uuid();
const seq = z.number().int().positive().safe();
const text = z.string().trim().min(1).max(2000);
const reason = z.string().trim().min(1).max(400);
const target = { id };
const option = z.string().trim().min(1).max(60);
export const chatEmojis = ["👍", "❤️", "😂", "😮", "😢", "🎉"] as const;
const emoji = z.enum(chatEmojis);
export const chatAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("direct"), uid }).strict(),
  z.object({ action: z.literal("create"), title: z.string().trim().min(1).max(40), clientId: id }).strict(),
  z.object({ action: z.literal("invite"), ...target, uid }).strict(),
  z.object({ action: z.literal("remove"), ...target, uid }).strict(),
  z.object({ action: z.literal("accept"), ...target }).strict(),
  z.object({ action: z.literal("decline"), ...target }).strict(),
  z.object({ action: z.literal("leave"), ...target }).strict(),
  z.object({ action: z.literal("disband"), ...target }).strict(),
  z.object({ action: z.literal("mute"), ...target, muted: z.boolean() }).strict(),
  z.object({ action: z.literal("send"), ...target, text, clientId: id, spoiler: z.boolean(), replyTo: seq.optional() }).strict(),
  z.object({ action: z.literal("read"), ...target, seq }).strict(),
  z.object({ action: z.literal("recall"), ...target, seq }).strict(),
  z.object({ action: z.literal("react"), ...target, seq, emoji, active: z.boolean() }).strict(),
  z.object({ action: z.literal("poll"), ...target, question: z.string().trim().min(1).max(120),
    options: z.array(option).min(2).max(8), clientId: id, spoiler: z.boolean() }).strict(),
  z.object({ action: z.literal("vote"), ...target, seq, choice: z.number().int().min(0).max(7) }).strict(),
  z.object({ action: z.literal("closePoll"), ...target, seq }).strict(),
  z.object({ action: z.literal("report"), ...target, seq, reason }).strict(),
]);
const thread = z.object({
  id, group: z.boolean(), title: z.string(), owner: uid, ownerName: z.string(), muted: z.boolean(),
  state: z.enum(["invited", "waiting", "joined"]), unread: z.number(), updated: z.number(),
});
const history = z.object({
  members: z.array(z.object({ uid, name: z.string(), invited: z.boolean(), read: z.number(), blocked: z.boolean() })),
  messages: z.array(z.object({
    seq, sender: uid, name: z.string(), text: z.string().nullable(), spoiler: z.boolean(),
    sent: z.number(), canRecall: z.boolean(), moderated: z.boolean(),
    reply: z.object({ seq, name: z.string(), text: z.string().nullable(), spoiler: z.boolean() }).nullable(),
    reactions: z.array(z.object({ emoji, count: z.number(), mine: z.boolean() })),
    poll: z.object({
      options: z.array(z.object({ label: z.string(), votes: z.number() })),
      choice: z.number().nullable(), closed: z.boolean(),
    }).nullable(),
  })),
  more: z.boolean(),
});
const privacy = z.object({
  direct: z.boolean(), invites: z.boolean(), blocked: z.array(z.object({ uid, name: z.string() })),
});
export const chatPrivacyAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preferences"), direct: z.boolean().optional(), invites: z.boolean().optional() }).strict().refine(v=>v.direct!==undefined||v.invites!==undefined),
  z.object({ action: z.literal("block"), uid, blocked: z.boolean() }).strict(),
]);
export const reportScope = z.enum(["mine", "pending", "handled"]);
const outcome = z.enum(["dismissed", "removed"]);
export const chatReview = z.object({ report: seq, status: outcome, resolution: reason }).strict();
const report = z.object({
  id: seq, sender: uid, reason: z.string(), created: z.number(),
  status: z.enum(["pending", "dismissed", "removed"]), resolution: z.string().nullable(), reviewed: z.number().nullable(),
  evidence: z.object({
    body: z.string(), options: z.array(z.string()).nullable(), sent: z.number(), reviewer: uid.nullable(),
  }).nullable(),
});
export const chatContract = {
  chatList: endpoint("GET", "/api/me/chat", z.object({}), z.array(thread)),
  chatHistory: endpoint("GET", "/api/me/chat/{id}/messages", z.object({
    params: z.object({ id }), query: z.object({ before: z.string().regex(/^[1-9]\d{0,14}$/).optional() }).optional(),
  }), history),
  chatChange: endpoint("POST", "/api/me/chat", z.object({ body: chatAction }), z.object({ id })),
  chatPrivacy: endpoint("GET", "/api/me/chat/privacy", z.object({}), privacy),
  chatPrivacyChange: endpoint("POST", "/api/me/chat/privacy", z.object({ body: chatPrivacyAction }), privacy),
  chatReports: endpoint("GET", "/api/me/chat/reports", z.object({ query: z.object({
    scope: reportScope, before: z.string().regex(/^[1-9]\d{0,14}$/).optional(),
  }) }), z.object({ items: z.array(report), more: z.boolean() })),
  chatReview: endpoint("POST", "/api/me/chat/reports", z.object({ body: chatReview }), z.object({ ok: z.literal(true) })),
};
export type ChatThread = z.infer<typeof thread>;
export type ChatHistory = z.infer<typeof history>;
export type ChatMessage = ChatHistory["messages"][number];
export type ChatAction = z.infer<typeof chatAction>;
export type ChatPrivacy = z.infer<typeof privacy>;
export type ChatPrivacyAction = z.infer<typeof chatPrivacyAction>;
export type ChatReport = z.infer<typeof report>;
export type ChatReportScope = z.infer<typeof reportScope>;
export type ChatReview = z.infer<typeof chatReview>;
