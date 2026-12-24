import { NativeSelect } from "../components/ui/native-select";
import { Label } from "../components/ui/label";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { Button } from "../components/ui/button";
import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import {
  forumPageSize,reviewThreshold,
  type ForumAction,type ForumAuthor,type ForumPost,type ForumReport,type ForumReview,type ForumReviews,type OwnReply,
} from "../api/contracts/forum";
import type { CommunityProps } from "./types";
import { ForumField, ForumText } from "./forum-text";

export type ForumUi = CommunityProps & {
  busy:boolean, published:boolean, uid?:string,
  send:(body:ForumAction,done?:(id:string|null)=>void)=>void,
  navigate:(patch:Record<string,string>)=>void,
};
const workLink=(tab:string,work:string)=>"/community?tab="+tab+"&work="+encodeURIComponent(work);
const date=(ms:number)=>new Date(ms).toLocaleString("zh-CN",{dateStyle:"medium",timeStyle:"short"});

export function Author({author,ui}:{author:ForumAuthor,ui:ForumUi}) {
  const mine=author.uid===ui.uid;
  return <div className="community-row forum-author">
    <Link to={"/u/"+author.uid}>{author.name}</Link><small>UID {author.uid}</small>
    {mine?<small>我</small>:<Button variant="secondary" type="button" aria-pressed={author.following} disabled={ui.busy}
      onClick={()=>ui.send({action:"follow",uid:author.uid,enabled:!author.following})}>
      {author.following?"取消关注":"关注作者"}</Button>}
  </div>;
}

function WorkCard({ui,id}:{ui:ForumUi,id:string|null}) {
  const work=ui.works.find(w=>w.id===id);
  if(!work)return null;
  return <aside className="community-row forum-work">
    <Link to={work.url}>{work.title}</Link>
    {["forum","reviews","guides"].map((tab,i)=>
      <Link key={tab} to={workLink(tab,work.id)}>{["作品讨论","玩家评价","路线攻略"][i]}</Link>)}
  </aside>;
}

type EditorProps = {ui:ForumUi,close:()=>void,edit?:ForumPost,topic?:ForumPost,quote?:ForumPost};
export function PostEditor({ui,close,edit,topic,quote}:EditorProps) {
  const [clientId]=useState(()=>crypto.randomUUID());
  // 刷新帖子时若另一个窗口已保存编辑，不能让旧草稿套用新版本号。
  const [revision]=useState(edit?.revision);
  const stale=revision!==edit?.revision;
  const [work,choose]=useState(ui.workId);
  const [title,rename]=useState(edit?.title??"");
  const [body,write]=useState(edit?.body??"");
  const [spoiler,toggle]=useState(edit?.spoiler??false);
  const reply=!!topic||!!edit?.root;
  function save(e:FormEvent){
    e.preventDefault();
    if(stale)return;
    if(edit){
      ui.send({action:"edit",id:edit.id,revision:edit.revision,title:reply?null:title,body,spoiler},close);
    }else if(topic){
      ui.send({action:"reply",clientId,topic:topic.id,quote:quote?.id??null,body,spoiler},()=>{
        close();
        ui.navigate({page:String(Math.ceil((topic.replies+1)/forumPageSize))});
      });
    }else{
      ui.send({action:"topic",clientId,work:work||null,title,body,spoiler},id=>{
        close();
        if(id)ui.navigate({topic:id,work,page:"1",version:""});
      });
    }
  }
  return <form className="community-card" onSubmit={save}>
    <fieldset disabled={ui.busy} className="community-stack">
      <h3>{edit?"编辑内容":quote?"引用回复 · "+quote.author.name:reply?"回复主题":"发起讨论"}</h3>
      {!reply&&<>
        {!edit&&<label>关联作品
          <NativeSelect value={work} onChange={e=>choose(e.target.value)}>
            <option value="">综合讨论，不关联作品</option>
            {ui.works.map(w=><option key={w.id} value={w.id}>{w.title}</option>)}
          </NativeSelect>
        </label>}
        <WorkCard id={edit?edit.work:work} ui={ui}/>
        <Label>标题<Input required value={title} maxLength={80} onChange={e=>rename(e.target.value)}
          placeholder="标题会公开显示，请避开剧透"/></Label>
      </>}
      <ForumField value={body} write={write} spoiler={spoiler} toggle={toggle}/>
      <small>公开显示昵称、UID 和正文。涉及特定作品的内容请关联作品，以便按分级展示。</small>
      <div className="community-row">
        {stale&&<p role="alert">原文已更新。请先复制需要保留的草稿，再重新编辑。</p>}
        <Button type="submit" disabled={stale||!body.trim()||(!reply&&!title.trim())}>{edit?"保存修改":reply?"发布回复":"发布主题"}</Button>
        <Button variant="secondary" type="button" onClick={close}>取消</Button>
      </div>
    </fieldset>
  </form>;
}

type Item=ForumReview|ForumPost;
function DeleteButton({item,ui}:{item:Item,ui:ForumUi}) {
  const post="root" in item;
  function remove() {
    const message=post?item.root?"确认删除这条回复？":"确认删除这个主题？所有回复将一并停止展示。"
      :"确认删除公开评价？私人游玩状态会保留。";
    if(window.confirm(message))ui.send({action:"delete",kind:post?"post":"review",id:item.id,revision:item.revision},()=>{
      if(post&&!item.root)ui.navigate({topic:"",page:"1"});
    });
  }
  return <Button variant="secondary" type="button" disabled={ui.busy} onClick={remove}>删除</Button>;
}

function ReportButton({item,ui}:{item:Item,ui:ForumUi}) {
  const [revision,select]=useState<number>();
  const [reason,write]=useState("");
  return revision!==undefined?<form className="community-stack forum-report" onSubmit={e=>{
    e.preventDefault();
    if(revision!==item.revision)return;
    ui.send({action:"report",kind:"root" in item?"post":"review",id:item.id,revision,reason},
      ()=>{write("");select(undefined)});
  }}>
    <Label>举报原因<Textarea rows={2} required maxLength={400} value={reason} onChange={e=>write(e.target.value)}/></Label>
    <small>仅提交这条内容当前版本的快照。可以在「我的举报」查看处理结果。</small>
    <div className="community-row">
      {revision!==item.revision&&<p role="alert">内容已变化，请核对新版本后再举报。</p>}
      <Button type="submit" disabled={ui.busy||!reason.trim()||revision!==item.revision}>提交举报</Button>
      <Button variant="secondary" type="button" disabled={ui.busy} onClick={()=>select(undefined)}>取消</Button>
    </div>
  </form>:<Button variant="secondary" type="button" disabled={ui.busy} onClick={()=>select(item.revision)}>举报</Button>;
}

export function ReplyRemoval({item,ui}:{item:OwnReply,ui:ForumUi}) {
  return <article className="community-card community-stack">
    <div className="community-row">
      <strong>我的回复 · 原主题不可见</strong>
      <small>{date(item.created)}</small>
      <Button variant="secondary" type="button" disabled={ui.busy} onClick={()=>{
        if(window.confirm("确认删除这条回复？"))ui.send({action:"delete",kind:"post",id:item.id,revision:item.revision});
      }}>删除</Button>
    </div>
    <details>
      <summary>查看我的回复（可能含剧透）</summary>
      <p className="forum-body">{item.body}</p>
    </details>
  </article>;
}

export function PostCard({post,topic,ui}:{post:ForumPost,topic:ForumPost|null,ui:ForumUi}) {
  const [editor,compose]=useState<"edit"|"quote"|"reply">();
  const mine=post.author.uid===ui.uid;
  const url="/community?tab=forum&topic="+(post.root??post.id)+"&page="+post.replyPage+
    (post.work?"&work="+encodeURIComponent(post.work):"")+(post.root?"#post-"+post.id:"");
  return <article id={"post-"+post.id} className="community-card community-stack forum-card">
    {!topic?<h3><Link to={url}>{post.root?"回复 · ":""}{post.title}</Link></h3>
      :!post.root&&<h2>{post.title}</h2>}
    <div className="community-row forum-meta">
      <Author ui={ui} author={post.author}/>
      <small>{date(post.created)}{post.revision>1?" · 已编辑":""}</small>
    </div>
    {topic&&post.quote&&<blockquote className="forum-quote"><small>引用自 {post.quote.name}</small>
      <ForumText body={post.quote.body} spoiler={post.quote.spoiler}/></blockquote>}
    {topic?<ForumText body={post.body} spoiler={post.spoiler}/>:
      post.spoiler||post.body.includes("||")?<small>含剧透 · 进入主题查看</small>:
      <p className="forum-excerpt">{post.body.slice(0,180)}</p>}
    {!post.root&&post.work&&<WorkCard id={post.work} ui={ui}/>}
    <div className="community-row forum-actions">
      {!topic&&<Link to={url}>{post.root?"查看回复":post.replies+" 条回复"} →</Link>}
      {topic&&!post.root&&<Button variant="secondary" type="button" className="primary" disabled={ui.busy||!ui.published}
        onClick={()=>compose("reply")}>回复主题</Button>}
      {topic&&<Button variant="secondary" type="button" disabled={ui.busy||!ui.published} onClick={()=>compose("quote")}>引用回复</Button>}
      {mine?<><small>{post.likes} 赞</small>
        <Button variant="secondary" type="button" disabled={ui.busy||!ui.published} onClick={()=>compose("edit")}>编辑</Button>
        <DeleteButton ui={ui} item={post}/>
      </>:<>
        <Button variant="secondary" type="button" disabled={ui.busy} aria-pressed={post.liked}
          onClick={()=>ui.send({action:"like",id:post.id,enabled:!post.liked})}>
          {post.liked?"取消点赞":"点赞"} · {post.likes}</Button>
        <ReportButton ui={ui} item={post}/>
      </>}
      {!topic&&!post.root&&post.replies>0&&<small>最后回复于 {date(post.activity)}</small>}
    </div>
    {editor&&<PostEditor key={editor} ui={ui} close={()=>compose(undefined)} edit={editor==="edit"?post:undefined}
      topic={editor==="edit"?undefined:topic??undefined} quote={editor==="quote"?post:undefined}/>}
  </article>;
}

const statuses={wanted:"想玩",playing:"游玩中",paused:"暂停",cleared:"已通关",completed:"全线通关",dropped:"搁置"};
type ReviewPanelProps={ui:ForumUi,data:ForumReviews};
function ReviewEditor({ui,data,close}:ReviewPanelProps & {close:()=>void}) {
  const {mine}=data;
  const [body,write]=useState(mine?.body??""),[spoiler,toggle]=useState(mine?.spoiler??false);
  const [score,rate]=useState(mine?.score??0),[recommended,choose]=useState(mine?.recommended);
  return <form className="community-stack" onSubmit={e=>{
    e.preventDefault();
    if(score&&recommended!==undefined)ui.send({action:"review",work:ui.workId,revision:data.revision,
      body,score,recommended,spoiler},close);
  }}>
    <fieldset disabled={ui.busy} className="community-stack">
      <legend>评分（满分 10 分）</legend>
      <div className="forum-scores">
        {Array.from({length:10},(_,i)=>i+1).map(value=><Button variant="secondary" type="button" key={value}
          aria-pressed={score===value} onClick={()=>rate(value)}>{value}</Button>)}
      </div>
      <div className="community-row">
        <Button variant="secondary" type="button" aria-pressed={recommended===true} onClick={()=>choose(true)}>推荐</Button>
        <Button variant="secondary" type="button" aria-pressed={recommended===false} onClick={()=>choose(false)}>不推荐</Button>
      </div>
      <ForumField review value={body} write={write} spoiler={spoiler} toggle={toggle}/>
      <small>评分、推荐选择和短评将与昵称、UID 一起公开，游玩状态仅自己可见。</small>
      <div className="community-row">
        <Button type="submit" disabled={!score||recommended===undefined}>{mine?"保存评价":"发布评价"}</Button>
        <Button variant="secondary" type="button" onClick={close}>取消</Button>
      </div>
    </fieldset>
  </form>;
}

export function ReviewPanel({ui,data}:ReviewPanelProps) {
  const [editing,edit]=useState(false);
  const {summary,mine}=data;
  if(!summary)return <p className="community-muted">选择一部作品，可以记录游玩状态、查看口碑和发表评价。</p>;
  return <section className="community-card community-stack">
    <div className="community-row">
      <h2>{summary.count} 人评价</h2>
      {summary.average===null?<small>满 {reviewThreshold} 人后显示平均分和推荐人数。</small>
        :<><strong className="forum-average">{summary.average.toFixed(1)} / 10</strong>
          <span>{summary.recommended} 人推荐</span></>}
    </div>
    <div className="community-row">
      <label htmlFor="forum-status">我的游玩状态</label>
      <NativeSelect id="forum-status" value={data.status??""} disabled={ui.busy}
        onChange={e=>ui.send({action:"progress",work:ui.workId,status:(e.target.value||null) as ForumReviews["status"]})}>
        <option value="">未记录</option>
        {Object.entries(statuses).map(([key,value])=><option value={key} key={key}>{value}</option>)}
      </NativeSelect>
      <small>仅自己可见，独立于书架、阅读记录和存档。</small>
    </div>
    {data.hidden?<p role="status">你的评价已被管理员下架。</p>:editing?
      <ReviewEditor ui={ui} data={data} close={()=>edit(false)}/>:
      <div className="community-row">
        {mine&&<small>我的评分 {mine.score} / 10 · {mine.recommended?"推荐":"不推荐"}</small>}
        <Button variant="secondary" type="button" className="primary" disabled={ui.busy||!ui.published}
          onClick={()=>edit(true)}>{mine?"编辑评价":"写评价"}</Button>
        {mine&&<DeleteButton ui={ui} item={mine}/>}
      </div>}
  </section>;
}

export function ReviewCard({item,ui}:{item:ForumReview,ui:ForumUi}) {
  const title=ui.works.find(w=>w.id===item.work)?.title;
  return <article className="community-card community-stack forum-card">
    {!ui.workId&&<h3><Link to={workLink("reviews",item.work)}>{title}</Link></h3>}
    <div className="community-row forum-meta">
      <Author ui={ui} author={item.author}/>
      <strong>{item.score} / 10 · {item.recommended?"推荐":"不推荐"}</strong>
      <small>{date(item.updated)}</small>
    </div>
    {item.body&&<ForumText body={item.body} spoiler={item.spoiler}/>}
    {item.author.uid!==ui.uid?<div className="community-row"><ReportButton ui={ui} item={item}/></div>
      :!ui.workId&&<Link to={workLink("reviews",item.work)}>管理我的评价 →</Link>}
  </article>;
}

const labels={pending:"待处理",removed:"已下架",dismissed:"未下架"};
export function ReportCard({item,ui}:{item:ForumReport,ui:ForumUi}) {
  const [resolution,write]=useState("");
  const {evidence}=item;
  const work=ui.works.find(w=>w.id===item.work);
  function decide(status:"dismissed"|"removed") {
    if(status==="removed"&&!window.confirm("确认下架被举报内容？若为主题，所有回复也将停止展示。"))return;
    ui.send({action:"moderate",id:item.id,resolution,status});
  }
  return <article className="community-card community-stack">
    <div className="community-row"><strong>{labels[item.status]}</strong>
      <span>{item.kind==="post"?"讨论":"评价"} · {work?.title??"综合讨论"}</span>
      <small>{date(item.created)}</small>
    </div>
    <p>举报原因 · {item.reason}</p>
    {evidence&&<details>
      <summary>查看举报快照 · UID {evidence.uid} · 第 {evidence.revision} 版（可能含剧透）</summary>
      <p>{evidence.spoiler===null?"旧快照未记录全文剧透标记":evidence.spoiler?"已标记全文剧透":"未标记全文剧透"}</p>
      {evidence.title&&<h3>{evidence.title}</h3>}
      {evidence.score&&<p>{evidence.score} / 10 · {evidence.recommended?"推荐":"不推荐"}</p>}
      <p className="forum-body">{evidence.body}</p>
    </details>}
    {item.status==="pending"&&evidence&&<>
      {evidence.changed&&<small>内容已变化或不可用，不能按此版本下架。</small>}
      <Label>处理说明（举报人可见）
        <Textarea maxLength={400} rows={2} value={resolution} onChange={e=>write(e.target.value)}/>
      </Label>
      <div className="community-row">
        <Button variant="secondary" type="button" disabled={ui.busy||!resolution.trim()||evidence.changed} onClick={()=>decide("removed")}>下架内容</Button>
        <Button variant="secondary" type="button" disabled={ui.busy||!resolution.trim()} onClick={()=>decide("dismissed")}>不予下架</Button>
      </div>
    </>}
    {item.resolution&&<p>处理说明 · {item.resolution}</p>}
    {item.reviewed&&<small>{date(item.reviewed)} {evidence?.reviewer&&"· 审核 UID "+evidence.reviewer}</small>}
  </article>;
}
