import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import WebSocket from "ws";
import { shareHttpFixture } from "./helpers/share-http.ts";
import { deleteAccountRows } from "../src/accounts/deletion.server.ts";
import { mountAccountRooms } from "../src/platform/rooms.server.ts";
import type { Store } from "../src/server/store.ts";

test("转让后原房主注销，在线成员收到位置清空事件，旧位置投票失效，其他房间仍可投票",async()=>{
  const f=await shareHttpFixture(),{service}=f;
  const server=createServer(getRequestListener(service.app.fetch));
  let rooms:Awaited<ReturnType<typeof mountAccountRooms>>=null,ws:WebSocket|undefined;
  try{
    rooms=await mountAccountRooms(service,{ready:Promise.resolve(),raw:async()=>({status:"published"})} as unknown as Store,
      {WG_ROOMS_ENABLED:"1",REDIS_URL:process.env.REDIS_URL});
    assert.ok(rooms);
    rooms.attachWebSocket(server);
    server.listen(0,"127.0.0.1");await once(server,"listening");
    const addr=server.address();assert.ok(addr&&typeof addr!=="string");
    const member=async(name:string)=>{
      const cookie=await f.register(name);
      const {binding,user}=await (await f.api("/api/me",cookie)).json();
      return {id:user.id,call:async(path:string,body?:object,status=200)=>{
        const r=await f.api("/api/rooms"+path,cookie,body,binding);
        assert.equal(r.status,status);return r.json();
      }};
    };
    const a=await member("Amber"),b=await member("Blue"),version="version-a";
    const open={action:"open",version,question:"走哪边？",choices:["左","右"],duration:60};
    const room="/"+(await a.call("",{versionId:version},201)).id;
    await b.call(room+"/join",{versionId:version});
    const {stateSeq:position}=await a.call(room+"/decision",{action:"checkpoint",version,position:0,label:"私人标记"});
    await a.call(room+"/decision",{action:"transfer",version,position,target:b.id});
    const {poll,seq}=await b.call(room+"/decision",{...open,position});
    const vote={action:"vote",version,position,poll:poll.id,choice:1};
    const unrelated="/"+(await b.call("",{versionId:version},201)).id;
    const other=await b.call(unrelated+"/decision",{...open,position:0});
    const {ticket}=await b.call(room+"/ticket",{});
    ws=new WebSocket("ws://127.0.0.1:"+addr.port+"/api/rooms/ws",{origin:service.config.origin});
    const next=async()=>JSON.parse(String((await once(ws!,"message",{signal:AbortSignal.timeout(5000)}))[0]));
    await once(ws,"open",{signal:AbortSignal.timeout(5000)});
    ws.send(JSON.stringify({type:"auth",ticket,after:seq}));
    assert.equal((await next()).type,"ready");
    const notification=next();
    await service.db.transaction(()=>deleteAccountRows(service.db,service.saves,a.id,Date.now()));
    const frame=await notification;
    assert.equal(frame.type,"event");
    assert.deepEqual(frame.event,{seq:seq+1,kind:"state",actor:"deleted",target:null,id:null,data:{}});
    const snapshot=await b.call(room);
    assert.equal(snapshot.stateSeq,seq+1);
    assert.deepEqual(snapshot.state,{});
    assert.equal(snapshot.poll.status,"cancelled");
    assert.equal((await b.call(room+"/decision",vote,409)).error,"stale_position");
    assert.equal((await b.call(room+"/decision",{...vote,action:"confirm"},409)).error,"stale_position");
    assert.equal((await b.call(room+"/decision",{...open,position:snapshot.stateSeq})).poll.status,"open");
    assert.equal((await b.call(unrelated)).seq,other.seq);
    assert.deepEqual((await b.call(unrelated+"/decision",{...vote,position:0,poll:other.poll.id})).poll.counts,[0,1]);
  }finally{
    ws?.terminate();
    await rooms?.close();
    if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
    await f.close();
  }
});
test("房间读取须绑定当前会话，资格撤回后旧票、已连接的 WebSocket 和同步接口都不能再读",async()=>{
  const f=await shareHttpFixture(),{service}=f;
  let allowed=true;
  Object.assign(service.config,{contentGate:true,visibleCatalog:async()=>allowed?f.catalog:[]});
  const server=createServer(getRequestListener(service.app.fetch));
  let rooms:Awaited<ReturnType<typeof mountAccountRooms>>=null;
  const clients:WebSocket[]=[];
  try{
    rooms=await mountAccountRooms(service,{ready:Promise.resolve(),raw:async()=>({status:"published"})} as unknown as Store,
      {WG_ROOMS_ENABLED:"1",REDIS_URL:process.env.REDIS_URL});
    assert.ok(rooms);
    rooms.attachWebSocket(server);
    const cookie=await f.register("Rei");
    const {binding}=await (await f.api("/api/me",cookie)).json();

    server.listen(0,"127.0.0.1");await once(server,"listening");
    const addr=server.address();assert.ok(addr&&typeof addr!=="string");
    const path="/api/rooms";
    const created=await f.api(path,cookie,{versionId:"version-a"},binding);
    assert.equal(created.status,201);
    const id=path+"/"+(await created.json()).id;
    for(const key of [undefined,"stale"]){
      assert.equal((await f.api(id,cookie,undefined,key)).status,401);
      assert.equal((await f.api(id+"/sync",cookie,undefined,key)).status,401);
    }
    assert.equal((await f.api(id,cookie,undefined,binding)).status,200);
    async function issue(){
      const r=await f.api(id+"/ticket",cookie,{},binding);
      assert.equal(r.status,200);return (await r.json()).ticket;
    }
    async function connect(ticket:string){
      const ws=new WebSocket("ws://127.0.0.1:"+(addr as {port:number}).port+path+"/ws",{origin:service.config.origin});
      clients.push(ws);
      await once(ws,"open",{signal:AbortSignal.timeout(5000)});
      ws.send(JSON.stringify({type:"auth",ticket}));
      return ws;
    }
    const message=async(ws:WebSocket)=>JSON.parse(String((await once(ws,"message",{signal:AbortSignal.timeout(5000)}))[0]));
    const held=await issue(),live=await connect(await issue());
    assert.equal((await message(live)).type,"ready");
    const denied=message(live);allowed=false;
    assert.equal((await f.api(id+"/sync",cookie,undefined,binding)).status,404);
    assert.equal((await message(await connect(held))).code,"room_not_found");
    assert.equal((await denied).code,"room_not_found");
    assert.equal((await f.api(id+"/close",cookie,{},binding)).status,200);
  }finally{
    clients.forEach(ws=>ws.terminate());
    await rooms?.close();
    if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
    await f.close();
  }
});
