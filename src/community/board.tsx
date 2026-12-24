import { NativeSelect } from "../components/ui/native-select";
import { Button } from "../components/ui/button";
import { useState, useEffect } from "react";
import { Link, useSearchParams } from "react-router";
import { explain,useCommunityReady,type HubProps } from "./access";
import type {Achievement,BoardRow,ContributionMetric} from "../api/contracts/community";

const categories={
  helpful:["获赞榜","其他读者对公开讨论与回复的有效点赞。"],
  guides:["攻略榜","按当前公开、已审核的路线攻略数量排名。"],
  lists:["书单榜","公开书单被其他读者收藏的次数。"],
  reviews:["评价榜","按公开评价作品数排名。同一部作品只计一次。"]
} as const;
function Contribution({hub}:{hub:HubProps}){
  const [data,set]=useState<Achievement>(),[busy,pending]=useState(false),[error,warn]=useState("");
  const {api,me}=hub.account,owner=me!.user.id;
  const [attempt,again]=useState(0);
  const ready=useCommunityReady();
  useEffect(()=>{
    if(!ready)return;
    const ac=new AbortController();
    void api.communityProgress({},{context:{owner},signal:ac.signal}).then(d=>{if(!ac.signal.aborted)set(d)})
      .catch(e=>{if(!ac.signal.aborted)warn(explain(e))});
    return ()=>ac.abort();
  },[owner,api,attempt,ready]);
  async function check(){
    pending(true);warn("");
    try{
      await api.communityChange({body:{action:"checkIn"}},{context:{owner}});
      again(i=>i+1);
    }catch(e){warn(explain(e))}finally{pending(false)}
  }
  return <section className="community-card community-stack">
    {error&&<p role="alert">{error}<Button variant="secondary" onClick={()=>{warn("");again(i=>i+1)}}>刷新记录</Button></p>}
    {data?<><div className="community-row"><h2>我的积分 · {data.points}</h2>
      <small>连续 {data.streak} 天 · 累计 {data.days} 天</small>
      <Button disabled={busy||data.checked} onClick={()=>void check()}>{data.checked?"今日已签到":"每日签到 +1"}</Button>
    </div>
    <details><summary>贡献明细与任务</summary><div className="community-stack">
      <small>每天北京时间零点重置。签到和积分明细仅自己可见，积分不兑换权益。贡献随有效公开内容、收藏与点赞变化。</small>
      <p>最近签到　{data.recent.length?data.recent.join(" · "):"暂无记录"}</p>
      <div className="community-row">
        <Link to="/community?tab=guides">发布攻略 +5 × {data.guides}</Link>
        <Link to="/community?tab=reviews">评价作品 +2 × {data.reviews}</Link>
        <Link to="/community?tab=lists">书单获收藏 +1 × {data.lists}</Link>
        <Link to="/community?tab=forum">讨论获赞 +1 × {data.helpful}</Link>
      </div>
    </div></details></>:!error&&<p role="status">正在读取签到记录…</p>}
  </section>
}
export function Readers(hub:HubProps){
  const [params,go]=useSearchParams();
  const key=params.get("metric")||"";
  const metric=Object.hasOwn(categories,key)?key as ContributionMetric:"helpful";
  const period=params.get("period")==="month"?"month":"all";
  const page=Math.min(999999,Math.max(1,Number.parseInt(params.get("page")||"1",10)||1));
  const [data,set]=useState<{self:BoardRow|null,rows:BoardRow[],total:number}>(),[error,show]=useState(""),
    [attempt,reload]=useState(0),[pending,busy]=useState(false);
  const {api,me}=hub.account,owner=me!.user.id,joined=hub.home.optedIn;
  const ready=useCommunityReady();
  useEffect(()=>{
    if(!ready)return;
    const controller=new AbortController();
    set(undefined);show("");
    void api.communityBoard({query:{metric,period,page:String(page)}},{context:{owner},signal:controller.signal})
      .then(v=>{if(!controller.signal.aborted)set(v)}).catch(e=>{if(!controller.signal.aborted)show(explain(e))});
    return ()=>controller.abort();
  },[api,attempt,metric,period,page,owner,joined,ready]);
  async function change(){
    busy(true);show("");
    try{await hub.update({action:"optIn",enabled:!joined})}catch(e){show(explain(e))}finally{busy(false)}
  }
  return <section className="community-stack">
    <div className="community-row">
      {Object.entries(categories).map(([k,[name]])=>
        <Button variant="secondary" key={k} aria-pressed={metric===k} onClick={()=>go({tab:"readers",period,metric:k})}>{name}</Button>)}
      <NativeSelect aria-label="榜单时段" value={period} onChange={e=>go({tab:"readers",metric,period:e.target.value})}>
        <option value="all">累计</option><option value="month">近 30 天</option>
      </NativeSelect><Link to="/rankings">作品排行榜</Link>
    </div>
    <p>{categories[metric][1]} 同分并列，零分不上榜。统计范围仅含你能看到的作品。</p>
    <div className="community-card community-stack">
      <div className="community-row">
        <strong>{joined?(data?.self?"我的排名 · 第 "+data.self.rank+" 名 · "+data.self.score:"已加入 · 暂无排名"):"未加入用户榜"}</strong>
        <Button variant="secondary" disabled={pending||(!joined&&!hub.home.published)} onClick={()=>void change()}>{joined?"退出用户榜":"加入用户榜"}</Button>
      </div>
      <small>仅公开主页并主动加入的读者上榜。加入后会展示昵称、贡献数量和主页链接。统计包含加入前仍公开的贡献，退出后从榜单隐藏。不会公开阅读时长、私人书架或存档。</small>
    </div>
    <Contribution hub={hub}/>
    {error?<div role="alert">{error}<Button variant="secondary" onClick={()=>reload(i=>i+1)}>重试</Button></div>:!data?<p>正在统计…</p>:!data.rows.length?
      <p>暂时没有符合条件的读者。</p>:<ol className="reader-rows">
        {data.rows.map(r=><li key={r.uid}><Link to={"/u/"+r.uid} className="reader-row" data-top={r.rank<=3}>
          <span>{r.rank}</span><strong>{r.name}{r.uid===me!.user.uid?"（我）":""}</strong><b>{r.score.toLocaleString("zh-CN")}</b>
        </Link></li>)}
      </ol>}
    {(page>1||data&&data.total>20)&&<div className="community-row"><Button variant="secondary" disabled={page<=1} onClick={()=>go({tab:"readers",metric,period,page:String(page-1)})}>上一页</Button>
      <span>第 {page} 页</span><Button variant="secondary" disabled={!data||data.total<=page*20} onClick={()=>go({tab:"readers",metric,period,page:String(page+1)})}>下一页</Button></div>}
  </section>
}
