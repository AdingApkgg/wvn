import { NativeSelect } from "../components/ui/native-select";
import { Label } from "../components/ui/label";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { Button } from "../components/ui/button";
import { useLayoutEffect, useState, type FormEvent } from "react";
import { useLocation, useSearchParams } from "react-router";
import {
  graphError, guideAction, type GuideContent, type GuideField, type GuideScope, type GuideRecord, type GuideView,
} from "../api/contracts/guides";
import { blankGraph, GraphEditor, Walkthrough } from "./guides-graph";
import { guideError, guideLink, History, kinds, scopes } from "./guides-review";
import type { CommunityProps } from "./types";
import { useCommunityReady } from "./access";
import "./guides.css";

const fields:GuideField[]=["aliases","language","tags"];
type Draft={content:GuideContent,base:number,entry?:string,note?:string};
type Panel=CommunityProps & {embedded:boolean,requested?:string,select:(id?:string)=>void};

function Editor({draft,props,close}:{draft:Draft,props:CommunityProps,close:(sent:boolean)=>void}) {
  const [content,change]=useState(draft.content),[note,write]=useState(draft.note||"");
  const [id]=useState(()=>crypto.randomUUID());
  const [busy,wait]=useState(false),[error,fail]=useState("");
  const {account,workId,versionId}=props;
  const graph=content.kind==="guide";
  const warning=graph?graphError(content):"";
  const body=guideAction.safeParse({
    action:"submit",id,work:workId,version:versionId,entry:draft.entry,base:draft.base,note,
    content:graph?content:{...content,values:content.values.map(v=>v.trim()).filter(Boolean)},
  });
  async function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (warning) return fail(warning);
    if (!body.success) return fail(graph?"请补全节点、选项与提交说明，最多设置 24 个前置结局。":"请检查重复值、字数和提交说明。");
    if (new TextEncoder().encode(JSON.stringify(body.data)).length>65536)
      return fail("内容超过 64 KiB，请缩短文字或拆分攻略。");
    wait(true);fail("");
    try {
      await account.api.guidesChange({body:body.data},{context:{owner:account.me!.user.id}});
      close(true);
    } catch(e) {fail(guideError(e))} finally {wait(false)}
  }
  return <form className="community-card" onSubmit={save}>
    <fieldset disabled={busy} className="community-stack">
      <h2>{draft.entry?"修订":graph?"新建":"纠正"}{kinds[content.kind]}</h2>
      <small>基于第 {draft.base} 版。提交后由管理员核对，采纳后才会在社区生效。</small>
      {graph?<GraphEditor graph={content} change={change}/>:<>
        <Label>{kinds[content.kind]}（每行一项）
          <Textarea rows={5} value={content.values.join("\n")} onChange={e=>change({
            ...content,values:e.target.value.split("\n"),
          })}/>
        </Label>
        <small>每项最多 64 字，最多 20 项。{draft.base?"留空可申请清除现有资料。":""}
          {content.kind==="aliases"?"别名适用于整部作品。":"本次修改只适用于所选版本。"}</small>
      </>}
      <Label>提交说明<Textarea rows={2} required maxLength={400} value={note} onChange={e=>write(e.target.value)}
        placeholder="请说明依据、修复的错误或验证过的路线"/></Label>
      {graph&&body.success&&<details>
        <summary>试走路线（仅预览）</summary>
        <Walkthrough key={JSON.stringify(content)} graph={content}/>
      </details>}
      {error&&<p role="alert">{error}</p>}
      <div className="community-row">
        <Button type="submit">{busy?"提交中…":"提交审核"}</Button>
        <Button variant="secondary" type="button" onClick={()=>close(false)}>取消编辑</Button>
      </div>
    </fieldset>
  </form>;
}

function Share({path}:{path:string}) {
  const [state,set]=useState("");
  const url=new URL(path,window.location.origin).href;
  async function copy() {
    try {await navigator.clipboard.writeText(url);set("已复制攻略链接")}
    catch {set("请手动复制链接")}
  }
  return <div className="community-stack">
    <div className="community-row">
      <Button variant="secondary" type="button" onClick={()=>void copy()}>复制攻略链接</Button>
      {state&&<span role="status">{state}</span>}
    </div>
    {state==="请手动复制链接"&&<Input readOnly aria-label="攻略链接" value={url} onFocus={e=>e.target.select()}/>}
  </div>;
}

function ReadPanel(props:Panel) {
  const {account,embedded,requested,select,workId:work,versionId:version}=props;
  const {api,me}=account,owner=me!.user.id;
  const [view,set]=useState<GuideView>(),[error,fail]=useState(""),[attempt,reload]=useState(0);
  const [page,go]=useState(1),[draft,edit]=useState<Draft>(),[sent,tell]=useState(false);
  const ready=useCommunityReady();
  // 复查期间隐藏旧视图。相同修订保留内存中的行进路线，换版本由 Walkthrough 的 key 重置。
  const [pending,wait]=useState(true);
  useLayoutEffect(()=>{
    if(!ready||draft)return;
    const ac=new AbortController();
    fail("");wait(true);
    void api.guidesRead({query:{work,version,guide:requested,page:String(page)}},{context:{owner},signal:ac.signal})
      .then(v=>{if(!ac.signal.aborted){set(v);wait(false)}})
      .catch(e=>{if(!ac.signal.aborted)fail(guideError(e))});
    return ()=>ac.abort();
  },[api,owner,attempt,work,version,requested,page,ready,draft]);
  const status=error?<div role="alert" className="community-row">{error}
    <Button variant="secondary" type="button" onClick={()=>reload(i=>i+1)}>重试</Button>
    {requested&&<Button variant="secondary" type="button" onClick={()=>select()}>查看本版本的攻略</Button>}
  </div>:pending?<p role="status">正在读取攻略…</p>:null;
  if(!view)return status;
  if(draft)return <Editor draft={draft} props={props} close={done=>{edit(undefined);tell(done)}}/>;
  const {selected,guides,total,published}=view;
  const items=selected&&!guides.some(g=>g.id===selected.id)?[selected,...guides]:guides;
  return <>{status}<div hidden={!ready||pending||!!error}>
    <div className="community-stack">
    {sent&&<p role="status">已提交审核，可在「我的提交」查看进度和审核意见。</p>}
    <section className="community-card community-stack">
      <div className="community-row">
        <h2>路线攻略 · {total}</h2>
        {!embedded&&<Button variant="secondary" type="button" disabled={!published}
          onClick={()=>edit({content:blankGraph(),base:0})}>新建攻略</Button>}
        <Button variant="secondary" type="button" onClick={()=>reload(i=>i+1)}>刷新</Button>
      </div>
      {selected?<>
        <div className="community-row">
          <NativeSelect aria-label="选择攻略" value={selected.id} onChange={e=>select(e.target.value)}>
            {items.map(g=><option key={g.id} value={g.id}>{g.title} · {g.name}</option>)}
          </NativeSelect>
          {total>20&&<>
            <Button variant="secondary" type="button" disabled={page<=1} onClick={()=>go(page-1)}>上一页</Button>
            <span>第 {page} 页</span>
            <Button variant="secondary" type="button" disabled={page*20>=total} onClick={()=>go(page+1)}>下一页</Button>
          </>}
        </div>
        <small>作者 {selected.name}（UID {selected.author}） · 第 {selected.revision} 版</small>
        <Walkthrough graph={selected.content} key={selected.id+"-"+selected.revision}
          storageKey={["wg-guide",me!.user.uid,selected.id,selected.revision].join(":")}/>
        <div className="community-row">
          <Share path={guideLink(work,version,selected.id)}/>
          {!embedded&&<Button variant="secondary" type="button" disabled={!published}
            onClick={()=>edit({content:selected.content,entry:selected.id,base:selected.revision})}>修订攻略（剧透）</Button>}
        </div>
      </>:<p>{page>1?<Button variant="secondary" type="button" onClick={()=>go(1)}>返回第一页</Button>:
        "当前版本暂无已审核的攻略。其他版本的选项可能不同。"}</p>}
    </section>
    <section className="community-card community-stack">
      <h2>社区资料</h2>
      {fields.map(kind=>{
        const field=view.fields.find(v=>v.kind===kind),values=field?.values??[];
        return <div key={kind} className="guide-field community-row">
          <strong>{kinds[kind]}</strong><span>{values.join("、")||"尚未补充"}</span>
          {!embedded&&<Button variant="secondary" type="button" disabled={!published} aria-label={"纠正"+kinds[kind]}
            onClick={()=>edit({content:{kind,values},base:field?.revision??0})}>纠错</Button>}
        </div>;
      })}
      <small>仅展示已采纳的社区补充信息。纠错不会修改站点目录、游戏文件或存档。</small>
    </section>
    </div>
  </div></>;
}

export function Guides(props:CommunityProps) {
  const location=useLocation(), [params,navigate]=useSearchParams();
  const embedded=!/^\/community\/?$/.test(location.pathname);
  const [localId,pick]=useState<string>(),[scope,switchTo]=useState<GuideScope|"read">("read");
  const [retry,revise]=useState<GuideRecord>();
  const works=props.works.filter(w=>w.versions.length);
  const work=props.workId?works.find(w=>w.id===props.workId):props.versionId?
    works.find(w=>w.versions.some(v=>v.id===props.versionId)):works[0];
  const version=props.versionId?work?.versions.find(v=>v.id===props.versionId):work?.versions[0];
  if (!work||!version) return <p>暂无可用作品或所选版本不匹配。</p>;
  if (retry?.after&&!embedded) {
    const target=works.find(w=>w.id===retry.work);
    const edition=target?.versions.find(v=>!retry.version||v.id===retry.version);
    if (target&&edition) return <div className="guide-panel community-stack">
      <h3>{target.title} · {edition.title}</h3>
      <p>驳回原因 · {retry.reason}</p>
      <Editor props={{...props,workId:target.id,versionId:edition.id}} draft={{
        content:retry.after,note:retry.note,base:retry.base,entry:retry.kind==="guide"&&retry.base>0?retry.entry:undefined,
      }} close={()=>revise(undefined)}/>
    </div>;
  }
  const requested=embedded?localId:params.get("guide")||undefined;
  const current={...props,workId:work.id,versionId:version.id};
  function select(guide?:string) {
    if (embedded) pick(guide);
    else navigate({tab:"guides",work:current.workId,version:current.versionId,...(guide?{guide}:{})});
  }
  return <section className="community-stack guide-panel">
    {embedded?<h3>{work.title} · {version.title}</h3>:<>
      <div className="community-row">
        <NativeSelect aria-label="攻略作品" value={work.id} onChange={e=>navigate({tab:"guides",work:e.target.value})}>
          {works.map(w=><option value={w.id} key={w.id}>{w.title}</option>)}
        </NativeSelect>
        <NativeSelect aria-label="攻略版本" value={version.id}
          onChange={e=>navigate({tab:"guides",work:work.id,version:e.target.value})}>
          {work.versions.map(v=><option value={v.id} key={v.id}>#{v.number} · {v.title} · {v.engine}</option>)}
        </NativeSelect>
      </div>
      <div className="community-row">
        <Button variant="secondary" type="button" aria-pressed={scope==="read"} onClick={()=>switchTo("read")}>攻略与纠错</Button>
        <Button variant="secondary" type="button" aria-pressed={scope==="mine"} onClick={()=>switchTo("mine")}>{scopes.mine}</Button>
        {props.admin&&(["pending","history"] as const).map(s=>
          <Button variant="secondary" type="button" key={s} aria-pressed={scope===s} onClick={()=>switchTo(s)}>{scopes[s]}</Button>)}
      </div>
    </>}
    {scope==="read"||embedded?
      <ReadPanel {...current} key={JSON.stringify([props.account.me!.binding,work.id,version.id,requested])}
        embedded={embedded} requested={requested} select={select}/>:
      <History key={scope} {...current} scope={scope} open={()=>switchTo("read")} retry={revise}/>}
  </section>;
}
