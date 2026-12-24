import { Label } from "../components/ui/label";
import { Textarea } from "../components/ui/textarea";
import { Button } from "../components/ui/button";
import { useLayoutEffect, useState } from "react";
import { Link } from "react-router";
import { AccountClientError } from "../accounts/client";
import type { GuideAction, GuideContent, GuideRecord, GuideScope } from "../api/contracts/guides";
import { explain, useCommunityReady } from "./access";
import type { CommunityProps } from "./types";

import {guideRows,kinds} from "./guides-diff";
export {kinds};
export const scopes = {mine:"我的提交",pending:"待审核",history:"审核历史"};
const statuses = {pending:"待审核",approved:"已采纳",rejected:"已驳回",rollback:"已回退"};
export function guideError(error:unknown) {
  const custom:Record<string,string> = {
    GUIDE_INVALID:"请检查节点、跳转、文字长度及必填项。",
    GUIDE_UNAVAILABLE:"攻略不可用，或与当前作品版本不匹配。请重新选择。",
    GUIDE_AUTHOR_UNAVAILABLE:"相关作者或版本已不可用，无法应用这次修订。请核对公开状态和屏蔽关系。",
    GUIDE_UNCHANGED:"内容未变更，或相同内容已在审核中。",
    ADMIN_REQUIRED:"当前账号没有审核权限。",
    BODY_TOO_LARGE:"本次提交超过 64 KiB，请缩短文字或拆分攻略。",
    COMMUNITY_CONFLICT:"版本已变化，请刷新后对照新版再操作。",
  };
  return (error instanceof AccountClientError&&custom[error.code])||explain(error);
}

export function guideLink(work:string,version:string,guide:string) {
  return "/community?"+new URLSearchParams({tab:"guides",work,version,guide});
}

function Diff({before,after}:{before:GuideContent|null,after:GuideContent|null}) {
  const left=guideRows(before),right=guideRows(after);
  return <div className="guide-diff">
    {[...new Set([...left.keys(),...right.keys()])].map(key=>{
      const old=left.get(key),value=right.get(key);
      return old?.identity===value?.identity&&old?.label===value?.label?<p key={key}>{value?.label}</p>:<div key={key}>
        {old&&<del>− {old.label}</del>}{value&&<ins>＋ {value.label}</ins>}
      </div>;
    })}
  </div>;
}

type ReviewProps = CommunityProps & {scope:GuideScope,open:()=>void,retry:(row:GuideRecord)=>void};
function Revision({row,props,refresh}:{row:GuideRecord,props:ReviewProps,refresh:(s:string)=>void}) {
  const {account,works,scope}=props;
  const [reason,write]=useState(""),[busy,wait]=useState(false),[error,fail]=useState("");
  const work=works.find(w=>w.id===row.work), version=work?.versions.find(v=>v.id===row.version);
  const latest=row.current===row.revision,stale=row.status==="pending"&&row.base!==row.current;
  const action=latest?"undo":"restore";
  const label=latest?"撤销本版":"恢复到第 "+row.revision+" 版";
  async function review(body:GuideAction,description:string) {
    if (busy||!confirm(description+"？这项操作将写入审核历史。")) return;
    wait(true);fail("");
    try {
      await account.api.guidesChange({body},{context:{owner:account.me!.user.id}});
      refresh(description+"完成。");
    } catch(e) {fail(guideError(e))} finally {wait(false)}
  }
  const rollback=scope==="history"&&row.revision!==null;
  return <article className="community-card community-stack">
    <div className="community-row">
      <strong>{work?.title} {version?.title} · {kinds[row.kind]}</strong>
      <span>{statuses[row.status]}{row.revision&&" · 第 "+row.revision+" 版"}</span>
      {row.kind==="guide"&&version&&row.current>0&&<Link onClick={props.open} to={guideLink(row.work,version.id,row.entry)}>查看当前攻略</Link>}
    </div>
    <small>{new Date(row.created).toLocaleString("zh-CN")} · 基于第 {row.base} 版 · 当前第 {row.current} 版
      {scope!=="mine"&&row.status!=="rollback"&&" · 提交人 "+(row.author?"UID "+row.author:"已注销")}</small>
    <p>说明 · {row.note}</p>
    {row.decided&&<p>{row.reviewer&&"审核人 UID "+row.reviewer+" · "}
      {new Date(row.decided).toLocaleString("zh-CN")}{row.reason&&" · "+row.reason}</p>}
    {stale&&<p role="alert">此提案基于旧版，无法直接采纳。请对照最新内容重新提交。</p>}
    <details>
      <summary>{scope==="mine"?"查看提交内容":"查看修订差异"}{row.kind==="guide"?"（剧透）":""}</summary>
      <Diff before={row.before} after={row.after}/>
      {rollback&&!latest&&<>
        <h3>恢复时相对当前版的差异</h3>
        <Diff before={row.live} after={row.after}/>
      </>}
    </details>
    {scope==="mine"&&row.status==="rejected"&&row.current===row.base&&
      <Button variant="secondary" type="button" onClick={()=>props.retry(row)}>继续编辑并重新提交</Button>}
    {(scope==="pending"||rollback)&&<fieldset className="community-stack" disabled={busy}>
      <Label>{rollback?"回退原因":"审核意见（驳回必填）"}
        <Textarea maxLength={400} rows={2} value={reason} onChange={e=>write(e.target.value)}/>
      </Label>
      <div className="community-row">
        {rollback?<Button variant="secondary" type="button" disabled={!reason.trim()} onClick={()=>void review({
          action,id:row.id,base:row.current,reason,
        },label)}>{label}</Button>:<>
          <Button variant="secondary" type="button" className="primary" disabled={stale||!row.author}
            onClick={()=>void review({action:"approve",id:row.id,base:row.base,reason:reason.trim()||undefined},"采纳修订并公开")}>采纳并生效</Button>
          <Button variant="secondary" type="button" disabled={!reason.trim()} onClick={()=>void review({
            action:"reject",id:row.id,base:row.base,reason,
          },"驳回修订")}>驳回</Button>
        </>}
      </div>
    </fieldset>}
    {error&&<p role="alert">{error}</p>}
  </article>;
}

export function History(props:ReviewProps) {
  const {account,scope,workId,versionId}=props;
  const [page,go]=useState(1),[local,filter]=useState(false),[attempt,reload]=useState(0);
  const [data,set]=useState<{total:number,rows:GuideRecord[]}>(),[error,fail]=useState(""),[message,tell]=useState("");
  const {api,me}=account,owner=me!.user.id;
  const ready=useCommunityReady();
  // 重查资格或刷新记录时保留同一提案的审核草稿，旧结果不可见、不可操作。
  const [pending,wait]=useState(true);
  useLayoutEffect(()=>{
    if(!ready)return;
    const ac=new AbortController();
    wait(true);fail("");
    void api.guidesHistory({query:{scope,page:String(page),...(local?{work:workId,version:versionId}:{})}},
      {context:{owner},signal:ac.signal}).then(v=>{
        if (!ac.signal.aborted) {
          if (!v.rows.length&&page>1) go(page-1);
          else {set(v);wait(false)}
        }
      }).catch(e=>{if(!ac.signal.aborted)fail(guideError(e))});
    return ()=>ac.abort();
  },[attempt,page,local,scope,workId,versionId,api,owner,ready]);
  const refresh=(msg:string)=>{tell(msg);reload(v=>v+1)};
  return <section className="community-stack">
    <div className="community-row">
      <h2>{scopes[scope]} {!pending&&data&&"· "+data.total}</h2>
      <label><input type="checkbox" checked={local} onChange={e=>{filter(e.target.checked);go(1)}}/> 仅当前作品和版本</label>
      <Button variant="secondary" type="button" onClick={()=>refresh("")}>刷新记录</Button>
    </div>
    {message&&<p role="status">{message}</p>}
    {error?<p role="alert">{error}</p>:pending?<p role="status">读取记录中…</p>:null}
    <div hidden={!ready||pending||!!error}>
      <div className="community-stack">
        {data&&!data.rows.length&&<p>暂无记录。</p>}
        {data?.rows.map(row=><Revision key={JSON.stringify([row.id,row.current,local,page])}
          row={row} props={props} refresh={refresh}/>)}
      </div>
    </div>
    {!pending&&data&&data.total>10&&<div className="community-row">
      <Button variant="secondary" type="button" disabled={page===1} onClick={()=>go(page-1)}>上一页</Button>
      <span>第 {page} 页</span>
      <Button variant="secondary" type="button" disabled={page*10>=data.total} onClick={()=>go(page+1)}>下一页</Button>
    </div>}
  </section>;
}
