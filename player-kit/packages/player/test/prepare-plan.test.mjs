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

async function fixture(t,{entry={id:'demo',versionId},resources,ons=[],engineResources=[],startupPaths,sharedEngine=false,fetchImpl,mode='demand',autoPreload}={}){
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
 const requests=[],out=[];
 let input,message;
 const frame={addEventListener(_,load){this.load=load},remove(){},inert:false,contentWindow:{postMessage(value){message=value}}};
 const db={close(){},transaction(){
  const store={get(){const request={};queueMicrotask(()=>{request.onsuccess?.();tx.oncomplete?.()});return request},put(){},add(){}};
  const tx={objectStore:()=>store};return tx;
 }};
 const mocks={
  navigator:{userAgent:'Mozilla/5.0 AppleWebKit/537.36 Chrome/152.0.0.0 Safari/537.36'},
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
  mode,...(autoPreload===undefined?{}:{autoPreload}),policy:{versions:[registration],runtimeBase:'/player/',assetOrigins:[cdn],cache:false},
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

test('compact casManifestBytes 零拷贝传输且在跨 realm 解码后保持等价与快路径',async t=>{
 const {encodeRuntimeCasManifest,decodeRuntimeCasManifest,createCasResolver,casOrigin}=await import('../runtime/player/cas-resources.mjs');
 const boot=resource('boot.txt','boot','text/plain'),lazy=resource('sub/lazy.png','lazy','image/png');
 const custom={...resource('other.bin','other','application/octet-stream'),key:'custom:other'};
 const onsManifest={
  schema:1,delivery:'cas',pilot:'demo',versionId,resourceOrigin:casOrigin,inventorySha256:'1'.repeat(64),
  engineResources:{id:'ons-engine',files:[]},
  resources:[
   {path:boot.path,key:'pack:1111111111111111:'+boot.path,sha256:boot.sha256,url:casOrigin+'/'+boot.sha256+'.bin',bytes:boot.bytes,contentType:boot.contentType,pack:{id:0,index:0,offset:0}},
   {path:lazy.path,key:'pack:1111111111111111:'+lazy.path,sha256:lazy.sha256,url:casOrigin+'/'+lazy.sha256+'.bin',bytes:lazy.bytes,contentType:lazy.contentType,pack:{id:0,index:1,offset:4}},
  ],
  packManifest:{sha256:'2'.repeat(64),pageBytes:65536,smallFileMaxBytes:65536,packs:[]},
  ons:{pilot:'demo',title:'Demo',versionId,engine:'ons',gamedir:'/game',savedir:'/save',args:[],resourceOrigin:casOrigin,
   files:[{path:boot.path,lazyload:false,url:casOrigin+'/'+boot.sha256+'.bin'},{path:lazy.path,lazyload:true,url:casOrigin+'/'+lazy.sha256+'.bin'}]},
 };
 const bytes=encodeRuntimeCasManifest(onsManifest);
 assert(bytes instanceof Uint8Array);
 const decoded=decodeRuntimeCasManifest(bytes);
 assert.equal(decoded.packManifest,undefined);
 assert.equal(decoded.resources[0].pack,undefined);
 assert.deepEqual(decoded.ons.files,onsManifest.ons.files);
 const resolver=createCasResolver(decoded,{id:'demo',versionId},{mainOrigin:'https://host.example'});
 assert.equal(resolver.files.size,2);
 assert.equal(resolver.url('sub/lazy.png'),casOrigin+'/'+lazy.sha256+'.bin');
 assert.equal(resolver.path(casOrigin+'/'+boot.sha256+'.bin'),'boot.txt');

 // 非统一 key 前缀回退保留完整 key 数组
 const mixed={...onsManifest,ons:undefined,resources:[
  {path:boot.path,key:'pack:1111111111111111:'+boot.path,sha256:boot.sha256,url:casOrigin+'/'+boot.sha256+'.bin',bytes:boot.bytes,contentType:boot.contentType},
  {path:custom.path,key:custom.key,sha256:custom.sha256,url:casOrigin+'/'+custom.sha256+'.bin',bytes:custom.bytes,contentType:custom.contentType},
 ]};
 const decodedMixed=decodeRuntimeCasManifest(encodeRuntimeCasManifest(mixed));
 assert.equal(decodedMixed.resources[1].key,'custom:other');
 assert.equal(decodedMixed.ons,undefined);
 // 解码器也应保留非标准 ons.files 兜底
 const mismatchedOns={...onsManifest,ons:{...onsManifest.ons,files:[{path:'extra.txt',lazyload:true,url:casOrigin+'/'+boot.sha256+'.bin'}]}};
 const decodedMismatch=decodeRuntimeCasManifest(encodeRuntimeCasManifest(mismatchedOns));
 assert.deepEqual(decodedMismatch.ons.files,mismatchedOns.ons.files);

 // 紧凑格式非法字段应被严格拒绝，engineResources.files 在快路径下仍须校验
 const enc=o=>new TextEncoder().encode(JSON.stringify(o));
 const validPayload=JSON.parse(new TextDecoder().decode(bytes));
 assert.throws(()=>decodeRuntimeCasManifest(enc({...validPayload,kp:123})),/Invalid compact CAS manifest/);
 assert.throws(()=>decodeRuntimeCasManifest(enc({...validPayload,t:[99,0]})),/Invalid compact CAS manifest/);
 assert.throws(()=>decodeRuntimeCasManifest(enc({...validPayload,ct:['bad-mime','image/png']})),/Invalid compact CAS manifest/);
 assert.throws(()=>decodeRuntimeCasManifest(enc({...validPayload,l:[2,1]})),/Invalid compact CAS manifest/);
 const badEngine={...validPayload,engineResources:{id:'ons-engine',files:[{path:'../evil.js',key:'k',sha256:boot.sha256,url:casOrigin+'/'+boot.sha256+'.bin',bytes:1,contentType:'text/javascript'}]}};
 assert.throws(()=>createCasResolver(decodeRuntimeCasManifest(enc(badEngine)),{id:'demo',versionId},{mainOrigin:'https://host.example'}),/Invalid CAS resource/);

 // 端到端验证 createPlayer.start 通过 transfer 交付 casManifestBytes
 const f=await fixture(t,{resources:[boot,lazy],ons:[{path:'boot.txt',lazyload:false},{path:'sub/lazy.png',lazyload:true}]});
 await f.player.prepare({versionId});
 const frameMsg=await f.start();
 assert(frameMsg.casManifestBytes instanceof Uint8Array);
 assert.equal(frameMsg.casManifest,undefined);
 assert.equal(frameMsg.resourceManifest,undefined);
 await f.close();
});

test('autoPreload 为 false 时 started 后不自动启动后台预载，显式 resumePreload 后正常拉取',async t=>{
 const boot=resource('boot','boot'),extra=resource('extra','extra');
 const f=await fixture(t,{mode:'background',autoPreload:false,resources:[boot,extra],ons:[{path:'boot',lazyload:false},{path:'extra',lazyload:true}]});
 await f.player.prepare({versionId});
 assert.deepEqual(f.requests.map(r=>r.sha256),[boot.sha256]);
 await f.start();
 await tick();
 assert.deepEqual(f.requests.map(r=>r.sha256),[boot.sha256]);
 await f.player.resumePreload();
 assert.deepEqual(f.requests.map(r=>r.sha256).sort(),[boot.sha256,extra.sha256].sort());
 await f.close();
});

test('RenPy ≤32MiB game.zip 直接并入 prepare 并随 init.resourceFiles 交付',async t=>{
 const html=resource('index.html','<!doctype html><html><body>ok</body></html>','text/html');
 const wasm=resource('renpy.wasm','wasm','application/wasm');
 const zip=resource('game.zip',new Uint8Array(1024),'application/zip');
 const entry={id:'demo',versionId,runtimeKind:'RenPy'};
 const f=await fixture(t,{entry,resources:[html,zip],engineResources:[wasm],sharedEngine:true});
 await f.player.prepare({versionId});
 assert.deepEqual(f.requests.map(r=>r.sha256).sort(),[html.sha256,wasm.sha256,zip.sha256].sort());
 const msg=await f.start();
 assert.deepEqual(msg.resourceFiles.map(file=>file.sha256).sort(),[wasm.sha256,zip.sha256].sort());
 await f.close();
});

test('RenPy >32MiB game.zip 在 prepare 非阻塞预取，cache-resource 复用同一在途请求且失败后可重试',async t=>{
 const html=resource('index.html','<!doctype html><html><body>ok</body></html>','text/html');
 const wasm=resource('renpy.wasm','wasm','application/wasm');
 const big=new Uint8Array(32*1024*1024+16);
 const zip=resource('game.zip',big,'application/zip');
 const entry={id:'demo',versionId,runtimeKind:'RenPy'};

 // 1. 去重：在途预取不阻塞 prepare()，随后 iframe 发起 cache-resource 复用同一网络请求
 let releaseZip,zipFetches=0;
 const zipGate=new Promise(resolve=>{releaseZip=resolve});
 const f=await fixture(t,{entry,resources:[html,zip],engineResources:[wasm],sharedEngine:true,fetchImpl:async({sha256,payload,range})=>{
  if(sha256===zip.sha256){
   if(range){
    const [s,e]=range.slice(6).split('-').map(Number);
    return new Response(payload.slice(s,e+1),{status:206,headers:{'Content-Range':`bytes ${s}-${e}/${payload.length}`}});
   }
   return new Response(payload,{status:200});
  }
  return new Response(payload,{status:200});
 }});
 const origFetch=globalThis.fetch;
 globalThis.fetch=async(url,init)=>{
  const range=init?.headers?.Range??init?.headers?.range;
  if(String(url).includes(zip.sha256)&&(!range||range.startsWith('bytes=0-'))){
   zipFetches++;
   await zipGate;
  }
  return origFetch(url,init);
 };
 t.after(()=>{globalThis.fetch=origFetch});

 await f.player.prepare({versionId});
 assert.equal(f.player.state,'prepared');
 assert.equal(zipFetches,1);
 const frameMsg=await f.start();
 assert.deepEqual(frameMsg.resourceFiles.map(file=>file.sha256),[wasm.sha256]);
 f.send({type:'cache-resource',requestId:'00000000-0000-4000-8000-000000000001',sha256:zip.sha256,pilot:frameMsg.pilot,nonce:frameMsg.nonce});
 releaseZip();
 for(let i=0;i<200;i++){
  if(f.out.some(m=>m.type==='cache-resource-result'))break;
  await new Promise(r=>setTimeout(r,5));
 }
 const reply=f.out.find(m=>m.type==='cache-resource-result');
 assert.equal(reply?.ok,true);
 assert.equal(zipFetches,1);
 await f.close();

 // 2. 预取失败后自动清理，cache-resource 可重新拉取成功
 let attempts=0;
 const g=await fixture(t,{entry,resources:[html,zip],engineResources:[wasm],sharedEngine:true,fetchImpl:async({sha256,payload,range})=>{
  if(sha256===zip.sha256){
   if(!range||range.startsWith('bytes=0-'))attempts++;
   if(attempts===1)return new Response(null,{status:500});
   if(range){
    const [s,e]=range.slice(6).split('-').map(Number);
    return new Response(payload.slice(s,e+1),{status:206,headers:{'Content-Range':`bytes ${s}-${e}/${payload.length}`}});
   }
  }
  return new Response(payload,{status:200});
 }});
 await g.player.prepare({versionId});
 const gMsg=await g.start();
 for(let i=0;i<20&&attempts<1;i++)await tick();
 g.send({type:'cache-resource',requestId:'00000000-0000-4000-8000-000000000002',sha256:zip.sha256,pilot:gMsg.pilot,nonce:gMsg.nonce});
 for(let i=0;i<200;i++){
  if(g.out.some(m=>m.type==='cache-resource-result'))break;
  await new Promise(r=>setTimeout(r,5));
 }
 const gReply=g.out.find(m=>m.type==='cache-resource-result');
 assert.equal(gReply?.ok,true);
 assert(attempts>=2);
 await g.close();
});
