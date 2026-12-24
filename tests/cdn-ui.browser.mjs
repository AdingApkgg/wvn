import {build} from 'vite';
import tailwindcss from '@tailwindcss/vite';
import {chromium,firefox,webkit} from 'playwright';
import {mkdir,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {allEnginePackFixture} from './helpers/all-engine-pack.mjs';
import {createCacheBridgeHandler} from '../src/player/cache-bridge.server.mjs';
import {playerLines} from '../src/accounts/storage-lines.mjs';

const root='https://app.example.test',out=resolve('reports/cdn-browser');
await mkdir(out,{recursive:true});
const kernel=process.argv[2],signed=process.argv.includes('--signed');
const ticket=signed?(await import('../src/player/oss-ticket.server.ts')).createOssTicket(
 root,sha=>/^[a-f0-9]{64}$/.test(sha),async()=>({keyId:'sample',secret:'fixture-only'})):null;
if(kernel==='bundle'){
 await build({configFile:false,publicDir:false,plugins:[tailwindcss()],resolve:{alias:{'@':resolve('src')}},
  build:{outDir:out,emptyOutDir:false,cssCodeSplit:false,rollupOptions:{input:resolve('tests/cdn-ui.fixture.jsx'),output:{entryFileNames:'ui.js',assetFileNames:'ui.[ext]'}}}});
 process.exit(0);
}
const options=kernel==='chromium'?{chromiumSandbox:true,executablePath:process.env.WG_CHROME_PATH}:kernel==='webkit'?{executablePath:process.env.WVN_TEST_WEBKIT_PATH}:{executablePath:process.env.WVN_TEST_FIREFOX_PATH};
const browser=await ({chromium,firefox,webkit})[kernel].launch(options);
const store={id:'oss',name:'香港 OSS',provider:'oss',bucket:'webgal',region:'cn-hongkong',endpoint:'https://{bucket}.fixture.test',objectPath:'cas/{sha256}.bin'};
const edge={storeId:store.id,id:'front',enabled:true,name:'主线路',kind:'cdn',template:'https://edge.fixture.test/{key}',match:''};
const direct={...edge,id:'hk',kind:'direct',name:'香港直连',template:''};
if(signed){
 store.endpoint='https://{bucket}.oss-cn-hongkong.aliyuncs.com';
 store.objectPath='{sha256}.bin';edge.template='https://edge.fixture.test/cas/{key}';direct.id='oss-hk';
}
const settings={revision:0,stores:[store],defaultId:'front',lines:[edge,direct],credentialedIds:[],canEncrypt:true};
const handler=createCacheBridgeHandler({parentOrigin:root,getLines:async()=>playerLines(settings)});
const js=await readFile(resolve(out,'ui.js')),css=await readFile(resolve(out,'ui.css'));
const html='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel=stylesheet href=/ui.css><div class="dashboard-main" id=app></div><script type=module src=/ui.js></script>';
const digest=async(page,path)=>page.evaluate(async path=>{
 const d=window.downloads,client=await d.ensure();
 if(!client)throw Error('Direct read bypassed the client');
 const row=client.plan.rows.find(row=>row.paths.includes(path));
 const {blob}=await d.read(row.sha256);
 const sha=[...new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()))].map(x=>x.toString(16).padStart(2,'0')).join('');
 if(sha!==row.sha256)throw Error('digest mismatch');
 return sha;
},path);
try{
 for(const engine of ['admin','ONS','Artemis','Tyrano','RenPy']){
  if(signed&&engine==='admin')continue;
  const issued=new Set();
  const fixture=engine==='admin'?null:await allEnginePackFixture(engine);
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1060,height:840}});
  const errors=[],unknown=[],calls=[];
  try{
   await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin===root){
     if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:html});
     if(/^\/assets\/[A-Za-z0-9_.-]+\.js$/.test(url.pathname))return route.fulfill({contentType:'text/javascript',body:await readFile(resolve(out,url.pathname.slice(1)))});
     if(url.pathname==='/ui.js')return route.fulfill({contentType:'text/javascript',body:js});
     if(url.pathname==='/ui.css')return route.fulfill({contentType:'text/css',body:css});
     if(url.pathname==='/favicon.ico')return route.fulfill({status:204});
     if(fixture&&url.pathname==='/api/player/'+fixture.pilot.id+'/resources')return route.fulfill({json:fixture.manifest});
     if(ticket&&url.pathname.startsWith('/__wvn_cache/oss-hk/')){
      const r=await ticket(new Request(url,{headers:request.headers()}));
      if(!r.ok){unknown.push('ticket denied');return route.abort()}
      const body=await r.text();
      issued.add(JSON.parse(body).url);
      return route.fulfill({body,headers:Object.fromEntries(r.headers)});
     }
     if(url.pathname.startsWith('/__wvn_cache/')){
      const result=await handler(new Request(url));
      if(!result.ok)unknown.push(url.pathname);
      return route.fulfill({status:result.status,headers:Object.fromEntries(result.headers),body:Buffer.from(await result.arrayBuffer())});
     }
    }
    const match=signed&&issued.has(url.href)?/^https:\/\/(webgal)\.oss-cn-hongkong\.aliyuncs\.com\/([a-f0-9]{64}\.bin)$/.exec(url.origin+url.pathname):
      /^https:\/\/(edge|webgal)\.fixture\.test\/cas\/([a-f0-9]{64}\.bin)$/.exec(url.href);
    if(signed&&match?.[1]==='webgal'&&!issued.has(url.href)){errors.push('unsigned');return route.abort()}
    const id=match&&'https://wvn-s3-zi0.saop.cc/'+match[2];
    const data=fixture&&fixture.objects.get(id);
    if(!data||!match){unknown.push(url.host+url.pathname);return route.abort()}
    const h=request.headers();
    if(h.authorization||h.cookie||h.referer)errors.push('private header');
    const headers={'access-control-allow-origin':'*','access-control-expose-headers':'Content-Range,Content-Length,Content-Encoding','cross-origin-resource-policy':'cross-origin','content-type':'application/octet-stream'};
    if(request.method()==='OPTIONS')return route.fulfill({status:204,headers:{...headers,'access-control-allow-headers':'range','access-control-allow-methods':'GET'}});
    calls.push({host:match[1],range:h.range??null});
    if(!h.range){
      assert(!fixture.packURLs.has(id));
      return route.fulfill({headers,status:200,body:data});
    }
    const range=/^bytes=(\d+)-(\d+)$/.exec(h.range);assert.ok(range);
    const a=+range[1],b=+range[2];assert(a<=b&&b<data.length);
    return route.fulfill({headers:{...headers,'content-range':'bytes '+a+'-'+b+'/'+data.length,'content-length':String(b-a+1)},status:206,body:data.subarray(a,b+1)});
   });
   const page=await context.newPage();
   page.setDefaultTimeout(12500);
   page.on('pageerror',err=>errors.push(err.name+' '+err.message.slice(0,160)));
   page.on('requestfailed',r=>console.log('blocked',new URL(r.url()).hostname,new URL(r.url()).pathname.slice(0,76),r.failure()?.errorText?.slice(0,94)));
   await page.addInitScript(({settings,pilot})=>{window.settings=settings;window.pilot=pilot;},{settings,pilot:fixture?.pilot});
   await page.goto(root);
   try{
    if(!fixture){
     await page.locator('[data-line="hk"] input[type=radio]').check();
     await page.getByRole('button',{name:'上移香港直连'}).click();
     await page.locator('[data-store] input[type=password]').first().fill('dummy');
     await page.locator('[data-store] input[type=password]').last().fill('synthetic-only');
     await page.getByRole('button',{name:'保存存储与线路'}).click();
     await page.waitForFunction(()=>!!window.saved);
     assert.deepEqual(await page.evaluate(()=>[window.saved.defaultId,window.saved.lines[0].id]),['hk','hk']);
     await page.waitForFunction(()=>[...document.querySelectorAll('input[type=password]')].every(e=>!e.value));
     await page.screenshot({path:resolve(out,kernel+'-admin.png'),fullPage:true});
     await page.setViewportSize({width:375,height:740});
     await page.screenshot({path:resolve(out,kernel+'-mobile.png'),fullPage:true});
     assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    }else{
     const select=page.getByRole('combobox',{name:/资源线路/});
     await select.waitFor();assert.equal(await select.inputValue(),'');
     await page.getByRole('combobox',{name:/资源加载方式/}).selectOption('demand');
     if(engine==='ONS'){
      await digest(page,'onsyuri.js');assert.equal(calls.at(-1).host,'edge');
     }else await page.evaluate(async()=>{await window.downloads.ensure()});
     await select.selectOption(direct.id);
     await page.waitForFunction(id=>window.downloads.lineId===id,direct.id);
     const before=calls.length;
     await digest(page,'voice/000.ogg');
     assert(calls.length>before&&calls.slice(before).some(r=>r.range)&&calls.slice(before).every(r=>r.host==='webgal'));
     const warm=calls.length;
     await select.selectOption('');
     await page.waitForFunction(()=>window.downloads.lineId==='');
     await digest(page,'voice/000.ogg');assert.equal(calls.length,warm);
     if(engine==='ONS'){
      await digest(page,'onsyuri.wasm');assert.equal(calls.at(-1).host,'edge');
      await page.screenshot({path:resolve(out,kernel+(signed?'-signed':'')+'-player.png')});
      await select.selectOption(direct.id);await page.waitForFunction(id=>window.downloads.lineId===id,direct.id);
      await page.evaluate(()=>window.downloads.cancel());await page.reload();await select.waitFor();
      assert.equal(await select.inputValue(),direct.id);
     }
     await page.evaluate(()=>window.downloads.cancel());
    }
    assert.deepEqual(unknown,[]);assert.deepEqual(errors,[]);
    console.log(JSON.stringify({kernel,engine,signed,tickets:issued.size,passed:true,unknown:unknown.length,errors:errors.length,calls}));
   }catch(err){console.log(JSON.stringify({kernel,engine,errors,unknown,calls}));throw err}
  }finally{await context.close()}
 }
}finally{await browser.close()}
