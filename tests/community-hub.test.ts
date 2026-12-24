import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {shareHttpFixture} from "./helpers/share-http.ts";

async function fixture(){
  const f=await shareHttpFixture();
  async function member(name:string,published=true){
    const cookie=await f.register(name);
    const {user,binding}=await (await f.api("/api/me",cookie)).json();
    if(published)await f.service.profiles.update(user.id,{name,published,bio:"",revision:0});
    const request=async(path="",body?:object,status=200)=>{
      const res=await f.api("/api/me/community"+path,cookie,body,binding);
      const data=await res.json();
      assert.equal(res.status,status,JSON.stringify([name,path,data.code,body]));
      return data;
    };
    return {cookie,user,binding,request,update:(body:object,status=200)=>request("",body,status),
      lists:(id:string)=>request("/lists?id="+id),
      board:(metric="lists",period="all",page=1)=>request("/board?metric="+metric+"&period="+period+"&page="+page)};
  }
  return {...f,member};
}
const list=()=>({action:"save",id:randomUUID(),revision:0,title:"夏日合辑",intro:"推荐给新读者",published:false,
  picks:[{work:"v4",note:"短篇"}]});
test("书单支持 80 条完整中文推荐语，超限、空书单和越界项会被拒绝，攻略仍限 64 KiB",async()=>{
  const f=await fixture();
  try{
    const a=await f.member("Amber"),sample=f.catalog[0];
    for(let i=5;i<=83;i++)f.catalog.push({...sample,id:"v"+i,url:"/"+i+"/",
      versions:[{...sample.versions[0],id:"version-"+i,url:"/"+i+"/1/"}]});
    const picks=f.catalog.map(w=>({work:w.id,note:"读".repeat(280)}));
    const full={...list(),title:"册".repeat(50),intro:"书".repeat(400),picks};
    assert.equal(picks.length,80);
    assert.ok(Buffer.byteLength(JSON.stringify(full))>65536);
    await a.update({...full,picks:[]},400);
    await a.update({...full,title:"   "},400);
    await a.update({...full,picks:[...picks,picks[0]]},400);
    await a.update({...full,picks:[{...picks[0],note:"长".repeat(281)}]},400);
    await a.update(full);
    assert.deepEqual((await a.lists(full.id)).rows[0].picks,picks);
    assert.equal((await a.request("/guides",full,413)).code,"BODY_TOO_LARGE");
    assert.equal((await a.update({...full,intro:"长".repeat(90000)},413)).code,"BODY_TOO_LARGE");
  }finally{await f.close()}
});
test("书架、私人书单、分享、并发编辑与删除遵守登录身份和作品可见性",async()=>{
  const f=await fixture();
  try{
    const a=await f.member("Amber"),b=await f.member("Blue",false);
    const item=list();
    assert.equal((await f.api("/api/me/community")).status,401);
    assert.equal((await f.api("/api/me/community",a.cookie,item,b.binding)).status,409);
    await b.update({...item,published:true},403);
    await a.update({...item,picks:[...item.picks,...item.picks]},409);
    await a.update({...item,picks:[{work:"v99",note:"隐藏作品"}]},404);
    await f.service.db.prepare("INSERT INTO wg_work_reactions VALUES($1,'v4','favorite',1)").run(a.user.id);
    assert.deepEqual((await a.request()).shelf,["v4"]);
    await a.update(item);
    assert.equal((await b.lists(item.id)).total,0);
    assert.equal((await a.lists(item.id)).rows[0].picks[0].note,"短篇");
    const star={action:"star",id:item.id,enabled:true};
    await b.update(star,404);
    await a.update(item,409);
    await a.update({...item,revision:1,published:true});
    const view=(await b.lists(item.id)).rows[0];
    assert.equal(view.revision,2);
    assert.equal(view.editable,false);
    await b.update({...item,revision:2},404);
    await a.update(star,404);
    await b.update(star);
    await b.update(star);
    assert.equal((await b.request("/lists?filter=starred&search=夏日")).rows[0].stars,1);
    const [gone]=f.catalog.splice(0);
    assert.equal((await b.lists(item.id)).total,0);
    const managed=(await a.request("/lists?filter=mine")).rows[0];
    assert.equal(managed.editable,false);
    assert.deepEqual(managed.picks,[]);
    const hide={action:"withdraw",id:item.id,revision:2};
    await b.update(hide,404);
    await a.update(hide);
    f.catalog.push(gone);
    assert.equal((await b.lists(item.id)).total,0);
    assert.equal((await a.lists(item.id)).rows[0].published,false);
    f.catalog.splice(0);
    await a.update({action:"delete",id:item.id,revision:1},409);
    await a.update({action:"delete",id:item.id,revision:3});
    assert.equal((await b.request("/lists?filter=starred")).total,0);
  }finally{await f.close()}
});
test("贡献榜只计有效公开贡献，个人可自愿加入退出、同分并列、双向屏蔽与退出公开立即生效",async()=>{
  const f=await fixture();
  try{
    const a=await f.member("Amber"),b=await f.member("Blue"), c=await f.member("Coral",false);
    const opt={action:"optIn",enabled:true};
    const item={...list(),published:true},other={...list(),published:true};
    await a.update(item);
    await b.update(other);
    await c.update(opt,403);
    await Promise.all([c.update({action:"checkIn"}),c.update({action:"checkIn"})]);
    assert.equal((await c.request("/progress")).days,1);
    await f.service.db.prepare("INSERT INTO wg_community_checkins SELECT uid, day-i FROM wg_community_checkins CROSS JOIN unnest(ARRAY[1,2,4]) AS i WHERE uid=$1").run(c.user.uid);
    assert.equal((await c.request("/progress")).streak,3);
    assert.equal((await a.request("/progress")).checked,false);
    for(const i of [item,other])await c.update({action:"star",id:i.id,enabled:true});
    assert.equal((await a.board()).total,0);
    await a.update(opt);await b.update(opt);
    assert.deepEqual((await c.board()).rows.map((r:{rank:number})=>r.rank),[1,1]);
    assert.equal((await a.board()).self.score,1);
    assert.equal((await a.request("/progress")).points,1);
    assert.equal((await a.board("lists","month",2)).self.rank,1);
    await f.service.db.prepare("UPDATE wg_book_stars SET created=now()-interval '31 days' WHERE list_id=$1").run(item.id);
    assert.equal((await a.board("lists","month")).self,null);
    for(const metric of ["reviews","guides","helpful"])assert.deepEqual(await b.board(metric),{rows:[],self:null,total:0});
    const {db}=f.service;
    await db.prepare("INSERT INTO wg_social_blocks(owner,target) VALUES ($1,$2)").run(a.user.uid,b.user.uid);
    assert.equal((await a.board()).total,1);
    assert.equal((await b.board()).total,1);
    assert.equal((await b.lists(item.id)).total,0);
    await a.update({...opt,enabled:false});
    assert.equal((await c.board()).total,1);
    await f.service.profiles.update(b.user.id,{name:"Blue",published:false,bio:"",revision:1});
    assert.equal((await c.board()).total,0);
  }finally{await f.close()}
});
test("追更按可见版本记录，重复关注不吞提醒，标为已读不能略过同时上架的新版本",async()=>{
  const f=await fixture();
  try{
    const a=await f.member("Amber",false);
    const watch={action:"watch",enabled:true,work:"v4"};
    await a.update(watch);
    assert.deepEqual((await a.request()).updates,[]);
    const versions=f.catalog[0].versions;
    versions.push({...versions[0],id:"version-b",number:2,url:"/4/2/"});
    await a.update(watch);
    assert.deepEqual((await a.request()).updates,["v4"]);
    const seen={action:"seen",work:"v4",versions:["version-b"]};
    await a.update({...seen,versions:["unknown"]},409);
    versions.push({...versions[0],id:"version-c",number:3,url:"/4/3/"});
    await a.update(seen);
    assert.deepEqual((await a.request()).updates,["v4"]);
    await a.update({...seen,versions:["version-c"]});
    assert.deepEqual((await a.request()).updates,[]);
    const editor=await f.member("Editor"),admin=await f.member("Admin");
    f.service.config.adminUserIds=[admin.user.id];
    const lang={action:"submit",id:randomUUID(),work:"v4",version:"version-b",base:0,note:"译本校对",
      content:{kind:"language",values:["简体中文"]}};
    await editor.request("/guides",lang);
    assert.deepEqual((await a.request()).updates,[]);
    await admin.request("/guides",{action:"approve",id:lang.id,base:0});
    const changed=await a.request();
    assert.deepEqual(changed.updates,["v4"]);
    assert.equal(changed.changes[0].kind,"language");
    const removed=versions.splice(1,1)[0];
    assert.deepEqual((await a.request()).changes,[]);
    versions.push(removed);
    await a.update(seen);
    assert.deepEqual((await a.request()).updates,["v4"]);
    await a.update({...seen,revisions:[changed.changes[0].key]});
    assert.deepEqual((await a.request()).updates,[]);
    await a.update({...watch,enabled:false});
    assert.deepEqual((await a.request()).following,[]);
  }finally{await f.close()}
});

test("获赞、评价和攻略三榜从真实发布和审核记录计算，屏蔽、下架后重新汇总",async()=>{
  const f=await fixture();
  try{
    const a=await f.member("Amber"),b=await f.member("Blue"),c=await f.member("Coral");
    f.service.config.adminUserIds=[c.user.id];
    async function forum(member:typeof a,body:object){
      const res=await f.api("/api/me/forum",member.cookie,body,member.binding);
      assert.equal(res.status,200);
      return res.json();
    }
    const {id}=await forum(a,{action:"topic",work:"v4",title:"一封信",clientId:randomUUID(),body:"一起讨论",spoiler:false});
    await forum(b,{action:"like",id,enabled:true});
    const review={action:"review",revision:0,work:"v4",score:8,recommended:true,body:"推荐",spoiler:false};
    const {id:reviewId}=await forum(a,review);
    const proposal={action:"submit",id:randomUUID(),work:"v4",version:"version-a",base:0,note:"测试",
      content:{kind:"guide",title:"回信",nodes:[
        {id:"a",text:"寄出",ending:false,choices:[{label:"投信",to:"b",requires:[]}]},
        {id:"b",text:"收到",ending:true,choices:[]}
      ]}};
    await a.request("/guides",proposal);
    await a.update({action:"optIn",enabled:true});
    assert.equal((await c.board("guides")).total,0);
    await c.request("/guides",{action:"approve",id:proposal.id,base:0});
    for(const k of ["helpful","reviews","guides"]){
      const rank=await c.board(k);
      assert.deepEqual(rank.rows.map((r:any)=>[r.uid,r.score]),[[a.user.uid,1]]);
    }
    assert.equal((await a.request("/progress")).points,8);
    await f.service.db.prepare("UPDATE wg_forum_reviews SET created=now()-interval '31 days' WHERE id=$1").run(reviewId);
    await forum(a,{...review,revision:1,score:9});
    assert.equal((await c.board("reviews","month")).total,0);
    assert.equal((await c.board("reviews")).total,1);
    await forum(a,{action:"delete",kind:"review",id:reviewId,revision:2});
    assert.equal((await c.board("reviews")).total,0);
    await forum(a,{...review,revision:3});
    assert.equal((await c.board("reviews","month")).rows[0].score,1);
    // v4 的首个版本换到 v5，两个作品和两个版本仍然可见，但只有正确的组合有资格。
    const work=f.catalog[0],original=work.versions[0];
    work.versions.push({...original,id:"version-b",number:2,url:"/4/2/"});
    const read="/guides?work=v4&version=version-a";
    assert.equal((await c.request(read)).total,1);
    assert.equal((await a.request("/progress")).guides,1);
    work.versions.shift();
    f.catalog.push({...work,id:"v5",url:"/5/",versions:[{...original,url:"/5/1/"}]});
    await c.request(read,undefined,404);
    assert.equal((await c.request("/guides?work=v5&version=version-a")).total,0);
    assert.equal((await c.request("/guides?work=v4&version=version-b")).total,0);
    assert.equal((await c.board("guides")).total,0);
    assert.equal((await a.board("guides","month")).self,null);
    assert.equal((await a.request("/progress")).points,3);
    await f.service.db.prepare("INSERT INTO wg_social_blocks(owner,target) VALUES($1,$2)").run(b.user.uid,a.user.uid);
    assert.equal((await c.board("helpful")).total,0);
    f.catalog.splice(0);
    assert.equal((await c.board("reviews")).total,0);
    assert.equal((await c.board("guides")).total,0);
  }finally{await f.close()}
});
