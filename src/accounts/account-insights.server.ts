import {accountInsightsContract} from '../api/contracts/account-insights.ts';
import {registerJsonRoute} from '../api/route.server.ts';
import type {AccountService} from './service.server.ts';
import {AccountError} from './errors.server.ts';
import {profileIdentity} from './saves.server.ts';
import type {PgDatabase} from '../database/postgres.ts';
export function deviceName(agent:string|null) {
 const ua=agent??'';
 const browser=/Edg\//.test(ua)?'Edge':/Firefox\//.test(ua)?'Firefox':/CriOS|Chrome\//.test(ua)?'Chrome':/Safari\//.test(ua)?'Safari':'未知浏览器';
 const system=/iPhone|iPad/.test(ua)?'iOS':/Android/.test(ua)?'Android':/Windows/.test(ua)?'Windows':/Macintosh|Mac OS/.test(ua)?'macOS':/Linux/.test(ua)?'Linux':'未知系统';
 return `${browser} · ${system}`;
}
export async function recordAccountActivity(db:PgDatabase,userId:string,sessionId:string,now=Date.now()) {
 const current=await db.prepare('SELECT last_active_at FROM wg_account_activity WHERE session_id=$1 AND user_id=$2').get(sessionId,userId);
 // ON CONFLICT 的 WHERE 为假仍会锁行；一分钟内的普通读取不能进入写入路径。
 if(current&&Number(current.last_active_at)>=now-60000)return;
 await db.prepare(`INSERT INTO wg_account_activity(session_id,user_id,last_active_at) VALUES($1,$2,$3)
 ON CONFLICT(session_id) DO UPDATE SET last_active_at=excluded.last_active_at WHERE wg_account_activity.last_active_at<$3-60000`).run(sessionId,userId,now);
}
export async function readAccountInsights(service:AccountService,userId:string,sessionId:string) {
 const {db}=service;
 const codes=await db.prepare(`SELECT a.code_group,count(c.hash) FILTER(WHERE c.used_at IS NULL) AS remaining,
 (f.code_group=a.code_group AND f.code_group<>'') AS saved FROM wg_account a LEFT JOIN wg_recovery_codes c ON c.user_id=a.user_id
 LEFT JOIN wg_recovery_confirmations f ON f.user_id=a.user_id WHERE a.user_id=$1 GROUP BY a.code_group,f.code_group`).get(userId);
 const devices=await db.prepare(`SELECT s.id,s."userAgent",s."createdAt",a.last_active_at FROM session s LEFT JOIN wg_account_activity a ON a.session_id=s.id
 WHERE s."userId"=$1 AND s."expiresAt">now() AND s."createdAt">$2 ORDER BY s."createdAt" DESC LIMIT 50`).all(userId,new Date(Date.now()-90*86400_000));
 const usage=service.saves?await db.prepare(`SELECT
 (SELECT COALESCE(sum(bytes),0) FROM wg_save_blobs b WHERE b.owner=$1 AND EXISTS(SELECT 1 FROM wg_save_refs r WHERE r.owner=b.owner AND r.hash=b.hash)) AS used,
 (SELECT COALESCE(sum(total),0) FROM wg_save_uploads WHERE owner=$1 AND result IS NULL AND expires>$2) AS reserved`).get(userId,Date.now()):null;
 const profiles=service.saves?await db.prepare(`SELECT p.id,p.version_id,r.created,
 (SELECT count(*) FROM wg_save_revisions c WHERE c.owner=p.owner AND c.profile=p.id AND c.conflict=1 AND c.id IS DISTINCT FROM p.head) AS conflicts
 FROM wg_save_profiles p LEFT JOIN wg_save_revisions r ON r.id=p.head AND r.owner=p.owner
 WHERE p.owner=$1 AND p.deleted=0 ORDER BY r.created DESC NULLS LAST`).all(userId):[];
 return {
 recovery:{remaining:Number(codes?.remaining??0),group:String(codes?.code_group??''),saved:Boolean(codes?.saved)},
 devices:devices.map(d=>({id:String(d.id),name:deviceName(d.userAgent as string|null),current:d.id===sessionId,createdAt:new Date(d.createdAt as string).getTime(),lastActiveAt:d.last_active_at==null?null:Number(d.last_active_at)})),
 saves:{enabled:!!service.saves,usedBytes:Number(usage?.used??0),reservedBytes:Number(usage?.reserved??0),quotaBytes:512*1024**2,
 profiles:profiles.map(p=>({id:String(p.id),...profileIdentity(String(p.version_id)),backedUpAt:p.created==null?null:Number(p.created),conflictCopies:Number(p.conflicts)}))},
 };
}
export function mountAccountInsights(service:AccountService) {
 const {app,db,player}=service;
 registerJsonRoute(app,accountInsightsContract.accountInsights,async c=>{const {session}=await player(c);return c.json(await readAccountInsights(service,session.user.id,session.session.id))});
 registerJsonRoute(app,accountInsightsContract.recoveryConfirm,async (c, requestInput) =>{
  const {session}=await player(c,true),{group}=requestInput.body;
  await db.transaction(async()=>{
   const state=await db.prepare('SELECT code_group FROM wg_account WHERE user_id=$1 FOR UPDATE').get(session.user.id);
   if(!group||state?.code_group!==group)throw new AccountError(409,'RECOVERY_GROUP_CHANGED');
   await db.prepare(`INSERT INTO wg_recovery_confirmations VALUES($1,$2,$3) ON CONFLICT(user_id) DO UPDATE SET code_group=excluded.code_group,confirmed_at=excluded.confirmed_at`).run(session.user.id,group,Date.now());
  },{lock:'wvn:account-write'});
  return c.json({ok:true as const});
 });
 registerJsonRoute(app,accountInsightsContract.revokeOtherDevices,async c=>{
  const {session}=await player(c,true);
  await db.prepare('DELETE FROM session WHERE "userId"=$1 AND id<>$2').run(session.user.id,session.session.id);
  return c.json({ok:true as const});
 });
}
