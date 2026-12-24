import type { PgDatabase } from "../database/postgres.ts";
import type { CatalogItem } from "../accounts/library.server.ts";
import type { BoardRow, ContributionMetric } from "../api/contracts/community.ts";

const visible=(u:string,v:string)=>`NOT EXISTS (SELECT 1 FROM wg_social_blocks b WHERE
  (b.owner=${u} AND b.target=${v}) OR (b.owner=${v} AND b.target=${u}))`;
// 所有字段名都是固定的 SQL。排名、计分和本人名次共用可见性条件。
const facts:Record<ContributionMetric,string>={
  lists:`SELECT l.owner AS uid,st.created FROM wg_book_stars st
    JOIN wg_book_lists l ON l.id=st.list_id
    WHERE l.published AND l.owner<>st.uid AND ${visible("l.owner","st.uid")} AND ${visible("st.uid","$1")}
      AND EXISTS(SELECT 1 FROM wg_book_picks WHERE list_id=l.id AND work=ANY($2::text[]))`,
  guides:`SELECT e.author AS uid,e.updated AS created FROM wg_guide_entries e
    JOIN wg_guide_revisions r ON r.entry=e.id AND r.revision=e.revision
    JOIN wg_public_profiles editor ON editor.uid=r.author AND editor.published
    WHERE e.kind='guide' AND e.published
      AND EXISTS (SELECT 1 FROM unnest($2::text[],$3::text[]) AS available(work,version)
        WHERE available.work=e.work AND available.version=e.version)
      AND ${visible("r.author","$1")}`,
  helpful:`SELECT p.uid,l.created FROM wg_forum_likes l
    JOIN wg_forum_posts p ON p.id=l.post AND p.uid<>l.uid
    JOIN wg_forum_posts t ON t.id=COALESCE(p.root,p.id)
    JOIN wg_public_profiles tp ON tp.uid=t.uid AND tp.published
    WHERE NOT p.deleted AND NOT p.hidden AND NOT t.deleted AND NOT t.hidden
      AND (p.work IS NULL OR p.work=ANY($2::text[]))
      AND ${visible("t.uid","$1")} AND ${visible("l.uid","$1")} AND ${visible("l.uid","p.uid")}`,
  reviews:`SELECT r.uid,r.created FROM wg_forum_reviews r WHERE NOT r.deleted AND NOT r.hidden AND r.work=ANY($2::text[])`
};
function args(uid:string,works:CatalogItem[]){
  // 两列按相同下标配对。无可见版本的作品仍可参与按作品统计的项目。
  const ids:string[]=[], versions:(string|null)[]=[];
  for(const work of works){
    for(const version of work.versions.length?work.versions:[null]){
      ids.push(work.id);
      versions.push(version?.id??null);
    }
  }
  return [uid,ids,versions] as const;
}

export async function readerBoard(db:PgDatabase,uid:string,works:CatalogItem[],metric:string,month:boolean,page:number){
  if(!Object.hasOwn(facts,metric))throw new Error("Unknown metric");
  const sql=`WITH contribution AS (${facts[metric as ContributionMetric]}),
    scored AS (
      SELECT a.uid,u.name,count(*) AS score FROM contribution a
        JOIN wg_reader_board participants USING(uid)
        JOIN wg_public_profiles p ON p.uid=a.uid AND p.published
        JOIN "user" u ON u.id=p.user_id
      WHERE ${visible("a.uid","$1")} AND cardinality($3::text[])>=0
        AND (NOT $4::boolean OR a.created >=now()-interval '30 days')
      GROUP BY a.uid,u.name
    ), ranked AS (
      SELECT uid,name,score,rank() OVER(ORDER BY score DESC) AS rank,
        row_number() OVER(ORDER BY score DESC,uid) AS pos FROM scored
    )
    SELECT (SELECT count(*) FROM ranked) AS total,r.uid::text AS uid,r.name,r.score,r.rank,r.pos
      FROM (VALUES (1)) n(i) LEFT JOIN ranked r ON r.uid=$1 OR r.pos BETWEEN $5::bigint+1 AND $5+20
      ORDER BY r.pos`;
  const offset=(page-1)*20;
  const entries=await db.prepare(sql).all(...args(uid,works),month,offset);
  const rows:BoardRow[]=[];
  let self:BoardRow|null=null;
  for(const r of entries){
    if(!r.uid)continue;
    const item={uid:r.uid,name:r.name,score:Number(r.score),rank:Number(r.rank)};
    if(r.uid===uid)self=item;
    if(r.pos>offset&&r.pos<=offset+20)rows.push(item);
  }
  return {rows,self,total:Number(entries[0].total)};
}

const today="(now() AT TIME ZONE 'Asia/Shanghai')::date";
export async function checkIn(db:PgDatabase,uid:string){
  await db.prepare(`INSERT INTO wg_community_checkins(uid,day) VALUES ($1,${today}) ON CONFLICT DO NOTHING`).run(uid);
}

export async function achievements(db:PgDatabase,uid:string,works:CatalogItem[]){
  const totals=Object.entries(facts).map(([kind,source])=>
    `(SELECT count(*) FROM (${source}) f JOIN wg_public_profiles pp ON pp.uid=f.uid AND pp.published WHERE f.uid=$1) AS ${kind}`);
  const row=await db.prepare(`WITH days AS (
      SELECT day,row_number() OVER(ORDER BY day DESC)::int AS n FROM wg_community_checkins WHERE uid=$1
    ) SELECT ${totals.join(",")},count(*) AS days,COALESCE(max(day)=${today},false) AS checked,
      count(*) FILTER (WHERE day+n-1=COALESCE((SELECT max(day) FROM days),${today})
        AND (SELECT max(day) FROM days)>=${today}-1) AS streak,
      COALESCE(jsonb_agg(to_char(day,'YYYY-MM-DD') ORDER BY day DESC) FILTER(WHERE n<=7),'[]') AS recent
      FROM days`).get(...args(uid,works));
  const {lists,guides,helpful,reviews,days,streak,checked,recent}=row!;
  return {lists,guides,helpful,reviews,days,streak,checked,recent,points:days+lists+guides*5+helpful+reviews*2};
}
