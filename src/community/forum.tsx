import { NativeSelect } from "../components/ui/native-select";
import { Input } from "../components/ui/input";
import { Button } from "../components/ui/button";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { AccountClientError } from "../accounts/client";
import {
  forumPageSize,type ForumAction,type ForumAuthors,type ForumPosts,type ForumReports,type ForumReviews,
} from "../api/contracts/forum";
import { explain, useCommunityReady } from "./access";
import {
  Author, PostCard, PostEditor, ReplyRemoval, ReportCard, ReviewCard, ReviewPanel, type ForumUi,
} from "./forum-cards";
import type { CommunityProps } from "./types";
import "./forum.css";

type Props = CommunityProps & {home?:{published:boolean}};
type Section =
  | {kind:"posts",data:ForumPosts}
  | {kind:"reviews",data:ForumReviews}
  | {kind:"reports",data:ForumReports}
  | {kind:"authors",data:ForumAuthors};

function errorLabel(error:unknown) {
  if(error instanceof AccountClientError){
    if(error.code==="FORUM_INVALID")return "请检查输入内容和字数，移除不可见控制字符后重试。";
    if(error.code==="INVALID_REQUEST")return "链接参数无效，请返回分区重新选择。";
    if(error.code==="FORUM_REVIEW_CONFLICT")return "与自己有关的举报需由其他管理员处理。";
    if(error.code==="ADMIN_REQUIRED")return "需要管理员权限。";
  }
  return explain(error);
}

export function Forum(props:Props) {
  const [params]=useSearchParams();
  return <ForumPage key={params.toString()} {...props}/>;
}

const feedNames={all:"全部",following:"关注动态",mine:"我的发布"};
const reportNames={mine:"我的举报",pending:"待处理",handled:"处理记录"};

function ForumPage(props:Props) {
  const [params,setParams]=useSearchParams();
  const {account,workId,works,admin}=props;
  const {api,me}=account,owner=me!.user.id;
  const review=params.get("tab")==="reviews";
  const topic=review?null:params.get("topic");
  const page=params.get("page")||"1";
  const authors=!topic&&params.get("authors")==="1";
  const scope=!topic&&!authors?params.get("reports"):null;
  const feed=params.get("feed")==="mine"?"mine":params.get("feed")==="following"?"following":"all";
  const sort=params.get("sort");
  const search=params.get("search")??"";
  const [data,show]=useState<Section>();
  const [error,fail]=useState(""),[notice,notify]=useState("");
  const [loading,load]=useState(true),[attempt,reload]=useState(0),[writing,lock]=useState(false);
  const [composer,compose]=useState(false);
  const alive=useRef(false);
  const warning=useRef<HTMLDivElement>(null);
  const busy=loading||writing;
  const ready=useCommunityReady();
  function navigate(patch:Record<string,string>) {
    const next=new URLSearchParams(params);
    next.delete("page");
    for(const [key,value] of Object.entries(patch)) {
      if(value)next.set(key,value);
      else next.delete(key);
    }
    setParams(next);
  }
  function refresh(){
    fail("");load(true);reload(n=>n+1);
  }
  useEffect(()=>{
    alive.current=true;
    return ()=>{alive.current=false};
  },[]);
  useEffect(()=>{
    if(!ready)return;
    const ac=new AbortController();
    const options={context:{owner},signal:ac.signal};
    async function read():Promise<Section> {
      if(authors)return {kind:"authors",data:await api.forumAuthors({query:{page}},options)};
      if(scope)return {kind:"reports",data:await api.forumReports({query:{page,
        scope:scope==="pending"||scope==="handled"?scope:"mine"}},options)};
      const query={work:workId||undefined,feed,page,search} as const;
      if(review)return {kind:"reviews",data:await api.forumReviews({
        query:{...query,sort:sort==="high"||sort==="low"?sort:"new"}},options)};
      return {kind:"posts",data:await api.forumPosts({
        query:{...query,topic:topic||undefined,sort:sort==="likes"||sort==="new"?sort:"active"}},options)};
    }
    void read().then(next=>{
      if(ac.signal.aborted)return;
      show(next);load(false);
      if(/^#post-[\da-f-]+$/i.test(location.hash))requestAnimationFrame(()=>{
        if(!ac.signal.aborted)document.getElementById(location.hash.slice(1))?.scrollIntoView();
      });
    }).catch(e=>{
      if(ac.signal.aborted)return;
      show(undefined);load(false);fail(errorLabel(e));
    });
    return ()=>ac.abort();
  },[api,owner,attempt,authors,scope,workId,feed,topic,page,search,sort,review,ready]);

  function send(body:ForumAction,done?:(id:string|null)=>void) {
    if(busy)return;
    fail("");notify("");lock(true);
    void api.forumChange({body},{context:{owner}}).then(({id})=>{
      if(!alive.current)return;
      done?.(id);
      notify(body.action==="report"?"举报已提交，可在「我的举报」查看处理结果。":
        body.action==="progress"?"已保存私人游玩状态。":"操作成功");
      lock(false);refresh();
    }).catch(e=>{
      if(!alive.current)return;
      lock(false);fail(errorLabel(e));
      requestAnimationFrame(()=>warning.current?.scrollIntoView({block:"nearest"}));
    });
  }
  const ui:ForumUi={...props,navigate,send,busy,uid:me!.user.uid,published:props.home?.published??false};
  const index=!scope&&!authors&&!topic;
  const total=data?.data.total??0;
  const current=Number(page),last=Math.max(1,Math.ceil(total/forumPageSize));
  const title=authors?"关注的作者":scope?"社区举报":review?"玩家评价":topic?"主题详情":"作品讨论";
  const order=review?{new:"最新评价",high:"高分优先",low:"低分优先"}:{active:"最近活跃",new:"最新发布",likes:"获赞最多"};
  return <section className="community-stack forum-page" aria-label={title}>
    <div className="community-row forum-nav">
      <h2>{title}</h2>
      {!index&&<Button variant="secondary" type="button" onClick={()=>navigate({topic:"",authors:"",reports:""})}>
        返回{review?"评价":"讨论"}</Button>}
      {index&&!review&&<Button variant="secondary" type="button" className="primary" disabled={busy||!ui.published}
        onClick={()=>compose(!composer)}>{composer?"收起编辑器":"发起讨论"}</Button>}
      {index&&<>
        <Button variant="secondary" type="button" onClick={()=>navigate({authors:"1"})}>关注的作者</Button>
        <Button variant="secondary" type="button" onClick={()=>navigate({reports:"mine"})}>{admin?"举报管理":"我的举报"}</Button>
      </>}
      <Button variant="secondary" type="button" disabled={busy} onClick={refresh}>刷新</Button>
    </div>
    {scope&&<div className="community-row">
      {Object.entries(reportNames).filter(([key])=>key==="mine"||admin).map(([key,name])=>
        <Button variant="secondary" type="button" key={key} aria-pressed={scope===key} onClick={()=>navigate({reports:key})}>{name}</Button>)}
    </div>}
    {index&&<div className="community-stack">
      <div className="community-row">
        {Object.entries(feedNames).map(([key,name])=><Button variant="secondary" type="button" key={key}
          aria-pressed={feed===key} onClick={()=>navigate({feed:key})}>{name}</Button>)}
        <NativeSelect aria-label="筛选作品" value={workId} onChange={e=>navigate({work:e.target.value,version:""})}>
          <option value="">全部作品</option>
          {works.map(work=><option key={work.id} value={work.id}>{work.title}</option>)}
        </NativeSelect>
      </div>
      <form className="community-row forum-filter" onSubmit={e=>{
        e.preventDefault();navigate({search:String(new FormData(e.currentTarget).get("term")??"").trim()});
      }}>
        <Input type="search" name="term" maxLength={60} aria-label={review?"搜索评价":"搜索讨论"}
          placeholder={review?"搜索短评或作者":"搜索标题、正文、回复或作者"} defaultValue={search}/>
        <NativeSelect aria-label="排序" value={sort||Object.keys(order)[0]} onChange={e=>navigate({sort:e.target.value})}>
          {Object.entries(order).map(([key,name])=><option key={key} value={key}>{name}</option>)}
        </NativeSelect>
        <Button type="submit">搜索</Button>
        {search&&<Button variant="secondary" type="button" onClick={()=>navigate({search:""})}>清空</Button>}
      </form>
    </div>}
    {error&&<div role="alert" ref={warning} className="community-row">{error}
      <Button variant="secondary" type="button" disabled={busy} onClick={refresh}>重新读取</Button>
      {!index&&<Link to={"/community?tab="+(review?"reviews":"forum")}>返回分区</Link>}
    </div>}
    {loading&&!data?<p role="status">正在加载…</p>:notice&&<small role="status">{notice}</small>}
    {composer&&index&&<PostEditor ui={ui} close={()=>compose(false)}/>}
    {data?.kind==="posts"&&<>
      {data.data.topic&&<PostCard key={data.data.topic.id} topic={data.data.topic} post={data.data.topic} ui={ui}/>}
      {topic&&<h3>{total} 条回复</h3>}
      {data.data.rows.map(post=>"author" in post
        ? <PostCard key={post.id} post={post} topic={data.data.topic} ui={ui}/>
        : <ReplyRemoval key={post.id} item={post} ui={ui}/>)}
    </>}
    {data?.kind==="reviews"&&<>
      <ReviewPanel key={data.data.revision} ui={ui} data={data.data}/>
      {data.data.rows.map(item=><ReviewCard item={item} key={item.id} ui={ui}/>)}
    </>}
    {data?.kind==="authors"&&data.data.rows.map(author=>
      <div key={author.uid} className="community-card"><Author author={author} ui={ui}/></div>)}
    {data?.kind==="reports"&&data.data.rows.map(item=><ReportCard key={item.id} item={item} ui={ui}/>)}
    {data&&!data.data.rows.length&&<p className="community-card community-muted">
      {current>last?"这一页没有内容。":scope?"没有相关举报。":authors?"还没有关注可见的作者。":
        search?"没有找到匹配的内容。":topic?"还没有回复。":feed==="following"?"关注作者后，他们的公开内容会显示在这里。":
        review?"目前没有符合条件的评价。":"这里还没有讨论。"}
    </p>}
    {data&&(current>1||last>1)&&<nav className="community-row forum-pager" aria-label="分页">
      <Button variant="secondary" type="button" disabled={busy||current<=1} onClick={()=>navigate({page:String(Math.min(current-1,last))})}>上一页</Button>
      <span>第 {current} / {last} 页 · 共 {total} 条</span>
      <Button variant="secondary" type="button" disabled={busy||current>=last} onClick={()=>navigate({page:String(current+1)})}>下一页</Button>
    </nav>}
  </section>;
}
