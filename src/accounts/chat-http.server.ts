import { streamSSE } from "hono/streaming";
import type { Context } from "hono";
import { chatAction, chatContract, chatPrivacyAction, chatReview, reportScope } from "../api/contracts/chat.ts";
import { registerJsonRoute } from "../api/route.server.ts";
import type { AccountService } from "./service.server.ts";
import { AccountError } from "./errors.server.ts";
import { ChatSafety } from "./chat-social.server.ts";
import { ChatStore } from "./chat.server.ts";

type Listener = { wake: () => void; stop: () => void };

export function mountChat(service: AccountService) {
  const { app, player, profiles } = service;
  const store = new ChatStore(service.db);
  const safety = new ChatSafety(service.db);
  const listeners = new Map<string, Set<Listener>>();
  async function identity(c: Context, admin = false) {
    const { session, binding } = await player(c);
    if (c.req.header("x-wg-binding") !== binding) throw new AccountError(409, "IDENTITY_CHANGED");
    if (admin && !await service.admins.isAdmin(session.user.id)) throw new AccountError(403,"ADMIN_REQUIRED");
    return (await profiles.readOwn(session.user.id)).uid;
  }
  function wake(uids: string[]) {
    for (const uid of new Set(uids)) for (const listener of listeners.get(uid) ?? []) listener.wake();
  }
  registerJsonRoute(app, chatContract.chatPrivacy, async c => c.json(await safety.privacy(await identity(c))));
  registerJsonRoute(app, chatContract.chatPrivacyChange, async c => {
    const input = chatPrivacyAction.safeParse(await c.req.json());
    if (!input.success) throw new AccountError(400,"CHAT_INVALID");
    const {prefs,notify} = await safety.configure(await identity(c),input.data);
    wake(notify);
    return c.json(prefs);
  }, {invalidCode:"CHAT_INVALID"});
  registerJsonRoute(app, chatContract.chatReports, async c => {
    const scope = reportScope.parse(c.req.query("scope"));
    const uid = await identity(c,scope!=="mine");
    const before = c.req.query("before");
    return c.json(await safety.reports(uid,scope,before ? Number(before) : undefined));
  });
  registerJsonRoute(app, chatContract.chatReview, async c => {
    const input = chatReview.safeParse(await c.req.json());
    if (!input.success) throw new AccountError(400,"CHAT_INVALID");
    const notify = await service.db.transaction(async () => safety.review(await identity(c,true),input.data),
      {lock:"wvn:admin-roles"});
    wake(notify);
    return c.json({ok:true});
  }, {invalidCode:"CHAT_INVALID"});
  registerJsonRoute(app, chatContract.chatList, async c => c.json(await store.inbox(await identity(c))));
  registerJsonRoute(app, chatContract.chatHistory, async c => {
    const before = c.req.query("before");
    return c.json(await store.history(await identity(c), c.req.param("id")!, before ? Number(before) : undefined));
  });
  registerJsonRoute(app, chatContract.chatChange, async c => {
    const result = chatAction.safeParse(await c.req.json());
    if (!result.success) throw new AccountError(400,"CHAT_INVALID");
    const { id, notify } = await store.change(await identity(c),result.data);
    wake(notify);
    return c.json({ id });
  }, {invalidCode:"CHAT_INVALID"});

  // 只发失效提示，不推正文、标识或成员信息。重连和跨进程漏通知由客户端带绑定重新拉取。
  app.get("/api/me/chat/live", async c => {
    if (c.req.method !== "GET") return c.body(null,405);
    const { session } = await player(c);
    const uid = (await profiles.readOwn(session.user.id)).uid;
    const local = listeners.get(uid) ?? new Set<Listener>();
    if (local.size >= 6) throw new AccountError(429,"CHAT_LIMIT");
    c.header("X-Accel-Buffering","no");
    c.header("Cache-Control","private, no-store, no-transform");
    return streamSSE(c,async stream => {
      let active = true, changed = true;
      let wake: (()=>void) | undefined;
      const listener = {
        wake() { changed = true; wake?.(); },
        stop() { active = false; wake?.(); },
      };
      local.add(listener);
      listeners.set(uid,local);
      stream.onAbort(listener.stop);
      const deadline = Date.now() + 120_000;
      try {
        while (active && Date.now()<deadline) {
          const data = changed ? "changed" : "ping";
          changed = false;
          await stream.writeSSE({data});
          if (changed || !active) continue;
          await new Promise<void>(resolve => {
            const timer = setTimeout(resolve,20_000);
            wake = () => { clearTimeout(timer); resolve(); };
          });
          wake = undefined;
        }
      } finally {
        local.delete(listener);
        if (!local.size) listeners.delete(uid);
      }
    });
  });
  return () => { for (const group of listeners.values()) for (const listener of group) listener.stop(); };
}
