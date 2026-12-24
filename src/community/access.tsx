import { Button } from "../components/ui/button";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { AccountClientError } from "../accounts/client";
import { AccountConsumer, type ReaderAccount } from "../accounts/account-consumer";
import { useContentAccess } from "../content/client";
import type { CommunityAction, CommunityHome } from "../api/contracts/community";
import type { CommunityProps } from "./types";

export type HubProps = CommunityProps & { home:CommunityHome, refresh:()=>void,
  update:(body:CommunityAction)=>Promise<void> };
export function explain(error:unknown) {
  const m:Record<string,string>={
    PROFILE_REQUIRED:"请先到设置公开个人主页，再进行公开互动。",
    COMMUNITY_CONFLICT:"内容已变更，重新打开后再试。",
    COMMUNITY_UNAVAILABLE:"内容已隐藏、下架或不可用。",
    IDENTITY_CHANGED:"登录状态已改变，请重新打开页面。",
    BODY_TOO_LARGE:"提交内容过大，请精简后重试。",
    CHAT_LIMIT:"操作过于频繁，请稍后再试。"
  };
  return (error instanceof AccountClientError&&m[error.code])||"暂时无法完成操作，请重试。";
}
type Options = {work?:string,version?:string,children:(props:HubProps)=>ReactNode};
const CommunityReady=createContext(false);
export function useCommunityReady(){return useContext(CommunityReady)}
function Loaded({account,work="",version="",children}:Options & {account:ReaderAccount}){
  const [home,setHome]=useState<CommunityHome>(), [failed,fail]=useState(false),[revision,reload]=useState(0);
  const refresh=useCallback(()=>reload(n=>n+1),[]);
  const api=account.api,owner=account.me!.user.id;
  const ready=useCommunityReady();
  useEffect(()=>{
    if(!ready)return;
    const ac=new AbortController();
    void api.communityHome({},{context:{owner},signal:ac.signal}).then(h=>{
      if(!ac.signal.aborted){setHome(h);fail(false)}
    }).catch(()=>{if(!ac.signal.aborted)fail(true)});
    return ()=>ac.abort();
  },[api,owner,revision,ready]);
  const update=useCallback(async(body:CommunityAction)=>{
    await api.communityChange({body},{context:{owner}});
    refresh();
  },[api,owner,refresh]);
  const retry=<p role="alert">暂时无法读取社区数据。<Button variant="secondary" onClick={()=>{fail(false);refresh()}}>重试</Button></p>;
  if(!home)return failed?retry:<p role="status">正在同步社区…</p>;
  if((work&&!home.works.some(w=>w.id===work))||(version&&!home.works.some(w=>(!work||w.id===work)&&w.versions.some(v=>v.id===version))))
    return <p role="alert">作品或版本不可用。<Link to="/community">返回社区</Link></p>;
  return <>{failed&&retry}{children({account,works:home.works,home,admin:home.admin,workId:work,versionId:version,refresh,update})}</>;
}

function Checked({account,...props}:Options & {account:ReaderAccount}){
  const {access,loading,error,pendingPublic,enabled,refresh,setMode}=useContentAccess();
  const [confirmed,remember]=useState<string>();
  const [departing,hide]=useState(false);
  useEffect(()=>{
    if(!enabled)return;
    // 标签页隐藏时服务立即收起受限内容，回到页面后才会启动资格复查。
    const suspend=()=>hide(true);
    const visibility=()=>hide(document.hidden);
    const shown=(e:PageTransitionEvent)=>{if(e.persisted)hide(false)};
    document.addEventListener("visibilitychange",visibility);
    window.addEventListener("beforeunload",suspend);
    window.addEventListener("pagehide",suspend);
    window.addEventListener("pageshow",shown);
    return ()=>{
      document.removeEventListener("visibilitychange",visibility);
      window.removeEventListener("beforeunload",suspend);
      window.removeEventListener("pagehide",suspend);
      window.removeEventListener("pageshow",shown);
    };
  },[enabled]);
  useEffect(()=>{if(loading&&!document.hidden)hide(false)},[loading]);
  const mismatch=enabled&&!access.authenticated;
  const ready=!departing&&!loading&&!pendingPublic&&!error&&!mismatch;
  const scope=JSON.stringify([access.displayMode,access.canViewRestricted,access.eligibility,access.requiredPolicyVersion]);
  // 临时公共快照不能替换上一次已确认的权限，也不能触发隐藏面板加载。
  useLayoutEffect(()=>{if(ready)remember(scope)},[ready,scope]);
  const key=ready?scope:confirmed;
  async function retry(){
    if(pendingPublic){
      await setMode("public").catch(()=>{}); // 同步错误由资格服务显示。
      return;
    }
    if(mismatch&&!error)await account.refresh();
    await refresh();
  }
  return <>
    {!ready&&(loading||departing?<p role="status">正在确认访问权限…</p>:
      <p role="alert">{pendingPublic?"公共浏览尚未同步。":"暂时无法确认浏览资格。"}<Button variant="secondary" onClick={retry}>重试</Button></p>)}
    {key&&<div hidden={!ready} inert={!ready}>
      <CommunityReady.Provider value={ready}><Loaded {...props} account={account} key={key}/></CommunityReady.Provider>
    </div>}
  </>;
}
export function CommunityAccess(props:Options){
  const loc=useLocation();
  const returnTo=encodeURIComponent(loc.pathname+loc.search);
  return <AccountConsumer>{account=>{
    if(account.loading)return <p role="status">正在确认访问权限…</p>;
    if(!account.me&&account.error)return <p role="alert">登录状态不可用。<Button variant="secondary" onClick={async()=>{
      if(await account.refresh())account.setError("");
    }}>重试</Button></p>;
    if(!account.me)return <section className="community-card"><h2>登录后进入社区</h2>
      <p>浏览玩家攻略和书单，关注作品，参与讨论。发布公开内容需要开启个人主页。</p>
      <Link className="community-shortcut" to={"/account?returnTo="+returnTo}>登录后继续</Link></section>;
    return <Checked {...props} account={account}
      key={JSON.stringify([account.me.user.id,account.me.binding,account.me.sessionIdentity,props.work,props.version])}/>;
  }}</AccountConsumer>;
}
