import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCacheBridgeHandler} from '../src/player/cache-bridge.server.mjs';
import * as client from '../public/cache/client.mjs';

const sha='a1'.repeat(32), canonical='https://wvn-s3-zi0.saop.cc/'+sha+'.bin';
const main={id:'main',name:'主站',enabled:true,template:'wvn-s3-zi0.saop.cc/{sha256}.bin',match:''};
const asia={id:'hk',name:'香港',enabled:true,template:'https://hk.example.com/public/{sha256}.bin',match:String.raw`^https://wvn-s3-zi0\.saop\.cc/([a-f0-9]{64})\.bin$`};
const disabled={...asia,id:'future',name:'测试',enabled:false,template:'future.example.com/{sha256}'};
const cfg={revision:2,defaultId:'hk',lines:[asia,disabled,main]};
const origin='https://wg.saop.cc';
test('public route discovery and Worker CSP expose only enabled origins in configured order',async()=>{
 const serve=createCacheBridgeHandler({parentOrigin:origin,getLines:async()=>cfg});
 const get=name=>serve(new Request(origin+'/__wvn_cache/'+name));
 const list=await get('lines.json');
 assert.equal(list.status,200);
 assert.deepEqual((await list.json()).lines.map(x=>x.id),['hk','main']);
 assert.match(list.headers.get('cache-control'),/no-store/);
 const worker=await get('cache/worker.mjs');
 const csp=worker.headers.get('content-security-policy');
 assert.match(csp,/connect-src [^;]*https:\/\/hk\.example\.com/);
 assert.doesNotMatch(csp,/future\.example|https:\s|unsafe-eval/);
 assert.equal((await get('lines.json?other=1')).status,404);
});
test('lines map only immutable CAS paths and respect explicit selection, default, disabled and non-matches',()=>{
 const router=client.createCdnRouter(cfg,'future');
 assert.equal(router.id,'hk');
 assert.equal(router.resolve(canonical),'https://hk.example.com/public/'+sha+'.bin');
 router.select('main');
 assert.equal(router.resolve(canonical),canonical);
 assert.throws(()=>router.select('future'));
 assert.equal(router.id,'main');
 assert.equal(client.createCdnRouter({...cfg,lines:[main,{...asia,match:'/b[0-9]'}]}).resolve(canonical),canonical);
 for(const url of [canonical+'?auth=1',canonical+'#x',canonical.replace('https:','http:'),canonical.replace('.cc/','.cc.evil/'),'/api/me/saves','https://wg.saop.cc/api/player/1'])assert.throws(()=>router.resolve(url));
});
test('invalid templates, ambiguous and unsafe configurations are rejected before use',()=>{
 for(const template of ['http://x.io/{sha256}','https://127.0.0.1/{sha256}','https://x.io/{sha256}?token=x','https://x.io/../{sha256}','https://x.io/%2e%2e/{sha256}','localhost/{sha256}','x.io/nohash','https://u:p@x.io/{sha256}','https://{sha256}.x.io/x','x.io/{sha256}/{sha256}','x.io/{sha256}#a','x.io/{sha256};','x.io/{sha256}/\\x','https://10.0.0.2/{sha256}'])assert.throws(()=>client.createCdnRouter({...cfg,lines:[{...asia,template}]}),Error,template);
 for(const match of ['(x+)+','[','.*.*','(a|a?)+$','(?=x)','a{50000000}'])assert.throws(()=>client.createCdnRouter({...cfg,lines:[{...asia,match}]}),Error,match);
 for(const lines of [[],[main],[asia,asia],[disabled]])assert.throws(()=>client.createCdnRouter({...cfg,lines}));
});
test('transport keeps Range and abort signal, isolates account requests and switches only the next read',async()=>{
 const calls=[],raw=async(url,opts)=>{calls.push([url,opts]);return new Response('x',{status:206})};
 const r=client.createCdnRouter(cfg,'main',raw),signal=new AbortController().signal;
 const init={headers:new Headers({range:'bytes=4-8'}),signal,credentials:'omit'};
 const old=r.fetch(canonical,init);r.select('hk');await old;await r.fetch(canonical,init);
 assert.deepEqual(calls.map(c=>c[0]),[canonical,'https://hk.example.com/public/'+sha+'.bin']);
 assert.equal(calls[1][1].headers.get('range'),'bytes=4-8');assert.equal(calls[1][1].signal,signal);
 assert.equal(calls[1][1].credentials,'omit');assert.equal(calls[1][1].redirect,'error');
 await assert.rejects(r.fetch('/api/me',init));
 await assert.rejects(r.fetch(canonical,{...init,method:'POST'}));
 await assert.rejects(r.fetch(canonical,{...init,headers:{Authorization:'invalid'}}));
 assert.equal(calls.length,2);
});

test('选定线路的普通 CAS 遇到 429 或 503 不重试，也不转到别的桶',async()=>{
 const {downloadObject}=await import('../public/cache/download.mjs');
 for(const status of [429,503]){
  const calls=[];
  const r=client.createCdnRouter(cfg,'hk',async url=>{calls.push(url);return new Response('busy',{status})});
  const store={get:async()=>null,async *parts(){}};
  await assert.rejects(downloadObject({sha256:sha,url:canonical,bytes:3},{store,fetcher:r.fetch,retryDelay:async()=>{}}),
    err=>err.name==='RateLimitError'&&err.resourceFailure.httpStatus===status);
  assert.deepEqual(calls,['https://hk.example.com/public/'+sha+'.bin']);
 }
});
