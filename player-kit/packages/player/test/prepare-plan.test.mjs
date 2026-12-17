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

async function fixture(t,{entry={id:'demo',versionId},resources,ons=[],engineResources=[],startupPaths,sharedEngine=false,fetchImpl}={}){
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
  mode:'demand',policy:{versions:[registration],runtimeBase:'/player/',assetOrigins:[cdn],cache:false},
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
