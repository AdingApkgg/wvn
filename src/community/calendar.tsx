import { Input } from "../components/ui/input";
import { Button } from "../components/ui/button";
import { Link } from "react-router";
import { useState } from "react";
import type { ReleaseDate } from "./types";
import { explain,type HubProps } from "./access";

function monthAfter(current:string,d:number){
  const date=new Date(current+"-01T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth()+d);
  return date.toISOString().slice(0,7);
}
export function ReleaseCalendar({dates,...hub}:HubProps & { dates:ReleaseDate[] }){
  const {works,workId,home,update}=hub;
  const [original,mode]=useState(false),[only,watching]=useState(false),[q,query]=useState(""),
    [month,select]=useState(""),[chosen,pick]=useState(""),[status,warn]=useState(""),[busy,lock]=useState(false);
  const list=works.filter(w=>(!workId||w.id===workId)&&w.title.toLowerCase().includes(q.toLowerCase())&&(!only||home.following.includes(w.id)));
  const filtered=dates.filter(d=>original===!d.version&&list.some(w=>w.id===d.work&&(!d.version||w.versions.some(v=>v.id===d.version))));
  const today=new Date(Date.now()+28800000).toISOString().slice(0,10);
  const current=month||filtered[0]?.day.slice(0,7)||today.slice(0,7);
  const rows=filtered.filter(r=>r.day.startsWith(current));
  const start=(new Date(current+"-01T00:00:00Z").getUTCDay()+6)%7;
  const days=new Date(Date.parse(monthAfter(current,1)+"-01")-86400000).getUTCDate();
  function jump(m:string){select(m);pick("")}
  function toggle(work:string,seen=false){
    warn("");lock(true);
    const action=seen?update({action:"seen",work,versions:works.find(w=>w.id===work)!.versions.map(v=>v.id),
      revisions:home.changes.filter(row=>row.work===work).map(row=>row.key)}):
      update({action:"watch",work,enabled:!home.following.includes(work)});
    void action.catch(e=>warn(explain(e))).finally(()=>lock(false));
  }
  const controls=(id:string)=><>
    {home.updates.includes(id)&&<Button variant="secondary" disabled={busy} onClick={()=>toggle(id,true)}>标为已读</Button>}
    <Button variant="secondary" disabled={busy} aria-pressed={home.following.includes(id)} onClick={()=>toggle(id)}>
      {home.following.includes(id)?"取消追更":"追更"}</Button>
  </>;
  const entries=rows.filter(r=>!chosen||r.day===chosen);
  return <div className="community-stack">
    <div className="community-row">
      <Button variant="secondary" aria-pressed={!original} onClick={()=>{mode(false);jump("")}}>本站收录</Button>
      <Button variant="secondary" onClick={()=>location.reload()}>刷新日历</Button>
      <Button variant="secondary" aria-pressed={original} onClick={()=>{mode(true);jump("")}}>原作发售</Button>
      <Button variant="secondary" aria-pressed={only} onClick={()=>{watching(!only);jump("")}}>仅看追更</Button>
      {!workId&&<Input aria-label="搜索日历作品" placeholder="搜索作品" value={q} onChange={e=>{query(e.target.value);jump("")}}/>}
    </div>
    {status&&<p role="alert">{status}</p>}
    {!!home.updates.length&&<section className="community-card"><h2>追更提醒</h2>{works.filter(w=>home.updates.includes(w.id)).map(w=>
      <div className="community-row" key={w.id}><Link to={w.url}>{w.title}</Link><strong>版本更新</strong>
        {home.changes.filter(r=>r.work===w.id).map(r=><Link key={r.key} to={"/community?tab=guides&work="+encodeURIComponent(w.id)+"&version="+encodeURIComponent(r.version)}>
          版本 {w.versions.find(v=>v.id===r.version)?.number} · {r.kind==="tags"?"标签":"语言"}修订</Link>)}{controls(w.id)}</div>)}</section>}
    <div className="calendar-view">
      <section className="community-card community-stack">
        <div className="community-row">
          <Button variant="secondary" onClick={()=>jump(monthAfter(current,-1))} aria-label="上个月">‹</Button>
          <input type="month" aria-label="月份" value={current} min="1900-01" max="2999-12" onChange={e=>{
            if(/^(19|2\d)\d{2}-(0[1-9]|1[0-2])$/.test(e.target.value))jump(e.target.value);
          }}/>
          <Button variant="secondary" onClick={()=>jump(monthAfter(current,1))} aria-label="下个月">›</Button>
          <Button variant="secondary" onClick={()=>jump(today.slice(0,7))}>本月</Button>
        </div>
        <div className="calendar-grid">{Array.from("一二三四五六日",d=><span key={d}>{d}</span>)}
          {Array.from({length:start},(_,i)=><span key={i}/>)}
          {Array.from({length:days},(_,i)=>{
            const day=current+"-"+String(i+1).padStart(2,"0"),n=rows.filter(r=>r.day===day).length;
            return <Button variant="secondary" disabled={!n} key={day} aria-pressed={chosen===day} onClick={()=>pick(chosen===day?"":day)}
              aria-label={day+" · "+n+" 项"}>{i+1}{!!n&&<b>{n}</b>}</Button>
          })}
        </div>
        <small>{original?"仅展示有完整发售日期的原作。":"按版本加入目录的北京时间排列，不代表原作发售时间。"}</small>
        <div className="community-row">{[...new Set(filtered.map(r=>r.day.slice(0,7)))].slice(0,4).map(m=>
          <Button variant="secondary" key={m} onClick={()=>jump(m)}>{m}</Button>)}</div>
      </section>
      <section className="community-stack">
        <h2>{chosen||current} · {entries.length} 项</h2>
        {!entries.length&&<p>这个月份没有符合条件的记录。</p>}
        {entries.map(d=>{
          const w=works.find(w=>w.id===d.work)!,v=w.versions.find(v=>v.id===d.version);
          return <article className="community-card community-stack" key={d.version||w.id}>
            <small>{d.day}{v?" · "+v.engine+" · 版本 "+v.number:" · 原作"}</small>
            <h3><Link to={w.url}>{w.title}</Link></h3>
            <div className="community-row">{v&&<Link to={v.url}>打开版本</Link>}{controls(w.id)}</div>
          </article>
        })}
      </section>
    </div>
    <details open={!!workId||!!q||only}><summary>管理追更 · {list.length} 部</summary>
      {list.map(w=><div className="community-row book-pick" key={w.id}><Link to={w.url}>{w.title}</Link>{controls(w.id)}</div>)}
    </details>
  </div>
}
