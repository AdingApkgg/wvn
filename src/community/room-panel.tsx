import { NativeSelect } from "../components/ui/native-select";
import { Label } from "../components/ui/label";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { Button } from "../components/ui/button";
import { useEffect, useState, useRef, useCallback } from "react";
import { useSearchParams } from "react-router";
import { RoomClient, type RoomSnapshot } from "../../public/player/room-client.mjs";
import type { CommunityProps } from "./types";
import { useCommunityReady } from "./access";

type Poll={id:string,question:string,choices:string[],counts:number[],mine:number|null,
  result:number|null,expires:number,position:number,status:string};
type Snapshot=RoomSnapshot & {poll:Poll|null;messages?:{seq:number;actor:string;text:string}[]};
function advance(version:string){
  return !window.dispatchEvent(new CustomEvent("wvn-reading-advance",{detail:version,cancelable:true}));
}
const valid=/^[a-f0-9-]{36}$/;
const roomMessage=(code:string)=>({
  chat_rate_limited:"消息发送过快，稍后再发。",bad_decision:"请检查内容和字数。",
  already_voted:"每位成员仅能投一次。",poll_active:"已有投票进行中。",not_leading:"只能确认当前最高票选项。",
  owner_required:"仅房主可操作。",stale_poll:"投票已过期或已结束。",stale_position:"剧情位置已改变，请刷新。",
  version_mismatch:"房间版本和当前游戏不一致。",duplicate_choice:"请填写不同的选项。",room_full:"房间已满。",not_a_member:"你已不在房间内。",
  room_closed:"房间已关闭。",room_unavailable:"当前环境未开放一起玩服务。",version_not_found:"该版本已不可用。"
} as Record<string,string>)[code]||"房间不可用，请检查房间号或稍后重试。";

export function Rooms({account,works,workId,versionId}:CommunityProps){
  const [params]=useSearchParams();
  const user=account.me!.user.id,binding=account.me!.binding;
  const versions=works.flatMap(w=>w.versions.map(v=>({...v,label:w.title+" · "+v.engine+" · 版本 "+v.number})));
  const [selected,select]=useState(versionId||works.find(w=>w.id===workId)?.versions[0]?.id||versions[0]?.id||"");
  const key="wvn:reading-room:"+user+":"+(versionId||"web");
  const [invite,enter]=useState(()=>params.get("room")||new URLSearchParams(location.hash.slice(1)).get("room")||"");
  const [id,setId]=useState(()=>{try{return sessionStorage.getItem(key)||""}catch{return ""}});
  const [room,show]=useState<Snapshot|null>(null),[live,connected]=useState(false),[error,warn]=useState(""),
    [busy,pending]=useState(false),[now,tick]=useState(Date.now),[notice,tell]=useState("");
  const seq=useRef(0);
  const [following,setFollowing]=useState(false);
  const follow=useRef<{owner:string;position:number;last:number}|null>(null);
  const stop=useCallback(()=>{follow.current=null;setFollowing(false)},[]);
  useEffect(()=>{
    document.addEventListener("visibilitychange",stop);
    window.addEventListener("wvn-stop-reading",stop);
    return ()=>{document.removeEventListener("visibilitychange",stop);window.removeEventListener("wvn-stop-reading",stop)};
  },[stop]);
  useEffect(()=>{
    if(!following)return;
    window.dispatchEvent(new CustomEvent("wvn-following",{detail:true}));
    return ()=>{window.dispatchEvent(new CustomEvent("wvn-following",{detail:false}))};
  },[following]);
  const ready=useCommunityReady();
  const available=room&&versions.find(v=>v.id===room.versionId);
  const host=room?.ownerUserId===user, poll=room?.poll;
  const current=room?.status==="open"&&room.members.some(m=>m.userId===user);
  const apply=useCallback((value:Snapshot)=>{
    if(!versionId||value.versionId===versionId)show(old=>!old||old.id!==value.id||old.seq<=value.seq?value:old);
  },[versionId]);
  function changeRoom(value:string){
    stop();setId(value);tell("");warn("");if(!value)show(null);
    try{if(value)sessionStorage.setItem(key,value);else sessionStorage.removeItem(key)}catch{}
  }
  const call=useCallback(async(path:string,data?:object,signal?:AbortSignal)=>{
    const r=await fetch("/api/rooms"+path,{method:data?"POST":"GET",credentials:"same-origin",cache:"no-store",
      signal,headers:{"content-type":"application/json","x-wg-binding":binding},body:data?JSON.stringify(data):undefined});
    const out=await r.json().catch(()=>null);
    if(!r.ok||!out)throw new Error(out?.error??"room_unavailable");
    return out;
  },[binding]);
  useEffect(()=>{
    if(!ready||!id||!valid.test(id))return;
    const ac=new AbortController(),client=new RoomClient({roomId:id,preferWebTransport:false,headers:{"x-wg-binding":binding}});
    let loading=false,again=false;
    async function pull(){
      if(loading){again=true;return}
      loading=true;
      try{
        do{
          again=false;
          const s=await call("/"+id,undefined,ac.signal);
          if(ac.signal.aborted)return;
          apply(s);
          if(s.status==="closed"){client.close();connected(false)}
        }while(again)
      }catch(e){
        if(!ac.signal.aborted){
          const code=(e as Error).message;
          if(["not_a_member","member_banned","room_closed","room_not_found","unauthorized","version_not_found"].includes(code)){
            client.close();changeRoom("");
          }
          warn(roomMessage(code));
        }
      }finally{loading=false}
    }
    client.addEventListener("event",event=>{
      if(ac.signal.aborted)return;
      const item=(event as CustomEvent).detail;
      const current=follow.current;
      if(current){
        if(["owner.changed","room.closed","state","poll.opened","member.kicked"].includes(item.kind))stop();
        else if(item.kind==="reading.advance"){
          const time=Date.now();
          if(!versionId||item.actor!==current.owner||item.data.version!==versionId||
            item.data.position!==current.position||time-current.last<500||Math.abs(time-item.data.at)>5000||
            document.hidden||document.querySelector("dialog[open]")||!advance(versionId)){
            stop();tell("跟读已暂停，请核对画面后再开启。");
          }else{current.position=item.seq;current.last=time}
        }
      }
      void pull();
    });
    client.addEventListener("connected",()=>{if(!ac.signal.aborted){connected(true);void pull()}});
    client.addEventListener("disconnected",()=>{if(!ac.signal.aborted){stop();connected(false)}});
    void client.connect().catch(()=>{if(!ac.signal.aborted)connected(false)});
    void pull();
    const timer=window.setInterval(()=>void pull(),12000);
    return ()=>{ac.abort();clearInterval(timer);client.close();stop();connected(false)};
  },[id,apply,binding,call,ready,stop,versionId]);
  useEffect(()=>{if(poll?.status!=="open"&&poll?.status!=="expired")return;tick(Date.now());
    const timer=setInterval(()=>tick(Date.now()),1000);return ()=>clearInterval(timer)},[poll?.id,poll?.status]);
  useEffect(()=>()=>{seq.current++},[]);
  async function run(path:string,data:object,mode:"join"|"leave"|"update"="update"){
    if(busy)return false;
    pending(true);warn("");tell("");const expected=++seq.current;
    try{
      const result=await call(path,data);
      if(expected!==seq.current)return false;
      if(mode==="leave")changeRoom("");
      else if(mode==="join"){changeRoom(result.id);apply(result)}
      else apply(path.endsWith("/decision")?result:await call("/"+id));
      return true;
    }catch(e){
      if(expected===seq.current)warn(roomMessage((e as Error).message));
      return false;
    }finally{if(expected===seq.current)pending(false)}
  }
  function decision(body:object){
    if(!room)return;
    return run("/"+id+"/decision",{version:room.versionId,position:room.stateSeq,...body});
  }
  const active=poll?.status==="open"&&now<poll.expires;
  const grace=!!poll&&!active&&["open","expired"].includes(poll.status)&&now<poll.expires+120000&&poll.counts.some(Boolean);
  const checkpoint=room?.state&&typeof room.state==="object"&&"checkpoint" in room.state&&typeof room.state.checkpoint==="string"?room.state.checkpoint:"";
  return <section className="community-stack">
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {!id?<div className="community-card community-stack">
      <h2>一起玩</h2><p>最多 8 人。房主发起剧情投票，确认最高票选项后全员可见。每位读者在自己的游戏中做选择，进度与存档独立。</p>
      {!versionId&&<label>选择游玩版本<NativeSelect value={selected} onChange={e=>select(e.target.value)}>
        {versions.map(v=><option key={v.id} value={v.id}>{v.label}</option>)}</NativeSelect></label>}
      <Button variant="secondary" disabled={busy||!selected} onClick={()=>void run("",{versionId:selected},"join")}>创建房间</Button>
      <form className="community-row" onSubmit={e=>{e.preventDefault();if(valid.test(invite))void run("/"+invite+"/join",versionId?{versionId}:{},"join")}}>
        <Input aria-label="房间号" placeholder="输入房间号" value={invite} onChange={e=>enter(e.target.value.trim())}/>
        <Button variant="secondary" disabled={busy||!valid.test(invite)} type="submit">加入房间</Button>
      </form>
    </div>:<>
      <div className="community-card community-stack">
        <div className="community-row"><h2>{available?.label||"正在读取房间"}</h2>
          <small>{!current&&room?"已关闭":live?"实时连接":"定时同步"}</small></div>
        <div className="community-row"><code>{id}</code>
          <Button variant="secondary" onClick={async()=>{try{await navigator.clipboard.writeText(id);tell("房间号已复制")}catch{tell("可选中房间号手动复制")}}}>复制房间号</Button>
          {current&&<Button variant="secondary" onClick={async()=>{
            const link=location.origin+"/community?tab=rooms&room="+id;
            try{await navigator.clipboard.writeText(link);tell("邀请链接已复制")}catch{tell(link)}
          }}>复制邀请链接</Button>}
          {!versionId&&available&&<a href={available.url+"#room="+id} target="_blank" rel="noopener noreferrer">打开游戏 ↗</a>}
        </div>
        {current&&available&&room?.members.map(m=><div className="community-row" key={m.userId}>
          <strong>{m.displayName} {room.ownerUserId===m.userId?"· 房主":""} {m.userId===user?"· 我":""}</strong>
          {host&&m.userId!==user&&<>
            <Button variant="secondary" disabled={busy} onClick={()=>{if(confirm("移交房主会取消当前投票，确认移交？"))void decision({action:"transfer",target:m.userId})}}>移交房主</Button>
            <Button variant="secondary" disabled={busy} onClick={()=>{if(confirm("移出该成员并禁止重新进入？"))void run("/"+id+"/kick",{userId:m.userId})}}>移出</Button></>}
        </div>)}
        {current?<Button variant="secondary" disabled={busy} onClick={()=>{if(!host||confirm("确认关闭所有人的房间？"))void run("/"+id+(host?"/close":"/leave"),{},"leave")}}>{host?"关闭房间":"退出房间"}</Button>:
          <Button variant="secondary" onClick={()=>changeRoom("")}>返回大厅</Button>}
      </div>
      {current&&available&&<section className="community-card community-stack">
        <strong>共读位置 · {checkpoint||"开始阅读"}</strong>
        {host&&<form className="community-row" onSubmit={async e=>{
          e.preventDefault();const form=e.currentTarget;
          const label=String(new FormData(form).get("label")).trim();
          if(!label||((active||grace)&&!confirm("切换剧情位置将取消当前投票，继续？")))return;
          if(await decision({action:"checkpoint",label}))form.reset();
        }}>
          <Input aria-label="新剧情位置" name="label" maxLength={100} required placeholder="章节、场景或选项提示"/>
          <Button variant="secondary" disabled={busy}>同步位置</Button>
        </form>}
        {versionId&&room&&<div className="community-row">
          {host?<Button type="button" disabled={busy||!live||active||grace}
            onClick={async()=>{
              if(await decision({action:"advance"})&&!advance(versionId))warn("指令已发送，本机尚未进入可推进状态，请先对齐画面。");
            }}>全员下一句</Button>:
            <Button type="button" aria-pressed={following} disabled={!following&&(!live||active||grace)}
              onClick={e=>{
                if(follow.current)return stop();
                follow.current={owner:room.ownerUserId,position:room.stateSeq,last:0};
                setFollowing(true);e.currentTarget.closest("dialog")?.close();
              }}>{following?"暂停跟读":"跟随房主推进"}</Button>}
        </div>}
        <small>请先对齐剧情。跟读时房主可触发一次游戏推进，弹出菜单或选项前请暂停，避免误选。断线、切到后台或开始投票会暂停跟读。跳转和读档需各自操作。</small>
      </section>}
      {current&&available&&<section className="community-card community-stack">
        <strong>房间聊天</strong>
        <div role="log" className="max-h-56 space-y-2 overflow-y-auto break-words" ref={el=>{if(el)el.scrollTop=el.scrollHeight}}>
          {room?.messages?.length?room.messages.map(m=><p key={m.seq}><strong>{room.members.find(x=>x.userId===m.actor)?.displayName??"已离开成员"}</strong>　{m.text}</p>):<small>加入房间后可查看最近 30 条消息。</small>}
        </div>
        <form className="community-row" onSubmit={async e=>{
          e.preventDefault();const form=e.currentTarget;
          const text=String(new FormData(form).get("text")??"").trim();
          if(text&&await decision({action:"chat",text,messageId:crypto.randomUUID()}))form.reset();
        }}>
          <Input aria-label="房间消息" name="text" maxLength={280} placeholder="发给房间内的成员" required readOnly={busy}/>
          <Button disabled={busy} type="submit">发送</Button>
        </form>
      </section>}
      {available&&poll&&<article className="community-card community-stack">
        <h3>{poll.question}</h3>
        <small>剧情位置 {poll.position} · {active?Math.ceil((poll.expires-now)/1000)+" 秒后截止":
          grace?"投票已截止，等待房主确认 · 剩余 "+Math.ceil((poll.expires+120000-now)/1000)+" 秒":poll.status==="confirmed"?"房主已确认":poll.status==="cancelled"?"已取消":"已过期"}</small>
        {poll.choices.map((v,i)=><div className="community-row" key={i}>
          <Button variant="secondary" aria-pressed={poll.mine===i} disabled={!current||!active||busy||poll.mine!==null}
            onClick={()=>void decision({action:"vote",poll:poll.id,choice:i})}>{v} · {poll.counts[i]} 票</Button>
          {poll.result===i&&<strong>房主选择</strong>}
          {(active||grace)&&current&&host&&poll.counts[i]>0&&Math.max(...poll.counts)===poll.counts[i]&&
            <Button variant="secondary" disabled={busy} onClick={()=>{if(confirm((active?"提前结束投票，":"")+"向全员确认选择「"+v+"」？"))void decision({action:"confirm",poll:poll.id,choice:i})}}>确认此项</Button>}
        </div>)}
        {(active||grace)&&current&&host&&<Button variant="secondary" disabled={busy} onClick={()=>void decision({action:"cancel",poll:poll.id})}>取消投票</Button>}
      </article>}
      {current&&host&&available&&!active&&!grace&&<form className="community-card community-stack" onSubmit={async e=>{
        e.preventDefault();const form=e.currentTarget,fd=new FormData(form);
        const choices=String(fd.get("choices")).split("\n").map(s=>s.trim()).filter(Boolean);
        if(choices.length<2||choices.length>8||choices.some(v=>v.length>100))return warn("请填写 2 到 8 个选项，每项不超过 100 字。");
        if(await decision({action:"open",question:fd.get("question"),choices,duration:Number(fd.get("duration"))}))form.reset();
      }}>
        <Label>剧情问题<Input required maxLength={100} name="question"/></Label>
        <Label>路线选项<Textarea required name="choices" rows={3} placeholder="每行一个选项，最多 8 项"/></Label>
        <NativeSelect name="duration" aria-label="有效时间" defaultValue="300"><option value="60">1 分钟</option><option value="300">5 分钟</option><option value="900">15 分钟</option></NativeSelect>
        <Button type="submit" disabled={busy}>发起剧情投票</Button>
      </form>}
    </>}
  </section>
}
