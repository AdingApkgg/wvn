import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {publicObjects,signOssObject,createOssTicket} from '../src/player/oss-ticket.server.ts';
import {createCdnRouter} from '../public/cache/cdn.mjs';
import {playerLines,type DeliverySettings} from '../src/accounts/storage-lines.mjs';
import {createCacheBridgeHandler} from '../src/player/cache-bridge.server.mjs';
const host='https://wg.saop.cc', sha='1c'.repeat(32);
const digest='aa'.repeat(32), unknown='ab'.repeat(32);
const b=Buffer.from(sha+digest+'ff'.repeat(32),'hex');
const registered=publicObjects(b,createHash('sha256').update(b).digest('hex'));
const pair={keyId:'exampleId',secret:'nonproduction-fixture-secret'};
const base=host+'/__wvn_cache/oss-hk/',primary='https://wvn-s3-zi0.saop.cc/'+sha+'.bin';
const address='https://webgal.oss-cn-hongkong.aliyuncs.com/'+sha+'.bin';
const settings:DeliverySettings={defaultId:'primary',revision:1,stores:[
 {id:'oss',name:'香港',provider:'oss',bucket:'webgal',region:'cn-hongkong',endpoint:'https://{bucket}.oss-cn-hongkong.aliyuncs.com',objectPath:'{sha256}.bin'}
],lines:[
 {id:'primary',name:'主线',enabled:true,template:'https://wvn-s3-zi0.saop.cc/{key}',match:'',kind:'cdn',storeId:'oss'},
 {id:'oss-hk',name:'香港',enabled:true,template:'',match:'',kind:'direct',storeId:'oss'}
]};
test('only complete public digests from the pinned index qualify',()=>{
 assert.throws(()=>publicObjects(b,sha));
 for(const s of [sha,digest,'ff'.repeat(32)])assert.ok(registered(s));
 for(const s of ['0'.repeat(64),unknown,sha.toUpperCase(),sha.slice(0,62),'../file',''])assert.equal(registered(s),false);
 assert.throws(()=>signOssObject(pair,sha,'DELETE'));
 assert.throws(()=>signOssObject(pair,sha+'?prefix=x','GET'));
});
test('private ticket never signs arbitrary objects or accepts cross site requests',async()=>{
 let hits=0;
 const fn=createOssTicket(host,registered,async()=>{hits++;return pair});
 const req=(key:string,init?:RequestInit)=>fn(new Request(base+key,init));
 const path='GET/'+sha+'.json';
 assert.equal((await req('GET/'+unknown+'.json')).status,404);
 assert.equal((await req(path+'?next=ftp')).status,404);
 assert.equal((await req(path,{method:'POST'})).status,405);
 assert.equal((await req(path,{headers:{origin:'null'}})).status,403);
 assert.equal((await req(path,{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
 assert.equal(hits,0);
 assert.equal((await createOssTicket(host,registered,async()=>null)(new Request(base+path))).status,404);
 const r=await req(path);
 assert.equal(r.status,200);assert.match(r.headers.get('cache-control')!,/no-store/);
 const body=await r.text();assert.ok(!body.includes(pair.secret));
 const u=new URL(JSON.parse(body).url);
 assert.equal(u.origin+u.pathname,address);assert.equal(u.searchParams.get('x-oss-expires'),'300');
 assert.match(u.searchParams.get('x-oss-signature')!,/^[0-9a-f]{64}$/);
 const date=new Date('2026-12-16T00:27:36Z');
 assert.notEqual(signOssObject(pair,sha,'GET',date),signOssObject(pair,sha,'HEAD',date));
 assert.ok(signOssObject(pair,sha,'GET',date).includes('20261216T002736Z'));
});
test('worker only adds the signing path for the enabled OSS line',async()=>{
 const config=playerLines(settings);
 assert.equal(config.lines[1].signed,'oss-hk');
 const alternate=playerLines({...settings,lines:[settings.lines[0],
   {...settings.lines[1],kind:'cdn',template:'https://custom.example.org/{key}'},
   {...settings.lines[1],name:'签名直连',id:'oss-hk-direct'}]});
 assert.equal(alternate.lines[1].signed,undefined);
 assert.equal(alternate.lines[2].signed,'oss-hk');
 const worker=createCacheBridgeHandler({parentOrigin:host,getLines:async()=>config});
 const r=await worker(new Request(host+'/__wvn_cache/cache/worker.mjs'));
 assert.equal(r.status,200);assert.ok(r.headers.get('content-security-policy')!.includes(base));
 assert.equal(JSON.stringify(config).includes('secret'),false);
 assert.throws(()=>createCdnRouter({...config,lines:[config.lines[0],{...config.lines[1],template:'https://example.org/{sha256}.bin'}]}));
});
test('private Range signing reuses tickets per method and preserves primary on switch',async()=>{
 const calls:string[]=[];
 const router=createCdnRouter(playerLines(settings),'oss-hk', (async (url:string,init:RequestInit)=>{
  calls.push(url);
  assert.equal(init.credentials,'omit'); assert.equal(init.redirect,'error');
  if(url.startsWith('/'))return Response.json({url:signOssObject(pair,sha,url.split('/')[3])});
  if(init.method!=='HEAD'&&url!==primary)assert.equal(new Headers(init.headers).get('range'),'bytes=0-63');
  return new Response(null,{status:206});
 }) as unknown as typeof fetch);
 const opts={headers:{Range:'bytes=0-63'}};
 await router.fetch(primary,opts);await router.fetch(primary,opts);await router.fetch(primary,{method:'HEAD'});
 assert.equal(calls.length,5);assert.equal(calls[1],calls[2]);assert.equal(calls[3],'/__wvn_cache/oss-hk/HEAD/'+sha+'.json');
 assert.ok(calls[1].startsWith(address+'?'));router.select('primary');await router.fetch(primary);
 assert.equal(calls[5],primary);
});
test('ticket rejection, throttle and unexpected targets never fall through to origin',async()=>{
 let hits=0;
 for(const reply of [new Response(null,{status:429}),new Response(null,{status:503}),Response.json({url:'https://evil.example/'+sha+'.bin?x-oss-signature='+sha})]){
   const r=createCdnRouter(playerLines(settings),'oss-hk',async()=>{hits++;return reply});
   if(reply.ok)await assert.rejects(()=>r.fetch(primary));
   else assert.equal((await r.fetch(primary)).status,reply.status);
 }
 assert.equal(hits,3);
});
