import { test } from "node:test";
import assert from "node:assert/strict";
import { postgresFixture } from "./helpers/postgres.ts";
import { migrate } from "../src/database/migrations.ts";
import { roomMigrations,RoomStore } from "../src/rooms/index.ts";
const actor=(userId:string)=>({userId,sessionId:"s"+userId,displayName:userId});
const host=actor("host"),guest=actor("guest"),other=actor("other");
const at={version:"v1",position:0};
test("房间聊天限制成员、版本和可见历史，不改变进度和投票",async()=>{
 const pg=await postgresFixture();
 try{
   await migrate(pg.db,roomMigrations);
   const s=new RoomStore(pg.db,async()=>true);
   const {id}=await s.create(host,"v1");
   const send={...at,action:"chat",text:"  刚才那段好看  ",messageId:crypto.randomUUID()};
   await assert.rejects(s.decide(id,other,send),/not_a_member/);
   await s.decide(id,host,send);
   await s.join(id,guest,"v1");
   const before=await s.snapshot(id,guest);
   assert.deepEqual(before.messages,[]);
   assert.ok(!JSON.stringify(await s.sync(id,guest,0)).includes("刚才"));
   const poll=await s.decide(id,host,{...at,action:"open",question:"哪边",choices:["左","右"],duration:60});
   const chat={...send,text:"选右",messageId:crypto.randomUUID()};
   const first=await s.decide(id,guest,chat);
   assert.equal(first.stateSeq,0);assert.equal(first.poll?.id,poll.poll!.id);
   assert.equal(first.messages.length,1);
   assert.equal(first.messages[0].text,"选右");
   assert.equal((await s.decide(id,guest,chat)).seq,first.seq);
   await assert.rejects(s.decide(id,guest,{...chat,text:"冒用"}),/conflict/);
   await assert.rejects(s.decide(id,guest,{...chat,text:"\u0000"}),/bad_decision/);
   await assert.rejects(s.decide(id,guest,{...chat,text:"X".repeat(281)}),/bad_decision/);
   await assert.rejects(s.decide(id,host,{...at,action:"advance"}),/poll_active/);
   await s.leave(id,guest);await s.join(id,guest);
   assert.deepEqual((await s.snapshot(id,guest)).messages,[]);
 }finally{await pg.close()}
});
test("带读仅允许当前房主单步推进，拒绝重放、跨版本与注入操作",async()=>{
 const pg=await postgresFixture();
 try{
   await migrate(pg.db,roomMigrations);
   const s=new RoomStore(pg.db,async()=>true),{id}=await s.create(host,"v1");
   await s.join(id,guest);
   const next={...at,action:"advance"};
   await assert.rejects(s.decide(id,guest,next),/owner_required/);
   await assert.rejects(s.decide(id,host,{...next,version:"x"}),/stale_position/);
   await assert.rejects(s.decide(id,host,{...next,code:"Enter"}),/bad_decision/);
   const after=await s.decide(id,host,next);assert.ok(after.stateSeq>0);
   assert.equal((await s.sync(id,guest,0)).events.at(-1)?.kind,"reading.advance");
   await assert.rejects(s.decide(id,host,next),/stale_position/);
   await s.decide(id,host,{...at,position:after.stateSeq,action:"transfer",target:guest.userId});
   await assert.rejects(s.decide(id,host,{...next,position:after.stateSeq}),/owner_required/);
 }finally{await pg.close()}
});
