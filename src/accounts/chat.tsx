import { motion, useReducedMotion } from "motion/react";
import { transitions } from "../lib/motion";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeftIcon, ChecksIcon, CaretDownIcon, ChatCircleIcon, PaperPlaneTiltIcon, UsersIcon } from "@phosphor-icons/react";
import type { ChatHistory, ChatReview, ChatThread } from "../api/contracts/chat";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import type { ReaderAccount } from "./account-consumer";
import { AccountClientError } from "./client";
import { ChatSettings, MessageBody, PollEditor, type Change, type Configure } from "./chat-controls";
const errors: Record<string, string> = {
  CHAT_INVALID: "请检查输入内容和长度。",
  CHAT_LIMIT: "操作太频繁，请稍后再试。",
  CHAT_UNAVAILABLE: "会话或操作不可用。请检查 UID、成员身份和接收偏好。",
  ADMIN_REQUIRED: "需要管理员权限。",
  CHAT_REVIEW_CONFLICT: "不能处理涉及自己的举报，请交给其他管理员。",
  CHAT_CONFLICT: "会话状态已变更，请刷新后检查消息、成员或投票状态。",
  IDENTITY_CHANGED: "登录状态已变化，请重新进入消息页。",
};
function explain(error: unknown) {
  return (error instanceof AccountClientError && errors[error.code]) || "连接中断，请稍后重试。";
}

function useUpdates(refresh: () => void) {
  const [live, setLive] = useState(false);
  useEffect(() => {
    let closed = false;
    const stream = typeof EventSource === "undefined" ? null : new EventSource("/api/me/chat/live");
    if (stream) {
      stream.onopen = () => { if (!closed) setLive(true); };
      stream.onerror = () => { if (!closed) setLive(false); };
      stream.onmessage = event => { if (!closed && event.data === "changed") refresh(); };
    }
    const visible = () => { if (!document.hidden) refresh(); };
    const timer = setInterval(visible, 25_000);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", visible);
    return () => {
      closed = true;
      stream?.close();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", visible);
    };
  }, [refresh]);
  return live;
}

type ChatProps = { account: ReaderAccount; uid: string; to: string };
export function ChatInbox({ account, uid, to }: ChatProps) {
  const [threads, setThreads] = useState<ChatThread[]>();
  const [selected, setSelected] = useState("");
  const [form, setForm] = useState<"direct" | "create" | "settings" | null>(to ? "direct" : null);
  const [value, setValue] = useState(to);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const nonce = useRef("");
  const [version, update] = useState(0);
  const refresh = useCallback(() => update(n => n+1), []);
  const live = useUpdates(refresh);
  const owner = account.me!.user.id;
  const api = account.api;
  useEffect(() => {
    const controller = new AbortController();
    void api.chatList({}, {context:{owner},signal:controller.signal}).then(items => {
      if (controller.signal.aborted) return;
      setThreads(items);
      setOffline(false);
    }).catch(() => { if (!controller.signal.aborted) setOffline(true); });
    return () => controller.abort();
  }, [api, owner, version]);

  async function perform<T>(operation:()=>Promise<T>):Promise<T|undefined> {
    if (pending.current) return;
    pending.current = true;
    setError(""); setBusy(true);
    try {
      const result = await operation();
      refresh();
      return result;
    } catch (e) {
      setError(explain(e));
      if (e instanceof AccountClientError && ["CHAT_UNAVAILABLE","CHAT_CONFLICT","ADMIN_REQUIRED"].includes(e.code)) refresh();
    } finally { pending.current = false; setBusy(false); }
  }
  const change: Change = body => perform(async()=> (await api.chatChange({body},{context:{owner}})).id);
  const configure: Configure = body => perform(()=>api.chatPrivacyChange({body},{context:{owner}}));
  const review = async (body:ChatReview) => !!await perform(()=>api.chatReview({body},{context:{owner}}));
  function choose(id: string) { setSelected(id); setForm(null); setError(""); }
  function start(mode: "direct" | "create" | "settings") {
    setError(""); setForm(mode); setValue(""); setSelected(""); nonce.current = "";
  }
  async function create() {
    if (!form || form==="settings" || !value.trim() || busy) return;
    nonce.current ||= crypto.randomUUID();
    const id = await change(form === "direct"
      ? {action:form,uid:value.trim()} : {action:form,title:value.trim(),clientId:nonce.current});
    if (id) { choose(id); setValue(""); nonce.current = ""; }
  }
  const active = threads?.find(t => t.id === selected);
  const count = threads?.reduce((n,t) => n + t.unread + Number(t.state === "invited"),0) ?? 0;
  const back = <Button variant="ghost" size="sm" aria-label="返回会话列表" disabled={busy} onClick={()=>choose("")}><ArrowLeftIcon /></Button>;
  return <main className="container messages-page">
    <header className="messages-heading">
      <h1>消息{count > 0 && <span className="chat-badge" aria-label={count+" 条未读"}>{count}</span>}</h1>
      <span className="chat-live" data-live={live && !offline}>UID {uid} · {offline ? "连接中断" : live ? "实时接收" : "定时同步"}</span>
    </header>
    {(error || offline) && <div className="chat-alert" role="alert">{error || "暂时无法更新消息。"}
      <Button size="sm" variant="ghost" onClick={()=>{setError("");refresh()}}>刷新</Button></div>}
    <div className="chat-shell" data-open={Boolean(form || selected)}>
      <aside className="chat-inbox" aria-label="会话列表">
        <div className="chat-actions">
          <Button size="sm" disabled={busy} onClick={()=>start("direct")}><ChatCircleIcon />发起私聊</Button>
          <Button size="sm" disabled={busy} variant="outline" onClick={()=>start("create")}><UsersIcon />建群</Button>
        </div>
        <Button className="chat-settings-link" size="sm" disabled={busy} variant={form==="settings"?"secondary":"ghost"}
          onClick={()=>start("settings")}>消息偏好与举报{account.me?.admin && "审核"}</Button>
        {!threads ? <p>正在同步会话…</p> : !threads.length && <p>还没有会话。可以输入对方公开主页上的 UID 发起私聊。</p>}
        {threads?.map(t => <Button variant="ghost" type="button" className="chat-row" key={t.id} onClick={()=>choose(t.id)}
          disabled={busy} aria-current={t.id === selected ? "true" : undefined}>
          <span className="chat-symbol">{t.group ? <UsersIcon size={19}/> : <ChatCircleIcon size={19}/>}</span>
          <span><strong>{t.title}</strong><small>{t.state === "invited" ? (t.group ? "群聊邀请" : "私聊请求") :
            t.state === "waiting" ? "等待对方确认" : t.muted ? "已静音" : t.group ? "群组" : "私聊"} · {new Date(t.updated).toLocaleDateString("zh-CN")}</small></span>
          {t.unread > 0 ? <span className="chat-badge">{t.unread}</span> : t.state==="invited" && <span className="chat-badge">新</span>}
        </Button>)}
      </aside>
      <section className="chat-panel" aria-label="聊天窗口">
        {form==="settings" ? <>
          <div className="chat-heading">{back}<h2>偏好与举报</h2></div>
          <ChatSettings {...{account,version,configure,review,refresh,busy}}/>
        </> : form ? <><div className="chat-heading">{back}<h2>{form === "direct" ? "发起私聊" : "新建群组"}</h2></div>
          <form className="chat-form" onSubmit={e=>{e.preventDefault();void create()}}>
            <label id="chat-new-label" htmlFor="chat-new">{form==="direct"?"对方的公开 UID":"群组名称"}</label>
            <Input autoFocus id="chat-new" value={value} required inputMode={form==="direct"?"numeric":"text"}
              maxLength={form==="direct"?19:40} disabled={busy} onChange={e=>{setValue(e.target.value);nonce.current=""}}/>
            <p>{form==="direct"?"对方会看到你的昵称和 UID。同意后才可以互发消息。":"创建后可邀请有公开主页的读者。群成员能看到彼此的昵称和 UID，最多 50 人。"}</p>
            <Button disabled={!value.trim()||busy}>{form==="direct"?"发送私聊请求":"创建群组"}</Button>
          </form></> :
          active ? <><div className="chat-heading">{back}<h2>{active.title}</h2>
            <span>{active.group?"群聊":"私聊"}</span></div>
            {active.state==="joined" ?
              <Conversation key={active.id} {...{api,owner,uid,change,configure,busy,refresh,version}} thread={active} /> :
              <div className="chat-form">
                {active.state==="invited"?<>
                  <p>{active.ownerName}（UID {active.owner}）{active.group?"邀请你加入群聊。加入后，群内可见你的昵称和 UID，只能查看加入后的消息。":"希望和你私聊。"}</p>
                  <div className="chat-actions">
                    <Button disabled={busy} onClick={()=>void change({action:"accept",id:selected})}>接受邀请</Button>
                    <Button disabled={busy} variant="outline" onClick={async()=>{if(await change({action:"decline",id:selected}))choose("")}}>拒绝</Button>
                    <Button disabled={busy} variant="ghost" onClick={async()=>{
                      if (window.confirm("屏蔽后将隐藏双方在私聊和群聊中的消息，确认屏蔽？")
                        && await configure({action:"block",uid:active.owner,blocked:true})) choose("");
                    }}>屏蔽发起人</Button>
                  </div>
                </>:<p>已发送请求，等待对方确认。</p>}
              </div>}
          </> : <div className="chat-placeholder">{selected && back}<ChatCircleIcon size={40}/><h2>{selected?"会话暂不可用":"选择会话开始聊天"}</h2>
            <p>聊聊你最近读过的故事。涉及关键剧情时，记得勾选剧透。</p></div>}
      </section>
    </div>
  </main>;
}

type ConversationProps = {
  api: ReaderAccount["api"]; uid: string; owner: string; thread: ChatThread;
  version: number; change: Change; configure: Configure; busy: boolean; refresh: () => void;
};

function Conversation({api,owner,uid,thread,version,change,configure,busy,refresh}: ConversationProps) {
  const reduce = useReducedMotion();
  const {id,group} = thread;
  const host = group && thread.owner === uid;
  const [history, setHistory] = useState<ChatHistory>();
  const [failed,setFailed] = useState(false);
  const [draft,setDraft] = useState("");
  const [invite,setInvite] = useState("");
  const [spoiler,setSpoiler] = useState(false);
  const [details,setDetails] = useState(false);
  const [reply,setReply] = useState<number>();
  const [poll,setPoll] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  function block(target:string,blocked=true) {
    if (!blocked || window.confirm("确认屏蔽这位读者？双方将无法私聊或互邀，同群消息也会彼此隐藏。"))
      void configure({action:"block",uid:target,blocked});
  }
  const [older,setOlder] = useState(false);
  const nonce = useRef("");
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const lastRead = useRef(0);
  const firstSeq = useRef<number | undefined>(undefined);
  const historyRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    historyRequest.current = controller;
    const opts = {context:{owner},signal:controller.signal};
    async function load() {
      const fresh = await api.chatHistory({params:{id}},opts);
      const before = reply ? Math.min(reply, firstSeq.current ?? reply) : firstSeq.current;
      // 只重取已翻阅的历史页，撤回后旧正文不会留在展开的消息列表。
      while (before && fresh.more && fresh.messages[0]?.seq>before) {
        const previous = await api.chatHistory({params:{id},query:{before:String(fresh.messages[0].seq)}},opts);
        fresh.messages.unshift(...previous.messages);
        fresh.more = previous.more;
      }
      if (controller.signal.aborted) return;
      setHistory(fresh); setFailed(false);
      if (follow.current) requestAnimationFrame(()=>{if (log.current) log.current.scrollTop=log.current.scrollHeight;});
    }
    void load().catch(()=>{if(!controller.signal.aborted){setHistory(undefined);setFailed(true)}});
    return ()=>controller.abort();
  },[version,api,id,owner,reply]);

  const latest = history?.messages.at(-1)?.seq ?? 0;
  const markRead = useCallback(()=>{
    if (poll || document.hidden || !follow.current || (!thread.unread && !thread.muted) || !latest || lastRead.current>=latest) return;
    lastRead.current=latest;
    void api.chatChange({body:{action:"read",id,seq:latest}},{context:{owner}}).then(refresh)
      .catch(()=>{ lastRead.current=0; });
  },[api,id,owner,latest,thread.unread,thread.muted,poll,refresh]);
  useEffect(()=>{
    markRead();
    document.addEventListener("visibilitychange",markRead);
    return ()=>document.removeEventListener("visibilitychange",markRead);
  },[markRead,version]);

  async function more() {
    const first=history?.messages[0];
    // 旧翻页请求不能在撤回或屏蔽触发的新一轮刷新后，把已隐藏的内容拼回列表。
    const signal=historyRequest.current?.signal;
    if (!first || older || !signal || signal.aborted) return;
    setOlder(true);
    try {
      const previous=await api.chatHistory({params:{id},query:{before:String(first.seq)}},{context:{owner},signal});
      const node=log.current;
      if (!node || signal.aborted) return;
      const distance=node.scrollHeight-node.scrollTop;
      firstSeq.current=previous.messages[0]?.seq ?? first.seq;
      follow.current=false;
      setHistory(h=>h?.messages[0]?.seq===first.seq?{...h,messages:[...previous.messages,...h.messages],more:previous.more}:h);
      requestAnimationFrame(()=>{node.scrollTop=node.scrollHeight-distance});
    } catch { if (!signal.aborted) setFailed(true); } finally { setOlder(false); }
  }
  const quoted=history?.messages.find(m=>m.seq===reply);
  const invalidReply=!!reply && !quoted?.text;
  async function send() {
    if (!draft.trim() || busy || !history || invalidReply) return;
    nonce.current ||= crypto.randomUUID();
    if (await change({action:"send",id,text:draft,spoiler,clientId:nonce.current,replyTo:reply})) {
      nonce.current="";setDraft("");setSpoiler(false);setReply(undefined);follow.current=true;
    }
  }
  const peerRead=group?0:history?.members.find(m=>m.uid!==uid)?.read ?? 0;
  return <>
    <div className="chat-tools">
      <Button variant="ghost" size="sm" type="button" aria-expanded={details} onClick={()=>{setDetails(v=>!v);setPoll(false)}}>
        {group?"群成员 · "+(history?.members.filter(m=>!m.invited).length??0):"会话详情"} <CaretDownIcon size={16}/>
      </Button>
      {group && <Button variant="ghost" size="sm" type="button" disabled={busy} aria-pressed={thread.muted}
        onClick={()=>void change({action:"mute",id,muted:!thread.muted})}>{thread.muted?"取消静音":"群静音"}</Button>}
      {thread.muted && <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={refresh}>刷新消息</Button>}
      {group && <Button variant="ghost" size="sm" type="button" disabled={busy||!history} aria-expanded={poll}
        onClick={()=>{setPoll(v=>!v);setDetails(false)}}>{poll?"取消投票编辑":"发起投票"}</Button>}
    </div>
    {details && <div className="chat-members">
      {host && <form onSubmit={async e=>{e.preventDefault();if(await change({action:"invite",id,uid:invite.trim()})) setInvite("")}}>
        <Input aria-label="邀请成员 UID" placeholder="输入公开 UID" inputMode="numeric" maxLength={19} value={invite} onChange={e=>setInvite(e.target.value)} />
        <Button size="sm" disabled={busy||!invite.trim()}>邀请入群</Button>
      </form>}
      {history?.members.map(m=><div key={m.uid}><span>{m.name} · UID {m.uid} {group&&m.uid===thread.owner?"（群主）":m.invited?"（待确认）":""}</span>
        {m.uid!==uid && <Button size="sm" variant="ghost" disabled={busy} onClick={()=>block(m.uid,!m.blocked)}>
          {m.blocked?"解除屏蔽":"屏蔽"}</Button>}
        {host&&m.uid!==uid&&<Button size="sm" variant="ghost" disabled={busy} onClick={()=>{
          if(window.confirm("将 "+m.name+" 从当前群组移除？"))void change({action:"remove",id,uid:m.uid});
        }}>移除</Button>}</div>)}
      <Button size="sm" variant="outline" disabled={busy} onClick={()=>{
        if(window.confirm(host?"解散后所有成员都将失去该群历史，无法恢复。确认解散？":group?"确认退出群聊？重新加入后只能看到新消息。":"确认结束私聊？双方将无法重新发起本次私聊。"))
          void change({action:host?"disband":"leave",id});
      }}>{host?"解散群组":group?"退出群聊":"结束私聊"}</Button>
    </div>}
    {poll && <PollEditor {...{id,busy,change}} close={sent=>{setPoll(false);if(sent)follow.current=true}}/>}
    <div className="chat-log" hidden={poll} role="log" aria-label="聊天记录" ref={log} onScroll={e=>{
      const n=e.currentTarget;follow.current=n.scrollHeight-n.clientHeight-n.scrollTop<42;
      markRead();
    }}>
      {failed && <Button type="button" variant="ghost" size="sm" onClick={refresh}>读取失败，点击重试</Button>}
      {history?.more && <Button type="button" variant="ghost" size="sm" disabled={older} onClick={()=>void more()}>加载更早的消息</Button>}
      {history && !history.messages.length && <p>还没有消息，打个招呼吧。</p>}
      {history?.messages.map(m=><motion.article initial={reduce || m !== history.messages.at(-1) ? false : {opacity: 0.5, y: 4}} animate={{opacity: 1, y: 0}} transition={transitions.reveal} key={m.seq} data-own={m.sender===uid}>
        <div className="chat-byline">
          {m.sender===uid?"我":m.name}
          <time dateTime={new Date(m.sent).toISOString()}>{new Date(m.sent).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"})}</time>
          {m.sender===uid && peerRead>=m.seq && <span><ChecksIcon size={14}/>已读</span>}
          {m.canRecall && Date.now()-m.sent<120000 && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={()=>void change({action:"recall",id,seq:m.seq})}>撤回</Button>}
        </div>
        <MessageBody {...{id,busy,change,host}} message={m} own={m.sender===uid} block={()=>block(m.sender)}
          reply={()=>{setReply(m.seq);nonce.current="";editor.current?.focus()}}/>
      </motion.article>)}
    </div>
    <form className="chat-compose" hidden={poll} onSubmit={e=>{e.preventDefault();void send()}}>
      {reply && <div className="chat-reply">
        <span>{invalidReply?"原消息已不可用，请取消引用": "回复 "+quoted?.name+" · "+(quoted?.spoiler?"含剧透":quoted?.text)}</span>
        <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={()=>{setReply(undefined);nonce.current=""}}>取消引用</Button>
      </div>}
      <Textarea ref={editor} aria-label="消息正文" placeholder="输入消息，Shift + Enter 换行" maxLength={2000} rows={2}
        disabled={busy||!history} value={draft} onChange={e=>{setDraft(e.target.value);nonce.current=""}}
        onKeyDown={e=>{ if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229){
          e.preventDefault();void send();
        }}}/>
      <div><label><input type="checkbox" checked={spoiler} disabled={busy} onChange={e=>{setSpoiler(e.target.checked);nonce.current=""}}/>含剧透</label>
        <small>{draft.length} / 2000</small>
        <Button size="sm" disabled={busy||!draft.trim()||!history||invalidReply}><PaperPlaneTiltIcon/>发送</Button></div>
    </form>
  </>;
}
