import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {allEnginePackFixture} from './helpers/all-engine-pack.mjs';
import {createCacheBridgeHandler} from '../src/player/cache-bridge.server.mjs';

const results=[],errors=[];let external=0,writes=0,browser;
const root=new URL('../public/',import.meta.url).pathname,handler=createCacheBridgeHandler({parentOrigin:'https://localhost',root});
const report=new URL('../reports/all-engine-interface/worker-browser.json',import.meta.url);await mkdir(new URL('.',report),{recursive:true});
const server=createServer(async(req,res)=>{try{
 if(req.method!=='GET'){writes++;res.writeHead(405).end();return}
 if(req.url==='/'){res.writeHead(200,{'content-type':'text/html','cross-origin-opener-policy':'same-origin','cross-origin-embedder-policy':'require-corp'}).end('<!doctype html><title>All-engine resource contract</title>');return}
 const response=await handler(new Request('http://localhost'+req.url));res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
}catch(error){res.writeHead(500).end(String(error.message))}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin=`http://127.0.0.1:${server.address().port}`;
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:true,...(process.env.WG_CHROME_PATH?{executablePath:process.env.WG_CHROME_PATH}:{}),args:['--disable-dev-shm-usage']});
 for(const engine of ['ONS','Artemis','Tyrano','RenPy']){
 const f=await allEnginePackFixture(engine);
 // 清单保留规范键，浏览器实际请求只能走已选主线路，任何外部请求仍阻断。
 const edge=url=>new URL(url).pathname.replace(/^\//,'https://cdn.galgame.ing/');
 f.objects=new Map([...f.objects].map(([url,bytes])=>[edge(url),bytes]));
 f.packURLs=new Set([...f.packURLs].map(edge));
 for(const sharedEngine of engine==='RenPy'?[false,true]:[true])for(const mode of ['demand','background','complete']){
  const context=await browser.newContext({serviceWorkers:'block'}),calls=[];
  try{
  await context.route('**/*',async route=>{
   const request=route.request(),url=request.url();if(url.startsWith(origin+'/'))return route.continue();const body=f.objects.get(url);
   if(!body){console.warn('unexpected mock origin',new URL(url).origin);external++;return route.abort()}
   const raw=request.headers()['range'];calls.push({url,range:raw??null});
   const headers={'access-control-allow-origin':'*','access-control-expose-headers':'Content-Range, Content-Length, Content-Encoding','cross-origin-resource-policy':'cross-origin','content-type':'application/octet-stream'};
   if(!raw){assert.ok(!f.packURLs.has(url),'whole Pack body must not replace page Range');return route.fulfill({status:200,headers:{...headers,'content-length':String(body.length)},body})}
   const match=/^bytes=(\d+)-(\d*)$/.exec(raw);assert.ok(match);const start=+match[1],end=match[2]?+match[2]:body.length-1;assert.ok(start<=end&&end<body.length);
   return route.fulfill({status:206,headers:{...headers,'content-length':String(end-start+1),'content-range':`bytes ${start}-${end}/${body.length}`},body:body.subarray(start,end+1)});
  });
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));await page.goto(origin);
  const first=await page.evaluate(async({manifest,entry,sharedEngine,mode})=>{
   const {makeResourcePlan}=await import('/__wvn_cache/cache/plan.mjs'),plan=makeResourcePlan(manifest,entry,{sharedEngine});
   const hash=async blob=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()))].map(x=>x.toString(16).padStart(2,'0')).join('');
   function connect(){const worker=new Worker('/__wvn_cache/cache/worker.mjs',{type:'module'}),pending=new Map();let resolveReady,rejectReady;const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject});const timer=setTimeout(()=>rejectReady(Error('Worker ready timeout')),20000);worker.onerror=event=>rejectReady(Error(event.message||'Worker startup error'));worker.onmessage=({data})=>{if(data.type==='ready'){clearTimeout(timer);resolveReady()}if(data.type==='response'){if(!data.id&&!data.ok){clearTimeout(timer);rejectReady(Error(data.error))}const item=pending.get(data.id);if(item){pending.delete(data.id);data.ok?item.resolve(data.value):item.reject(Error(data.error))}}};worker.postMessage({type:'init',manifest,entry,sharedEngine,planId:plan.id});return{ready,close(){clearTimeout(timer);worker.terminate()},command(type,value={}){return new Promise((resolve,reject)=>{const id=crypto.randomUUID();pending.set(id,{resolve,reject});worker.postMessage({type,id,planId:plan.id,...value})})}}}
   window.qa={connect,plan,hash};const channel=connect();try{await channel.ready;await channel.command('start',{mode,prepareOnly:true});await channel.command('start',{mode,wait:mode!=='demand'});const row=plan.rows[0],value=await channel.command('get',{sha256:row.sha256});if(await hash(value.blob)!==row.sha256)throw Error('Logical file SHA differs');const status=await channel.command('status');if(mode!=='demand'&&status.progress.completed!==plan.rows.length)throw Error('Whole mode incomplete');await channel.command('pause');await channel.command('pause',{disconnect:true});return{total:plan.rows.length,bytes:plan.totalBytes,mode,sha256:row.sha256}}finally{channel.close()}
  },{manifest:f.manifest,entry:f.pilot,sharedEngine,mode});
  const before=calls.length;
  const restored=await page.evaluate(async()=>{const{connect,plan,hash}=window.qa,channel=connect();try{await channel.ready;let status=await channel.command('status');if(!status.progress.paused||!status.pack.prefetchPaused)throw Error('Saved pause missing');await channel.command('start',{mode:'background'});status=await channel.command('status');if(!status.progress.paused||!status.pack.prefetchPaused)throw Error('Implicit start bypassed pause');const row=plan.rows[0],value=await channel.command('get',{sha256:row.sha256});if(await hash(value.blob)!==row.sha256)throw Error('Persisted SHA differs');await channel.command('pause',{disconnect:true});return true}finally{channel.close()}});
  assert.ok(restored);assert.equal(calls.length,before);const result={engine,sharedEngine,...first,passed:true,persistedWithoutNetwork:true,persistedPause:true,packRequests:calls.filter(c=>f.packURLs.has(c.url)).length,directRequests:calls.filter(c=>!f.packURLs.has(c.url)).length};results.push(result);console.log(JSON.stringify(result));
  }finally{await context.close()}
 }
 }
 assert.equal(results.length,15);assert.equal(external,0);assert.equal(writes,0);assert.deepEqual(errors,[]);await writeFile(report,JSON.stringify({passed:true,results,external,writes,errors},null,2));
}catch(error){await writeFile(report,JSON.stringify({passed:false,results,external,writes,errors,error:String(error.stack)},null,2));throw error}
finally{await browser?.close();await new Promise(resolve=>server.close(resolve))}
