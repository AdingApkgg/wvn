import test from 'node:test';
import assert from 'node:assert/strict';
import {openReader,readPublicSaveFile,createStaticCatalog} from '../src/index.mjs';
import {sha,bytesOf} from '../src/bytes.mjs';

const bytes=bytesOf('verified bytes'),hash=sha(bytes);
const file={sha256:hash,bytes:bytes.length};
function source(origin,extra=[]){
  const versionId='legacy-'+'1'.repeat(24),entry={id:'demo',versionId,runtimeKind:'Tyrano'};
  const inventorySha256='1'.repeat(64),engineReleaseId='test';
  const data=bytesOf(JSON.stringify({schema:1,delivery:'cas',pilot:'demo',versionId,resourceOrigin:origin,inventorySha256,
    engineResources:{id:engineReleaseId,files:[]},resources:[{...file,key:'demo',path:'demo',url:origin+'/'+hash+'.bin',contentType:'text/plain'},...extra]}));
  const manifest={bytes:data.length,sha256:sha(data)};
  const registration={entry,inventorySha256,engineReleaseId,manifest,manifestOrigin:origin,saveCompatibilityId:'v1'};
  return {ref:{versionId},policy:{cache:false,assetOrigins:[origin],versions:[registration]},
    objects:{locate:({sha256})=>origin+'/'+sha256+'.bin'},catalog:{
      resolve:()=>({versionId,profileKey:'test',manifestSha256:manifest.sha256,expiresAt:new Date(Date.now()+300000).toISOString()}),
      readManifest:()=>data}};
}
const read=(reader,signal)=>reader.read('demo',{offset:0,length:bytes.length},signal);
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function limit(status,after,extra={}){
  const headers=after===undefined?extra:{...extra,'Retry-After':after};
  return new Response('slow down',{status,headers});
}
// 只推进本测试控制的时钟，不发出实际 CDN 请求。
async function clock(run){
  const original={setTimeout,clearTimeout,fetch},now=Date.now,random=Math.random;
  const jobs=new Map(),calls=[];
  let ms=Date.UTC(2026,11,17),id=0;
  Date.now=()=>ms;
  Math.random=()=>0;
  globalThis.setTimeout=(fn,delay)=>{jobs.set(++id,{fn,at:ms+delay});return id};
  globalThis.clearTimeout=key=>jobs.delete(key);
  async function advance(delta=0){
    await flush();
    ms+=delta;
    for(const [key,job] of [...jobs])if(job.at<=ms&&jobs.delete(key))job.fn();
    await flush();
  }
  function route(mock){
    globalThis.fetch=async(url,opts)=>{
      calls.push({url:String(url),opts,ms});
      return mock(calls.length,new URL(url));
    };
  }
  try{
    await run({advance,route,calls,jobs});
    assert.equal(jobs.size,0);
  }finally{Object.assign(globalThis,original);Date.now=now;Math.random=random}
}
test('429 秒数与 503 HTTP 日期优先，重复读取只重试一次相同 GET，释放错误正文',()=>clock(async({route,advance,calls})=>{
  const reader=await openReader(source('https://after.example'));
  let canceled=0;
  route(n=>{
    if(n===1)return new Response(new ReadableStream({cancel(){canceled++}}),{status:429,headers:{'Retry-After':'23'}});
    if(n===2)return limit(503,new Date(Date.now()+31000).toUTCString());
    return new Response(bytes);
  });
  const done=Promise.all([read(reader),read(reader)]);
  await advance(22999);assert.equal(calls.length,1);assert.equal(canceled,1);
  await advance(1);assert.equal(calls.length,2);
  await advance(30999);assert.equal(calls.length,2);
  await advance(1);assert.deepEqual(await done,[bytes,bytes]);
  assert.equal(calls.length,3);
  for(const {url,opts} of calls){
    assert.equal(url,calls[0].url);assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');
    assert.equal(opts.referrerPolicy,'no-referrer');assert.deepEqual(opts.headers,{});
  }
  reader.close();
}));
test('缺失、无效或过短的提示按 10/20 秒退避，耗尽后保留缓存和会话，直到冷却结束才允许重新读取',()=>clock(async({route,advance,calls})=>{
  const origin='https://bounded.example',hot=bytesOf('ok'),digest=sha(hot);
  const reader=await openReader(source(origin,[{sha256:digest,bytes:2,key:'hot',path:'hot',url:origin+'/'+digest+'.bin',contentType:'text/plain'}]));
  const cached=()=>reader.read('hot',{offset:0,length:2});
  route(()=>new Response(hot));
  assert.deepEqual(await cached(),hot);
  calls.length=0;
  route(n=>n===1?limit(429):n<4?limit(503,'1.5'):new Response(bytes));
  const rejected=assert.rejects(read(reader),/HTTP_503/);
  await advance(9999);assert.equal(calls.length,1);
  await advance(1);assert.equal(calls.length,2);
  await advance(19999);assert.equal(calls.length,2);
  await advance(1);await rejected;
  await assert.rejects(read(reader),/HTTP_503/);
  assert.deepEqual(await cached(),hot);
  await advance(90000);assert.equal(calls.length,3);
  assert.deepEqual(await read(reader),bytes);assert.equal(calls.length,4);reader.close();
}));
test('同源共享冷却，只放一条探测，其他源独立，过短的 Retry-After 也不立即重试',()=>clock(async({route,advance,calls})=>{
  const origin='https://shared.example';
  const a=await openReader(source(origin)),b=await openReader(source(origin));
  let release;
  route((n,url)=>n===1?limit(429,'0'):n===3?new Promise(resolve=>{release=resolve}):new Response(bytes));
  const first=read(a);
  await advance();
  const second=read(b);
  assert.deepEqual(await readPublicSaveFile({...file,origin:'https://other.example'}),bytes);
  await advance(9999);assert.equal(calls.length,2);
  await advance(1);assert.equal(calls.length,3);
  release(new Response(bytes));
  assert.deepEqual(await Promise.all([first,second]),[bytes,bytes]);assert.equal(calls.length,4);
  a.close();b.close();
}));
test('取消单个订阅不影响共读，最后一个退出或关闭会话后不重试',()=>clock(async({route,advance,calls,jobs})=>{
  route(()=>limit(503,'12'));
  for(const method of ['abort','close']){
    const reader=await openReader(source('https://'+method+'.example'));
    const a=new AbortController(),b=new AbortController();
    const one=assert.rejects(read(reader,a.signal),{name:'AbortError'});
    const two=assert.rejects(read(reader,b.signal),{name:'AbortError'});
    await advance();a.abort();await one;assert.equal(jobs.size,1);
    if(method==='close')reader.close();else b.abort();
    await two;await advance();assert.equal(jobs.size,0);
    await advance(60000);reader.close();
  }
  assert.equal(calls.length,2);
}));
test('过长的秒数不截短或溢出，重新打开同源也不绕过冷却',()=>clock(async({calls,route})=>{
  route(()=>limit(429,'99999999999'));
  for(let i=0;i<2;i++)await assert.rejects(readPublicSaveFile({...file,origin:'https://long.example'}),/SAVE_HTTP_429/);
  assert.equal(calls.length,1);
}));
test('公开读取重试后仍校验正文，网络异常不重发',()=>clock(async({calls,route,advance})=>{
  route(n=>n===1?limit(503,'1'):n===2?new Response(new Uint8Array(bytes.length)):Promise.reject(Error('offline')));
  const req=()=>readPublicSaveFile({...file,origin:'https://save.example'});
  const rejected=assert.rejects(req(),/SAVE_INTEGRITY/);
  await advance(10000);await rejected;await assert.rejects(req(),/offline/);
  assert.equal(calls.length,3);
}));
test('目录的 HTTP 日期使用可见的服务器 Date，恢复后仍验摘要',()=>clock(async({route,advance,calls})=>{
  const reference=Date.now()-3600000;
  route(n=>n===1?limit(503,new Date(reference+19000).toUTCString(),{Date:new Date(reference).toUTCString()}):new Response('bad'));
  const rejected=assert.rejects(createStaticCatalog({catalogUrl:'https://catalog.example/index.json',
    assetOrigins:['https://node.example'],sha256:hash}),/CATALOG_DIGEST/);
  await advance(18999);assert.equal(calls.length,1);
  await advance(1);await rejected;assert.equal(calls.length,2);
}));
test('同源并发遇限取最长冷却，探测仍受限时不放行队列',()=>clock(async({route,advance,calls})=>{
  const origin='https://burst.example';
  route(n=>n===1?limit(503,'20'):n===2?limit(429,'11'):limit(503));
  const wait=Promise.all(Array.from({length:2},()=>assert.rejects(readPublicSaveFile({...file,origin}),/SAVE_HTTP_503/)));
  await advance(19999);assert.equal(calls.length,2);
  await advance(1);assert.equal(calls.length,3);
  await advance(19999);assert.equal(calls.length,3);
  await advance(1);await wait;assert.equal(calls.length,4);
}));
test('累计等待超过预算就报告限流，不把 Retry-After 截短',()=>clock(async({route,advance,calls})=>{
  route(()=>limit(429,'80'));
  const rejected=assert.rejects(readPublicSaveFile({...file,origin:'https://budget.example'}),/SAVE_HTTP_429/);
  await advance(80000);await rejected;assert.equal(calls.length,2);
}));
test('探测遇到网络异常，释放队列且不自动重试失败的请求',()=>clock(async({route,advance,calls})=>{
  const origin='https://network.example';
  route(n=>n===1?limit(429):n===2?Promise.reject(Error('offline')):new Response(bytes));
  const rejected=assert.rejects(readPublicSaveFile({...file,origin}),/offline/);
  await advance(10000);await rejected;assert.equal(calls.length,2);
  const stop=new AbortController();
  const next=readPublicSaveFile({...file,origin,signal:stop.signal});
  // 断言新请求能拿到探测权，避免错误的已完成 Promise 卡在微任务循环。
  for(let i=0;i<5;i++)await Promise.resolve();
  if(calls.length===2){stop.abort();await assert.rejects(next,{name:'AbortError'})}
  assert.equal(calls.length,3);
  assert.deepEqual(await next,bytes);
}));
