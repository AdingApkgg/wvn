import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createPlayer} from '../src/index.mjs';
import {bytesOf} from '../src/bytes.mjs';

const versionId='legacy-'+'a'.repeat(24);
const manifestOrigin='https://old.example',cdn='https://assets.example';
const hex=bytes=>createHash('sha256').update(bytes).digest('hex');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function resource(path,content,contentType='application/octet-stream'){
 const bytes=typeof content==='string'?bytesOf(content):content;
 const sha256=hex(bytes);
 return {path,key:path,sha256,url:manifestOrigin+'/'+sha256+'.bin',bytes:bytes.length,contentType,payload:bytes};
}

async function fixture(t,{entry={id:'demo',versionId},resources,ons=[],engineResources=[],startupPaths,sharedEngine=false,fetchImpl,hints,enabled,saveData=false}={}){
 const payloads=new Map([...resources,...engineResources].map(row=>[row.sha256,row.payload]));
 const manifestFiles=resources.map(({payload,...row})=>row);
 const engineFiles=engineResources.map(({payload,...row})=>row);
 const onsFiles=ons.map(({path,lazyload=true})=>{const row=resources.find(r=>r.path===path);return {path,lazyload,url:manifestOrigin+'/'+row.sha256+'.bin'}});
 const doc={schema:1,delivery:'cas',pilot:entry.id,versionId,resourceOrigin:manifestOrigin,inventorySha256:'1'.repeat(64),
  engineResources:{id:'engine',files:engineFiles},resources:manifestFiles,
  ...(entry.runtimeKind?{}:{ons:{resourceOrigin:manifestOrigin,files:onsFiles}})};
 const manifest=bytesOf(JSON.stringify(doc));
 const registration={entry,manifest:{sha256:hex(manifest),bytes:manifest.length},manifestOrigin,inventorySha256:'1'.repeat(64),
  engineReleaseId:'engine',saveCompatibilityId:'v1',...(startupPaths?{startupPaths}:{}),...(sharedEngine?{sharedEngine}:{})};
 if(hints)registration.firstFrameHints={versionId,manifestSha256:registration.manifest.sha256,kernels:['chromium'],...hints};
 const requests=[],out=[];
 let input,message;
 const frame={addEventListener(_,load){this.load=load},remove(){},inert:false,contentWindow:{postMessage(value){message=value}}};
 const db={close(){},transaction(){
  const store={get(){const request={};queueMicrotask(()=>{request.onsuccess?.();tx.oncomplete?.()});return request},put(){},add(){}};
  const tx={objectStore:()=>store};return tx;
 }};
 const mocks={
  navigator:{userAgent:'Mozilla/5.0 AppleWebKit/537.36 Chrome/152.0.0.0 Safari/537.36',connection:{saveData}},
  document:{createElement:()=>frame},
  location:new URL('https://host.example/'),
  indexedDB:{open(){const request={result:db};queueMicrotask(()=>request.onsuccess?.());return request}},
  MessageChannel:class{port1=input={close(){},postMessage(value){out.push(value)}};port2={}},
  fetch:async(url,init={})=>{
   const target=new URL(String(url));assert.equal(target.origin,cdn);
   const sha256=target.pathname.slice(1).replace(/\.bin$/,''),payload=payloads.get(sha256);
   const range=init?.headers?.Range??init?.headers?.range;
   requests.push({sha256,range});
   if(fetchImpl)return fetchImpl({sha256,payload,target,init,range});
   if(!payload)return new Response(null,{status:404});
   if(range){
    const match=/^bytes=(\d+)-(\d+)$/.exec(range);if(!match)throw Error('Invalid test range');
    const start=Number(match[1]),end=Number(match[2]);
    return new Response(payload.slice(start,end+1),{status:206,headers:{'Content-Range':`bytes ${start}-${end}/${payload.length}`}});
   }
   return new Response(payload,{status:200});
  }
 };
 for(const [key,value] of Object.entries(mocks)){
  const old=Object.getOwnPropertyDescriptor(globalThis,key);
  Object.defineProperty(globalThis,key,{configurable:true,value});
  t.after(()=>{if(old)Object.defineProperty(globalThis,key,old);else delete globalThis[key]});
 }
 const container={ownerDocument:mocks.document,append(){frame.load?.()}};
 const player=createPlayer(container,{
  firstFrameHints:enabled,mode:'demand',policy:{versions:[registration],runtimeBase:'/player/',assetOrigins:[cdn],cache:false},
  objects:{locate:({sha256})=>cdn+'/'+sha256+'.bin'},
  catalog:{
   async resolve(){return {versionId,profileKey:'test',manifestSha256:registration.manifest.sha256,expiresAt:new Date(Date.now()+60000).toISOString()}},
   async readManifest(){return manifest}
  }
 });
 const send=data=>input.onmessage({data});
 const start=async()=>{
  const starting=player.start(),frameMessage=message;
  send({type:'started',pilot:frameMessage.pilot,nonce:frameMessage.nonce});
  await starting;
  return frameMessage;
 };
 const close=async()=>{
  if(player.state==='closed')return;
  const closing=player.close({localOnly:true});
  for(let i=0;i<50;i++){
   await tick();
   const request=out.find(item=>item.type==='snapshot');
   if(request&&message){send({type:'snapshot',seq:1,snapshot:{schema:1,pilot:message.pilot,files:[]},requestId:request.requestId,pilot:message.pilot,nonce:message.nonce});break}
   if(player.state==='closed'||player.state==='failed'||player.state==='prepared')break;
  }
  await closing;
 };
 t.after(async()=>{if(['idle','preparing','prepared','failed','starting'].includes(player.state))await player.close({localOnly:true}).catch(()=>{})});
 return {player,requests,out,send,start,close,get message(){return message}};
}

test('startupPaths 缺失登记资源时保持 INVALID_STARTUP_RESOURCE',async t=>{
 const startup=resource('startup','startup');
 const h=await fixture(t,{resources:[startup],ons:[{path:'startup'}],startupPaths:['missing']});
 await assert.rejects(h.player.prepare({versionId}),{code:'INVALID_STARTUP_RESOURCE'});
 await h.close();
});

test('Artemis/WebGAL 的 engineFiles 与 packageFiles 进入并行准备目标并去重',async t=>{
 const js=resource('artemis.js','js'),wasm=resource('artemis.wasm','wasm'),data=resource('artemis.data','data'),
  root=resource('root.pfs','root'),hashlist=resource('hashlist.txt','hashlist'),movie=resource('movie/logo_emote.mpg','movie');
 const entry={id:'demo',versionId,runtimeKind:'Artemis',sourceImport:'webgal-20261027',engine:'engine',
  engineFiles:{'artemis.js':js.sha256,'artemis.wasm':wasm.sha256,'missing.js':'f'.repeat(64)},
  packageFiles:{'root.pfs':root.sha256,'artemis.data':data.sha256,'ghost.bin':'e'.repeat(64)}};
 const f=await fixture(t,{entry,resources:[js,wasm,data,root,hashlist,movie],startupPaths:['movie/logo_emote.mpg']});
 await f.player.prepare({versionId});
 assert.deepEqual(f.requests.map(r=>r.sha256).sort(),[js.sha256,wasm.sha256,data.sha256,root.sha256,movie.sha256].sort());
 const message=await f.start();
 assert.deepEqual(message.resourceFiles.map(file=>file.sha256).sort(),[js.sha256,wasm.sha256,data.sha256,root.sha256,movie.sha256].sort());
 await f.close();
});

test('ONS 非懒加载与 RenPy 共享/原版引擎文件仍按原规则进入准备目标',async t=>{
 const boot=resource('boot','boot'),lazy=resource('lazy','lazy');
 const f=await fixture(t,{resources:[boot,lazy],ons:[{path:'boot',lazyload:false},{path:'lazy',lazyload:true}]});
 await f.player.prepare({versionId});
 assert.deepEqual(f.requests.map(r=>r.sha256),[boot.sha256]);
 await f.close();

 const html=resource('index.html','<!doctype html><html><body>ok</body></html>','text/html');
 const wasm=resource('renpy.wasm','wasm','application/wasm');
 const entry={id:'demo',versionId,runtimeKind:'RenPy'};
 const g=await fixture(t,{entry,resources:[html],engineResources:[wasm],sharedEngine:true});
 await g.player.prepare({versionId});
 assert.deepEqual(g.requests.map(r=>r.sha256).sort(),[html.sha256,wasm.sha256].sort());
 const message=await g.start();
 assert.deepEqual(message.resourceFiles.map(file=>file.sha256),[wasm.sha256]);
 await g.close();

 const original={id:'demo',versionId,runtimeKind:'RenPy',engineFiles:{'renpy.wasm':wasm.sha256}};
 const h=await fixture(t,{entry:original,resources:[html,wasm]});
 await h.player.prepare({versionId});
 assert.deepEqual(h.requests.map(r=>r.sha256).sort(),[html.sha256,wasm.sha256].sort());
 const localMessage=await h.start();
 assert.deepEqual(localMessage.resourceFiles.map(file=>file.sha256),[wasm.sha256]);
 await h.close();
});

test('预载期间取消或校验失败会拒绝 prepare 且不遗留可用状态',async t=>{
 let release;
 const pending=new Promise(resolve=>{release=resolve});
 const scene=resource('scene','scene');
 const f=await fixture(t,{resources:[scene],ons:[{path:'scene'}],startupPaths:['scene'],fetchImpl:async({payload,range})=>{
  await pending;if(range)throw Error('unexpected range');return new Response(payload,{status:200});
 }});
 const controller=new AbortController();
 const preparing=f.player.prepare({versionId},controller.signal);
 await tick();
 controller.abort(new DOMException('cancelled','AbortError'));
 await assert.rejects(preparing,error=>error.name==='AbortError');
 assert.equal(f.player.state,'failed');
 release();
 await f.close();

 const corrupt=resource('corrupt','good');
 const g=await fixture(t,{resources:[corrupt],ons:[{path:'corrupt'}],startupPaths:['corrupt'],fetchImpl:async()=>new Response(bytesOf('evil'),{status:200})});
 await assert.rejects(g.player.prepare({versionId}),/OBJECT_INTEGRITY/);
 assert.equal(g.player.state,'failed');
 await g.close();
});

// 等待真实的异步摘要校验结束，不能假定一次 setImmediate 足够。
function cacheReady(player,bytes){
 return new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>{off();reject(Error('missing verified bytes'))},2000);
  const off=player.onEvent(e=>{
   if(e.type==='progress'&&e.phase==='cache'&&e.bytes>=bytes){
    clearTimeout(timeout);off();resolve();
   }
  });
 });
}

test('首帧提示只提前读取登记的可选正文，已准备的正文直接随初始化交给沙箱',async t=>{
 const intro=resource('cover','cover'),boot=resource('boot','boot'),untouched=resource('secret','later');
 const h=await fixture(t,{resources:[intro,boot,untouched],ons:[{path:'cover'},{path:'boot',lazyload:false},{path:'secret'}],
  hints:{digests:[boot.sha256,intro.sha256,intro.sha256,'e'.repeat(64)]}});
 const ready=cacheReady(h.player,boot.bytes+intro.bytes);
 await h.player.prepare({versionId});
 await ready;await tick();
 assert.deepEqual(h.requests.map(x=>x.sha256).sort(),[boot.sha256,intro.sha256].sort());
 const init=await h.start();
 assert.deepEqual(init.resourceFiles.map(x=>x.sha256).sort(),[boot.sha256,intro.sha256].sort());
 assert.equal(await init.resourceFiles.find(x=>x.sha256===intro.sha256).blob.text(),'cover');
 await h.close();
});
for(const kind of ['disabled','stale','wrong-version','malformed','oversize','unlisted','missing-kernels','bad-kernels','duplicate']){
 test('无效首帧提示回落按需 '+kind,async t=>{
  const row=resource('image','art'),hints={digests:[row.sha256]};
  if(kind==='unlisted')hints.kernels=['webkit'];
  if(kind==='missing-kernels')hints.kernels=undefined;
  if(kind==='bad-kernels')hints.kernels=['chromium','unknown'];
  if(kind==='duplicate')hints.kernels=['chromium','chromium'];
  if(kind==='stale')hints.manifestSha256='e'.repeat(64);
  if(kind==='wrong-version')hints.versionId='other';
  if(kind==='malformed')hints.digests={};
  if(kind==='oversize')hints.digests=Array(65).fill(row.sha256);
  const h=await fixture(t,{resources:[row],ons:[{path:'image'}],hints,enabled:kind!=='disabled'});
  await h.player.prepare({versionId});await tick();
  assert.deepEqual(h.requests,[]);await h.close();
 });
}
test('预取悬挂不阻塞 prepare，前台合并在途请求，关闭后释放读取',async t=>{
 const row=resource('image','art'),other=resource('music','sound');
 let finish;const pending=new Promise(r=>{finish=r});
 let mediaSignal;
 const h=await fixture(t,{resources:[row,other],ons:[{path:'image'},{path:'music'}],hints:{digests:[row.sha256,other.sha256]},
  fetchImpl:({sha256,init})=>sha256===row.sha256?pending:new Promise((_,reject)=>{
   mediaSignal=init.signal;init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true});
  })});
 await h.player.prepare({versionId});await tick();
 assert.equal(h.requests.length,2);
 const init=await h.start();
 assert.deepEqual(init.resourceFiles,[]);
 const demand=h.send({type:'ons-resource',key:'game:image',requestId:crypto.randomUUID(),pilot:init.pilot,nonce:init.nonce});
 finish(new Response('art'));await demand;
 assert.equal(h.requests.length,2);assert(h.out.find(x=>x.type==='ons-resource-result')?.ok);
 await h.close();assert(mediaSignal.aborted);
});
for(const code of [403,404,'bad-sha']){
 test('可选预取 '+code+' 不交付错误内容，也不终止无关前台读取',async t=>{
  const row=resource('bad','art'),other=resource('music','sound');
  const h=await fixture(t,{resources:[row,other],ons:[{path:'bad'},{path:'music'}],hints:{digests:[row.sha256]},
   fetchImpl:({sha256})=>sha256===other.sha256?new Response('sound'):code==='bad-sha'?new Response('BAD'):new Response(null,{status:code})});
  await h.player.prepare({versionId});await tick();assert.equal(h.requests.length,1);
  const init=await h.start();assert.deepEqual(init.resourceFiles,[]);
  await h.send({type:'ons-resource',key:'game:music',requestId:crypto.randomUUID(),pilot:init.pilot,nonce:init.nonce});
  assert(h.out.find(x=>x.type==='ons-resource-result')?.ok);
  await h.close();
 });
}

test('浏览器启用节省流量时跳过提示，保留必需文件',async t=>{
 const cover=resource('cover','cover'),boot=resource('boot','boot');
 const h=await fixture(t,{saveData:true,resources:[cover,boot],ons:[{path:'cover'},{path:'boot',lazyload:false}],
   hints:{digests:[cover.sha256]}});
 await h.player.prepare({versionId});
 await tick();
 assert.deepEqual(h.requests.map(r=>r.sha256),[boot.sha256]);
 await h.close();
});

test('前台接手同一在途预取时，403 仍使必需读取失败并终止资源会话',async t=>{
 const row=resource('image','image'),other=resource('sound','sound');
 const pending=Promise.withResolvers();
 const h=await fixture(t,{resources:[row,other],ons:[{path:'image'},{path:'sound'}],hints:{digests:[row.sha256]},
  fetchImpl:({sha256})=>sha256===row.sha256?pending.promise:new Response('sound')});
 const errors=[];
 h.player.onEvent(e=>{if(e.type==='error')errors.push(e.code)});
 await h.player.prepare({versionId});
 const init=await h.start();
 const request=name=>h.send({type:'ons-resource',key:'game:'+name,requestId:crypto.randomUUID(),pilot:init.pilot,nonce:init.nonce});
 const demand=request('image');
 pending.resolve(new Response(null,{status:403}));
 await demand;
 await request('sound');
 assert.deepEqual(errors,['HTTP_403','HTTP_403']);
 assert.equal(h.requests.length,1);
 assert.deepEqual(h.out.filter(x=>x.type==='ons-resource-result').map(x=>x.ok),[false,false]);
 await h.close();
});

test('必需资源未完成时，提示不抢占带宽，完成后才开始读取',async t=>{
 const boot=resource('boot','boot'),cover=resource('cover','cover');
 const pending=Promise.withResolvers(),entered=Promise.withResolvers();
 const h=await fixture(t,{resources:[boot,cover],ons:[{path:'boot',lazyload:false},{path:'cover'}],
  hints:{digests:[cover.sha256]},fetchImpl:({sha256,payload})=>{
   if(sha256===boot.sha256){entered.resolve();return pending.promise}
   return new Response(payload);
  }});
 const prepare=h.player.prepare({versionId});
 await entered.promise;await tick();
 const early=h.requests.map(r=>r.sha256);
 pending.resolve(new Response(boot.payload));
 await prepare;await tick();
 assert.deepEqual(early,[boot.sha256]);
 assert.deepEqual(h.requests.map(r=>r.sha256),[boot.sha256,cover.sha256]);
 await h.close();
});

for(const elapsed of [1499,1500,3200]){
 test('必需资源耗时 '+elapsed+' ms 时按预算决定是否预取，前台始终只取一次',async t=>{
  const boot=resource('boot','boot'),cover=resource('cover','cover');
  let now=10;
  t.mock.method(performance,'now',()=>now);
  const h=await fixture(t,{resources:[boot,cover],ons:[{path:'boot',lazyload:false},{path:'cover'}],
   hints:{digests:[cover.sha256]},fetchImpl:({sha256,payload})=>{
    if(sha256===boot.sha256)now+=elapsed;
    return new Response(payload);
   }});
  const ready=cacheReady(h.player,boot.bytes+(elapsed<1500?cover.bytes:0));
  await h.player.prepare({versionId});await ready;await tick();
  assert.equal(h.requests.length,elapsed<1500?2:1);
  const init=await h.start();
  assert.equal(init.resourceFiles.some(r=>r.sha256===cover.sha256),elapsed<1500);
  if(elapsed>=1500){
   await h.send({type:'ons-resource',key:'game:cover',requestId:crypto.randomUUID(),pilot:init.pilot,nonce:init.nonce});
   assert.equal(h.out.find(x=>x.type==='ons-resource-result')?.ok,true);
  }
  assert.deepEqual(h.requests.map(r=>r.sha256),[boot.sha256,cover.sha256]);
  await h.close();
 });
}

test('预取接到 429 保留共享冷却，关闭时取消等待且不额外请求',async t=>{
 const row=resource('image','image');
 let signal;
 const h=await fixture(t,{resources:[row],ons:[{path:'image'}],hints:{digests:[row.sha256]},
   fetchImpl:({init})=>{signal=init.signal;return new Response(null,{status:429,headers:{'Retry-After':'30'}})}});
 await h.player.prepare({versionId});await tick();
 assert.equal(h.requests.length,1);
 assert.equal(signal.aborted,false);
 await h.close();await tick();
 assert.equal(signal.aborted,true);
 assert.equal(h.requests.length,1);
});
