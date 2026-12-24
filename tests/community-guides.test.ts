import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { graphError, type GuideGraph } from "../src/api/contracts/guides.ts";
import { shareHttpFixture } from "./helpers/share-http.ts";

const path = "/api/me/community/guides";
const target = {work:"v4",version:"version-a"};
const guide: GuideGraph = {
  kind:"guide", title:"雨天分支",
  nodes:[
    {id:"start",text:"车站",ending:false,choices:[
      {label:"等车",to:"a",requires:[]},
      {label:"步行",to:"b",requires:["a"]},
    ]},
    {id:"a",text:"归家",ending:true,choices:[]},
    {id:"b",text:"重逢",ending:true,choices:[]},
  ],
};
const proposal = (content:object=guide,base=0) =>
  ({...target,action:"submit",id:randomUUID(),base,content,note:"比对本版文字"});
const approve = (id:string,base=0) => ({action:"approve",id,base});
const undo = (id:string,base:number) => ({action:"undo",id,base,reason:"修订有误"});
const history = (scope="mine") => "/history?scope="+scope;
const read = "?work=v4&version=version-a";

async function members(f:Awaited<ReturnType<typeof shareHttpFixture>>) {
  async function member(name:string,published=true) {
    const cookie = await f.register(name);
    const {user,binding} = await (await f.api("/api/me",cookie)).json();
    if (published) await f.service.profiles.update(user.id,{name,published,bio:"",revision:0});
    const request = (url:string,body?:object) => f.api(path+url,cookie,body,binding);
    async function check(url:string,body?:object,status=200) {
      const response = await request(url,body);
      const data = await response.json();
      assert.equal(response.status,status,JSON.stringify({url,code:data.code,body}));
      return data;
    }
    return {cookie,user,binding,request,get:(url:string,status?:number)=>check(url,undefined,status),
      send:(body:object,status?:number)=>check("",body,status)};
  }
  const a=await member("Apricot"), b=await member("Berry"), admin=await member("Cherry"), hidden=await member("Dew",false);
  f.service.config.adminUserIds=[admin.user.id];
  return {a,b,admin,hidden};
}

test("攻略的前置条件按可实际抵达的结局逐轮解锁，不能有断边、循环和孤立节点",()=>{
  assert.equal(graphError(guide),"");
  const graph=structuredClone(guide);
  const start=graph.nodes[0];
  start.choices[0].requires=["b"];
  assert.match(graphError(graph),/解锁/);
  start.choices[0].requires=["start"];
  assert.match(graphError(graph),/前置/);
  start.choices[0].requires=[];
  start.choices[0].to="start";
  assert.match(graphError(graph),/循环/);
  start.choices[0].to="bad";
  assert.match(graphError(graph),/下一步/);
  start.choices.shift();
  assert.match(graphError(graph),/孤立/);
});

test("攻略提交、逐版审批、双向屏蔽、并发冲突、首版撤销和历史恢复",async()=>{
  const f=await shareHttpFixture();
  try {
    const {a,b,admin,hidden}=await members(f);
    assert.equal((await f.api(path+read)).status,401);
    assert.equal((await f.api(path+read,a.cookie,undefined,b.binding)).status,409);
    assert.equal((await f.api(path,a.cookie,proposal(),b.binding)).status,409);
    await a.get("?work=v4&version=wrong",404);
    await a.send({...proposal(),work:"other"},404);
    await hidden.send(proposal(),403);
    const deadlock=structuredClone(guide);
    deadlock.nodes[0].choices[0].requires=["b"];
    await a.send(proposal(deadlock),400);
    const create=proposal();
    const {id,entry}=await a.send(create);
    assert.deepEqual(await a.send(create),{id,entry});
    await a.send({...create,note:"覆盖"},409);
    await b.send(create,409);
    assert.equal((await b.get(read)).total,0);
    await b.get(read+"&guide="+entry,404);
    assert.equal((await a.get(history())).rows[0].status,"pending");
    assert.equal((await b.get(history())).total,0);
    await b.get(history("pending"),403);
    await b.get(history("history"),403);
    await b.send(approve(id),403);
    await a.send(undo(id,1),403);
    await admin.send({...approve(id),action:"reject",reason:"  "},400);
    assert.equal((await admin.get(history("pending"))).total,1);
    await admin.send({...approve(id),reason:"原文已核对"});
    assert.equal((await a.get(history())).rows[0].reason,"原文已核对");
    await admin.send(approve(id),409);
    const first=await hidden.get(read+"&guide="+entry);
    assert.deepEqual(first.selected.content,guide);
    assert.equal(first.selected.author,a.user.uid);
    assert.equal(first.selected.revision,1);
    await f.service.db.prepare("INSERT INTO wg_social_blocks(owner,target) VALUES($1,$2)").run(a.user.uid,b.user.uid);
    assert.equal((await b.get(read)).total,0);
    await b.send({...proposal(guide,1),entry},404);
    await f.service.db.prepare("DELETE FROM wg_social_blocks WHERE owner=$1").run(a.user.uid);
    await b.send({...proposal(guide,1),entry},409);
    const fix=(title:string)=>({...proposal({...guide,title},1),entry});
    const x=await b.send(fix("改一")), y=await a.send(fix("改二"));
    assert.equal((await admin.get(history("pending"))).rows[0].before.title,guide.title);
    assert.equal((await b.get(history())).rows[0].before,null);
    await f.service.db.prepare("INSERT INTO wg_social_blocks(owner,target) VALUES($1,$2)").run(a.user.uid,b.user.uid);
    await admin.send(approve(x.id,1),409);
    assert.equal((await a.get(read)).selected.revision,1);
    await f.service.db.prepare("DELETE FROM wg_social_blocks WHERE owner=$1").run(a.user.uid);
    const results=await Promise.all([x,y].map(r=>admin.request("",approve(r.id,1))));
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    const [winner,loser]=results[0].ok?[x,y]:[y,x];
    const won=await a.get(read);
    assert.equal(won.selected.revision,2);
    await b.send(fix("迟到的更改"),409);
    await admin.send({...approve(loser.id,1),action:"reject",reason:"已有新版本"});
    assert.equal((await (loser===x?b:a).get(history())).rows.find((r:{id:string})=>r.id===loser.id).reason,"已有新版本");
    await admin.send(undo(winner.id,1),409);
    await admin.send(undo(winner.id,2));
    assert.equal((await a.get(read)).selected.revision,3);
    assert.equal((await a.get(read)).selected.title,guide.title);
    await admin.send({...undo(winner.id,3),action:"restore"});
    assert.equal((await b.get(read)).selected.title,won.selected.title);
    const extra=await a.send(proposal({...guide,title:"另一份攻略"}));
    await admin.send(approve(extra.id));
    assert.equal((await a.get(read)).total,2);
    await admin.send(undo(extra.id,1));
    assert.equal((await a.get(read)).total,1);
    await a.get(read+"&guide="+extra.entry,404);
    const withdrawn=(await admin.get(history("history"))).rows.find(
      (r:{entry:string,revision:number})=>r.entry===extra.entry&&r.revision===2);
    assert.equal(withdrawn.after,null);
    await admin.send({...undo(extra.id,2),action:"restore"});
    assert.equal((await a.get(read+"&guide="+extra.entry)).selected.revision,3);
    await admin.send({...undo(withdrawn.id,3),action:"restore"});
    await a.get(read+"&guide="+extra.entry,404);
    assert.equal((await a.get(read)).total,1);
    f.service.config.adminUserIds=[];
    await admin.get(history("pending"),403);
    await admin.send(undo(extra.id,3),403);
  } finally {await f.close()}
});

test("别名按作品共用，语言和标签按版本隔离，资料审批不改目录，撤回不复用旧修订号",async()=>{
  const f=await shareHttpFixture();
  f.catalog[0].versions.push({...f.catalog[0].versions[0],id:"version-b",number:2,url:"/4/2/"});
  const catalog=structuredClone(f.catalog);
  try {
    const {a,b,admin}=await members(f);
    const values=["雨夜"];
    await a.send(proposal({kind:"tags",values:["甲","甲"]}),400);
    const alias=await a.send(proposal({kind:"aliases",values}));
    const lang=await a.send(proposal({kind:"language",values:["简体中文"]}));
    const tags=await b.send(proposal({kind:"tags",values:["完整汉化"]}));
    assert.deepEqual((await b.get(read)).fields,[]);
    for(const item of [alias,lang,tags]) await admin.send(approve(item.id));
    assert.equal((await b.get(read)).fields.length,3);
    const other="?work=v4&version=version-b";
    assert.deepEqual((await b.get(other)).fields,[{kind:"aliases",values,revision:1}]);
    const changed=await b.send({...proposal({kind:"aliases",values:["雨中"]},1),version:"version-b"});
    await admin.send(approve(changed.id,1));
    const field=async()=> (await b.get(other)).fields[0];
    assert.deepEqual((await field()).values,["雨中"]);
    await admin.send(undo(changed.id,2));
    assert.deepEqual(await field(),{kind:"aliases",values,revision:3});
    await a.send(proposal({kind:"aliases",values:["新标题"]},1),409);
    await admin.send(undo(lang.id,1));
    const empty=(await a.get(read)).fields.find((r:{kind:string})=>r.kind==="language");
    assert.deepEqual(empty,{kind:"language",values:[],revision:2});
    assert.deepEqual(f.catalog,catalog);
    const pending=await a.send(proposal({kind:"language",values:["繁体中文"]},2));
    await f.service.profiles.update(a.user.id,{name:"Apricot",published:false,bio:"",revision:1});
    await admin.send(approve(pending.id,2),409);
    f.catalog[0].versions.shift();
    assert.equal((await admin.get(history("pending"))).total,0);
    await admin.send(approve(pending.id,2),404);
    await b.get(read,404);
  } finally {await f.close()}
});

import {guideRows} from "../src/community/guides-diff.ts";
test("审核差异能区分清空、别名分隔符和提示冒充已删选项",()=>{
  const fields=(values:string[])=>guideRows({kind:"aliases",values}).get("aliases")!;
  assert.notEqual(fields(["清空"]).label,fields([]).label);
  assert.notEqual(fields(["甲、乙"]).label,fields(["甲","乙"]).label);
  const previous=structuredClone(guide);
  previous.nodes.pop();
  previous.nodes[0].choices[1]={label:"步行",to:"a",requires:[]};
  const other=structuredClone(previous);
  other.nodes[0].text+="\n等车 → #2";
  other.nodes[0].choices.shift();
  assert.equal(graphError(previous),"");
  assert.equal(graphError(other),"");
  const before=guideRows(previous).get("start")!,after=guideRows(other).get("start")!;
  assert.notEqual(before.label,after.label);
  assert.notEqual(before.identity,after.identity);
  assert.ok(after.label.includes("\\n"));
});

test("三人协作中途屏蔽与旧修订人撤销公开时，采纳和历史回滚保留当前版本",async()=>{
  const f=await shareHttpFixture();
  try{
    const {a,b,admin,hidden:c}=await members(f);
    await f.service.profiles.update(c.user.id,{published:true,name:"Dew",revision:0,bio:""});
    const first=await a.send(proposal());
    await admin.send(approve(first.id));
    const edit=(title:string,base:number)=>({...proposal({...guide,title},base),entry:first.entry});
    const second=await b.send(edit("编辑一",1));
    await admin.send(approve(second.id,1));
    const third=await c.send(edit("编辑二",2));
    await f.service.db.prepare("INSERT INTO wg_social_blocks(owner,target) VALUES($1,$2)").run(b.user.uid,c.user.uid);
    await admin.send(approve(third.id,2),409);
    await f.service.db.prepare("DELETE FROM wg_social_blocks WHERE owner=$1").run(b.user.uid);
    await admin.send(approve(third.id,2));
    await f.service.profiles.update(b.user.id,{published:false,name:"Berry",revision:1,bio:""});
    await admin.send(undo(third.id,3),409);
    assert.equal((await a.get(read)).selected.title,"编辑二");
  }finally{await f.close()}
});
