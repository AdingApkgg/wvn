import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { formatSpoiler, ForumText } from "../src/community/forum-text.tsx";
import { shareHttpFixture } from "./helpers/share-http.ts";

const path="/api/me/forum";
const reviewPath="/reviews?work=v4";
const topic = (work:string|null="v4")=>({action:"topic",work,title:"分支问题",clientId:randomUUID(),
  body:"**选项** ||车站||",spoiler:false});
const reply = (topic:string,quote:string|null=null)=>({action:"reply",topic,quote,clientId:randomUUID(),
  body:"红色围巾",spoiler:true});
const review = {action:"review",revision:0,work:"v4",score:8,recommended:true,body:"结局很棒",spoiler:true};
const report = (id:string,kind="post")=>({action:"report",kind,id,revision:1,reason:"包含未标示的剧透"});
const moderate = (id:string)=>({action:"moderate",id,status:"removed",resolution:"确认违规，下架处理"});

async function fixture() {
  const f=await shareHttpFixture();
  async function member(name:string,published=true){
    const cookie=await f.register(name);
    const {user,binding}=await (await f.api("/api/me",cookie)).json();
    if(published) await f.service.profiles.update(user.id,{name,published,bio:"",revision:0});
    async function request(url:string,body?:object,status=200) {
      const res=await f.api(path+url,cookie,body,binding);
      const data=await res.json();
      assert.equal(res.status,status,JSON.stringify({name,url,body,code:data.code}));
      return data;
    }
    return {cookie,user,binding,get:(url="",status=200)=>request(url,undefined,status),
      send:(body:object,status=200)=>request("",body,status),
      thread:(id:string,status=200)=>request("?topic="+id,undefined,status),
      block:async(uid:string,blocked=true)=>{
        const result=await f.api("/api/me/chat/privacy",cookie,{action:"block",uid,blocked},binding);
        assert.equal(result.status,200);
      },
    };
  }
  return {...f,member};
}

test("主题、跨作品搜索、关注动态、引用、点赞编辑与删除均按可见范围和身份生效",async()=>{
  const f=await fixture();
  try{
    const a=await f.member("Amber"),b=await f.member("Blue"),c=await f.member("Coral"),d=await f.member("Dew",false);
    const draft=topic();
    assert.equal((await f.api(path)).status,401);
    assert.equal((await f.api(path,a.cookie,undefined,b.binding)).status,409);
    assert.equal((await f.api(path,a.cookie,draft,b.binding)).status,409);
    await d.send(draft,403);
    await a.send(topic("v999"),404);
    await a.send({...draft,body:" "},400);
    await a.send({...draft,body:"\0"},400);
    await a.send({...draft,body:"字".repeat(4001)},400);
    await a.get("?page=0",400);
    const [{id},retry]=await Promise.all([a.send(draft),a.send(draft)]);
    assert.deepEqual(retry,{id});
    await a.send({...draft,title:"冲突"},409);
    const general=(await b.send(topic(null))).id;
    assert.equal((await c.get("?work=v4")).total,1);
    assert.equal((await c.get()).total,2);
    await d.send(reply(id),403);
    const answer=reply(id);
    const second=(await b.send(answer)).id;
    assert.equal((await b.send(answer)).id,second);
    await c.send(reply(general,second),404);
    await c.send(reply(second),404);
    const third=(await c.send({...reply(id,second),body:"谢谢！",spoiler:false})).id;
    let data=await c.thread(id);
    assert.equal(data.topic.replies,2);
    assert.equal(data.rows[1].id,third);
    assert.deepEqual(data.rows[1].quote,{name:"Blue",body:"红色围巾",spoiler:true});
    assert.equal((await c.get("?search=围巾")).rows[0].id,id);
    assert.equal((await c.get("?search=%25")).total,0);
    const follow={action:"follow",uid:b.user.uid,enabled:true};
    await c.send({...follow,uid:c.user.uid},404);
    await c.send({...follow,uid:d.user.uid},404);
    await c.send({...follow,uid:"9999999999999999999"},400);
    await c.send(follow);
    await c.send(follow);
    assert.equal((await c.get("/authors")).total,1);
    assert.equal((await c.get("?feed=following&sort=new")).rows[0].id,second);
    const like={action:"like",id:second,enabled:true};
    await b.send(like,404);
    await c.send(like);
    await c.send(like);
    assert.equal((await c.thread(id)).rows[0].likes,1);
    await c.send({...like,enabled:false});
    assert.equal((await a.thread(id)).rows[0].likes,0);
    await c.send({...like,id});
    assert.equal((await a.get("?sort=likes")).rows[0].id,id);
    const edit={action:"edit",id:second,revision:1,title:null,body:"更新后的提示",spoiler:false};
    await a.send(edit,404);
    await b.send(edit);
    await b.send({...edit,body:"旧数据"},409);
    assert.equal((await c.thread(id)).rows[1].quote.body,edit.body);
    await c.block(b.user.uid);
    data=await c.thread(id);
    assert.equal(data.total,1);
    assert.equal(data.rows[0].quote,null);
    assert.equal((await c.get("?feed=following")).total,0);
    assert.equal((await c.get("/authors")).total,0);
    assert.equal((await c.get("?search=提示")).total,0);
    await c.send(like,404);
    await c.send(reply(id,second),404);
    await b.send(reply(id,third),404);
    await c.block(b.user.uid,false);
    await c.send({...follow,enabled:false});
    assert.equal((await c.get("?feed=following")).total,0);
    const del={action:"delete",kind:"post",id:second,revision:2};
    await c.send(del,404);
    await b.send(del);
    await b.send(del);
    assert.equal((await c.thread(id)).rows[0].quote,null);
    const [gone]=f.catalog.splice(0);
    await c.thread(id,404);
    await c.send(reply(id),404);
    assert.equal((await c.get()).total,1);
    f.catalog.push(gone);
    await f.service.profiles.update(a.user.id,{name:"Amber",published:false,bio:"",revision:1});
    await c.thread(id,404);
    await c.send({...like,id:third},404);
    await a.send({...del,id,revision:1});
    await a.thread(id,404);
  } finally {await f.close()}
});

test("主题分页稳定，越界页仍有总数，按账号限制写入频率",async()=>{
  const f=await fixture();
  try{
    const a=await f.member("Apricot");
    const {id}=await a.send(topic());
    for(let i=1;i<=13;i++) await a.send({...reply(id),body:"第"+i+"条"});
    assert.equal((await a.thread(id)).rows.length,12);
    const page=await a.get("?topic="+id+"&page=2");
    assert.equal(page.total,13);
    assert.equal(page.topic.id,id);
    assert.equal(page.rows[0].replyPage,2);
    assert.equal(page.rows[0].body,"第13条");
    assert.equal((await a.get("?page=8")).total,1);
    // 测试用固定事务时间，避免恰好跨整分钟时误放行。
    await f.service.db.transaction(async()=>{
      await f.service.db.prepare("UPDATE wg_social_limits SET hits=20,period=date_trunc('minute',now()) WHERE uid=$1 AND kind='forum-publish'").run(a.user.uid);
      await a.send(topic(),429);
    });
    assert.equal((await a.get()).total,1);
  } finally {await f.close()}
});

test("游玩状态仅本人可见，独立于书架和公开评价，少于五人不展示口碑",async()=>{
  const f=await fixture();
  try{
    const a=await f.member("Amber"), b=await f.member("Berry"), c=await f.member("Cocoa"),
      d=await f.member("Dawn"),e=await f.member("Elm"),hidden=await f.member("Fog",false);
    const progress={action:"progress",work:"v4",status:"cleared"};
    await hidden.send(progress);
    assert.equal((await hidden.get(reviewPath)).status,"cleared");
    await hidden.send(review,403);
    await hidden.send({...progress,status:null});
    assert.equal((await hidden.get(reviewPath)).status,null);
    await a.send({...progress,work:"v900"},404);
    await a.send(progress);
    await a.send({...review,score:11},400);
    const {id}=await a.send(review);
    assert.deepEqual(await a.send(review),{id});
    await a.send({...review,score:1},409);
    const view=await b.get(reviewPath);
    assert.deepEqual(view.summary,{count:1,recommended:null,average:null});
    assert.equal(view.mine,null);
    assert.equal(view.status,null);
    assert.equal(view.rows[0].spoiler,true);
    assert.ok(!JSON.stringify(view).includes("cleared"));
    assert.deepEqual(await f.service.library.list(a.user.id),[]);
    for(const user of [b,c,d]) await user.send(review);
    assert.equal((await a.get(reviewPath)).summary.average,null);
    await e.send({...review,score:3,recommended:false,body:"节奏有点慢"});
    const high=await a.get(reviewPath+"&sort=low");
    assert.deepEqual(high.summary,{count:5,recommended:4,average:7});
    assert.equal(high.rows[0].score,3);
    assert.equal((await b.get(reviewPath+"&search=节奏")).summary.count,5);
    await b.block(a.user.uid);
    assert.equal((await b.get(reviewPath)).summary.average,null);
    await b.send(report(id,"review"),404);
    await a.send({...review,revision:1,score:10});
    assert.equal((await a.get(reviewPath)).mine.score,10);
    const del={action:"delete",id,revision:2,kind:"review"};
    await b.send(del,404);
    await a.send(del);
    const cleared=await a.get(reviewPath);
    assert.equal(cleared.status,"cleared");
    assert.equal(cleared.mine,null);
    await a.send(review,409);
    await a.send({...review,revision:cleared.revision,body:""});
    assert.equal((await a.get(reviewPath)).mine.id,id);
    f.catalog.splice(0);
    await b.get(reviewPath,404);
    assert.equal((await a.get("/reviews")).total,0);
  } finally {await f.close()}
});

test("举报仅含目标内容，按权限、分级和版本处置，审核后不可绕过隐藏",async()=>{
  const f=await fixture();
  try{
    const a=await f.member("Amber"),b=await f.member("Blue"),admin=await f.member("Coral");
    f.service.config.adminUserIds=[admin.user.id];
    const {id}=await a.send(topic());
    const answer=(await b.send(reply(id,id))).id;
    const r=report(answer);
    await b.send(r,404);
    const ticket=(await a.send(r)).id;
    assert.equal((await a.send(r)).id,ticket);
    await a.send({...r,reason:"另一份理由"},409);
    await b.send(moderate(ticket),403);
    const pending="/reports?scope=pending";
    await b.get(pending,403);
    const mine="/reports?scope=mine";
    assert.equal((await a.get(mine)).rows[0].evidence,null);
    const {evidence}=(await admin.get(pending)).rows[0];
    assert.equal(evidence.body,"红色围巾");
    assert.equal(evidence.title,null);
    assert.equal(evidence.spoiler,true);
    assert.ok(!JSON.stringify(evidence).includes("车站"));
    const [gone]=f.catalog.splice(0);
    assert.equal((await admin.get(pending)).total,0);
    await admin.send(moderate(ticket),404);
    f.catalog.push(gone);
    await b.send({action:"edit",id:answer,title:null,body:"已修改",spoiler:false,revision:1});
    const oldEvidence=(await admin.get(pending)).rows[0].evidence;
    assert.equal(oldEvidence.spoiler,true);
    assert.equal(oldEvidence.changed,true);
    assert.equal(oldEvidence.body,"红色围巾");
    await admin.send(moderate(ticket),409);
    await admin.send({...moderate(ticket),status:"dismissed",resolution:"已经处理"});
    assert.equal((await a.get(mine)).rows[0].status,"dismissed");
    const next=(await a.send({...r,revision:2})).id;
    assert.equal((await admin.get(pending)).rows[0].evidence.spoiler,false);
    await f.service.db.prepare("UPDATE wg_forum_reports SET evidence=evidence-'spoiler' WHERE id=$1").run(ticket);
    assert.equal((await admin.get("/reports?scope=handled")).rows[0].evidence.spoiler,null);
    assert.equal((await a.get(mine)).rows[0].evidence,null);
    await admin.send(moderate(next));
    await admin.send(moderate(next));
    assert.equal((await b.thread(id)).total,0);
    assert.equal((await admin.get("/reports?scope=handled")).total,2);
    await b.send({action:"edit",id:answer,title:null,body:"重发",spoiler:false,revision:3},404);
    const reviewId=(await a.send(review)).id;
    const reviewReport=(await b.send(report(reviewId,"review"))).id;
    assert.equal((await admin.get(pending)).rows[0].evidence.spoiler,true);
    await admin.send(moderate(reviewReport));
    assert.equal((await b.get(reviewPath)).summary.count,0);
    assert.equal((await a.get(reviewPath)).hidden,true);
    await a.send({...review,revision:2},404);
    const self=(await admin.send(report(id))).id;
    await admin.send(moderate(self),403);
    f.service.config.adminUserIds=[];
    await admin.get(pending,403);
  } finally {await f.close()}
});

test("正文安全渲染，只把完整的站内书单路径转为链接，行内及跨行剧透默认隐藏",()=>{
  const render=(body:string)=>renderToStaticMarkup(createElement(MemoryRouter,null,createElement(ForumText,{body})));
  const id=randomUUID();
  const output=render(["# 车站","> **提示**","~~旧选项~~","||未公开\n的结局||",
    '<img src="https://invalid.test/a" onerror="alert(1)">',"![封面](https://invalid.test/c.jpg)",
    "https://invalid.test/community?tab=lists&list="+id,"/community?tab=lists&list="+id].join("\n"));
  assert.match(output,/<blockquote><strong>提示<\/strong><\/blockquote>/);
  assert.match(output,/<s>旧选项<\/s>/);
  assert.match(output,/&lt;img/);
  assert.doesNotMatch(output,/<img|<script|href="https?:|未公开|的结局/);
  assert.equal(output.match(/href=/g)?.length,1);
  assert.ok(output.includes('href="/community?tab=lists&amp;list='+id+'"'));
  assert.doesNotMatch(render("**文字 ||忘记闭合的剧透**"),/忘记闭合/);
});

test("任一方屏蔽后，回复人能在我的发布删除自己的内容，不透露原主题或引用",async()=>{
  const f=await fixture();
  try{
    const a=await f.member("Amber"),b=await f.member("Blue"),c=await f.member("Cyan");
    const {id}=await b.send(topic());
    for(const [by,other] of [[a,b],[b,a]]){
      const {id:answer}=await a.send(reply(id,id));
      await by.block(other.user.uid);
      await a.thread(id,404);
      await a.get("?feed=mine&topic="+id,404);
      assert.equal((await c.thread(id)).rows[0].id,answer);
      const mine=await a.get("?feed=mine&work=v4");
      assert.equal(mine.total,1);
      assert.equal(typeof mine.rows[0].created,"number");
      assert.deepEqual(mine.rows,[{id:answer,revision:1,created:mine.rows[0].created,body:"红色围巾"}]);
      assert.equal((await a.get("?feed=mine&search=分支问题")).total,0);
      assert.equal((await a.get("?feed=mine&search=红色围巾")).total,0);
      assert.equal((await a.get("?feed=following")).total,0);
      const del={action:"delete",id:answer,kind:"post",revision:mine.rows[0].revision};
      const [gone]=f.catalog.splice(0);
      assert.equal((await a.get("?feed=mine")).total,0);
      await a.send(del,404);
      f.catalog.push(gone);
      await b.send(del,404);
      await a.send(del);
      assert.equal((await c.thread(id)).total,0);
      assert.equal((await a.get("?feed=mine")).total,0);
      await by.block(other.user.uid,false);
    }
  } finally {await f.close()}
});

test("同一作品并发首次评价，同载荷得到相同 ID，不同载荷仅一条成功且不能覆盖",async()=>{
  const f=await fixture();
  try{
    const a=await f.member("Amber"),b=await f.member("Blue");
    const first=await Promise.all([a.send(review),a.send(review)]);
    assert.equal(first[0].id,first[1].id);
    assert.equal((await a.get(reviewPath)).revision,1);
    const inputs=[review,{...review,score:2,body:"不同评价"}];
    const out=await Promise.all(inputs.map(body=>f.api(path,b.cookie,body,b.binding)));
    assert.deepEqual(out.map(res=>res.status).sort(),[200,409]);
    const winner=inputs[out.findIndex(res=>res.status===200)];
    const view=await b.get(reviewPath);
    assert.equal(view.mine.score,winner.score);
    assert.equal(view.mine.body,winner.body);
    assert.equal(view.revision,1);
    assert.equal(view.total,2);
  } finally {await f.close()}
});

test("工具栏重复、跨行、交叠和包含已标记片段时，预览和发表后的渲染都默认遮挡",async()=>{
  const f=await fixture();
  const render=(body:string)=>renderToStaticMarkup(createElement(MemoryRouter,null,createElement(ForumText,{body})));
  try{
    const a=await f.member("Apricot"),b=await f.member("Berry");
    const raw="前文结局\n秘密后文";
    const first=formatSpoiler(raw,2,7);
    const second=formatSpoiler(first.value,first.start,first.end);
    assert.deepEqual(second,first);
    assert.equal(second.value,"前文||结局\n秘密||后文");
    const part=formatSpoiler(first.value,first.start+1,first.value.length);
    assert.equal(part.value,"前文||结局\n秘密后文||");
    const full=formatSpoiler(second.value,0,second.value.length);
    assert.equal(full.value,"||"+raw+"||");
    const merged="前文||结局||\n||秘密||后文";
    assert.equal(formatSpoiler(merged,0,merged.length).value,full.value);
    for(const item of [second,part,full]){
      const preview=render(item.value);
      assert.doesNotMatch(preview,/结局|秘密/);
      if(item!==second)assert.doesNotMatch(preview,/后文/);
      if(item===full)assert.doesNotMatch(preview,/前文/);
      const {id}=await a.send({...topic(),body:item.value});
      assert.equal(render((await b.thread(id)).topic.body),preview);
    }
  } finally {await f.close()}
});
