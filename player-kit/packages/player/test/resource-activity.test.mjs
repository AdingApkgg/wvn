import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlayer} from '../src/index.mjs';
import {bytesOf,sha} from '../src/bytes.mjs';

// 保留真实会话、按摘要合并读取、流式校验和播放器生命周期。只替代浏览器边界。
async function fixture(t,mode='demand'){
  const origin='https://assets.example',versionId='legacy-'+'a'.repeat(24);
  const data=bytesOf('scene'),sha256=sha(data);
  const file={path:'scene',key:'scene',sha256,url:origin+'/'+sha256+'.bin',bytes:data.length,contentType:'text/plain',lazyload:true};
  const inventorySha256='1'.repeat(64),entry={id:'demo',versionId};
  const manifest=bytesOf(JSON.stringify({schema:1,delivery:'cas',pilot:entry.id,versionId,inventorySha256,
    resourceOrigin:origin,resources:[file],engineResources:{id:'demo',files:[]},ons:{resourceOrigin:origin,files:[file]}}));
  const version={entry,inventorySha256,manifestOrigin:origin,manifest:{sha256:sha(manifest),bytes:manifest.length},
    engineReleaseId:'demo',saveCompatibilityId:'v1'};
  const events=[],out=[],active=()=>events.filter(e=>e.type==='resource-activity').map(e=>e.active);
  let input,init,stream,requests=0;
  const frame={addEventListener(_,load){this.load=load},remove(){},
    contentWindow:{postMessage(message){init=message}}};
  const db={close(){},transaction(){
    const tx={objectStore:()=>({get(){
      const request={};
      queueMicrotask(()=>{request.onsuccess();tx.oncomplete?.()});
      return request;
    },put(){},add(){}})};
    return tx;
  }};
  const mocks={
    document:{createElement:()=>frame},location:new URL('https://host.example/'),
    indexedDB:{open(){const req={result:db};queueMicrotask(()=>req.onsuccess());return req}},
    MessageChannel:class {port1=input={close(){},postMessage(message){out.push({message,active:active().at(-1)})}};port2={}},
    fetch:async()=>{requests++;return new Response(new ReadableStream({start(c){stream=c}}))}
  };
  for(const [key,value] of Object.entries(mocks)){
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>{if(old)Object.defineProperty(globalThis,key,old);else delete globalThis[key]});
  }
  const player=createPlayer({ownerDocument:document,append(f){f.load()}},{
    mode,policy:{versions:[version],runtimeBase:'/player/',assetOrigins:[origin],cache:false},
    objects:{locate:()=>file.url},catalog:{async readManifest(){return manifest},async resolve(){
      return {versionId,profileKey:'test',manifestSha256:version.manifest.sha256,expiresAt:new Date(Date.now()+60000).toISOString()};
    }}
  });
  player.onEvent(e=>events.push(e));
  await player.prepare({versionId});
  const start=player.start();
  start.catch(()=>{}); // 启动中关闭也要检查最终拒绝。
  const send=(type,requestId,extra)=>input.onmessage({data:{type,requestId,key:'game:scene',sha256,pilot:init.pilot,nonce:init.nonce,...extra}});
  const finish=(body=data)=>{stream.enqueue(body);stream.close()};
  t.after(async()=>{if(player.state==='starting')await player.close()});
  return {player,active,events,out,start,send,finish,requests:()=>requests};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('后台预载不计数，同一正文的两个前台请求分别计数，发完回复才归零',async t=>{
  const f=await fixture(t,'background');
  await f.send('started');await f.start;await tick();
  assert.equal(f.requests(),1);assert.deepEqual(f.active(),[]);
  const a=f.send('ons-resource',crypto.randomUUID()),b=f.send('cache-resource',crypto.randomUUID());
  await tick();
  assert.equal(f.requests(),1);
  f.finish();await Promise.all([a,b]);
  const closing=f.player.close();
  await f.send('snapshot',f.out.at(-1).message.requestId,{seq:1,snapshot:{schema:1,pilot:'demo',files:[]}});
  assert.deepEqual(await closing,{closed:true});
  assert.deepEqual(f.active(),[1,2,1,0]);
  assert.deepEqual(f.out.slice(0,2).map(r=>[r.message.ok,r.active]),[[true,2],[true,1]]);
});

test('取消即时撤销计数，旧请求的 finally 不得清除同一编号的新请求',async t=>{
  const f=await fixture(t),id=crypto.randomUUID();
  const a=f.send('ons-resource',id);
  f.send('ons-resource-cancel',id);
  const b=f.send('cache-resource',id);
  await a;await tick();
  assert.deepEqual(f.active(),[1,0,1]);
  await f.send('cache-resource-cancel',id);
  await f.send('cache-resource-cancel',id);
  f.finish();await b;await tick();
  assert.deepEqual(f.active(),[1,0,1,0]);
  assert.deepEqual(f.out,[]);
  assert.equal(f.events.some(e=>e.type==='error'),false);
});

test('正文未完成仍计数，校验失败发失败回复并清零',async t=>{
  const f=await fixture(t);
  const request=f.send('cache-resource',crypto.randomUUID());
  await tick();
  assert.deepEqual(f.active(),[1]);
  f.finish(bytesOf('wrong'));
  await request;
  await assert.rejects(f.start,/OBJECT_INTEGRITY/);
  assert.equal(f.out[0].message.ok,false);
  assert.deepEqual(f.active(),[1,0]);
});

test('重复或错误通道不增加计数，启动中释放一次清零且没有迟到回复',async t=>{
  const f=await fixture(t),id=crypto.randomUUID();
  await f.send('ons-resource',id,{nonce:'wrong'});
  const a=f.send('ons-resource',id),b=f.send('cache-resource',crypto.randomUUID());
  await tick();
  const duplicate=f.send('ons-resource',id);
  await duplicate;
  await assert.rejects(f.start,/INVALID_RESOURCE_REQUEST/);
  f.finish();await Promise.all([a,b]);
  assert.deepEqual(f.active(),[1,2,0]);
  assert.equal(f.events.findLast(e=>e.type==='state').state,'failed');
  assert.deepEqual(f.out,[]);
});

test('启动中主动关闭时，先通知归零再解除监听',async t=>{
  const f=await fixture(t);
  const request=f.send('cache-resource',crypto.randomUUID());
  await tick();
  await f.player.close();
  await assert.rejects(f.start,{name:'AbortError'});
  f.finish();await request;
  assert.deepEqual(f.active(),[1,0]);
  assert.equal(f.events.at(-1).state,'closed');
  assert.deepEqual(f.out,[]);
});

import {createEmscriptenDriver} from '../runtime/player/emscripten.mjs';

test('引擎退出只报一次，保留原生回调的 this 和返回值，abort 不报正常结束',async()=>{
  for(const kind of ['ONS','Artemis','RenPy']){
    for(const abort of [true,false]){
      const exits=[],driver=createEmscriptenDriver({kind,onExit:n=>exits.push(n)});
      const m={onExit(n){assert.equal(this,m);return n+1}};
      if(kind==='ONS')await driver.startFactory(value=>value,m);
      else {const win={};driver.installGlobal(win);win.Module=m}
      driver.running();
      if(abort)m.onAbort();
      assert.equal(m.onExit(3),4);
      m.onExit(4);
      assert.deepEqual(exits,abort?[]:[3]);
      assert.equal(driver.state,abort?'failed':'stopped');
    }
  }
});

test('真正结束保留最后存档通道，错误会话和重复通知忽略，关闭时不再次触发',async t=>{
  const f=await fixture(t);
  await f.send('started');await f.start;
  await f.send('ended',null,{nonce:'bad'});assert.equal(f.player.state,'playing');
  await f.send('ended',null,{exitCode:0});await f.send('ended');
  assert.equal(f.player.state,'ended');
  const closing=f.player.close();
  await f.send('ended');
  await f.send('snapshot',f.out.at(-1).message.requestId,{seq:1,snapshot:{schema:1,pilot:'demo',files:[]}});
  assert.deepEqual(await closing,{closed:true});
  assert.deepEqual(f.events.filter(e=>e.type==='ended').map(e=>[e.engine,e.exitCode]),[['ONS',0]]);
});

test('启动未完成时原生退出直接拒绝启动，不报正常结束',async t=>{
  const f=await fixture(t);
  await f.send('ended');
  await tick();
  assert.equal(f.player.state,'failed');
  await assert.rejects(f.start,/ENGINE_EXIT_BEFORE_START/);
  assert.equal(f.events.some(e=>e.type==='ended'),false);
});

test('同一失败按两个消费者分开通知，可以合并续载，完成后不再重复取',async t=>{
  const f=await fixture(t,'background');
  await f.send('started');await f.start;await tick();
  const req=f.send('ons-resource',crypto.randomUUID());
  await tick();f.finish(bytesOf('wrong'));await req;await tick();
  assert.deepEqual(f.events.filter(e=>e.type==='error').map(e=>[e.scope,e.code,e.retryable]).sort(),[
    ['background','OBJECT_INTEGRITY',true],['foreground','OBJECT_INTEGRITY',false]]);
  assert.equal(f.player.state,'playing');
  const resumes=Promise.all([f.player.resumePreload(),f.player.resumePreload()]);
  await tick();assert.equal(f.requests(),2);
  f.finish();await resumes;await f.player.resumePreload();assert.equal(f.requests(),2);
  const closing=f.player.close();
  await f.send('ended');
  await f.send('snapshot',f.out.at(-1).message.requestId,{seq:1,snapshot:{schema:1,pilot:'demo',files:[]}});
  assert.deepEqual(await closing,{closed:true});
  assert.equal(f.events.some(e=>e.type==='ended'),false);
});
