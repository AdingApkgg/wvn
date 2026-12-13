import test from 'node:test';
import assert from 'node:assert/strict';
import {createSite,staticHeaders} from './site.mjs';
import {sha,bytesOf} from '../packages/player/src/bytes.mjs';
import {openReader} from '../packages/player/src/resources.mjs';

const origin='https://play.example',assetOrigin='https://objects.example';
const entry={id:'sample',versionId:'legacy-'+'1'.repeat(24),runtimeKind:'Tyrano',internalField:'private',title:'Example',engine:'1'.repeat(64),engineFiles:{}};
const payload=bytesOf('你好，独立站'),hash=sha(payload);
const manifest=bytesOf(JSON.stringify({schema:1,delivery:'cas',resourceOrigin:assetOrigin,
  pilot:entry.id,versionId:entry.versionId,inventorySha256:'2'.repeat(64),engineResources:{id:entry.engine,files:[]},
  resources:[{path:'story.txt',bytes:payload.length,sha256:hash,key:'story',url:assetOrigin+'/'+hash+'.bin',contentType:'text/plain'}]}));
const config={origin,assetOrigin,manifest,entry,saveCompatibilityId:'sample-v1',identify:async req=>req.headers.get('x-test-profile')};
test('外站账户授权，清单和对象分流，未登录及错误版本拒绝',async t=>{
  const bridge=await createSite(config);
  const request=(path,profile)=>bridge(new Request(origin+path,{headers:profile?{'x-test-profile':profile}:{}}));
  assert.equal((await request('/examples/site.json')).status,403);
  assert.equal(await request('/examples/launch/bad','a'),null);
  assert.equal(await request('/objects/'+hash+'.bin','a'),null);
  const {policy,versionId}=await (await request('/examples/site.json','a')).json();
  assert.equal(policy.versions[0].entry.internalField,undefined);
  const grant=async id=>(await request('/examples/launch/'+versionId,id)).json();
  assert.notEqual((await grant('a')).profileKey,(await grant('b')).profileKey);
  const reader=await openReader({ref:{versionId},policy,
    catalog:{resolve:()=>grant('a'),readManifest:async v=>new Uint8Array(await (await request('/examples/manifest/'+v.manifest.sha256,'a')).arrayBuffer())},
    objects:{locate:f=>assetOrigin+'/'+f.sha256+'.bin'}});
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url.href,assetOrigin+'/'+hash+'.bin');return new Response(payload);
  });
  assert.deepEqual(await reader.read('story.txt',{offset:0,length:payload.length}),payload);
  reader.close();
  await assert.rejects(createSite({...config,entry:{...entry,id:'other'}}),/MANIFEST_BINDING/);
});
test('沙箱策略和静态模块 CORS 只给指定路径',()=>{
  const csp=staticHeaders(origin,'/packages/player/shell/game.html')['Content-Security-Policy'];
  assert.match(csp,/sandbox allow-scripts;/);
  assert.doesNotMatch(csp,/allow-same-origin/);
  assert.match(csp,/connect-src blob:;/);
  assert.equal(staticHeaders(origin,'/packages/player/runtime/player/runtime.mjs')['Access-Control-Allow-Origin'],'*');
  for(const p of ['/examples/site.json','/api/session','/packages/player/runtime/../secret.js'])assert.equal(staticHeaders(origin,p),null);
});
