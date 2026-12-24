import { randomUUID } from "node:crypto";
import type { AccountService } from "../accounts/service.server.ts";
import { AccountError } from "../accounts/errors.server.ts";
import type { PgDatabase } from "../database/postgres.ts";
import {
  forumContract, forumAction, forumQuery, reviewQuery, reportQuery, type ForumAction,
} from "../api/contracts/forum.ts";
import { registerJsonRoute } from "../api/route.server.ts";
import { communityActor, enforceLimit, isBlocked } from "./base.server.ts";
import { type Actor, authors, checkWork, posts, reports, reviews, unavailable } from "./forum-read.server.ts";

function conflict():never { throw new AccountError(409,"COMMUNITY_CONFLICT"); }
function needPublic(actor:Actor) {
  if(!actor.published) throw new AccountError(403,"PROFILE_REQUIRED");
}
async function checkAuthor(db:PgDatabase, actor:Actor, uid:string) {
  if(uid===actor.uid) return;
  if(!await db.prepare("SELECT 1 FROM wg_public_profiles WHERE uid=$1 AND published FOR SHARE").get(uid)
    || await isBlocked(db,actor.uid,uid)) unavailable();
}

// 锁定当前内容和主题并重新检查权限。回复不能借一个有效主题去引用另一帖或屏蔽对象。
async function target(db:PgDatabase, actor:Actor, id:string, kind:"post"|"review") {
  const row = kind==="post" ? await db.prepare(`
    SELECT p.uid::text AS author,t.uid::text AS owner,p.title,p.body,p.spoiler,p.revision,p.work,p.root,p.quoted
    FROM wg_forum_posts p JOIN wg_forum_posts t ON t.id=COALESCE(p.root,p.id)
    WHERE p.id=$1 AND NOT p.hidden AND NOT p.deleted AND NOT t.hidden AND NOT t.deleted FOR UPDATE OF t,p`).get(id)
    : await db.prepare(`SELECT uid::text AS author,body,score,recommended,spoiler,revision,work
      FROM wg_forum_reviews WHERE id=$1 AND NOT hidden AND NOT deleted FOR UPDATE`).get(id);
  if(!row) unavailable();
  checkWork(actor,row.work);
  await checkAuthor(db,actor,row.author);
  if(row.owner && row.owner!==row.author) await checkAuthor(db,actor,row.owner);
  return row;
}

async function createPost(db:PgDatabase, actor:Actor, action:Extract<ForumAction,{action:"topic"|"reply"}>) {
  needPublic(actor);
  let work:string|null, root:string|null=null, title:string|null=null, quote:string|null=null;
  if(action.action==="topic") {
    work=action.work;
    checkWork(actor,work);
    title=action.title;
  } else {
    const parent = await target(db,actor,action.topic,"post");
    if(parent.root) unavailable();
    root=action.topic;
    work=parent.work;
    quote=action.quote;
    if(quote && quote!==root && (await target(db,actor,quote,"post")).root!==root) unavailable();
  }
  const inserted=await db.prepare(`INSERT INTO wg_forum_posts(id,uid,nonce,root,quoted,work,title,body,spoiler)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(uid,nonce) DO NOTHING RETURNING id`)
    .get(randomUUID(),actor.uid,action.clientId,root,quote,work,title,action.body,action.spoiler);
  if(inserted) return inserted.id;
  const prev=await db.prepare(`SELECT id,root,quoted,work,title,body,spoiler FROM wg_forum_posts
    WHERE uid=$1 AND nonce=$2 AND NOT deleted AND NOT hidden`).get(actor.uid,action.clientId);
  if(!prev || prev.root!==root || prev.quoted!==quote || prev.work!==work || prev.title!==title ||
    prev.body!==action.body || prev.spoiler!==action.spoiler) conflict();
  return prev.id;
}

async function saveReview(db:PgDatabase, actor:Actor, action:Extract<ForumAction,{action:"review"}>) {
  needPublic(actor);
  checkWork(actor,action.work);
  const {work,score,recommended,body,spoiler,revision} = action;
  // 空行不能锁定。新建时先竞争唯一键，若已存在则在新语句中锁定并核对已提交的版本。
  if(revision===0){
    const inserted=await db.prepare(`INSERT INTO wg_forum_reviews(id,uid,work,score,recommended,body,spoiler)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(uid,work) DO NOTHING RETURNING id`)
      .get(randomUUID(),actor.uid,work,score,recommended,body,spoiler);
    if(inserted) return inserted.id;
  }
  const prev=await db.prepare(`SELECT id,score,recommended,body,spoiler,revision,hidden,deleted
    FROM wg_forum_reviews WHERE uid=$1 AND work=$2 FOR UPDATE`).get(actor.uid,work);
  if(prev?.hidden) unavailable();
  if(prev && !prev.deleted && prev.score===score && prev.recommended===recommended &&
    prev.body===body && prev.spoiler===spoiler && (prev.revision===revision+1 || prev.revision===revision)) return prev.id;
  if(!prev || prev.revision!==revision) conflict();
  await db.prepare(`UPDATE wg_forum_reviews SET score=$2,recommended=$3,body=$4,spoiler=$5,
    created=CASE WHEN deleted THEN now() ELSE created END,deleted=false,revision=revision+1,updated=now()
    WHERE id=$1`).run(prev.id,score,recommended,body,spoiler);
  return prev.id;
}

async function moderate(db:PgDatabase, actor:Actor, action:Extract<ForumAction,{action:"moderate"}>) {
  if(!actor.admin) throw new AccountError(403,"ADMIN_REQUIRED");
  const report=await db.prepare(`SELECT author::text AS author,reporter::text AS reporter,status,resolution,
    target,work,kind,revision FROM wg_forum_reports WHERE id=$1 FOR UPDATE`).get(action.id);
  if(!report) unavailable();
  checkWork(actor,report.work);
  if(report.author===actor.uid || report.reporter===actor.uid) throw new AccountError(403,"FORUM_REVIEW_CONFLICT");
  if(report.status!=="pending"){
    if(report.status===action.status && report.resolution===action.resolution) return action.id;
    conflict();
  }
  if(action.status==="removed") {
    const table=report.kind==="post"?"wg_forum_posts":"wg_forum_reviews";
    // 明确指定被举报的版本，避免按旧快照下架新内容。
    const removed=await db.prepare(`UPDATE ${table} SET hidden=true,updated=now(),revision=revision+1
      WHERE id=$1 AND revision=$2 AND NOT deleted AND NOT hidden`).run(report.target,report.revision);
    if(!removed.changes) conflict();
  }
  await db.prepare(`UPDATE wg_forum_reports SET status=$2,resolution=$3,reviewed=now(),reviewer=$4 WHERE id=$1`)
    .run(action.id,action.status,action.resolution,actor.uid);
  return action.id;
}

async function change(db:PgDatabase, actor:Actor, action:ForumAction):Promise<string|null> {
  const {uid}=actor;
  switch(action.action) {
    case "topic": case "reply": return createPost(db,actor,action);
    case "review": return saveReview(db,actor,action);
    case "moderate": return moderate(db,actor,action);
    case "progress":
      checkWork(actor,action.work);
      if(action.status) await db.prepare(`INSERT INTO wg_forum_progress(uid,work,status) VALUES($1,$2,$3)
        ON CONFLICT(uid,work) DO UPDATE SET status=excluded.status`).run(uid,action.work,action.status);
      else await db.prepare("DELETE FROM wg_forum_progress WHERE uid=$1 AND work=$2").run(uid,action.work);
      return null;
    case "follow":
      if(action.enabled) {
        if(action.uid===uid) unavailable();
        await checkAuthor(db,actor,action.uid);
        await db.prepare("INSERT INTO wg_forum_follows(owner,target) VALUES($1,$2) ON CONFLICT DO NOTHING").run(uid,action.uid);
      } else await db.prepare("DELETE FROM wg_forum_follows WHERE owner=$1 AND target=$2").run(uid,action.uid);
      return null;
    case "like":
      if(action.enabled){
        const post=await target(db,actor,action.id,"post");
        if(post.author===uid) unavailable();
        await db.prepare("INSERT INTO wg_forum_likes(uid,post) VALUES($1,$2) ON CONFLICT DO NOTHING").run(uid,action.id);
      } else await db.prepare("DELETE FROM wg_forum_likes WHERE uid=$1 AND post=$2").run(uid,action.id);
      return action.id;
    case "edit": {
      needPublic(actor);
      const post=await target(db,actor,action.id,"post");
      if(post.author!==uid) unavailable();
      if((action.title===null)!==(post.root!==null)) throw new AccountError(400,"FORUM_INVALID");
      if(post.title===action.title && post.body===action.body && post.spoiler===action.spoiler &&
        (post.revision===action.revision || post.revision===action.revision+1)) return action.id;
      if(post.revision!==action.revision) conflict();
      await db.prepare(`UPDATE wg_forum_posts SET title=$2,body=$3,spoiler=$4,revision=revision+1,
        updated=now() WHERE id=$1`).run(action.id,action.title,action.body,action.spoiler);
      return action.id;
    }
    case "delete": {
      const post=action.kind==="post", table=post?"wg_forum_posts":"wg_forum_reviews";
      const own=await db.prepare(`SELECT revision,work,deleted FROM ${table} WHERE uid=$1 AND id=$2 FOR UPDATE`)
        .get(uid,action.id);
      if(!own) unavailable();
      checkWork(actor,own.work);
      if(own.deleted) return action.id;
      if(own.revision!==action.revision) conflict();
      const clear=post ? "title=CASE WHEN root IS NULL THEN '' ELSE NULL END,quoted=NULL" : "score=NULL,recommended=NULL";
      await db.prepare(`UPDATE ${table} SET ${clear},body='',spoiler=false,deleted=true,updated=now(),
        revision=revision+1 WHERE id=$1`).run(action.id);
      return action.id;
    }
    case "report": {
      const item=await target(db,actor,action.id,action.kind);
      if(item.author===uid) unavailable();
      if(item.revision!==action.revision) conflict();
      const evidence={title:item.title??null,body:item.body,spoiler:item.spoiler,
        score:item.score??null,recommended:item.recommended??null};
      const report=await db.prepare(`INSERT INTO wg_forum_reports(id,reporter,author,kind,target,revision,work,evidence,reason)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)
        ON CONFLICT(reporter,kind,target,revision) DO UPDATE SET target=excluded.target
        WHERE wg_forum_reports.reason=excluded.reason RETURNING id`)
        .get(randomUUID(),uid,item.author,action.kind,action.id,item.revision,item.work,JSON.stringify(evidence),action.reason);
      return report?.id??conflict();
    }
  }
}

export function mountForum(service:AccountService) {
  const {app,db}=service;
  registerJsonRoute(app,forumContract.forumPosts,async c=>
    c.json(await posts(db,await communityActor(service,c),forumQuery.parse(c.req.query()))));
  registerJsonRoute(app,forumContract.forumReviews,async c=>
    c.json(await reviews(db,await communityActor(service,c),reviewQuery.parse(c.req.query()))));
  registerJsonRoute(app,forumContract.forumAuthors,async c=>
    c.json(await authors(db,(await communityActor(service,c)).uid,c.req.query("page"))));
  registerJsonRoute(app,forumContract.forumReports,async c=>
    c.json(await reports(db,await communityActor(service,c),reportQuery.parse(c.req.query()))));
  registerJsonRoute(app,forumContract.forumChange,async c=>{
    const action=forumAction.parse(await c.req.json());
    const actor=await communityActor(service,c);
    const type=action.action;
    const category=type==="topic"||type==="reply"||type==="edit"||type==="review" ? "publish" :
      type==="report" ? "report" : "action";
    await enforceLimit(db,actor.uid,"forum-"+category,category==="publish"?20:category==="report"?8:60);
    const id=await db.transaction(async()=>{
      if(type==="moderate") actor.admin=await service.admins.isAdmin(actor.userId);
      return change(db,actor,action);
    },type==="moderate"?{lock:"wvn:admin-roles"}:undefined);
    return c.json({id});
  },{invalidCode:"FORUM_INVALID"});
}
