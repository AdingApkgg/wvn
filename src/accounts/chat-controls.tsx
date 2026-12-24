import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { chatEmojis, type ChatAction, type ChatMessage, type ChatPrivacy, type ChatPrivacyAction,
  type ChatReport, type ChatReportScope, type ChatReview } from "../api/contracts/chat";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import type { ReaderAccount } from "./account-consumer";

export type Change = (action: ChatAction) => Promise<string | undefined>;
export type Configure = (action: ChatPrivacyAction) => Promise<ChatPrivacy | undefined>;
type SettingsProps = {
  account: ReaderAccount; busy: boolean; version: number; configure: Configure;
  review: (input: ChatReview) => Promise<boolean>; refresh: () => void;
};
const tabs = { privacy:"消息偏好", mine:"我的举报", pending:"待审核", handled:"处理记录" } as const;
type Tab = keyof typeof tabs;

export function ChatSettings(props: SettingsProps) {
  const [tab,setTab] = useState<Tab>("privacy");
  return <div className="chat-settings">
    <nav className="chat-buttons" aria-label="消息设置">
      {(Object.keys(tabs) as Tab[]).filter(k=>props.account.me?.admin || k==="privacy" || k==="mine").map(k=>
        <Button key={k} disabled={props.busy} size="sm" variant={tab===k?"secondary":"ghost"}
          aria-pressed={tab===k} onClick={()=>setTab(k)}>{tabs[k]}</Button>)}
    </nav>
    {tab==="privacy" ? <Privacy {...props}/> :
      (tab==="mine" || props.account.me?.admin) && <Reports key={tab} scope={tab} {...props}/>}
  </div>;
}

function Privacy({account,busy,configure,version,refresh}: SettingsProps) {
  const [prefs,setPrefs]=useState<ChatPrivacy>();
  const [failed,setFailed]=useState(false);
  const [target,setTarget]=useState("");
  const owner=account.me!.user.id;
  const api=account.api;
  useEffect(()=>{
    const controller=new AbortController();
    void api.chatPrivacy({},{context:{owner},signal:controller.signal}).then(p=>{
      if (!controller.signal.aborted) {setPrefs(p);setFailed(false)}
    }).catch(()=>{if (!controller.signal.aborted) setFailed(true)});
    return ()=>controller.abort();
  },[api,owner,version]);
  async function save(input:ChatPrivacyAction) {
    const updated=await configure(input);
    if (updated) setPrefs(updated);
    return updated;
  }
  if (failed) return <Button variant="outline" onClick={refresh}>读取偏好失败，重试</Button>;
  if (!prefs) return <p>正在读取偏好…</p>;
  return <>
    <div className="chat-setting">
      <label><input type="checkbox" checked={prefs.direct} disabled={busy}
        onChange={e=>void save({action:"preferences",direct:e.target.checked})}/>接收私信和私聊请求</label>
      <p>关闭后保留已有对话，其他人无法给你发私信或回应。</p>
      <label><input type="checkbox" checked={prefs.invites} disabled={busy}
        onChange={e=>void save({action:"preferences",invites:e.target.checked})}/>接收群聊邀请</label>
      <p>关闭后隐藏待接受的邀请，已加入的群不受影响。可在每个群单独静音。</p>
    </div>
    <div className="chat-setting">
      <h3>屏蔽名单 · {prefs.blocked.length}</h3>
      <p>屏蔽后双方不能私聊或互邀，同群消息和回应彼此隐藏。解除后，如对方也未屏蔽你，历史消息将重新可见。</p>
      <form className="chat-buttons" onSubmit={async e=>{
        e.preventDefault();
        if (await save({action:"block",uid:target.trim(),blocked:true})) setTarget("");
      }}>
        <Input required inputMode="numeric" aria-label="屏蔽 UID" placeholder="输入对方 UID" maxLength={19}
          disabled={busy} value={target} onChange={e=>setTarget(e.target.value)}/>
        <Button disabled={!target.trim()||busy}>屏蔽</Button>
      </form>
      {prefs.blocked.map(p=><div key={p.uid} className="chat-buttons">
        <span>{p.name} · UID {p.uid}</span>
        <Button size="sm" variant="outline" disabled={busy}
          onClick={()=>void save({action:"block",uid:p.uid,blocked:false})}>解除屏蔽</Button>
      </div>)}
    </div>
  </>;
}

function Reports({account,version,scope,refresh,review,busy}:SettingsProps & {scope:ChatReportScope}) {
  const [data,setData]=useState<{items:ChatReport[];more:boolean}>();
  const [failed,setFailed]=useState(false);
  const [pages,setPages]=useState<number[]>([]);
  const owner=account.me!.user.id;
  const api=account.api;
  const before=pages.at(-1)?.toString();
  useEffect(()=>{
    const controller=new AbortController();
    void api.chatReports({query:{scope,before}},{context:{owner},signal:controller.signal}).then(page=>{
      if (!controller.signal.aborted) {setData(page);setFailed(false)}
    }).catch(()=>{if (!controller.signal.aborted) {setData(undefined);setFailed(true)}});
    return ()=>controller.abort();
  },[api,owner,scope,version,before]);
  return <>
    <div className="chat-buttons">
      <Button size="sm" variant="outline" disabled={busy} onClick={refresh}>刷新记录</Button>
      {pages.length>0 && <Button size="sm" variant="ghost" disabled={busy}
        onClick={()=>{setData(undefined);setPages(p=>p.slice(0,-1))}}>上一页</Button>}
      {data?.more && <Button size="sm" variant="ghost" disabled={busy}
        onClick={()=>{setData(undefined);setPages(p=>[...p,data.items.at(-1)!.id])}}>下一页</Button>}
    </div>
    {failed ? <p role="alert">无法读取记录，请检查权限或刷新重试。</p> :
      !data ? <p>正在读取记录…</p> : !data.items.length && <p>暂无记录。</p>}
    {data?.items.map(item=><ReportCard key={item.id} {...{item,review,busy}}/>)}
  </>;
}

function ReportCard({item,review,busy}:Pick<SettingsProps,"review"|"busy">&{item:ChatReport}) {
  const [resolution,setResolution]=useState("");
  const evidence=item.evidence;
  async function decide(status:ChatReview["status"]) {
    if (status==="removed" && !window.confirm("移除这条消息后，所有成员都将无法再查看原文。确认处理？")) return;
    await review({report:item.id,status,resolution});
  }
  return <article className="chat-setting">
    <h3>#{item.id} · {{pending:"待处理",dismissed:"未采纳",removed:"已移除"}[item.status]}</h3>
    <p>{new Date(item.created).toLocaleString("zh-CN")} · 消息作者 UID {item.sender}</p>
    <p>举报原因　{item.reason}</p>
    {evidence && <details><summary>查看选中消息的快照</summary>
      <small>{new Date(evidence.sent).toLocaleString("zh-CN")}</small>
      <blockquote>{evidence.body}</blockquote>
      {evidence.options?.map(option=><p key={option}>· {option}</p>)}
    </details>}
    {item.reviewed && <p>{new Date(item.reviewed).toLocaleString("zh-CN")}
      {evidence?.reviewer && " · 处理人 UID "+evidence.reviewer}　{item.resolution}</p>}
    {evidence && item.status==="pending" && <>
      <Textarea aria-label="处理说明" placeholder="填写处理说明，举报人可以查看" disabled={busy} maxLength={400}
        value={resolution} onChange={e=>setResolution(e.target.value)}/>
      <div className="chat-buttons">
        <Button variant="outline" disabled={busy||!resolution.trim()} onClick={()=>void decide("dismissed")}>不予采纳</Button>
        <Button variant="destructive" disabled={busy||!resolution.trim()} onClick={()=>void decide("removed")}>移除消息</Button>
      </div>
    </>}
  </article>;
}

type ActionProps = {id:string; change:Change; busy:boolean};
export function PollEditor({id,change,busy,close}:ActionProps & {close:(sent:boolean)=>void}) {
  const [question,setQuestion]=useState("");
  const [options,setOptions]=useState(["",""]);
  const [spoiler,setSpoiler]=useState(false);
  const nonce=useRef("");
  const labels=options.map(v=>v.trim());
  const duplicate=new Set(labels.filter(Boolean)).size<labels.filter(Boolean).length;
  const valid=question.trim() && labels.every(Boolean) && !duplicate;
  return <form className="chat-poll-editor chat-setting" onSubmit={async e=>{
    e.preventDefault();
    if (!valid || busy) return;
    nonce.current ||= crypto.randomUUID();
    if (await change({action:"poll",id,question,options,spoiler,clientId:nonce.current})) close(true);
  }}>
    <h3>发起群投票</h3>
    <p>2 至 8 个选项，每人一票，提交后不能改选。发起人或群主可以截止投票。</p>
    <Input required autoFocus aria-label="投票问题" placeholder="想和大家一起读哪一部？" maxLength={120}
      disabled={busy} value={question} onChange={e=>{setQuestion(e.target.value);nonce.current=""}}/>
    {options.map((label,index)=><div className="chat-buttons" key={index}>
      <Input required aria-label={"选项 "+(index+1)} placeholder={"选项 "+(index+1)} maxLength={60}
        disabled={busy} value={label} onChange={e=>{
          setOptions(options.map((old,i)=>i===index ? e.target.value : old)); nonce.current="";
        }}/>
      {options.length>2 && <Button type="button" size="sm" variant="ghost" disabled={busy}
        onClick={()=>{setOptions(options.filter((_,i)=>i!==index));nonce.current=""}}>删除</Button>}
    </div>)}
    {duplicate && <p role="alert">选项不能重复。</p>}
    <div className="chat-buttons">
      {options.length<8 && <Button type="button" size="sm" variant="outline" disabled={busy}
        onClick={()=>{setOptions([...options,""]);nonce.current=""}}>添加选项</Button>}
      <label><input type="checkbox" checked={spoiler} disabled={busy}
        onChange={e=>{setSpoiler(e.target.checked);nonce.current=""}}/>含剧透</label>
    </div>
    <div className="chat-buttons">
      <Button disabled={!valid||busy}>发布投票</Button>
      <Button type="button" disabled={busy} variant="ghost" onClick={()=>close(false)}>取消</Button>
    </div>
  </form>;
}

// 严格限制整行的相对路径。外链、额外参数、片段和普通文本全部原样展示。
const listPath=/^\/community\?tab=lists&list=[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}$/;
function MessageText({text}:{text:string}) {
  if (!text.includes("/community?tab=lists&list=")) return text;
  return text.split("\n").map((line,i)=><span key={i}>{i>0?"\n":""}
    {listPath.test(line) ? <Link className="chat-book-link" to={line}>查看推荐书单</Link> : line}</span>);
}

type MessageProps = ActionProps & {
  message:ChatMessage; own:boolean; host:boolean; reply:()=>void; block:()=>void;
};
function Poll({message,id,own,host,busy,change}:MessageProps) {
  const poll=message.poll!;
  const total=poll.options.reduce((sum,o)=>sum+o.votes,0);
  return <div className="chat-poll">
    <strong>{message.text}</strong>
    {poll.options.map((o,i)=><Button variant="ghost" size="sm" type="button" key={i}
      disabled={busy||poll.closed||poll.choice!==null} aria-pressed={poll.choice===i}
      onClick={()=>{
        if (window.confirm("确定投给「"+o.label+"」？提交后不能改选。"))
          void change({action:"vote",id,seq:message.seq,choice:i});
      }}>
      <span>{poll.choice===i?"✓ ":""}{o.label}</span><span>{o.votes} 票</span>
      <progress value={o.votes} max={total || 1} aria-label={o.label+"得票比例"}/>
    </Button>)}
    <small>{poll.closed?"已截止":poll.choice===null?"单选 · 点击投票":"已投票"} · 可见 {total} 票</small>
    {!poll.closed && (own||host) && <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={()=>{
      if (window.confirm("确定截止投票？截止后不能继续投票。")) void change({action:"closePoll",id,seq:message.seq});
    }}>截止投票</Button>}
  </div>;
}

export function MessageBody(props:MessageProps) {
  const {message:m,own,id,busy,change,reply,block}=props;
  const [showEmoji,setShowEmoji]=useState(false);
  const [report,setReport]=useState(false);
  const [submitted,setSubmitted]=useState(false);
  const [reason,setReason]=useState("");
  if (m.text===null) return <small>{m.moderated?"消息已由管理员移除":"已撤回一条消息"}</small>;
  const body=m.poll ? <Poll {...props}/> : <MessageText text={m.text}/>;
  return <>
    {m.reply && <blockquote className="chat-quote">{m.reply.text===null ? "原消息已撤回或不可见" :
      <>{m.reply.name}　{m.reply.spoiler?"含剧透，已折叠":m.reply.text}</>}</blockquote>}
    {m.spoiler ? <details className="chat-bubble"><summary>含剧透 · 点击展开</summary>{body}</details> :
      <div className="chat-bubble">{body}</div>}
    <div className="chat-message-actions">
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={reply}>引用</Button>
      <Button type="button" variant="ghost" size="sm" aria-expanded={showEmoji} disabled={busy} onClick={()=>setShowEmoji(!showEmoji)}>回应</Button>
      {!own && <Button type="button" variant="ghost" size="sm" aria-expanded={report} disabled={busy||submitted} onClick={()=>setReport(!report)}>
        {submitted?"已举报":"举报"}</Button>}
      {!own && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={block}>屏蔽</Button>}
    </div>
    {(showEmoji||m.reactions.length>0) && <div className="chat-message-actions chat-reactions">
      {chatEmojis.map(emoji=>{
        const reaction=m.reactions.find(r=>r.emoji===emoji);
        if (!reaction && !showEmoji) return null;
        return <Button type="button" variant="ghost" size="sm" key={emoji} disabled={busy} aria-pressed={reaction?.mine??false} onClick={()=>{
          void change({action:"react",id,seq:m.seq,emoji,active:!reaction?.mine});setShowEmoji(false);
        }}>{emoji}{reaction && " "+reaction.count}</Button>;
      })}
    </div>}
    {report && <form className="chat-setting chat-report" onSubmit={async e=>{
      e.preventDefault();
      if (await change({action:"report",id,seq:m.seq,reason})) {setReason("");setSubmitted(true);setReport(false)}
    }}>
      <p>仅提交这条消息的快照和举报原因。即使撤回或解散群，快照仍保留供审核。进度可在「我的举报」查看。</p>
      <Textarea aria-label="举报原因" maxLength={400} required disabled={busy} value={reason}
        onChange={e=>setReason(e.target.value)} placeholder="请说明问题"/>
      <div className="chat-buttons">
        <Button disabled={busy||!reason.trim()} size="sm">提交举报</Button>
        <Button type="button" variant="ghost" disabled={busy} size="sm" onClick={()=>setReport(false)}>取消</Button>
      </div>
    </form>}
  </>;
}
