import type { Context } from "hono";
import type { AccountService } from "../accounts/service.server.ts";
import type { PgDatabase } from "../database/postgres.ts";
import { AccountError } from "../accounts/errors.server.ts";
import type { CatalogItem } from "../accounts/library.server.ts";

export async function communityActor(service: AccountService, c: Context) {
  const {session,binding}=await service.player(c);
  if (c.req.header("x-wg-binding")!==binding) throw new AccountError(409,"IDENTITY_CHANGED");
  const userId=session.user.id;
  const profile=await service.profiles.readOwn(userId);
  const visible = (service as AccountService & {visibleCatalog?:(r:Request)=>Promise<CatalogItem[]>}).visibleCatalog;
  if (!visible && service.config.contentGate) throw new AccountError(503,"CATALOG_UNAVAILABLE");
  const works = visible ? await visible.call(service,c.req.raw) : await service.library.currentCatalog();
  return {uid:profile.uid,userId,admin:await service.admins.isAdmin(userId),works,published:profile.published};
}

export async function isBlocked(db:PgDatabase,a:string,b:string) {
  return !!await db.prepare(`SELECT 1 FROM wg_social_blocks
    WHERE (owner=$1 AND target=$2) OR (owner=$2 AND target=$1)`).get(a,b);
}

export async function enforceLimit(db:PgDatabase,uid:string,kind:string,maxPerMinute:number) {
  const item=await db.prepare(`INSERT INTO wg_social_limits AS l (uid,kind,period,hits)
    VALUES($1,$2,date_trunc('minute',now()),1)
    ON CONFLICT(uid,kind) DO UPDATE SET period=excluded.period,
    hits=CASE WHEN l.period=excluded.period THEN l.hits+1 ELSE 1 END RETURNING hits`).get(uid,kind);
  if (item!.hits>maxPerMinute) throw new AccountError(429,"CHAT_LIMIT");
}
