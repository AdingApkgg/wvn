// 只用内存里的空库和临时 QA 快照。传输改为同进程的流，不启动 HTTP 服务。
import {Readable} from 'node:stream';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createCloudSession} from '../player-kit/packages/player/src/cloud.mjs';
import * as saves from '../player-kit/packages/player/src/saves.mjs';
const {snapshotDigest}=saves;
// 两种运行时都解析到仓库中的真实 SDK，不依赖已发布的 npm 包。
let hooks;
if (globalThis.Bun) {
 const {mock}=await import('bun:test');
 mock.module('@web-visual-novel/player/saves',()=>saves);
} else {
 const {registerHooks}=await import('node:module');
 hooks=registerHooks({resolve(spec,ctx,next){
 if(spec==='@web-visual-novel/player/saves')return {url:new URL('../player-kit/packages/player/src/saves.mjs',import.meta.url).href,shortCircuit:true};
 return next(spec,ctx);
 }});
}
const {createCloudHandler,saveKeyFor}=await import('../player-kit/connect/src/server.mjs');
const {httpCloud}=await import('../player-kit/connect/src/cloud.mjs');
hooks?.deregister();
import source from '../scripts/renpy-plan-a-source.json' with {type:'json'};
const versions=Object.entries(source.versions).map(([versionId,{pilot}])=>({
 entry:{id:pilot,versionId,runtimeKind:'RenPy'},engineReleaseId:source.sourceReleaseId,
 saveCompatibilityId:'wvn-v1-'+versionId
}));
assert.equal(versions.length,15);
const profile='offline-qa-33';
const versionMap=overrides=>({source:{policy:{versions:versions.map(r=>({...r,...overrides}))}}});
const before=versionMap({}),after=versionMap({engineReleaseId:source.targetReleaseId});
const origin='https://localhost';
let host,requests=0;
const api=createCloudHandler({origin,filename:':memory:',authorize:(_,version)=>saveKeyFor(host,profile,version)});
const port=httpCloud();
const internalFetch=async (url,opts)=>{
 assert(['/_wvn/head','/_wvn/read','/_wvn/commit'].includes(url));
 const req=Readable.from([Buffer.from(opts.body)]);
 req.method=opts.method;req.headers={host:'localhost',origin,...Object.fromEntries(new Headers(opts.headers))};req.url=url;req.complete=true;
 const res={statusCode:200,setHeader(){},end(body){this.data=body}};
 requests++;await api.handle(req,res);
 return new Response(res.data,{status:res.statusCode});
};
test('检查引擎切换、两版分别写入与回退的存档可见性',async ()=>{
 const originalFetch=globalThis.fetch;
 globalThis.fetch=internalFetch;
 try{
  for(const r of versions){
   assert.equal(r.engineReleaseId,source.sourceReleaseId);
   const start=catalog=>{
    host=catalog;
    const key=saveKeyFor(host,profile,r.entry.versionId);
    return createCloudSession(key,port,new AbortController().signal);
   };
   const sample=async n=>{
    const snapshot={schema:1,pilot:r.entry.id,files:[{path:'qa',data:new Uint8Array([n])}]};
    return {snapshot,id:'qa'+n,digest:await snapshotDigest(snapshot)};
   };
   const read=async(catalog,expected)=>{
    let value=null;
    const state=await start(catalog).prepare(null,copy=>{value=copy.files[0].data[0]});
    assert.equal(value,expected);assert.equal(state.status,expected===null?'unchanged':'restored');
   };
   const old=start(before);
   assert.equal((await old.push(await sample(1))).status,'synced');
   await read(before,1);
   await read(after,1);
   const stale=start(after);
   assert.equal((await stale.prepare(null,()=>{})).status,'restored');
   await assert.rejects(port.head(saveKeyFor(before,profile,r.entry.versionId)),/CLOUD_HTTP_403/);
   const target=start(after);
   assert.equal((await target.prepare(null,()=>{})).status,'restored');
   assert.equal((await target.push(await sample(2))).status,'synced');
   await read(after,2);
   assert.equal((await stale.push(await sample(3))).status,'conflict');
   await read(before,2);
   await read(after,2);
  }
  assert.ok(requests>=versions.length*12);
 }finally{globalThis.fetch=originalFetch;api.close()}
});
