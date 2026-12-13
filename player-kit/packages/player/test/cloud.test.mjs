import test from 'node:test';
import assert from 'node:assert/strict';
import {snapshotDigest,partition} from '../src/saves.mjs';
import {createCloudSession} from '../src/cloud.mjs';
import {createMemoryCloud} from '../../../examples/memory-cloud.mjs';

const key={profileKey:'alice',versionId:'12',pilotId:'demo',engineReleaseId:'2',saveCompatibilityId:'1'};
const server=()=>createMemoryCloud(()=>key.profileKey);
const open=(port,k=key,abort=new AbortController())=>createCloudSession(k,port,abort.signal);
const row=async n=>{
  const snapshot={schema:1,pilot:key.pilotId,files:[{path:'1.dat',data:new Uint8Array([n])}]};
  return {id:'local-'+n,snapshot,digest:await snapshotDigest(snapshot)};
};
const fail=()=>assert.fail('unexpected import');
const offline=()=>{throw Error('private details')};

test('空分区不写云端，换设备只挂载核过摘要的版本，重进不重复写入',async()=>{
  const port=server(),a=open(port),b=open(port),one=await row(1);
  assert.equal((await a.prepare(null,fail)).status,'unchanged');
  assert.equal((await a.push(null)).status,'unchanged');
  assert.equal((await a.push(one)).status,'synced');
  const imported=[];
  assert.equal((await b.prepare(null,s=>imported.push(s))).status,'restored');
  assert.deepEqual(imported,[one.snapshot]);
  assert.equal((await b.push(one)).status,'unchanged');
  assert.equal((await port.head(key)).generation,1);
});
test('不同账号或不兼容版本无法共用云端游标，错误正文不进入本机',async()=>{
  const port=server(),one=await row(1);
  await open(port).push(one);
  const head=await port.head(key);
  for(const field of Object.keys(key)){
    const other={...key,[field]:key[field]+'-other'};
    await assert.rejects(open({...port,head:()=>head},other).prepare(null,fail),/INVALID_CLOUD_CURSOR/);
  }
  await assert.rejects(port.head({...key,profileKey:'bob'}),/UNAUTHORIZED/);
  const bad=await row(2);
  for(const read of [()=>({cursor:head,snapshot:bad.snapshot}),()=>({cursor:{...head,head:'alien'},snapshot:one.snapshot})]){
    await assert.rejects(open({...port,read}).prepare(null,fail),/INVALID_CLOUD_/);
  }
});
test('服务端已保存但回包丢失，重试复用同一 captureId 和预期版本',async()=>{
  const port=server(),ids=[],one=await row(1);
  const a=open({...port,async commit(...args){
    ids.push(args[1].captureId);
    const ack=await port.commit(...args);
    if(ids.length===1)offline();
    return ack;
  }});
  assert.deepEqual(await a.push(one),{status:'pending',code:'CLOUD_UNAVAILABLE'});
  assert.equal((await a.push(one)).status,'synced');
  assert.equal(ids.length,2);
  assert.equal(ids[1],ids[0]);
  assert.equal((await port.head(key)).generation,1);
});
test('并发写入保留两端，显式选择云端或本机，旧冲突不能二次解决',async()=>{
  const port=server(),a=open(port),b=open(port),one=await row(1),two=await row(2);
  await a.prepare(null,fail);await b.prepare(null,fail);
  await a.push(one);
  const conflict=await b.push(two);
  assert.equal(conflict.status,'conflict');
  assert.equal((await b.push(two)).status,'conflict');
  assert.equal((await port.head(key)).digest,one.digest);
  const c=open(port),another=await c.prepare(two,fail);
  assert.equal(another.status,'conflict');
  assert.equal((await b.resolve(conflict,'cloud',two,s=>assert.deepEqual(s,one.snapshot))).status,'restored');
  await assert.rejects(b.resolve(conflict,'local',two,fail),/STALE_CLOUD_CONFLICT/);
  assert.equal((await c.resolve(another,'local',two,fail)).status,'synced');
  assert.equal((await port.head(key)).digest,two.digest);
  assert.deepEqual((await port.read(key,conflict.current.head)).snapshot,one.snapshot);
});
test('断线时本地继续，恢复连接先比对，禁止把离线进度覆盖到已有远端',async()=>{
  const port=server(),a=open(port),one=await row(1),two=await row(2);
  let online=false;
  const b=open({...port,head:(...args)=>online?port.head(...args):offline()});
  assert.equal((await b.prepare(two,fail)).status,'pending');
  await a.push(one);online=true;
  assert.equal((await b.push(two)).status,'conflict');
  assert.equal((await port.head(key)).digest,one.digest);
});
test('拒绝空正文和损坏回执，关闭后不会导入迟到的云端存档',async()=>{
  const port=server(),one=await row(1);
  const empty={...one,snapshot:{...one.snapshot,files:[]}};
  assert.equal((await open(port).push(empty)).status,'unchanged');
  for(const override of [{generation:5},{head:null},{digest:'0'.repeat(64)},{partition:partition({...key,profileKey:'bob'})}]){
    const cursor={head:'v',generation:1,digest:one.digest,partition:partition(key),...override};
    const a=open({...port,commit:()=>({status:'committed',cursor})});
    await assert.rejects(a.push(one),/INVALID_CLOUD_/);
  }
  await open(port).push(one);
  const controller=new AbortController();
  let done;
  const a=open({...port,read:()=>new Promise(r=>{done=r})},key,controller);
  const pending=a.prepare(null,fail);
  await new Promise(r=>setTimeout(r,0));
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
  done({cursor:await port.head(key),snapshot:one.snapshot});
});

test('超时中止本次调用，不自动重试，迟到的响应不能改变后续选择',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const port=server(),one=await row(1);
  await open(port).push(one);
  let late,request,count=0;
  const session=open({...port,head:(k,signal)=>{
    count++;
    if(count===1)return new Promise(resolve=>{late=resolve;request=signal});
    return port.head(k,signal);
  }});
  const result=session.prepare(null,fail);
  await Promise.resolve();
  t.mock.timers.tick(30000);
  assert.equal((await result).status,'pending');
  assert.equal(request.aborted,true);
  assert.equal(count,1);
  late(await port.head(key));
  const second=await session.push(await row(2));
  assert.equal(second.status,'conflict');
  assert.equal(count,2);
  assert.equal((await port.head(key)).digest,one.digest);
});

test('选择本机后若云端又被更新，必须再次确认，不能覆盖第三份进度',async()=>{
  const port=server(),one=await row(1),two=await row(2),three=await row(3);
  const original=open(port),peer=open(port);
  await original.push(one);
  const first=await peer.prepare(two,fail);
  await original.push(three);
  const next=await peer.resolve(first,'local',two,fail);
  assert.equal(next.status,'conflict');
  assert.equal(next.current.digest,three.digest);
  await assert.rejects(peer.resolve(first,'local',two,fail),/STALE_CLOUD_CONFLICT/);
  assert.equal((await port.head(key)).digest,three.digest);
});
