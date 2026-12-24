import { Button } from "../components/ui/button";
import { Selection } from "../components/motion-system";
import { lazy, Suspense } from "react";
import { Link, useLoaderData, useSearchParams } from "react-router";
import { BookBookmarkIcon, CalendarDotsIcon, ChatsIcon, PathIcon, StarIcon, TrophyIcon, UsersIcon } from "@phosphor-icons/react";
import { brand } from "../brand";
import { CommunityAccess } from "../community/access";
import { calendarDates } from "../community/calendar.server.ts";
import { BookLists } from "../community/lists";
import { ReleaseCalendar } from "../community/calendar";
import { Readers } from "../community/board";
import "../community/community.css";

const Guides=lazy(()=>import("../community/guides").then(m=>({default:m.Guides})));
const Forum=lazy(()=>import("../community/forum").then(m=>({default:m.Forum})));
const Rooms=lazy(()=>import("../community/room-panel").then(m=>({default:m.Rooms})));
const tabs=[
  ["forum","讨论",ChatsIcon],["guides","攻略",PathIcon],["lists","书单",BookBookmarkIcon],
  ["reviews","评价",StarIcon],["calendar","日历",CalendarDotsIcon],["readers","用户榜",TrophyIcon],["rooms","一起玩",UsersIcon]
] as const;
export function headers(){return {"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"}}
export function meta(){return [{title:"读者社区 · "+brand.title},{name:"robots",content:"noindex,nofollow"}]}
export async function loader({request}:{request:Request}){
  if(new URL(request.url).searchParams.get("tab")!=="calendar")return {dates:[],failed:false};
  try{return {dates:await calendarDates(request),failed:false}}
  catch{return {dates:[],failed:true}}
}
export default function Community(){
  const [params]=useSearchParams();
  const tab=tabs.find(t=>t[0]===params.get("tab"))?.[0]??"forum";
  const work=params.get("work")??"",version=params.get("version")??"";
  const {dates,failed}=useLoaderData<typeof loader>();
  return <main className="container community-shell community-page">
    <div className="community-row community-title"><h1>读者社区</h1><Link to="/messages">我的消息 →</Link></div>
    <nav aria-label="社区分区" className="community-tabs">
      {tabs.map(([key,label,Icon])=><Link key={key} to={"/community?tab="+key}
        aria-current={key===tab?"page":undefined}>{key===tab && <Selection id="community-section" />}<Icon size={18}/>{label}</Link>)}
    </nav>
    <CommunityAccess work={work} version={version}>{hub=><div className="community-stack">
      {!hub.home.published&&<div className="community-row community-muted">当前主页未公开，可以浏览社区和整理私人书单。
        <Link to="/account?tab=security">设置个人主页</Link></div>}
      {!!hub.home.updates.length&&tab!=="calendar"&&<Link className="community-shortcut" to="/community?tab=calendar">
        {hub.home.updates.length} 部追更作品有更新</Link>}
      {work&&<div className="community-row"><strong>{hub.works.find(w=>w.id===work)?.title}</strong>
        <Link to={"/community?tab="+tab}>查看全部作品</Link></div>}
      <Suspense fallback={<p role="status">正在打开分区…</p>}>
        {tab==="lists"?<BookLists {...hub}/>:tab==="readers"?<Readers {...hub}/>:tab==="calendar"?
          failed?<p role="alert">暂时无法读取日历。<Button type="button" variant="ghost" size="sm" onClick={()=>location.reload()}>重试</Button></p>:
          <ReleaseCalendar dates={dates} {...hub}/>:tab==="guides"?<Guides {...hub}/>:tab==="rooms"?
          <Rooms {...hub}/>:<Forum key={tab} {...hub}/>}
      </Suspense>
    </div>}</CommunityAccess>
  </main>
}
