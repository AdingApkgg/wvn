import type { PgDatabase, PgRow } from "../database/postgres.ts";
import { AccountError } from "../accounts/errors.server.ts";
import {
  forumPageSize, reviewThreshold,
  type ForumPost, type ForumPosts, type ForumQuery, type ForumReview, type ReviewQuery, type ReportQuery,
} from "../api/contracts/forum.ts";
import type { communityActor } from "./base.server.ts";

export type Actor = Awaited<ReturnType<typeof communityActor>>;
export function unavailable(): never { throw new AccountError(404,"COMMUNITY_UNAVAILABLE"); }
export function checkWork(actor:Actor, work:string|null|undefined) {
  if(work && !actor.works.some(w => w.id === work)) unavailable();
}
const offset = (page?:string) => (Number(page ?? 1)-1)*forumPageSize;
const allowed = (uid:string, other="$1") => `NOT EXISTS (SELECT 1 FROM wg_social_blocks b WHERE
  (b.owner=${uid} AND b.target=${other}) OR (b.target=${uid} AND b.owner=${other}))`;
const follows = (uid:string) => `EXISTS(SELECT 1 FROM wg_forum_follows WHERE owner=$1 AND target=${uid})`;
const info = (r:PgRow) => ({
  id:r.id,author:{uid:String(r.author),name:r.name,following:r.following},
  revision:r.revision,body:r.body,spoiler:r.spoiler,work:r.work,
  created:r.created.getTime(),updated:r.updated.getTime(),
});

// 先投影本次能看到的主题和回复。被屏蔽的回复不能影响搜索、页码、活跃时间和引用。
export async function posts(db:PgDatabase, actor:Actor, query:ForumQuery) {
  checkWork(actor,query.work);
  const order = query.topic ? "(root IS NULL) DESC, created, id"
    : query.sort==="likes" ? "likes DESC,created DESC,id"
    : query.sort==="new" ? "created DESC,id" : "activity DESC,id";
  const rows = await db.prepare(`WITH visible AS (
    SELECT p.*,t.title AS subject,p.uid::text AS author,u.name,${follows("p.uid")} AS following,
      row_number() OVER(PARTITION BY p.root ORDER BY p.created,p.id) AS reply_index
    FROM wg_forum_posts p JOIN wg_forum_posts t ON t.id=COALESCE(p.root,p.id)
    JOIN wg_public_profiles tp ON tp.uid=t.uid JOIN wg_public_profiles pp ON pp.uid=p.uid
    JOIN "user" u ON u.id=pp.user_id
    WHERE NOT p.deleted AND NOT p.hidden AND NOT t.deleted AND NOT t.hidden
      AND (tp.published OR t.uid=$1) AND (pp.published OR p.uid=$1)
      AND ${allowed("p.uid")} AND ${allowed("t.uid")}
      AND (p.work IS NULL OR p.work=ANY($2::text[]))
      AND ($3::uuid IS NULL OR t.id=$3) AND ($4::text IS NULL OR p.work=$4)
  ), stats AS (
    SELECT root,count(*) AS replies,max(created) AS last_reply FROM visible WHERE root IS NOT NULL GROUP BY root
  ), candidates AS (
    SELECT p.id,p.root,p.created,p.revision,p.body,false AS for_removal,
      COALESCE(s.replies,0) AS replies,greatest(p.created,s.last_reply) AS activity,
      (SELECT count(*) FROM wg_forum_likes l WHERE l.post=p.id
        AND ${allowed("l.uid")} AND ${allowed("l.uid","p.uid")}) AS likes
    FROM visible p LEFT JOIN stats s ON s.root=p.id
    WHERE $3::uuid IS NOT NULL OR (
      (($5='all' AND p.root IS NULL) OR ($5='following' AND p.following) OR ($5='mine' AND p.uid=$1))
      AND ($6='' OR strpos(lower(p.subject||' '||p.name||' '||p.body),lower($6))>0 OR
        p.id IN (SELECT root FROM visible WHERE root IS NOT NULL AND strpos(lower(name||' '||body),lower($6))>0))
    )
    UNION ALL
    -- 原主题不可见时，作者仍能从「我的发布」撤回回复。不参与搜索，不带出主题或引用。
    SELECT p.id,NULL::uuid,p.created,p.revision,p.body,true,0,p.created,0
    FROM wg_forum_posts p
    WHERE $5='mine' AND $3::uuid IS NULL AND $6='' AND p.uid=$1 AND p.root IS NOT NULL
      AND NOT p.deleted AND NOT p.hidden AND (p.work IS NULL OR p.work=ANY($2::text[]))
      AND ($4::text IS NULL OR p.work=$4) AND NOT EXISTS(SELECT 1 FROM visible v WHERE v.id=p.id)
  ), ordered AS (
    SELECT *,row_number() OVER(ORDER BY ${order}) - CASE WHEN $3::uuid IS NULL THEN 0 ELSE 1 END AS pos
    FROM candidates
  )
  SELECT n.total,p.id,p.for_removal,v.author,v.name,v.following,p.revision,p.body,v.spoiler,v.work,p.created,v.updated,
    p.root,v.subject,p.replies,p.activity,p.likes,v.reply_index,q.name AS quoted_name,q.body AS quoted_body,q.spoiler AS quoted_spoiler,
    EXISTS(SELECT 1 FROM wg_forum_likes WHERE post=p.id AND uid=$1) AS liked
  FROM (SELECT count(*) FILTER(WHERE pos>0) AS total FROM ordered) n
  LEFT JOIN ordered p ON p.pos=0 OR p.pos BETWEEN $7::bigint+1 AND $7+${forumPageSize}
  LEFT JOIN visible v ON v.id=p.id AND NOT p.for_removal
  LEFT JOIN visible q ON q.id=v.quoted AND COALESCE(q.root,q.id)=p.root
  ORDER BY p.pos`).all(actor.uid,actor.works.map(w=>w.id),query.topic??null,query.work??null,
    query.feed??"all",query.search??"",offset(query.page));
  const asPost = (r:PgRow):ForumPost=>({
    ...info(r),root:r.root,title:r.subject,replies:r.replies,activity:r.activity.getTime(),likes:r.likes,
    liked:r.liked,replyPage:r.root ? Math.ceil(r.reply_index/forumPageSize) : 1,
    quote:r.quoted_body==null ? null : {name:r.quoted_name,body:r.quoted_body,spoiler:r.quoted_spoiler},
  });
  const total=rows[0].total;
  const topic = query.topic ? (rows[0].id===query.topic.toLowerCase()?asPost(rows.shift()!):unavailable()) : null;
  const items:ForumPosts["rows"]=rows.filter(r=>r.id).map(r=>r.for_removal?
    {id:r.id,revision:r.revision,created:r.created.getTime(),body:r.body}:asPost(r));
  return {topic,rows:items,total};
}

const asReview = (r:PgRow):ForumReview => ({...info(r),score:r.score,recommended:r.recommended});
export async function reviews(db:PgDatabase, actor:Actor, query:ReviewQuery) {
  checkWork(actor,query.work);
  const {uid} = actor;
  const order = query.sort==="high" ? "score DESC," : query.sort==="low" ? "score," : "";
  // 样本来自当前可见的整部作品，不因关键词、关注筛选或翻页变化。
  const rows = await db.prepare(`WITH visible AS (
    SELECT r.*,r.uid::text AS author,u.name,${follows("r.uid")} AS following
    FROM wg_forum_reviews r JOIN wg_public_profiles p ON p.uid=r.uid AND p.published
    JOIN "user" u ON u.id=p.user_id
    WHERE NOT r.deleted AND NOT r.hidden AND ${allowed("r.uid")}
      AND r.work=ANY($2::text[]) AND ($3::text IS NULL OR r.work=$3)
  ), filtered AS (
    SELECT * FROM visible WHERE ($4='all' OR ($4='following' AND following) OR ($4='mine' AND uid=$1))
      AND strpos(lower(name||' '||body),lower($5))>0
  ), slice AS (
    SELECT * FROM filtered ORDER BY ${order}created DESC,id LIMIT ${forumPageSize} OFFSET $6
  )
  SELECT n.*,r.id,r.author,r.name,r.following,r.revision,r.body,r.spoiler,r.work,r.created,r.updated,r.score,r.recommended FROM (
    SELECT (SELECT count(*) FROM filtered) AS total,count(*) AS samples,
      count(*) FILTER(WHERE recommended) AS yes,round(avg(score),1)::float8 AS average FROM visible
  ) n LEFT JOIN slice r ON true ORDER BY ${order}created DESC,id`)
    .all(uid,actor.works.map(w=>w.id),query.work??null,query.feed??"all",query.search??"",offset(query.page));
  const own = query.work ? await db.prepare(`SELECT r.id,r.work,r.body,r.spoiler,r.revision,r.created,r.updated,r.score,r.recommended,r.deleted,r.hidden,
    p.uid::text AS author,u.name,false AS following,g.status
    FROM wg_public_profiles p JOIN "user" u ON u.id=p.user_id
    LEFT JOIN wg_forum_reviews r ON r.uid=p.uid AND r.work=$2
    LEFT JOIN wg_forum_progress g ON g.uid=p.uid AND g.work=$2 WHERE p.uid=$1`).get(uid,query.work) : undefined;
  const {total,samples,yes,average} = rows[0];
  return {
    rows:rows.filter(r=>r.id).map(asReview),total,
    summary:query.work ? {count:samples,recommended:samples>=reviewThreshold ? yes : null,
      average:samples>=reviewThreshold ? average : null} : null,
    mine:own?.id && !own.deleted && !own.hidden ? asReview(own) : null,
    status:own?.status??null,revision:own?.revision??0,hidden:own?.hidden??false,
  };
}

export async function authors(db:PgDatabase, uid:string, page?:string) {
  const rows = await db.prepare(`WITH visible AS (
    SELECT f.target::text AS author,u.name,f.created FROM wg_forum_follows f
    JOIN wg_public_profiles p ON p.uid=f.target JOIN "user" u ON u.id=p.user_id
    WHERE f.owner=$1 AND p.published AND ${allowed("f.target")}
  )
  SELECT n.total,v.* FROM (SELECT count(*) AS total FROM visible) n
  LEFT JOIN (SELECT * FROM visible ORDER BY created DESC,author LIMIT ${forumPageSize} OFFSET $2) v
    ON true ORDER BY created DESC,author`).all(uid,offset(page));
  return {total:rows[0].total,rows:rows.filter(r=>r.author).map(r=>({uid:r.author,name:r.name,following:true}))};
}

export async function reports(db:PgDatabase, actor:Actor, query:ReportQuery) {
  const mine = query.scope==="mine";
  if(!mine && !actor.admin) throw new AccountError(403,"ADMIN_REQUIRED");
  const rows = await db.prepare(`WITH eligible AS (
    SELECT * FROM wg_forum_reports WHERE (work IS NULL OR work=ANY($2::text[]))
      AND (($3='mine' AND reporter=$1) OR ($3='pending' AND status='pending') OR
        ($3='handled' AND status<>'pending'))
  ), slice AS (
    SELECT * FROM eligible ORDER BY created DESC,id LIMIT ${forumPageSize} OFFSET $4
  )
  SELECT n.total,s.id,s.kind,s.work,s.reason,s.created,s.status,s.resolution,s.reviewed,s.evidence,s.revision,
    s.author::text AS author_uid,s.reviewer::text AS reviewer_uid,
    COALESCE(p.revision,r.revision) IS DISTINCT FROM s.revision AS changed
  FROM (SELECT count(*) AS total FROM eligible) n LEFT JOIN slice s ON true
  LEFT JOIN wg_forum_posts p ON s.kind='post' AND p.id=s.target
  LEFT JOIN wg_forum_reviews r ON s.kind='review' AND r.id=s.target ORDER BY s.created DESC,s.id`)
    .all(actor.uid,actor.works.map(w=>w.id),query.scope,offset(query.page));
  return {total:rows[0].total,rows:rows.filter(r=>r.id).map(r=>({
    id:r.id,kind:r.kind,work:r.work,reason:r.reason,created:r.created.getTime(),
    status:r.status,resolution:r.resolution,reviewed:r.reviewed?.getTime()??null,
    evidence:mine?null:{...r.evidence,spoiler:r.evidence.spoiler??null,uid:r.author_uid,revision:r.revision,changed:r.changed,reviewer:r.reviewer_uid},
  }))};
}
