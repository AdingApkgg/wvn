import { NativeSelect } from "../components/ui/native-select";
import { Label } from "../components/ui/label";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { Button } from "../components/ui/button";
import { useState, useEffect, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import type { SocialList, CommunityAction } from "../api/contracts/community";
import { explain, useCommunityReady, type HubProps } from "./access";

type Draft=Extract<CommunityAction,{action:"save"}>;
function Editor({item,hub,cancel,done}:{item?:SocialList,hub:HubProps,cancel:()=>void,done:(id:string)=>void}){
  const [form,set]=useState<Draft>(()=>({action:"save",id:item?.id??crypto.randomUUID(),
    title:item?.title??"",intro:item?.intro??"",published:item?.published??false,revision:item?.revision??0,
    picks:item?.picks??(hub.workId?[{work:hub.workId,note:""}]:[])}));
  const [filter,show]=useState(hub.home.shelf.length>0),[query,search]=useState(""),[busy,lock]=useState(false),[error,warn]=useState("");
  const choices=hub.works.filter(w=>(!filter||hub.home.shelf.includes(w.id))&&w.title.toLowerCase().includes(query.trim().toLowerCase()));
  const picks=form.picks;
  function move(i:number,d:number){
    const next=[...picks];[next[i],next[i+d]]=[next[i+d],next[i]];set({...form,picks:next});
  }
  async function save(e:FormEvent){
    e.preventDefault();if(busy||!form.title.trim()||!picks.length)return;
    lock(true);warn("");
    try{await hub.update(form);done(form.id)}catch(e){warn(explain(e))}finally{lock(false)}
  }
  return <form className="community-card" onSubmit={save}>
    <fieldset className="community-stack" disabled={busy}>
    <div className="community-row"><h2>{item?"编辑书单":"新建书单"}</h2><span>{picks.length} / 80 部</span></div>
    <Label>书单名称<Input required maxLength={50} value={form.title} onChange={e=>set({...form,title:e.target.value})}/></Label>
    <Label>简介<Textarea maxLength={400} rows={2} value={form.intro} onChange={e=>set({...form,intro:e.target.value})}/></Label>
    <fieldset>
      <legend>选择作品</legend>
      <div className="community-row">
        <Button variant="secondary" type="button" aria-pressed={filter} onClick={()=>show(!filter)}>只看我的书架</Button>
        <Input aria-label="搜索可选作品" placeholder="搜索作品" value={query} onChange={e=>search(e.target.value)}/>
      </div>
      <div className="book-choices">{choices.map(w=>{
        const added=picks.some(p=>p.work===w.id);
        return <Button variant="secondary" type="button" key={w.id} disabled={added||picks.length>=80}
          onClick={()=>set({...form,picks:[...picks,{work:w.id,note:""}]})}>{added?"✓ ":"＋ "}{w.title}</Button>
      })}{!choices.length&&<p>暂无匹配作品，请切换范围或修改搜索词。</p>}</div>
    </fieldset>
    {picks.map((p,i)=>{
      const title=hub.works.find(w=>w.id===p.work)?.title;
      return <div key={p.work} className="book-pick">
        <div className="community-row"><strong>{i+1}. {title}</strong>
          <Button variant="secondary" type="button" disabled={i===0} onClick={()=>move(i,-1)}>上移</Button>
          <Button variant="secondary" type="button" disabled={i===picks.length-1} onClick={()=>move(i,1)}>下移</Button>
          <Button variant="secondary" type="button" onClick={()=>set({...form,picks:picks.filter(q=>q!==p)})}>移除</Button>
        </div>
        <Input aria-label={title+"推荐语"} maxLength={280} placeholder="推荐这部作品的理由" value={p.note}
          onChange={e=>set({...form,picks:picks.map(q=>q===p?{...q,note:e.target.value}:q)})}/>
      </div>
    })}
    <label><input type="checkbox" checked={form.published} disabled={!hub.home.published&&!form.published}
      onChange={e=>set({...form,published:e.target.checked})}/> 公开分享书单与推荐语</label>
    <small>默认仅自己可见。发布后其他读者可见昵称和书单，仅展示他们有权限查看的作品。不会公开私人笔记或时长。</small>
    {error&&<p role="alert">{error}</p>}
    {!picks.length&&<p role="status">请至少选择一部作品。</p>}
    <div className="community-row"><Button type="submit" disabled={!form.title.trim()||!picks.length}>{busy?"保存中…":"保存书单"}</Button>
      <Button variant="secondary" type="button" onClick={cancel}>取消</Button></div>
    </fieldset>
  </form>;
}

function Share({id,hub}:{id:string,hub:HubProps}){
  const [chats,set]=useState<{id:string,title:string}[]>([]),[choice,choose]=useState(""),[state,status]=useState("");
  const [sending,lock]=useState(false),[nonce,reset]=useState(()=>crypto.randomUUID());
  const {api,me}=hub.account,owner=me!.user.id;
  const text="/community?tab=lists&list="+id;
  const ready=useCommunityReady();
  useEffect(()=>{
    if(!ready)return;
    const ac=new AbortController();
    void api.chatList({},{context:{owner},signal:ac.signal}).then(items=>{if(!ac.signal.aborted)set(items.filter(t=>t.state==="joined"))})
      .catch(()=>{if(!ac.signal.aborted)status("会话读取失败，请重新打开分享。")});
    return ()=>ac.abort();
  },[api,owner,ready]);
  async function send(){
    lock(true);
    try{await api.chatChange({body:{action:"send",id:choice,text,clientId:nonce,spoiler:false}},{context:{owner}});
      status("书单已发送");reset(crypto.randomUUID());choose("");
    }catch(e){status(explain(e))}finally{lock(false)}
  }
  return <div className="community-row">
    <Button variant="secondary" onClick={async()=>{try{await navigator.clipboard.writeText(location.origin+text);status("已复制链接")}catch{status(location.origin+text)}}}>复制链接</Button>
    {chats.length?<><NativeSelect aria-label="选择分享会话" disabled={sending} value={choice} onChange={e=>{choose(e.target.value);reset(crypto.randomUUID())}}>
      <option value="">选择会话</option>{chats.map(t=><option key={t.id} value={t.id}>{t.title}</option>)}</NativeSelect>
      <Button variant="secondary" disabled={!choice||sending} onClick={()=>void send()}>发送书单</Button></>:<Link to="/messages">前往消息</Link>}
    <span role="status">{state}</span>
  </div>;
}

export function BookLists(hub:HubProps){
  const [params,change]=useSearchParams(),id=params.get("list")||undefined,q=params.get("q")??"";
  const filter=params.get("filter")==="mine"?"mine":params.get("filter")==="starred"?"starred":"all";
  const page=Math.min(999999,Math.max(1,Number.parseInt(params.get("page")||"1",10)||1));
  const editor=params.get("edit");
  const [result,set]=useState<{rows:SocialList[],total:number}>(),[error,warn]=useState(""),[rev,bump]=useState(0);
  const [share,toggle]=useState(""),[busy,lock]=useState(false);
  const {api,me}=hub.account,owner=me!.user.id;
  const ready=useCommunityReady();
  const editing=editor==="new"||!!(editor&&id===editor&&result?.rows[0]?.id===editor&&result.rows[0].editable);
  function go(values:Record<string,string>={}){warn("");toggle("");change({tab:"lists",...values})}
  useEffect(()=>{
    if(!ready||editing)return;
    const c=new AbortController();set(undefined);warn("");
    void api.communityLists({query:id?{id}:{filter,page:String(page),search:q}},{context:{owner},signal:c.signal}).then(r=>{
      if(!c.signal.aborted)set(r)
    }).catch(e=>{if(!c.signal.aborted)warn(explain(e))});
    return ()=>c.abort();
  },[api,owner,q,id,filter,page,rev,ready,editing]);
  if(editing)
    return <Editor key={editor} hub={hub} item={editor==="new"?undefined:result?.rows[0]} cancel={()=>go(id?{list:id}:{})}
      done={list=>{bump(i=>i+1);go({list})}}/>;
  async function action(body:CommunityAction){
    lock(true);warn("");
    try{await hub.update(body);toggle("");if(body.action==="delete")go();bump(i=>i+1)}catch(e){warn(explain(e))}finally{lock(false)}
  }
  return <div className="community-stack">
    <div className="community-row">
      {id?<Button variant="secondary" onClick={()=>go()}>返回书单</Button>:<>
        {([["all","全部书单"],["mine","我的书单"],["starred","我收藏的"]] as const).map(([v,n])=>
          <Button variant="secondary" key={v} aria-pressed={v===filter} onClick={()=>go({filter:v})}>{n}</Button>)}
        <form className="community-row" onSubmit={e=>{e.preventDefault();go({filter,q:String(new FormData(e.currentTarget).get("q")).trim()})}}>
          <Input key={q} name="q" maxLength={60} aria-label="按书单或作者搜索" defaultValue={q} placeholder="按书单或作者搜索"/><Button variant="secondary">搜索</Button>
        </form></>}
      <Button onClick={()=>go({edit:"new"})}>新建书单</Button>
    </div>
    {error?<p role="alert">{error} <Button variant="secondary" onClick={()=>bump(i=>i+1)}>重试</Button></p>:!result?<p>正在读取书单…</p>:
      !result.rows.length?<p>{id?"书单已隐藏或当前无法查看。":"这里还没有书单。"}</p>:null}
    {result?.rows.map(l=><article className="community-card community-stack" key={l.id}>
      <div className="community-row">{l.picks.length>0&&<b className="list-cover" aria-hidden>{Array.from(hub.works.find(w=>w.id===l.picks[0].work)?.title||"书")[0]}</b>}
        <h2>{l.picks.length?<Link to={"/community?tab=lists&list="+l.id}>{l.title}</Link>:l.title}</h2>
        <small>{l.name} · {l.picks.length} 部 · {l.stars} 收藏 · {l.published?"公开":"私有"}</small></div>
      {l.intro&&<p>{l.intro}</p>}
      {l.picks.slice(0,id?undefined:3).map((p,i)=>{
        const work=hub.works.find(w=>w.id===p.work);
        return work&&<section className="book-pick" key={p.work}><Link to={work.url}>{i+1}. {work.title}</Link><p>{p.note}</p></section>
      })}
      <div className="community-row">
        {!id&&!!l.picks.length&&<Button variant="secondary" onClick={()=>go({list:l.id})}>完整书单</Button>}
        {l.owner===me!.user.uid?<>
          {l.editable?<>
          <Button variant="secondary" onClick={()=>go({edit:l.id,list:l.id})}>编辑书单</Button>
          </>:<small>部分作品不可用，暂不能编辑。</small>}
          {l.published&&<Button variant="secondary" disabled={busy} onClick={()=>void action({action:"withdraw",id:l.id,revision:l.revision})}>转为私有</Button>}
          <Button variant="secondary" disabled={busy} onClick={()=>{if(confirm("永久删除这份书单？不会移除书架作品。"))void action({action:"delete",id:l.id,revision:l.revision})}}>删除书单</Button>
        </>:<Button variant="secondary" disabled={busy} onClick={()=>void action({action:"star",id:l.id,enabled:!l.starred})}>{l.starred?"取消收藏":"收藏书单"}</Button>}
        {l.published&&(l.owner!==me!.user.uid||(hub.home.published&&l.editable))&&<Button variant="secondary" aria-expanded={share===l.id} onClick={()=>toggle(share===l.id?"":l.id)}>分享</Button>}
      </div>
      {l.published&&(l.owner!==me!.user.uid||(hub.home.published&&l.editable))&&share===l.id&&<Share hub={hub} id={l.id}/>}
    </article>)}
    {result&&!id&&(page>1||result.total>12)&&<div className="community-row">
      <Button variant="secondary" disabled={page===1} onClick={()=>go({filter,q,page:String(page-1)})}>上一页</Button><span>第 {page} 页</span>
      <Button variant="secondary" disabled={page*12>=result.total} onClick={()=>go({filter,q,page:String(page+1)})}>下一页</Button></div>}
  </div>
}
