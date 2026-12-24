import type {AccountService} from "../accounts/service.server.ts";
import {AccountError} from "../accounts/errors.server.ts";
import {registerJsonRoute} from "../api/route.server.ts";
import {communityContract as routes,communityAction,type SocialList} from "../api/contracts/community.ts";
import {communityActor,enforceLimit} from "./base.server.ts";
import {readerBoard,checkIn,achievements} from "./readers.server.ts";

const unavailable=():never=>{throw new AccountError(404,"COMMUNITY_UNAVAILABLE")};
const conflict=():never=>{throw new AccountError(409,"COMMUNITY_CONFLICT")};
type Actor=Awaited<ReturnType<typeof communityActor>>;

export function mountCommunity(service:AccountService){
  const {db,app}=service;
  // 使用已审核版本号作为读标。只有本次请求可见的条目能触发提醒或被确认。
  async function changes(works:Actor["works"]){
    if(!works.length)return [];
    const rows=await db.prepare(`SELECT id,revision,work,version,kind FROM wg_guide_entries
      WHERE revision>0 AND kind IN ('language','tags') AND work=ANY($1::text[])
        AND version=ANY($2::text[]) ORDER BY updated DESC,id`).all(works.map(w=>w.id),works.flatMap(w=>w.versions.map(v=>v.id)));
    return rows.filter(r=>works.some(w=>w.id===r.work&&w.versions.some(v=>v.id===r.version)))
      .map(r=>({key:"revision:"+r.id+":"+r.revision,work:r.work,version:r.version,kind:r.kind}));
  }
  async function lists({uid,works}:Actor,id:string|null,filter:string,query:string,page:number){
    const ids=works.map(w=>w.id);
    // 先用当前浏览者可见的作品重算书单，再过滤、统计、分页。不能编辑含隐藏条目的书单。
    const sql=`WITH permitted AS (
      SELECT l.*,u.name, p.published AS public_profile FROM wg_book_lists l
      JOIN wg_public_profiles p ON p.uid=l.owner JOIN "user" u ON u.id=p.user_id
      WHERE (l.owner=$1 OR (p.published AND l.published AND NOT EXISTS
        (SELECT 1 FROM wg_social_blocks b WHERE (b.owner=$1 AND b.target=l.owner) OR (b.owner=l.owner AND b.target=$1))))
        AND ($2::uuid IS NULL OR l.id=$2) AND ($3='all' OR ($3='mine' AND l.owner=$1) OR
          ($3='starred' AND EXISTS(SELECT 1 FROM wg_book_stars WHERE list_id=l.id AND uid=$1)))
        AND strpos(lower(l.title||' '||u.name),lower($4))>0
        AND ((l.owner=$1 AND $3='mine') OR EXISTS(SELECT 1 FROM wg_book_picks WHERE list_id=l.id AND work=ANY($5::text[])))
    ), slice AS (
      SELECT * FROM permitted ORDER BY updated DESC,id LIMIT 12 OFFSET $6
    )
    SELECT (SELECT count(*) FROM permitted) AS total,l.id,l.owner::text AS owner,l.name,l.title,l.intro,
      l.revision,l.updated,l.published,
      (SELECT count(*) FROM wg_book_stars st WHERE st.list_id=l.id AND NOT EXISTS
        (SELECT 1 FROM wg_social_blocks b WHERE (b.owner IN($1,l.owner) AND b.target=st.uid)
          OR (b.target IN($1,l.owner) AND b.owner=st.uid))) AS stars,
      EXISTS(SELECT 1 FROM wg_book_stars WHERE list_id=l.id AND uid=$1) AS starred,
      NOT EXISTS(SELECT 1 FROM wg_book_picks WHERE list_id=l.id AND NOT(work=ANY($5::text[]))) AS complete,
      (SELECT jsonb_agg(jsonb_build_object('work',work,'note',note) ORDER BY position)
        FROM wg_book_picks WHERE list_id=l.id AND work=ANY($5::text[])) AS picks
    FROM (VALUES(1)) n(i) LEFT JOIN slice l ON true ORDER BY updated DESC,l.id`;
    const rows=await db.prepare(sql).all(uid,id,filter,query,ids,(page-1)*12);
    const items:SocialList[]=rows.filter(r=>r.id).map(r=>({
      id:r.id,owner:r.owner,name:r.name,title:r.title,intro:r.intro,revision:r.revision,
      updated:r.updated.getTime(),published:r.published,picks:r.picks??[],stars:r.stars,
      starred:r.starred,editable:r.owner===uid && r.complete
    }));
    return {rows:items,total:Number(rows[0].total)};
  }

  registerJsonRoute(app,routes.communityHome,async c=>{
    const {uid,userId,published,works,admin}=await communityActor(service,c);
    const watch=new Map((await db.prepare("SELECT work,seen FROM wg_community_updates WHERE uid=$1").all(uid))
      .map(r=>[r.work,new Set<string>(r.seen)]));
    const shelf=new Set((await db.prepare(`SELECT work_id FROM wg_library WHERE user_id=$1
      UNION SELECT work_id FROM wg_work_reactions WHERE user_id=$1 AND kind='favorite'`).all(userId)).map(r=>r.work_id));
    const optedIn=!!await db.prepare("SELECT 1 FROM wg_reader_board WHERE uid=$1").get(uid);
    const pending=(await changes(works.filter(w=>watch.has(w.id)))).filter(row=>!watch.get(row.work)?.has(row.key));
    return c.json({changes:pending,works,published,admin,optedIn,shelf:works.filter(w=>shelf.has(w.id)).map(w=>w.id),
      following:works.filter(w=>watch.has(w.id)).map(w=>w.id),
      updates:works.filter(w=>watch.has(w.id)&&(w.versions.some(v=>!watch.get(w.id)!.has(v.id))||pending.some(row=>row.work===w.id))).map(w=>w.id)});
  });
  registerJsonRoute(app,routes.communityLists,async c=>{
    const actor=await communityActor(service,c);
    return c.json(await lists(actor,c.req.query("id")||null,c.req.query("filter")||"all",
      (c.req.query("search")||"").trim(),Number(c.req.query("page")||1)));
  });
  registerJsonRoute(app,routes.communityProgress,async c=>{
    const actor=await communityActor(service,c);
    return c.json(await achievements(db,actor.uid,actor.works));
  });
  registerJsonRoute(app,routes.communityBoard,async c=>{
    const actor=await communityActor(service,c);
    return c.json(await readerBoard(db,actor.uid,actor.works,c.req.query("metric")!,c.req.query("period")==="month",Number(c.req.query("page"))));
  });
  registerJsonRoute(app,routes.communityChange,async c=>{
    const actor=await communityActor(service,c), {uid,published,works}=actor;
    const action=communityAction.parse(await c.req.json());
    const needPublic=async()=>{if(!published||!await db.prepare("SELECT 1 FROM wg_public_profiles WHERE uid=$1 AND published FOR SHARE").get(uid))throw new AccountError(403,"PROFILE_REQUIRED")};
    await db.transaction(async()=>{
      await enforceLimit(db,uid,"lists",40);
      if(action.action==="checkIn")return checkIn(db,uid);
      if(action.action==="optIn"){
        if(action.enabled){
          await needPublic();
          await db.prepare("INSERT INTO wg_reader_board(uid) VALUES($1) ON CONFLICT DO NOTHING").run(uid);
        }else await db.prepare("DELETE FROM wg_reader_board WHERE uid=$1").run(uid);
        return;
      }
      if(action.action==="watch" || action.action==="seen"){
        const w=works.find(w=>w.id===action.work)??unavailable();
        const ids=w.versions.map(v=>v.id);
        const revisions=(await changes([w])).map(r=>r.key);
        if(action.action==="seen"){
          if(action.versions.some(v=>!ids.includes(v))||action.revisions?.some(key=>!revisions.includes(key)))conflict();
          await db.prepare(`UPDATE wg_community_updates SET seen=(SELECT COALESCE(jsonb_agg(DISTINCT v),'[]')
            FROM jsonb_array_elements_text(seen||$3::jsonb) a(v)) WHERE uid=$1 AND work=$2`)
            .run(uid,w.id,JSON.stringify([...action.versions,...(action.revisions??[])]));
        }else if(action.enabled)await db.prepare(`INSERT INTO wg_community_updates(uid,work,seen)
          VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING`).run(uid,w.id,JSON.stringify([...ids,...revisions]));
        else await db.prepare("DELETE FROM wg_community_updates WHERE uid=$1 AND work=$2").run(uid,w.id);
        return;
      }
      const prev=await db.prepare("SELECT owner::text AS owner,revision FROM wg_book_lists WHERE id=$1 FOR UPDATE").get(action.id);
      if(action.action==="star"){
        if(!action.enabled){
          await db.prepare("DELETE FROM wg_book_stars WHERE list_id=$1 AND uid=$2").run(action.id,uid);
        }else{
          if(!prev || prev.owner===uid || !(await lists(actor,action.id,"all","",1)).total)unavailable();
          await db.prepare("INSERT INTO wg_book_stars(list_id,uid) VALUES($1,$2) ON CONFLICT DO NOTHING").run(action.id,uid);
        }
        return;
      }
      if(prev && prev.owner!==uid)unavailable();
      if((prev?.revision??0)!==action.revision)conflict();
      if(action.action==="withdraw"){
        if(!prev)unavailable();
        await db.prepare("UPDATE wg_book_lists SET published=false,revision=revision+1,updated=now() WHERE id=$1 AND owner=$2").run(action.id,uid);
        return;
      }
      if(action.action==="delete"){
        if(!prev)unavailable();
        await db.prepare("DELETE FROM wg_book_lists WHERE id=$1 AND owner=$2").run(action.id,uid);
        return;
      }
      if(prev && !(await lists(actor,action.id,"all","",1)).rows[0]?.editable)unavailable();
      if(action.published)await needPublic();
      if(new Set(action.picks.map(p=>p.work)).size!==action.picks.length)conflict();
      if(action.picks.some(p=>!works.some(w=>w.id===p.work)))unavailable();
      if(prev){
        await db.prepare(`UPDATE wg_book_lists SET title=$2,intro=$3,published=$4,
          updated=now(),revision=revision+1 WHERE id=$1`).run(action.id,action.title,action.intro,action.published);
        await db.prepare("DELETE FROM wg_book_picks WHERE list_id=$1").run(action.id);
      }else{
        const created=await db.prepare(`INSERT INTO wg_book_lists(id,owner,title,intro,published) VALUES($1,$2,$3,$4,$5)
          ON CONFLICT DO NOTHING`).run(action.id,uid,action.title,action.intro,action.published);
        if(!created.changes)conflict();
      }
      await db.prepare(`INSERT INTO wg_book_picks(list_id,work,position,note)
        SELECT $1,pick->>'work',idx,pick->>'note' FROM jsonb_array_elements($2) WITH ORDINALITY as x(pick,idx)`)
        .run(action.id,JSON.stringify(action.picks));
    });
    return c.json({ok:true});
  });
}
