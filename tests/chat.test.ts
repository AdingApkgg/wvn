import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { shareHttpFixture } from "./helpers/share-http.ts";

test("私聊和群聊使用真实会话、绑定、单调已读、可撤回消息及成员边界", async () => {
  const f = await shareHttpFixture();
  const url = "/api/me/chat";
  async function member(name: string, published = true) {
    const cookie = await f.register(name);
    const { user, binding } = await (await f.api("/api/me",cookie)).json();
    if (published) await f.service.profiles.update(user.id,{published,name,bio:"",revision:0});
    const act = async (body: object, status = 200) => {
      const res = await f.api(url,cookie,body,binding);
      const data = await res.json();
      assert.equal(res.status,status,JSON.stringify([Object.keys(body),data.code]));
      return data;
    };
    const read = async (id?:string, status=200, suffix="") => {
      const res = await f.api(id ? url+"/"+id+"/messages"+suffix : url,cookie,undefined,binding);
      const data = await res.json();
      assert.equal(res.status,status,data.code);
      return data;
    };
    return {cookie,binding,act,read,uid:user.uid};
  }
  try {
    const a=await member("Azure"), b=await member("Blue"), c=await member("Coral"), d=await member("Hidden",false);
    assert.equal((await f.api(url)).status,401);
    assert.equal((await f.api(url+"/live")).status,401);
    assert.equal((await f.api(url,b.cookie,undefined,a.binding)).status,409);
    assert.equal((await f.api(url,a.cookie,{action:"direct",uid:c.uid},b.binding)).status,409);
    await a.act({action:"direct",uid:d.uid},404);
    await a.act({action:"direct",uid:a.uid},404);
    const {id} = await a.act({action:"direct",uid:b.uid});
    assert.equal((await b.act({action:"direct",uid:a.uid})).id,id);
    assert.equal((await a.read())[0].state,"waiting");
    assert.equal((await b.read())[0].state,"invited");
    const send = {action:"send",id,clientId:randomUUID(),text:"  雨停了。 ",spoiler:true};
    await a.act(send,404);
    await b.read(id,404);
    await c.read(id,404);
    await c.act({action:"accept",id},404);
    await b.act({action:"accept",id});
    const stream=await f.api(url+"/live",b.cookie);
    assert.match(stream.headers.get("content-type")!,/event-stream/);
    const reader=stream.body!.getReader();
    try {
      const first=await reader.read();
      assert.match(new TextDecoder().decode(first.value),/data: changed/);
      await a.act(send);
      const event=new TextDecoder().decode((await reader.read()).value);
      assert.equal(event.trim(),"data: changed");
    } finally { await reader.cancel(); }
    await a.act(send);
    const {messages}=await b.read(id);
    assert.equal(messages.length,1);
    assert.equal(messages[0].text,"雨停了。");
    assert.ok(messages[0].spoiler);
    assert.equal((await b.read())[0].unread,1);
    await a.act({...send,text:"  "},400);
    await a.act({...send,text:"x".repeat(2001)},400);
    await b.act({action:"read",id,seq:2},409);
    await b.act({action:"read",id,seq:1});
    assert.equal((await b.read())[0].unread,0);
    await b.act({action:"recall",id,seq:1},409);
    await a.act({action:"recall",id,seq:1});
    assert.equal((await b.read(id)).messages[0].text,null);
    await a.act({action:"invite",id,uid:c.uid},404);
    await b.act({action:"leave",id});
    await a.read(id,404);
    await a.act({action:"direct",uid:b.uid},404);
    assert.deepEqual(await b.read(),[]);
    const dm=await a.act({action:"direct",uid:c.uid});
    await c.act({action:"decline",id:dm.id});
    await a.act({action:"direct",uid:c.uid},404);

    const create={action:"create",title:"夏日读书会",clientId:randomUUID()};
    const group=(await a.act(create)).id;
    assert.equal((await a.act(create)).id,group);
    const invite={action:"invite",id:group,uid:b.uid};
    await a.act(invite);
    await a.act({...send,id:group,clientId:randomUUID(),text:"入群前"});
    await b.read(group,404);
    await b.act({action:"accept",id:group});
    assert.deepEqual((await b.read(group)).messages,[]);
    await b.act({...invite,uid:c.uid},404);
    await b.act({action:"disband",id:group},404);
    await a.act({action:"leave",id:group},409);
    await b.act({...send,id:group,clientId:randomUUID(),text:"入群后"});
    assert.equal((await a.read(group)).messages[1].text,"入群后");
    assert.equal((await b.read(group,200,"?before=2")).messages.length,0);
    await a.act({action:"remove",id:group,uid:b.uid});
    await b.read(group,404);
    await b.act({...send,id:group},404);
    await a.act(invite);
    await b.act({action:"accept",id:group});
    assert.deepEqual((await b.read(group)).messages,[]);
    await a.act({action:"disband",id:group});
    await b.read(group,404);
    assert.deepEqual(await a.read(),[]);
  } finally { await f.close(); }
});
