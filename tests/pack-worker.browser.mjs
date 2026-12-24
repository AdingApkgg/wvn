import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {adaptiveFixture,sha} from './helpers/adaptive-pack.mjs';
import {createCacheBridgeHandler} from '../src/player/cache-bridge.server.mjs';
const f=await adaptiveFixture(),root=process.env.WG_WORKER_PUBLIC_ROOT??new URL('../public/',import.meta.url).pathname,handler=createCacheBridgeHandler({parentOrigin:'https://localhost',root}),reports=new URL('../reports/formal-integration/',import.meta.url);
await mkdir(reports,{recursive:true});const results=[],errors=[];let external=0,writes=0,browser;
const server=createServer(async(req,res)=>{try{if(req.method!=='GET'){writes++;res.writeHead(405).end();return}if(req.url==='/'){res.writeHead(200,{'content-type':'text/html','cross-origin-opener-policy':'same-origin','cross-origin-embedder-policy':'require-corp'}).end('<!doctype html><title>Real worker Pack integration</title>');return}const response=await handler(new Request('http://localhost'+req.url));res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()))}catch(error){res.writeHead(500).end(String(error.message))}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:true,...(process.env.WG_CHROME_PATH?{executablePath:process.env.WG_CHROME_PATH}:{}),args:['--disable-dev-shm-usage']});
 for(const mode of ['demand','background','complete']){
  const context=await browser.newContext({serviceWorkers:'block'}),calls=[];
  await context.route('**/*',async route=>{const request=route.request(),url=request.url();if(url.startsWith(origin+'/'))return route.continue();if(url!==f.doc.packs[0].url){external++;return route.abort()}
   const range=request.headers()['range'],match=/^bytes=(\d+)-(\d+)$/.exec(range??'');if(!match)throw Error('Pack individual body request');const start=+match[1],end=+match[2];calls.push({url,range});return route.fulfill({status:206,headers:{'content-type':'application/octet-stream','content-length':String(end-start+1),'content-range':`bytes ${start}-${end}/${f.body.length}`,'access-control-allow-origin':'*','access-control-expose-headers':'Content-Range, Content-Length, Content-Encoding','cross-origin-resource-policy':'cross-origin'},body:f.body.subarray(start,end+1)});
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(origin);
  const run=await page.evaluate(async({manifest,entry,mode})=>{
   const{makeResourcePlan}=await import('/__wvn_cache/cache/plan.mjs'),plan=makeResourcePlan(manifest,entry,{sharedEngine:false});
   function connect(){const worker=new Worker('/__wvn_cache/cache/worker.mjs',{type:'module'}),pending=new Map();let resolveReady,rejectReady;const ready=new Promise((a,b)=>{resolveReady=a;rejectReady=b});worker.onerror=e=>rejectReady(Error(e.message));worker.onmessage=({data})=>{if(data.type==='ready')resolveReady(data);if(data.type==='response'){if(!data.id&&!data.ok){rejectReady(Error(data.error));return}const job=pending.get(data.id);if(job){pending.delete(data.id);data.ok?job.resolve(data.value):job.reject(Error(data.error))}}};worker.postMessage({type:'init',manifest,entry,sharedEngine:false,planId:plan.id});return{ready,worker,command(type,value={}){const id=crypto.randomUUID();return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});worker.postMessage({type,id,planId:plan.id,...value})})}}}
   const first=connect();await first.ready;
   try{
    await first.command('start',{mode,prepareOnly:true});if(mode!=='demand')await first.command('start',{mode,wait:true});else await first.command('start',{mode});
    const row=plan.rows[0],value=await first.command('get',{sha256:row.sha256});const data=new Uint8Array(await value.blob.arrayBuffer()),digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',data))].map(x=>x.toString(16).padStart(2,'0')).join('');
    if(digest!==row.sha256)throw Error('Worker file SHA mismatch');
    await first.command('pause');await first.command('pause',{disconnect:true});first.worker.terminate();
    return{passed:true,mode,sha256:digest,bytes:data.length,total:plan.rows.length,complete:mode!=='demand'};
   }finally{first.worker.terminate()}
  },{manifest:f.manifest,entry:f.pilot,mode});
  const before=calls.length;
  const persisted=await page.evaluate(async({manifest,entry})=>{
   const{makeResourcePlan}=await import('/__wvn_cache/cache/plan.mjs'),plan=makeResourcePlan(manifest,entry,{sharedEngine:false}),worker=new Worker('/__wvn_cache/cache/worker.mjs',{type:'module'}),pending=new Map();
   let readyResolve,readyReject;const ready=new Promise((a,b)=>{readyResolve=a;readyReject=b});worker.onerror=e=>readyReject(Error(e.message));worker.onmessage=({data})=>{if(data.type==='ready')readyResolve();if(data.type==='response'){if(!data.id&&!data.ok)readyReject(Error(data.error));const p=pending.get(data.id);if(p){pending.delete(data.id);data.ok?p.resolve(data.value):p.reject(Error(data.error))}}};
   const command=(type,value={})=>new Promise((resolve,reject)=>{const id=crypto.randomUUID();pending.set(id,{resolve,reject});worker.postMessage({type,id,planId:plan.id,...value})});
   try{worker.postMessage({type:'init',manifest,entry,sharedEngine:false,planId:plan.id});await ready;const restored=await command('status');if(!restored.progress.paused||!restored.pack.prefetchPaused)throw Error('Persisted pause was not restored');await command('start',{mode:'background'});const restarted=await command('status');if(!restarted.progress.paused||!restarted.pack.prefetchPaused)throw Error('Implicit start bypassed persisted pause');const row=plan.rows[0],value=await command('get',{sha256:row.sha256});const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',await value.blob.arrayBuffer()))].map(x=>x.toString(16).padStart(2,'0')).join('');await command('pause',{disconnect:true});return digest===row.sha256}finally{worker.terminate()}
  },{manifest:f.manifest,entry:f.pilot});
  assert.ok(persisted);assert.equal(calls.length,before);results.push({...run,persistedWithoutNetwork:true,packRequests:calls.length});console.log(JSON.stringify(results.at(-1)));await context.close();
 }
 assert.equal(external,0);assert.equal(writes,0);assert.deepEqual(errors,[]);await writeFile(new URL('worker-browser.json',reports),JSON.stringify({passed:true,results,external,writes,errors},null,2));
}catch(error){await writeFile(new URL('worker-browser.json',reports),JSON.stringify({passed:false,results,external,writes,errors,error:String(error.stack)},null,2));throw error}
finally{f.session.close();await browser?.close();await new Promise(r=>server.close(r))}
