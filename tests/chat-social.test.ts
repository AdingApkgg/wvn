import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ChatStore } from "../src/accounts/chat.server.ts";
import type { ChatHistory, ChatPrivacy, ChatReport } from "../src/api/contracts/chat.ts";
import { shareHttpFixture } from "./helpers/share-http.ts";

const base = "/api/me/chat";
async function fixture() {
  const f = await shareHttpFixture();
  async function member(name: string, published = true) {
    const cookie = await f.register(name);
    const {user,binding} = await (await f.api("/api/me",cookie)).json();
    if (published) await f.service.profiles.update(user.id,{published,name,bio:"",revision:0});
    async function request(path: string, body?: object, status = 200) {
      const result = await f.api(base+path,cookie,body,binding);
      const data = await result.json();
      assert.equal(result.status,status,JSON.stringify([name,path,body && "action" in body ? body.action : "",data.code]));
      return data;
    }
    const act = (body:object,status=200) => request("",body,status);
    return {
      cookie, uid:user.uid as string, userId:user.id as string, binding, act, request,
      list:() => request(""),
      history:(id:string,status=200):Promise<ChatHistory> => request("/"+id+"/messages",undefined,status),
      privacy:(body?:object,status=200):Promise<ChatPrivacy> => request("/privacy",body,status),
      block:(uid:string,blocked=true,status=200) => request("/privacy",{action:"block",uid,blocked},status),
      reports:(scope:string,status=200):Promise<{items:ChatReport[]}> => request("/reports?scope="+scope,undefined,status),
      group:async () => (await act({action:"create",title:"读书会",clientId:randomUUID()})).id as string,
      send:(id:string,text:string,replyTo?:number,status=200) => act({action:"send",id,clientId:randomUUID(),text,spoiler:false,replyTo},status),
    };
  }
  return {...f,member};
}

test("消息偏好和屏蔽同时覆盖新旧私聊、待处理邀请、其他群组和实际 SSE 接收者", async () => {
  const f = await fixture();
  try {
    const a=await f.member("Amber"), b=await f.member("Blue"), c=await f.member("Coral"), d=await f.member("Dawn",false);
    const store=new ChatStore(f.service.db);
    const prefs={action:"preferences",direct:false,invites:false};
    assert.equal((await f.api(base+"/privacy")).status,401);
    assert.equal((await f.api(base+"/privacy",b.cookie,prefs,a.binding)).status,409);
    assert.deepEqual(await b.privacy(),{direct:true,invites:true,blocked:[]});
    await b.block(b.uid,true,404);
    await b.block("9999999999999999999",true,404);
    await b.block(d.uid,true,404);
    assert.deepEqual(await b.block(d.uid,false),await b.block("9999999",false));
    await Promise.all([b.privacy({action:"preferences",direct:false}),b.privacy({action:"preferences",invites:false})]);
    assert.deepEqual(await b.privacy(),{direct:false,invites:false,blocked:[]});
    await b.privacy({action:"preferences"},400);
    await b.privacy({...prefs,direct:true,invites:true});
    const {id:dm}=await a.act({action:"direct",uid:b.uid});
    const g=await a.group();
    await a.act({action:"invite",id:g,uid:b.uid});
    await b.privacy(prefs);
    assert.deepEqual(await b.list(),[]);
    await c.act({action:"direct",uid:b.uid},404);
    await b.act({action:"accept",id:dm},404);
    await b.act({action:"accept",id:g},404);
    const second=await a.group();
    await a.act({action:"invite",id:second,uid:b.uid},404);
    await b.privacy({...prefs,direct:true,invites:true});
    await b.act({action:"accept",id:dm});
    await b.act({action:"accept",id:g});
    await b.privacy({...prefs,invites:true});
    await a.send(dm,"已有私聊也遵守拒收设置",undefined,404);
    await b.privacy({...prefs,direct:true,invites:true});
    await a.send(dm,"恢复私信");
    await b.act({action:"mute",id:dm,muted:true},404);
    await a.act({action:"invite",id:g,uid:c.uid});
    await c.act({action:"accept",id:g});
    await a.send(g,"屏蔽前的消息");
    await c.send(g,"引用",1);
    await a.act({action:"react",id:g,seq:2,emoji:"👍",active:true});
    await b.block(a.uid);
    assert.equal((await b.block(a.uid)).blocked.length,1);
    await a.history(dm,404);
    await b.history(dm,404);
    await b.send(dm,"不能发送",undefined,404);
    await a.send(dm,"不能发送",undefined,404);
    await a.act({action:"direct",uid:b.uid},404);
    await a.act({action:"invite",id:second,uid:b.uid},404);
    const [thread]=await b.list();
    assert.equal(thread.id,g);
    assert.equal(thread.unread,1);
    const hidden=await b.history(g);
    assert.equal(hidden.messages.length,1);
    assert.equal(hidden.messages[0].reply?.text,null);
    assert.deepEqual(hidden.messages[0].reactions,[]);
    await b.send(g,"不能直接引用",1,409);
    await b.act({action:"report",id:g,seq:1,reason:"不可见"},409);
    await b.act({action:"react",id:g,seq:1,emoji:"👍",active:true},409);
    const send={action:"send",id:g,clientId:randomUUID(),text:"新消息",spoiler:false} as const;
    const delivery=await store.change(a.uid,send);
    assert.ok(!delivery.notify.includes(b.uid) && delivery.notify.includes(c.uid));
    assert.deepEqual(await b.list(),[thread]);
    await b.send(g,"反方向同样生效");
    assert.deepEqual((await a.history(g)).messages.map(m=>m.seq),[1,2,3]);
    await a.block(b.uid);
    await b.block(a.uid,false);
    await b.history(dm,404);
    await a.block(b.uid,false);
    assert.equal((await b.history(dm)).messages[0].text,"恢复私信");
    await b.act({action:"mute",id:g,muted:true});
    const muted=await store.change(c.uid,{...send,clientId:randomUUID()});
    assert.ok(!muted.notify.includes(b.uid));
    assert.equal((await b.list()).find((t:{id:string})=>t.id===g).unread,0);
    assert.equal((await b.history(g)).messages.length,5);
    const recalled=await store.change(c.uid,{action:"recall",id:g,seq:5});
    assert.ok(recalled.notify.includes(b.uid));
    assert.equal((await b.history(g)).messages[4].text,null);
    await b.act({action:"mute",id:g,muted:false});
    assert.ok((await b.list()).find((t:{id:string})=>t.id===g).unread>0);
    const request=await d.act({action:"direct",uid:b.uid});
    await b.block(d.uid);
    await b.act({action:"accept",id:request.id},404);
  } finally { await f.close(); }
});

test("引用、回应和投票遵守本次入群序号，单选并发幂等，截止和撤回按角色执行",async()=>{
  const f=await fixture();
  try {
    const a=await f.member("Ash"),b=await f.member("Berry"),c=await f.member("Cyan");
    const {id:dm}=await a.act({action:"direct",uid:b.uid});
    await b.act({action:"accept",id:dm});
    const id=await a.group();
    const poll={action:"poll",id,question:"周末读哪条线？",options:["海边","山上"],spoiler:true,clientId:randomUUID()};
    await a.act({...poll,id:dm},404);
    await a.act({...poll,options:["海边"," 海边 "]},400);
    await a.act({...poll,options:["海边"]},400);
    await a.send(id,"入群前");
    await a.act(poll);
    for (const actor of [b,c]) {
      await a.act({action:"invite",id,uid:actor.uid});
      await actor.act({action:"accept",id});
    }
    await a.send(id,"引用早期消息",1);
    assert.equal((await b.history(id)).messages[0].reply?.text,null);
    await b.send(id,"伪造引用",1,409);
    await b.act({action:"vote",id,seq:2,choice:0},409);
    const current={...poll,clientId:randomUUID()};
    await Promise.all([b.act(current),b.act(current)]);
    const vote={action:"vote",id,seq:4,choice:1};
    await c.act({...vote,choice:2},409);
    await Promise.all([c.act(vote),c.act(vote)]);
    await c.act({...vote,choice:0},409);
    const close={action:"closePoll",id,seq:4};
    await c.act(close,404);
    await a.act(close);
    await a.act(close);
    await c.act(vote);
    await b.act(vote,409);
    const own=(await c.history(id)).messages.at(-1)!;
    assert.deepEqual(own.poll,{options:[{label:"海边",votes:0},{label:"山上",votes:1}],choice:1,closed:true});
    assert.equal((await a.history(id)).messages.at(-1)!.poll?.choice,null);
    await b.act({...poll,clientId:randomUUID()});
    await b.act({...close,seq:5});
    await c.send(id,"看完啦",4);
    const reaction={action:"react",id,seq:4,emoji:"🎉",active:true};
    await c.act({...reaction,emoji:"!"},400);
    await Promise.all([c.act(reaction),c.act(reaction)]);
    assert.deepEqual((await c.history(id)).messages[1].reactions,[{emoji:"🎉",mine:true,count:1}]);
    await c.act({...reaction,active:false});
    await c.act({...reaction,active:false});
    const previous=await a.history(id);
    assert.deepEqual(previous.messages[3].reactions,[]);
    assert.equal(previous.messages[5].reply?.spoiler,true);
    await b.act({action:"recall",id,seq:4});
    const history=await a.history(id);
    assert.equal(history.messages[3].poll,null);
    assert.equal(history.messages[5].reply?.text,null);
    await c.act(vote,409);
    await c.act(reaction,409);
    await c.act({action:"leave",id});
    await c.act({...vote,seq:5},404);
    await a.act({action:"invite",id,uid:c.uid});
    await c.act({action:"accept",id});
    await c.act({...reaction,seq:5},409);
    await c.act({action:"report",id,seq:5,reason:"旧消息"},409);
    await a.send(id,"引用入群前投票",5);
    assert.equal((await c.history(id)).messages[0].reply?.text,null);
  } finally { await f.close(); }
});

test("举报只提交选中快照，角色、处理记录和处置有独立边界，解散后保留证据", async()=>{
  const f=await fixture();
  try {
    const a=await f.member("Almond"),b=await f.member("Birch"),c=await f.member("Cloud"),admin=await f.member("Delta");
    f.service.config.adminUserIds=[admin.userId];
    const id=await a.group();
    await a.act({action:"invite",id,uid:b.uid});
    await b.act({action:"accept",id});
    await b.send(id,"私密上下文");
    await a.send(id,"选中的消息",1);
    await b.send(id,"后续内容",2);
    const report={action:"report",id,seq:2,reason:"骚扰"};
    await c.act(report,404);
    await a.act(report,409);
    await b.act({...report,body:"伪造证据"},400);
    await b.act(report);
    await b.act(report);
    await b.reports("pending",403);
    await c.reports("handled",403);
    assert.deepEqual((await c.reports("mine")).items,[]);
    const [mine]=(await b.reports("mine")).items;
    assert.equal(mine.status,"pending");
    assert.equal(mine.evidence,null);
    const pending=await admin.reports("pending");
    assert.equal(pending.items.length,1);
    assert.equal(pending.items[0].evidence?.body,"选中的消息");
    assert.doesNotMatch(JSON.stringify(pending),/私密上下文|后续内容/);
    await admin.history(id,404);
    const review={report:mine.id,status:"removed",resolution:"已移除违规内容"};
    await c.request("/reports",review,403);
    assert.equal((await f.api(base+"/reports",admin.cookie,review,b.binding)).status,409);
    await admin.request("/reports",review);
    await admin.request("/reports",review);
    await admin.request("/reports",{...review,status:"dismissed"},409);
    const history=await b.history(id);
    assert.equal(history.messages[1].moderated,true);
    assert.equal(history.messages[1].text,null);
    assert.equal(history.messages[2].reply?.text,null);
    const [processed]=(await b.reports("mine")).items;
    assert.equal(processed.status,"removed");
    assert.equal(processed.resolution,review.resolution);
    assert.equal(processed.evidence,null);
    assert.equal((await admin.reports("handled")).items[0].evidence?.reviewer,admin.uid);
    await a.send(id,"提交后撤回");
    await b.act({...report,seq:4});
    await a.act({action:"recall",id,seq:4});
    await a.act({action:"disband",id});
    const [last]=(await admin.reports("pending")).items;
    assert.equal(last.evidence?.body,"提交后撤回");
    await admin.request("/reports",{report:last.id,status:"dismissed",resolution:"证据不足"});
    assert.equal((await b.reports("mine")).items[0].status,"dismissed");
    f.service.config.adminUserIds=[];
    await admin.reports("handled",403);
  } finally { await f.close(); }
});
