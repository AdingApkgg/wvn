import {test} from 'node:test';import assert from 'node:assert/strict';import {Hono} from 'hono';
import {gunzipSync} from 'node:zlib';
import {players} from '../public/player/registry.mjs';import {registerDirectB2Resources} from '../src/player/b2.server.ts';
import {controlDocument} from './helpers/player-controls.ts';
import {importLegacyB2Module} from './helpers/ssr-import.mjs';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const origin='https://localhost:18981';
const legacy=players.filter(p=>!p.converted);
const converted=players.filter(p=>p.converted);
const legacyRoutes=await importLegacyB2Module();
function setup(cas=false){
 const app=new Hono();
 if(cas)registerDirectB2Resources(app,{document:controlDocument(),origin,cas});
 else {
  assert.equal(legacy.length,94);
  legacyRoutes.registerDirectB2Resources(app,{document:controlDocument(legacy),origin,engineReleaseId:'renpy-'+'a'.repeat(64)});
 }
 return app;
}
test('服务端只发送本地启动页、清单和空体跳转，资源正文不回源应用',async()=>{
 const app=setup(),html=await app.request('https://localhost:18981/__player/resource/artemis-v27448-1/index.html');
 const text=await html.text();assert(text.includes('<base href="https://wvn-s3-zi0.saop.cc/__player/resource/artemis-v27448-1/">'));assert(text.includes('https://localhost:18981/player/runtime.mjs'));assert.match(html.headers.get('content-security-policy')!,/sandbox allow-scripts/);assert(!html.headers.get('content-security-policy')!.includes('allow-same-origin'));
 const manifest=await (await app.request('https://localhost:18981/__ons/manifest/clannad')).json();assert.equal(manifest.files[0].url,'https://wvn-s3-zi0.saop.cc/__ons/data/clannad/nscript.dat');
 for(const path of ['/__player/resource/renpy-v50789-1/game.zip','/__ons/data/clannad/nscript.dat','/__engines/resource/renpy-'+'a'.repeat(64)+'/renpy.wasm']){const r=await app.request('https://localhost:18981'+path,{headers:{Cookie:'private',Authorization:'private',Range:'bytes=0-10'}});assert.equal(r.status,302);assert.equal(r.headers.get('location'),'https://wvn-s3-zi0.saop.cc'+path);assert.equal((await r.arrayBuffer()).byteLength,0);assert.equal(r.headers.get('set-cookie'),null);}
 assert.equal((await app.request('https://localhost:18981/__player/resource/artemis-v27448-1/private.env')).status,404);
 assert.equal((await app.request('https://localhost:18981/__ons/data/clannad/unlisted')).status,404);
 assert.equal((await app.request('https://localhost:18981/__player/resource/artemis-v27448-1/artemis.wasm',{method:'POST'})).status,405);
});


test('普通 ONS 的直连和 CAS 入口都在运行区之前安装视频桥接',async()=>{
 for(const cas of [false,true]){
  const response=await setup(cas).request(origin+'/__ons/runtime/clannad');
  assert.equal(response.status,200);
  const html=await response.text();
  const bridge='<script type="module" src="'+origin+'/ons/video.mjs" crossorigin="anonymous"></script>';
  assert.ok(html.includes(bridge));
  assert.ok(html.indexOf(bridge)<html.indexOf(origin+'/ons/runtime.js'));
  assert.ok(!html.includes('/ons/converted-runtime/'));
 }
});

test('ONS 清单协商 gzip，完整解压后仍是同一份 UTF-8 清单',async()=>{
 const app=setup(),url='https://localhost:18981/__ons/manifest/ons-v1194-1';
 const plain=await app.request(url),raw=new Uint8Array(await plain.arrayBuffer());
 const response=await app.request(url,{headers:{'Accept-Encoding':'br, gzip'}});
 assert.equal(response.headers.get('content-encoding'),'gzip');
 assert.equal(response.headers.get('vary'),'Accept-Encoding');
 assert.match(response.headers.get('cache-control')!,/no-store/);
 const wire=new Uint8Array(await response.arrayBuffer());assert.equal(Number(response.headers.get('content-length')),wire.length);
 assert(wire.length<raw.length);assert.deepEqual(new Uint8Array(gunzipSync(wire)),raw);
 const parsed=JSON.parse(gunzipSync(wire).toString('utf8'));
 assert.equal(parsed.pilot,'ons-v1194-1');assert.equal(parsed.gamedir,'/game');assert.equal(parsed.savedir,'/save');
 assert.equal(parsed.files[0].url,'https://wvn-s3-zi0.saop.cc/__ons/data/ons-v1194-1/nscript.dat');
});

test('ONS 清单尊重 gzip 禁用与通配协商，HEAD 不发送正文',async()=>{
 const app=setup(),url='https://localhost:18981/__ons/manifest/clannad';
 for(const [accept,want] of [['identity',null],['gzip;q=0',null],['gzip;q=0, *;q=1',null],['GZip; q=0.5','gzip'],['*;q=1','gzip']]){
  const response=await app.request(url,{headers:{'Accept-Encoding':accept!}});assert.equal(response.headers.get('content-encoding'),want);
  const bytes=await response.arrayBuffer();assert.equal(Number(response.headers.get('content-length')),bytes.byteLength);
 }
 const get=await app.request(url,{headers:{'Accept-Encoding':'gzip'}}),head=await app.request(url,{method:'HEAD',headers:{'Accept-Encoding':'gzip'}});
 assert.equal(head.headers.get('content-encoding'),'gzip');assert.equal(head.headers.get('content-length'),get.headers.get('content-length'));
 assert.equal((await head.arrayBuffer()).byteLength,0);
});

test('CAS 入口在清单就绪前惰性，所有旧正文端点关闭且不跳转',async()=>{
 const app=setup(true),response=await app.request('/__player/resource/artemis-v27448-1/index.html');
 const html=await response.text(),carrier=/<script id="wg-cas-document" type="application\/json">([\s\S]*?)<\/script>/.exec(html);assert(carrier);
 const document=JSON.parse(carrier[1]);assert.match(document,/application\/x-wg-script/);assert.match(document,/engine\.js/);
 assert(!carrier[1].includes('<'));assert.doesNotMatch(html,/<script src="engine\.js"/);
 assert.match(response.headers.get('content-security-policy')!,/connect-src https:\/\/wvn-s3-zi0.saop.cc/);
 for(const path of ['/__ons/manifest/clannad','/__ons/data/clannad/nscript.dat','/__ons/engine/abc/onsyuri.js','/__player/resource/artemis-v27448-1/artemis.wasm','/__engines/resource/renpy-'+ 'a'.repeat(64)+'/renpy.wasm']){
  const r=await app.request(path);assert.equal(r.status,404);assert.equal(r.headers.get('location'),null);
 }
});

test('converted ONS never enables legacy delivery or accepts an incomplete proof',()=>{
 assert.equal(converted.length,29);
 assert.throws(()=>registerDirectB2Resources(new Hono(),{document:controlDocument(),origin}),/Converted players require CAS delivery/);
 assert.throws(()=>registerDirectB2Resources(new Hono(),{document:controlDocument(legacy),origin,cas:true}),/Invalid direct-resource configuration/);
 const document=controlDocument();
 document.entries[converted[0].id].conversion!.proof.verifiedObjects--;
 assert.throws(()=>registerDirectB2Resources(new Hono(),{document,origin,cas:true}),/Invalid converted ONS registration/);
});

test('converted CAS runtime is pinned to its own verified script, with no legacy route or redirect',async()=>{
 const app=setup(true);
 for(const p of converted){
  const path='/ons/converted-runtime/'+p.runtimeSHA256+'.js';
  const js=readFileSync(new URL('../public'+path,import.meta.url));
  assert.equal(createHash('sha256').update(js).digest('hex'),p.runtimeSHA256);
  const page=await app.request('/__ons/runtime/'+p.id);
  assert.equal(page.status,200);
  const html=await page.text();
  assert.ok(html.includes('src="'+origin+path+'"'));
  assert.ok(!html.includes('/ons/video.mjs'));
  assert.ok(!html.includes('/ons/runtime.js'));
  const policy=page.headers.get('content-security-policy')!;
  assert.match(policy,/sandbox allow-scripts;/);
  assert.doesNotMatch(policy,/allow-same-origin/);
  for(const url of ['/__ons/manifest/'+p.id,'/__ons/data/'+p.id+'/nscript.dat']){
   const res=await app.request(url);
   assert.equal(res.status,404);
   assert.equal(res.headers.get('location'),null);
  }
 }
});
