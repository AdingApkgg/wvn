import { test } from "node:test";
import assert from "node:assert/strict";
import { postgresFixture } from "./helpers/postgres.ts";
import { migrate } from "../src/database/migrations.ts";
import { roomMigrations,RoomStore } from "../src/rooms/index.ts";
const actor=(userId:string)=>({userId,sessionId:"s"+userId,displayName:userId});
const owner=actor("owner"), guest=actor("guest"), outsider=actor("outsider");
const anchor={version:"published",position:0};
const open={...anchor,action:"open",question:"选择哪条路线？",choices:["车站","河岸"],duration:60};
test("房主创建、重新连接、并发一票和房主确认均绑定版本与剧情位置",async()=>{
  const pg=await postgresFixture();
  try{
    await migrate(pg.db,roomMigrations);
    const s=new RoomStore(pg.db,async id=>id==="published");
    const {id}=await s.create(owner,"published");
    await assert.rejects(s.join(id,guest,"wrong"),/version_mismatch/);
    await assert.rejects(s.snapshot(id,guest),/not_a_member/);
    await s.join(id,guest,anchor.version);
    await assert.rejects(s.decide(id,guest,open),/owner_required/);
    await assert.rejects(s.decide(id,owner,{...open,choices:["A"," A"]}),/duplicate_choice/);
    const {poll}=await s.decide(id,owner,open);
    assert.ok(poll);
    await assert.rejects(s.decide(id,owner,open),/poll_active/);
    const vote={...anchor,action:"vote",choice:0,poll:poll.id};
    await assert.rejects(s.decide(id,outsider,vote),/not_a_member/);
    await assert.rejects(s.decide(id,guest,{...vote,version:"changed"}),/stale_position/);
    await assert.rejects(s.decide(id,guest,{...vote,choice:2}),/invalid_choice/);
    await Promise.all([s.decide(id,guest,vote),s.decide(id,guest,vote)]);
    await assert.rejects(s.decide(id,guest,{...vote,choice:1}),/already_voted/);
    assert.deepEqual((await s.snapshot(id,owner)).poll?.counts,[1,0]);
    assert.equal((await s.snapshot(id,guest)).poll?.mine,0);
    assert.equal((await s.snapshot(id,owner)).poll?.mine,null);
    await s.leave(id,guest);
    await s.join(id,guest);
    await assert.rejects(s.decide(id,guest,{...vote,choice:1}),/already_voted/);
    const confirm={...vote,action:"confirm"};
    await assert.rejects(s.decide(id,guest,confirm),/owner_required/);
    await assert.rejects(s.decide(id,owner,{...confirm,choice:1}),/not_leading/);
    await s.decide(id,owner,{...vote,choice:1});
    const done=await s.decide(id,owner,confirm);
    assert.equal(done.poll?.result,0);
    assert.equal(done.poll?.status,"confirmed");
    assert.ok(done.stateSeq>0);
    assert.equal((await s.snapshot(id,guest)).poll?.result,0);
    await assert.rejects(s.decide(id,guest,vote),/stale_position/);
    await s.leave(id,guest);
    assert.deepEqual((await s.snapshot(id,owner)).poll?.counts,[1,1]);
    await s.join(id,guest);
    await s.decide(id,owner,{...open,position:done.stateSeq});
    await s.send(id,owner,{kind:"state",id:"move",data:{step:"A"}});
    assert.equal((await s.snapshot(id,guest)).poll?.status,"cancelled");
  }finally{await pg.close()}
});

test("房间截止、房主移交和移出成员均不能沿用失效投票",async()=>{
  const pg=await postgresFixture();
  try{
    await migrate(pg.db,roomMigrations);
    const s=new RoomStore(pg.db,async()=>true);
    const {id}=await s.create(owner,"published");
    await s.join(id,guest);
    const {poll}=await s.decide(id,owner,open);
    await pg.db.prepare("UPDATE room_polls SET expires=now()-interval '5 seconds' WHERE room=$1").run(id);
    await assert.rejects(s.decide(id,guest,{...anchor,action:"vote",choice:1,poll:poll!.id}),/stale_poll/);
    const later=await s.decide(id,owner,open);
    assert.notEqual(later.poll?.id,poll?.id);
    const moved=await s.decide(id,owner,{...anchor,action:"transfer",target:guest.userId});
    assert.equal(moved.ownerUserId,guest.userId);
    assert.equal(moved.poll?.status,"cancelled");
    await assert.rejects(s.decide(id,owner,open),/owner_required/);
    const current=await s.decide(id,guest,open);
    await s.decide(id,owner,{...anchor,action:"vote",choice:1,poll:current.poll!.id});
    await s.kick(id,guest,owner.userId);
    assert.deepEqual((await s.snapshot(id,guest)).poll?.counts,[0,0]);
    await assert.rejects(s.join(id,owner),/member_banned/);
    await s.decide(id,guest,{...anchor,action:"cancel",poll:current.poll!.id});
    await s.close(id,guest);
    await assert.rejects(s.decide(id,guest,open),/room_closed/);
  }finally{await pg.close()}
});

test("投票截止后仅允许房主在两分钟内确认最高票，改变剧情位置必须重新投票",async()=>{
  const pg=await postgresFixture();
  try{
    await migrate(pg.db,roomMigrations);
    const s=new RoomStore(pg.db,async()=>true);
    const {id}=await s.create(owner,"published");
    await s.join(id,guest);
    const {poll}=await s.decide(id,owner,open);
    const ballot={...anchor,choice:1,poll:poll!.id};
    await s.decide(id,guest,{...ballot,action:"vote"});
    await pg.db.prepare("UPDATE room_polls SET expires=now()-interval '5 seconds' WHERE room=$1").run(id);
    await assert.rejects(s.decide(id,owner,{...ballot,action:"vote"}),/stale_poll/);
    await s.leave(id,guest);
    assert.deepEqual((await s.snapshot(id,owner)).poll?.counts,[0,1]);
    await s.join(id,guest);
    await s.kick(id,owner,guest.userId);
    assert.deepEqual((await s.snapshot(id,owner)).poll?.counts,[0,1]);
    assert.equal((await s.decide(id,owner,{...ballot,action:"confirm"})).poll?.result,1);
    await s.join(id,outsider);
    const pos=(await s.snapshot(id,outsider)).stateSeq;
    await s.decide(id,owner,{...open,position:pos});
    const mark={...anchor,position:pos,action:"checkpoint",label:"第 3 章"};
    await assert.rejects(s.decide(id,outsider,mark),/owner_required/);
    const changed=await s.decide(id,owner,mark);
    assert.equal(changed.poll?.status,"cancelled");
    assert.deepEqual(changed.state,{checkpoint:"第 3 章"});
    await assert.rejects(s.decide(id,owner,mark),/stale_position/);
    const next=await s.decide(id,owner,{...open,position:changed.stateSeq});
    const nextVote={...ballot,poll:next.poll!.id,position:changed.stateSeq};
    await s.decide(id,outsider,{...nextVote,action:"vote"});
    await s.leave(id,outsider);
    await pg.db.prepare("UPDATE room_polls SET expires=now()-interval '5 seconds' WHERE id=$1").run(nextVote.poll);
    await s.join(id,outsider);
    assert.deepEqual((await s.snapshot(id,owner)).poll?.counts,[0,0]);
    await assert.rejects(s.decide(id,owner,{...nextVote,action:"confirm"}),/not_leading/);
    await pg.db.prepare("UPDATE room_polls SET expires=now()-interval '121 seconds' WHERE id=$1").run(nextVote.poll);
    await assert.rejects(s.decide(id,owner,{...nextVote,action:"confirm"}),/stale_poll/);
    await pg.db.prepare("DELETE FROM room_members WHERE room_id=$1 AND user_id=$2").run(id,outsider.userId);
    assert.equal((await pg.db.prepare("SELECT count(*) AS n FROM room_ballots WHERE poll=$1").get(nextVote.poll))?.n,0);
  }finally{await pg.close()}
});

test("上报位置、确认、转让后原房主注销，位置文本和账号投票痕迹清除",async()=>{
  const pg=await postgresFixture();
  try{
    await migrate(pg.db,roomMigrations);
    const s=new RoomStore(pg.db,async()=>true);
    const {id}=await s.create(owner,"published");
    await s.join(id,guest);
    const marker=await s.decide(id,owner,{...anchor,action:"checkpoint",label:"私人标记"});
    const {poll}=await s.decide(id,owner,{...open,position:marker.stateSeq});
    const vote={...anchor,poll:poll!.id,position:marker.stateSeq,choice:1};
    await s.decide(id,owner,{...vote,action:"vote"});
    const sent=await s.decide(id,owner,{...vote,action:"confirm"});
    await s.decide(id,owner,{...anchor,position:sent.stateSeq,action:"transfer",target:guest.userId});
    await pg.db.prepare("DELETE FROM room_members WHERE room_id=$1 AND user_id=$2").run(id,owner.userId);
    const view=await s.snapshot(id,guest);
    assert.deepEqual(view.state,{});
    assert.ok(view.stateSeq>sent.stateSeq);
    assert.equal(view.stateSeq,view.seq);
    assert.equal(view.poll,null);
  }finally{await pg.close()}
});
