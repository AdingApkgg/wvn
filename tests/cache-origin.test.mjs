import test from 'node:test';import assert from 'node:assert/strict';import {createCacheClient} from '../public/cache/client.mjs';
const entry={id:'origin-fixture',versionId:'legacy-a1a835ec6184bfd5142f454f'},manifest={schema:1,delivery:'cas',pilot:entry.id,versionId:entry.versionId,inventorySha256:'a'.repeat(64),resourceOrigin:'https://wvn-s3-zi0.saop.cc',resources:[],engineResources:{id:'fixture',files:[]}};
const parentOrigin='https://wg.saop.cc';

// 保留真实异步消息通道，只替代浏览器 Worker 边界。每个客户端独占一对端口。
test('same-origin HTTPS cache Worker completes the real MessageChannel lifecycle',async()=>{
 const {port1,port2}=new MessageChannel();
 const calls=[];
 let script,options,terminated=0;
 class ChannelWorker{
  constructor(url,opts){
   script=url.href;options=opts;
   port1.onmessage=event=>this.onmessage(event);
  }
  postMessage(message){port1.postMessage(message)}
  terminate(){terminated++;port1.close();port2.close()}
 }
 port2.onmessage=({data})=>{
  calls.push(data);
  if(data.type==='init'){
   port2.postMessage({type:'ready',planId:'foreign',backend:'wrong'});
   port2.postMessage({type:'ready',backend:'local'});
  }else if(data.type==='pause'&&data.disconnect){
   port2.postMessage({type:'response',id:data.id,ok:true,value:{closed:true}});
  }
 };
 const client=createCacheClient({origin:parentOrigin,parentOrigin,manifest,entry,WorkerClass:ChannelWorker});
 try{
  assert.equal((await client.ready).backend,'local');
  assert.equal(script,parentOrigin+'/__wvn_cache/cache/worker.mjs');
  assert.equal(options.type,'module');
  assert.equal(options.credentials,'omit');
  assert.throws(()=>client.get('b'.repeat(64)),/Unregistered cache object/);
  assert.deepEqual(await client.close(),{graceful:true});
  assert.deepEqual(calls.map(m=>m.type),['init','pause']);
  assert.equal(calls[0].planId,client.plan.id);
  assert.equal(calls[1].planId,client.plan.id);
  assert.ok(calls[0].nonce);
  assert.equal(calls[1].nonce,calls[0].nonce);
  assert.equal(terminated,1);
  await assert.rejects(client.command('status'),/closed/);
 }finally{await client.close();port1.close();port2.close()}
});

const rejectedOrigins=[
 'https://cache.example.test','http://wg.saop.cc','https://wg.saop.cc:444',
 'https://cache.example.test/','https://cache.example.test/path','https://cache.example.test?x=1',
 'https://user:pass@cache.example.test','https://wg.saop.cc/','https://wg.saop.cc/path',
 'https://wg.saop.cc?x=1','https://wg.saop.cc#fragment','https://user:pass@wg.saop.cc'
];
for(const origin of rejectedOrigins)test(`invalid cache origin rejected before Worker creation: ${origin}`,()=>{
 let created=0;
 class UnexpectedWorker{constructor(){created++}}
 assert.throws(()=>createCacheClient({origin,parentOrigin,manifest,entry,WorkerClass:UnexpectedWorker}),/Invalid same-origin cache origin/);
 assert.equal(created,0);
});
