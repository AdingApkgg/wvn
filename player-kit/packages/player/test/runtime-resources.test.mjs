import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {installTyranoResourcePreparation} from '../runtime/player/adapters.mjs';
import {installPreparedXHR,createDeferredResources} from '../runtime/player/cas-dom.mjs';
import {collectCasCssResources,createCasResolver,rewriteCasCss,rewriteCasCssUrls} from '../runtime/player/cas-resources.mjs';
import {createLocalResources} from '../runtime/player/local-resources.mjs';
import {installResilientXHR} from '../runtime/player/resource-download.mjs';

const origin='https://objects.wvn.invalid';
const flush=async()=>{for(let i=0;i<6;i++)await new Promise(resolve=>setImmediate(resolve))};
const row=(path,sha256,contentType,payload)=>(
 {path,sha256:sha256.repeat(64),bytes:payload.length,contentType,payload,url:origin+'/'+sha256.repeat(64)+'.bin'});

function resolverFor(rows){
 const files=new Map(rows.map(item=>[item.path,item])),byUrl=new Map(rows.map(item=>[item.url,item]));
 return {files,engines:new Map(),manifest:{engineResources:{id:'engine'}},base:origin+'/__player/resource/demo/',
  row(value){
   const text=String(value),found=byUrl.get(text)??files.get(text.replace(/^\.\//,''));
   if(!found)throw Error('Unregistered resource: '+text);
   return found;
  },
  path(value){return String(value).replace(/^\.\//,'')},
  url(value){return this.row(value).url}};
}
function localFor(rows,load){
 const resolver=resolverFor(rows),loads=[],created=[],revoked=[];
 const local=createLocalResources(resolver,[],{
  load:load??(async (sha256,signal)=>{
   signal?.throwIfAborted();loads.push(sha256);
   const item=rows.find(row=>row.sha256===sha256);
   return {sha256,blob:new Blob([item.payload],{type:item.contentType})};
  }),
  urls:{createObjectURL(blob){created.push(blob);return 'blob:local/'+created.length},revokeObjectURL(url){revoked.push(url)}}
 });
 return {local,loads,created,revoked,resolver};
}

test('Tyrano 样式表的 @font-face 首个登记字体与图片被收集并映射为本机 Blob',async ()=>{
 const a=row('data/fonts/a.ttf','a','font/ttf',Uint8Array.of(1,2,3,4));
 const b=row('data/fonts/b.ttf','b','font/ttf',Uint8Array.of(5,6,7,8));
 const image=row('data/img/bg.png','c','image/png',Uint8Array.of(9,10,11));
 const css='@font-face{font-family:"A";src:url("data/fonts/missing.ttf") format("truetype"),url("data/fonts/a.ttf"),url("data/fonts/b.ttf")}'
  +'@font-face{font-family:"B";src:local("X"),url("data/fonts/a.ttf")}'
  +'.x{background:url(data/img/bg.png)} .y{background:url(data/img/missing.png)}';
 const {local,loads}=localFor([a,b,image]),resolver=resolverFor([a,b,image]);
 assert.deepEqual(collectCasCssResources(css,'tyrano/font.css',resolver,{fonts:true,images:true}).map(item=>item.path),
  ['data/fonts/a.ttf','data/img/bg.png']);
 assert.deepEqual(collectCasCssResources(css,'tyrano/font.css',resolver,{fonts:true,images:false}).map(item=>item.path),
  ['data/fonts/a.ttf']);
 assert.deepEqual(collectCasCssResources(css,'tyrano/font.css',resolver,{fonts:false,images:true}).map(item=>item.path),
  ['data/img/bg.png']);
 assert.deepEqual(collectCasCssResources(css,'tyrano/font.css',resolver,{all:true}).map(item=>item.path),
  ['data/fonts/a.ttf','data/fonts/b.ttf','data/img/bg.png']);
 for(const item of collectCasCssResources(css,'tyrano/font.css',resolver,{fonts:true,images:true})){
  await local.prepare(item.url);
  assert.match(local.resolve(item.path),/^blob:local\//);
 }
 assert.deepEqual(loads.sort(),[a.sha256,image.sha256].sort());
 local.close();
});

test('临时 Blob URL 可释放，清单映射 URL 在运行区关闭前保持有效',async ()=>{
 const asset=row('data/movie/op.webm','v','video/webm',Uint8Array.of(1,2,3,4));
 const {local,revoked}=localFor([asset]);
 await local.prepare(asset.path);
 const mapped=local.resolve(asset.path),temporary=local.createURL(new Blob([Uint8Array.of(9)],{type:'video/webm'}));
 local.revokeURL(temporary);
 assert.deepEqual(revoked,[temporary]);
 local.revokeURL(mapped);
 assert.deepEqual(revoked,[temporary]);
 assert.equal(local.resolve(asset.path),mapped);
 local.close();
 assert.deepEqual(revoked,[temporary,mapped]);
 const runtime=await readFile(new URL('../runtime/player/runtime.mjs',import.meta.url),'utf8');
 assert.match(runtime,/URL\.revokeObjectURL=localResources\.revokeURL/);
});

class FakeXHR{
 constructor(){this.events=[];this.headers=[];this.readyState=0;this.responseType='';this.timeout=0}
 open(method,url,async=true,...rest){this.events.push(['open',method,url,async,...rest]);this.readyState=1;this.responseType='';this.timeout=0}
 setRequestHeader(name,value){this.headers.push([name,value])}
 send(body){if(this.readyState!==1)throw new DOMException('The object is in an invalid state.','InvalidStateError');this.events.push(['send',body]);this.readyState=2}
 abort(){this.events.push(['abort']);this.readyState=0}
}

test('XHR 异步请求先准备公共资源，再以 Blob 地址重开并保留头部、类型、超时和取消',async ()=>{
 const font=row('data/fonts/a.ttf','d','font/ttf',Uint8Array.of(1,2,3,4));
 const image=row('data/img/bg.png','e','image/png',Uint8Array.of(5,6,7));
 const other=row('data/fonts/b.ttf','f','font/ttf',Uint8Array.of(8,9));
 const {local,loads}=localFor([font,image,other]);
 const win={XMLHttpRequest:class extends FakeXHR{},AbortController,DOMException};
 assert.equal(installPreparedXHR(win,{resolve:local.resolve,prepare:local.prepare,has:local.has}),true);
 const xhr=new win.XMLHttpRequest();
 xhr.open('GET',font.path,true);
 assert.deepEqual(xhr.events[0],['open','GET',font.url,true]);
 xhr.responseType='arraybuffer';xhr.timeout=4321;xhr.setRequestHeader('X-Test','1');
 xhr.send(null);
 assert.equal(xhr.events.length,1);
 await flush();
 assert.equal(xhr.events.length,3);
 assert.equal(xhr.events[1][0],'open');assert.match(xhr.events[1][2],/^blob:local\//);
 assert.equal(xhr.events[1][2],local.resolve(font.path));
 assert.deepEqual(xhr.events[2],['send',null]);
 assert.equal(xhr.responseType,'arraybuffer');assert.equal(xhr.timeout,4321);
 assert.deepEqual(xhr.headers,[['X-Test','1'],['X-Test','1']]);
 assert.deepEqual(loads,[font.sha256]);

 await local.prepare(image.path);
 const preparedLoads=loads.length,prepared=new win.XMLHttpRequest();
 prepared.open('GET',image.path,true);
 assert.match(prepared.events[0][2],/^blob:local\//);
 prepared.send(null);
 assert.deepEqual(prepared.events.at(-1),['send',null]);
 assert.equal(loads.length,preparedLoads);

 const sync=new win.XMLHttpRequest();
 sync.open('GET',other.path,false);
 sync.send(null);
 assert.deepEqual(sync.events[0],['open','GET',other.url,false]);
 assert.deepEqual(sync.events[1],['send',null]);
 assert.equal(loads.length,preparedLoads);
 local.close();

 let release;
 const gate=new Promise(resolve=>{release=resolve});
 const fake={XMLHttpRequest:class extends FakeXHR{},AbortController,DOMException},preparedCalls=[];
 assert.equal(installPreparedXHR(fake,{resolve:value=>value,prepare:async()=>{preparedCalls.push('prepare');await gate},has:()=>false}),true);
 const aborted=new fake.XMLHttpRequest();
 aborted.open('GET',origin+'/'+'9'.repeat(64)+'.bin',true);
 aborted.send(null);
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(preparedCalls,['prepare']);
 aborted.abort();
 release();await flush();
 assert.deepEqual(aborted.events.map(event=>event[0]),['open','abort']);
 assert.throws(()=>{aborted.send(null)},/InvalidStateError/);

 const pendingWin={XMLHttpRequest:class extends FakeXHR{},AbortController,DOMException};
 installPreparedXHR(pendingWin,{resolve:value=>value,prepare:()=>new Promise(()=>{}),has:()=>false});
 const doubled=new pendingWin.XMLHttpRequest();
 doubled.open('GET',origin+'/'+'8'.repeat(64)+'.bin',true);
 doubled.send(null);
 assert.throws(()=>doubled.send(null),error=>error.name==='InvalidStateError');

 const failedWin={XMLHttpRequest:class extends FakeXHR{},AbortController,DOMException};
 installPreparedXHR(failedWin,{resolve:value=>value,prepare:async()=>{throw Error('NETWORK')},has:()=>false});
 const failed=new failedWin.XMLHttpRequest();
 failed.open('GET',origin+'/'+'7'.repeat(64)+'.bin',true);
 failed.send(null);
 await flush();
 assert.deepEqual(failed.events.map(event=>event[0]),['open','send']);
});

function deferredFixture(prepareOverride){
 const calls=[],prepared=new Set();
 const resolve=value=>{
  const text=String(value);
  if(!text||/^(?:data:|blob:|#)/i.test(text))return text;
  return prepared.has(text)?'blob:'+text:'https://objects.wvn.invalid/'+text;
 };
 const prepare=prepareOverride??(async value=>{calls.push(value);await Promise.resolve();prepared.add(value)});
 class Element{
  constructor(){this.attrs=new Map();this.events=[]}
  getAttribute(name){const key=String(name).toLowerCase();return this.attrs.has(key)?this.attrs.get(key):null}
  setAttribute(name,value){this.attrs.set(String(name).toLowerCase(),String(value))}
  removeAttribute(name){this.attrs.delete(String(name).toLowerCase())}
  hasAttribute(name){return this.attrs.has(String(name).toLowerCase())}
  dispatchEvent(event){this.events.push(event);if(event.type==='error')this.onerror?.(event);if(event.type==='load')this.onload?.(event);return true}
 }
 class Image extends Element{
  constructor(){super();this._src='';this._complete=true;this._naturalWidth=0;this._naturalHeight=0;this._currentSrc='';this.nativeSets=0;this.decodeCalls=0}
 }
 Object.defineProperties(Image.prototype,{
  src:{configurable:true,enumerable:true,get(){return this._src},set(value){this._src=String(value);this._complete=false;this._naturalWidth=0;this._currentSrc=String(value);this.nativeSets++;queueMicrotask(()=>{if(this._src!==String(value))return;this._complete=true;this._naturalWidth=1;this._naturalHeight=1;this.dispatchEvent({type:'load'})})}},
  srcset:{configurable:true,enumerable:true,get(){return this._srcset??''},set(value){this._srcset=String(value);this._complete=false;this.nativeSets++;queueMicrotask(()=>{this._complete=true;this._naturalWidth=1;this.dispatchEvent({type:'load'})})}},
  complete:{configurable:true,get(){return this._complete}},
  naturalWidth:{configurable:true,get(){return this._naturalWidth}},
  naturalHeight:{configurable:true,get(){return this._naturalHeight}},
  currentSrc:{configurable:true,get(){return this._currentSrc}},
  decode:{configurable:true,writable:true,value:async function(){this.decodeCalls++;return 'decoded'}}
 });
 class Media extends Element{
  constructor(){super();this._src='';this.nativeSets=0;this.plays=0;this.pauses=0;this.loads=0}
 }
 Object.defineProperties(Media.prototype,{
  src:{configurable:true,get(){return this._src},set(value){this._src=String(value);this.nativeSets++}},
  play:{configurable:true,writable:true,value:function(){this.plays++;return Promise.resolve('played')}},
  pause:{configurable:true,writable:true,value:function(){this.pauses++}},
  load:{configurable:true,writable:true,value:function(){this.loads++}}
 });
 const win={HTMLImageElement:Image,HTMLMediaElement:Media,AbortController,DOMException,Event};
 const deferred=createDeferredResources(win,{
  resolve,prepare,
  mapSrcset:value=>String(value).split(',').map(item=>item.trim()).filter(Boolean).map(item=>resolve(item)).join(', '),
  srcsetSources:value=>String(value).split(',').map(item=>item.trim()).filter(Boolean),
  getAttribute:(node,name)=>node.getAttribute(name),
  removeAttribute:(node,name)=>node.removeAttribute(name)
 });
 return {win,deferred,resolve,prepare,calls,prepared};
}

test('直接 Image.src 异步准备后以 Blob 加载，保留 src/complete/naturalWidth/onload 语义',async ()=>{
 const {win,deferred,prepared,calls}=deferredFixture();
 const img=new win.HTMLImageElement(),snapshots=[];
 img.onload=()=>snapshots.push({src:img.src,complete:img.complete,naturalWidth:img.naturalWidth,naturalHeight:img.naturalHeight,currentSrc:img.currentSrc});
 img.onerror=()=>snapshots.push({error:true});
 img.src='texture.png';
 assert.equal(img.src,'https://objects.wvn.invalid/texture.png');
 assert.equal(img.complete,false);
 assert.equal(img.naturalWidth,0);
 assert.equal(img.currentSrc,'');
 assert.equal(img.nativeSets,0);
 const decoded=img.decode();
 await flush();
 assert.deepEqual(calls,['texture.png']);
 assert.equal(img.src,'blob:texture.png');
 assert.equal(img.complete,true);
 assert.equal(img.naturalWidth,1);
 assert.equal(img.naturalHeight,1);
 assert.equal(img.currentSrc,'blob:texture.png');
 assert.equal(img.nativeSets,1);
 assert.equal(await decoded,'decoded');
 assert.deepEqual(snapshots,[{src:'blob:texture.png',complete:true,naturalWidth:1,naturalHeight:1,currentSrc:'blob:texture.png'}]);

 prepared.add('ready.png');
 const ready=new win.HTMLImageElement();
 ready.src='ready.png';
 assert.equal(ready.src,'blob:ready.png');
 assert.equal(ready.nativeSets,1);
 assert.equal(calls.length,1);
 const data=new win.HTMLImageElement();
 data.src='data:image/png;base64,AA';
 assert.equal(data.src,'data:image/png;base64,AA');
 assert.equal(data.nativeSets,1);
 const swap=new win.HTMLImageElement();let swapError=false;swap.onerror=()=>{swapError=true};
 swap.src='pending.png';
 assert.equal(swap.src,'https://objects.wvn.invalid/pending.png');
 swap.src='data:image/png;base64,BB';
 assert.equal(swap.src,'data:image/png;base64,BB');
 await flush();
 assert.equal(swap.src,'data:image/png;base64,BB');
 assert.equal(swapError,false);

 const responsive=new win.HTMLImageElement();
 responsive.srcset='a.png, b.png';
 assert.equal(responsive.srcset,'https://objects.wvn.invalid/a.png, https://objects.wvn.invalid/b.png');
 assert.equal(responsive.complete,false);
 await flush();
 assert.equal(responsive.srcset,'blob:a.png, blob:b.png');
 assert.equal(responsive.nativeSets,1);
});

test('直接 Image.src 准备失败触发 error，complete/naturalWidth 保持失败语义；替换源会中止旧准备',async ()=>{
 const failed=deferredFixture(async value=>{await Promise.resolve();throw Error(value==='bad.png'?'OBJECT_INTEGRITY':'OTHER')});
 const bad=new failed.win.HTMLImageElement();let error=null;
 bad.onerror=()=>{error={complete:bad.complete,naturalWidth:bad.naturalWidth,src:bad.src,currentSrc:bad.currentSrc}};
 bad.src='bad.png';
 assert.equal(bad.complete,false);
 await flush();
 assert.deepEqual(error,{complete:true,naturalWidth:0,src:'https://objects.wvn.invalid/bad.png',currentSrc:'https://objects.wvn.invalid/bad.png'});
 assert.equal(bad.nativeSets,0);
 assert.equal(bad.complete,true);

 const gates=[],aborted=[];
 let fixture;
 const prepare=(value,signal)=>new Promise((resolvePromise,reject)=>{
  gates.push(value);
  signal?.addEventListener('abort',()=>{aborted.push(value);reject(signal.reason)},{once:true});
  if(value==='fast.png'){fixture.prepared.add(value);resolvePromise()}
  else gates.push({value,resolvePromise});
 });
 fixture=deferredFixture(prepare);
 const {win}=fixture;
 const img=new win.HTMLImageElement();let errored=false;img.onerror=()=>{errored=true};
 img.src='slow.png';
 await flush();
 img.src='fast.png';
 await flush();
 assert.deepEqual(aborted,['slow.png']);
 assert.equal(img.src,'blob:fast.png');
 assert.equal(img.nativeSets,1);
 assert.equal(errored,false);
});

test('直接 Media.src 异步准备后播放与 load，pause 可中断等待',async ()=>{
 const {win,calls}=deferredFixture();
 const audio=new win.HTMLMediaElement();
 audio.src='bgm.ogg';
 assert.equal(audio.src,'https://objects.wvn.invalid/bgm.ogg');
 assert.equal(audio.nativeSets,0);
 const playing=audio.play();
 audio.load();
 assert.equal(audio.plays,0);
 assert.equal(audio.loads,0);
 await flush();
 assert.deepEqual(calls,['bgm.ogg']);
 assert.equal(audio.src,'blob:bgm.ogg');
 assert.equal(audio.nativeSets,1);
 assert.equal(audio.loads,1);
 assert.equal(await playing,'played');
 assert.equal(audio.plays,1);

 const paused=new win.HTMLMediaElement();
 paused.src='other.ogg';
 const interrupted=paused.play(),rejected=assert.rejects(interrupted,error=>error.name==='AbortError');
 paused.pause();
 await flush();
 await rejected;
 assert.equal(paused.plays,0);
 assert.equal(paused.pauses,1);
});

test('属性路径复用异步准备，pending 值对 getAttribute/hasAttribute 可见，失败后可清理',async ()=>{
 const {win,deferred}=deferredFixture();
 const node=new win.HTMLImageElement(),applied=[];
 assert.equal(deferred.deferAttribute(node,'src','texture.png','https://objects.wvn.invalid/texture.png',target=>applied.push(target)),true);
 assert.equal(deferred.pendingValue(node,'src'),'https://objects.wvn.invalid/texture.png');
 assert.equal(deferred.hasPending(node,'src'),true);
 await flush();
 assert.deepEqual(applied,['blob:texture.png']);
 assert.equal(deferred.pendingValue(node,'src'),undefined);
 assert.equal(deferred.hasPending(node,'src'),false);

 const srcsetNode=new win.HTMLImageElement(),srcsetApplied=[];
 deferred.deferAttribute(srcsetNode,'srcset','a.png, b.png','mapped',target=>srcsetApplied.push(target));
 await flush();
 assert.deepEqual(srcsetApplied,['blob:a.png, blob:b.png']);
 assert.equal(deferred.pendingValue(srcsetNode,'srcset'),undefined);

 const replaced=new win.HTMLImageElement(),replacedApplied=[];
 assert.equal(deferred.deferAttribute(replaced,'src','pending.png','https://objects.wvn.invalid/pending.png',target=>replacedApplied.push(target)),true);
 assert.equal(deferred.deferAttribute(replaced,'src','data:image/png;base64,AA','data:image/png;base64,AA',target=>replacedApplied.push(target)),false);
 assert.equal(deferred.pendingValue(replaced,'src'),undefined);
 await flush();
 assert.deepEqual(replacedApplied,[]);

 const failing=deferredFixture(async()=>{throw Error('OBJECT_INTEGRITY')});
 const broken=new failing.win.HTMLImageElement();let errored=0;
 broken.onerror=()=>{errored++};
 failing.deferred.deferAttribute(broken,'src','bad.png','https://objects.wvn.invalid/bad.png',()=>{});
 await flush();
 assert.equal(errored,1);
 assert.equal(failing.deferred.pendingValue(broken,'src'),'https://objects.wvn.invalid/bad.png');
 failing.deferred.clearPending(broken,'src');
 assert.equal(failing.deferred.pendingValue(broken,'src'),undefined);
});

function tyranoFixture(){
 const calls=[];
 const kag={
  preload(...args){calls.push(['preload',args[0]])},
  html(view){calls.push(['html',view])},
  tag:{
   image:{start(pm){calls.push(['image',pm.storage])}},
   bg:{start(pm){calls.push(['bg',pm.storage])}},
   button:{start(pm){calls.push(['button',pm.graphic])}},
   glink:{start(pm){calls.push(['glink',pm.graphic])}},
   playbgm:{play(pm){calls.push(['playbgm',pm.storage])}},
   position:{start(pm){calls.push(['position',pm.frame])}},
   movie:{start(pm){calls.push(['movie',pm.storage])}},
   loadjs:{start(pm){calls.push(['loadjs',pm.storage])}}
  },
  menu:{
   getSaveData(){return {data:[{layer:{layer_free:'<img src="data/bgimage/title.png">'}}]}},
   loadGame(slot){calls.push(['loadGame',slot])}
  }
 };
 const win={$:{},jQuery:undefined,tyrano:{plugin:{kag}},AbortController};
 win.$.loadText=(...args)=>calls.push(['loadText',args[0]]);
 win.$.getStorage=()=>null;
 return {win,calls};
}

test('Tyrano 非 v49795 版本在原生加载前准备预载、标签、脚本、模板与存档层资源',async ()=>{
 for(const id of ['tyrano-v36554-1','tyrano-v33206-2']){
  const {win,calls}=tyranoFixture(),sequence=[],failures=[];
  const prepare=async path=>{
   sequence.push('prepare:'+path);
   if(path.includes('missing'))throw Error('Unregistered resource: '+path);
   if(path.includes('bad'))throw Error('OBJECT_INTEGRITY');
  };
  installTyranoResourcePreparation(win,id,prepare,error=>failures.push(error),{
   prepareMarkup:async html=>{sequence.push('markup:'+html);calls.push(['markup',html])}
  });
  win.$.loadText('data/scenario/title.ks',()=>{});
  win.tyrano.plugin.kag.preload('data/bgimage/title.png');
  win.tyrano.plugin.kag.preload('data/fgimage/missing.png');
  win.tyrano.plugin.kag.preload('data/fgimage/bad.png');
  win.tyrano.plugin.kag.tag.image.start({storage:'title.png'});
  win.tyrano.plugin.kag.tag.bg.start({storage:'title.png'});
  win.tyrano.plugin.kag.tag.button.start({graphic:'btn.png'});
  win.tyrano.plugin.kag.tag.glink.start({graphic:'link.png'});
  win.tyrano.plugin.kag.tag.playbgm.play({storage:'bgm.ogg'});
  win.tyrano.plugin.kag.tag.position.start({frame:'frame.png'});
  win.tyrano.plugin.kag.tag.movie.start({storage:'open.mp4'});
  win.tyrano.plugin.kag.tag.loadjs.start({storage:'plugin.js'});
  win.tyrano.plugin.kag.html('menu');
  win.tyrano.plugin.kag.menu.loadGame(0);
  await flush();
  for(const path of ['data/scenario/title.ks','data/bgimage/title.png','./data/bgimage/title.png','./data/image/btn.png','./data/image/link.png','./data/bgm/bgm.ogg','./data/image/frame.png','./data/video/open.mp4','./data/others/plugin.js','tyrano/images/system/menu_button_close.png']){
   assert(sequence.includes('prepare:'+path),id+' 未准备 '+path);
  }
  assert(sequence.includes('markup:<img src="data/bgimage/title.png">'));
  assert(sequence.indexOf('prepare:data/scenario/title.ks')<sequence.indexOf('prepare:data/bgimage/title.png'));
  assert(calls.some(call=>call[0]==='loadText'&&call[1]==='data/scenario/title.ks'));
  assert(calls.some(call=>call[0]==='image'&&call[1]==='title.png'));
  assert(calls.some(call=>call[0]==='bg'&&call[1]==='title.png'));
  assert(calls.some(call=>call[0]==='playbgm'&&call[1]==='bgm.ogg'));
  assert(calls.some(call=>call[0]==='loadjs'&&call[1]==='plugin.js'));
  assert(calls.some(call=>call[0]==='html'&&call[1]==='menu'));
  assert(calls.some(call=>call[0]==='loadGame'&&call[1]===0));
  assert(calls.some(call=>call[0]==='preload'&&call[1]==='data/fgimage/missing.png'));
  assert(!calls.some(call=>call[0]==='preload'&&call[1]==='data/fgimage/bad.png'));
  assert.deepEqual(failures.map(error=>error.message),['OBJECT_INTEGRITY']);
 }
});

test('Tyrano 固定启动资源缺失登记时保持启动，不把可选探测变成失败',async ()=>{
 for(const id of ['tyrano-v36554-1','tyrano-v33206-2']){
  const {win}=tyranoFixture(),prepared=[],failures=[];
  await installTyranoResourcePreparation(win,id,async path=>{
   prepared.push(path);
   if(path.includes('silent'))throw Error('Unregistered resource: '+path);
  },error=>failures.push(error),{startup:true});
  assert.equal(prepared.length,4);
  assert.deepEqual(failures,[]);
 }
});

class EventXHR {
 constructor(){this.listeners=[];this.events=[];this.readyState=0;this.responseType='';this.timeout=0;this.status=0;this.withCredentials=false;this.sent=false}
 addEventListener(type,fn,capture=false){this.listeners.push({type,fn,capture:!!capture})}
 removeEventListener(type,fn,capture=false){const index=this.listeners.findIndex(item=>item.type===type&&item.fn===fn&&item.capture===!!capture);if(index>=0)this.listeners.splice(index,1)}
 dispatchEvent(event){
  event.target=this;event._stopped=false;event.stopImmediatePropagation=function(){this._stopped=true};event.stopPropagation=function(){};
  const list=[...this.listeners].filter(item=>item.type===event.type).sort((a,b)=>Number(b.capture)-Number(a.capture));
  for(const item of list){if(event._stopped)break;item.fn.call(this,event)}
  return true;
 }
 open(method,url,async=true,...rest){this.events.push(['open',method,url]);this.readyState=1;this.responseType='';this.timeout=0;this.sent=false;this.url=url;this.method=method}
 setRequestHeader(name,value){this.events.push(['header',name,value])}
 send(body){
  if(this.readyState!==1)throw new DOMException('The object is in an invalid state.','InvalidStateError');
  this.sent=true;this.readyState=2;this.events.push(['send',this.url]);
  queueMicrotask(()=>{
   if(this.readyState===0)return;
   this.dispatchEvent(new FakeEvent('loadstart'));this.dispatchEvent(new FakeEvent('progress'));
   if(this.readyState===0)return;
   this.status=200;this.response=new ArrayBuffer(2);this.readyState=4;
   this.dispatchEvent(new FakeEvent('load'));this.dispatchEvent(new FakeEvent('loadend'));
  });
 }
 abort(){this.events.push(['abort']);this.readyState=0;if(this.sent){this.sent=false;this.dispatchEvent(new FakeEvent('abort'));this.dispatchEvent(new FakeEvent('loadend'))}}
}
class FakeEvent { constructor(type){this.type=type;this.defaultPrevented=false} stopImmediatePropagation(){this._stopped=true} stopPropagation(){} }
const eventWin=()=>({XMLHttpRequest:class extends EventXHR{},AbortController,DOMException,Event:FakeEvent});

test('准备阶段超过原生 XHR 空闲时限时不误触发 abort，准备完成后正常发送',async ()=>{
 const win=eventWin();let release;const gate=new Promise(resolve=>{release=resolve});let prepares=0;
 assert.equal(installPreparedXHR(win,{resolve:value=>value,prepare:async()=>{prepares++;await gate},has:()=>false,timeoutMs:0}),true);
 installResilientXHR(win,()=>true,{idleMs:20,retries:1});
 const xhr=new win.XMLHttpRequest(),seen=[];
 xhr.addEventListener('load',()=>seen.push('load'));xhr.addEventListener('error',()=>seen.push('error'));xhr.addEventListener('abort',()=>seen.push('abort'));
 xhr.open('GET','resource.bin',true);xhr.responseType='arraybuffer';xhr.send(null);
 await new Promise(resolve=>setTimeout(resolve,50));
 assert.equal(prepares,1);
 assert.equal(xhr.events.some(event=>event[0]==='send'),false);
 assert.equal(xhr.events.some(event=>event[0]==='abort'),false);
 release();await flush();await new Promise(resolve=>setTimeout(resolve,5));
 assert.equal(xhr.events.some(event=>event[0]==='send'),true);
 assert.deepEqual(seen,['load']);
});

test('准备阶段取消或自身超时会结算 XHR 事件',async ()=>{
 const cancelled=eventWin();installPreparedXHR(cancelled,{resolve:value=>value,prepare:()=>new Promise(()=>{}),has:()=>false,timeoutMs:0});
 const aborted=new cancelled.XMLHttpRequest(),abortEvents=[];
 aborted.addEventListener('abort',()=>abortEvents.push('abort'));aborted.addEventListener('loadend',()=>abortEvents.push('loadend'));
 aborted.open('GET','slow.bin',true);aborted.send(null);aborted.abort();
 assert.deepEqual(abortEvents,['abort','loadend']);

 const timed=eventWin();installPreparedXHR(timed,{resolve:value=>value,prepare:()=>new Promise(()=>{}),has:()=>false,timeoutMs:15});
 const slow=new timed.XMLHttpRequest(),timeoutEvents=[];
 slow.addEventListener('timeout',()=>timeoutEvents.push('timeout'));slow.addEventListener('loadend',()=>timeoutEvents.push('loadend'));
 slow.open('GET','slow.bin',true);slow.send(null);
 await new Promise(resolve=>setTimeout(resolve,40));
 assert.deepEqual(timeoutEvents,['timeout','loadend']);
});

test('样式表相对路径按样式表目录解析，不被根目录同名资源遮蔽',async ()=>{
 const sha=value=>value.repeat(64);
 const manifest={schema:1,delivery:'cas',pilot:'demo',versionId:'legacy-'+'a'.repeat(24),inventorySha256:sha('1'),resourceOrigin:origin,
  engineResources:{id:'engine',files:[]},resources:[
   {path:'images/button.png',key:'root-img',sha256:sha('2'),url:origin+'/'+sha('2')+'.bin',bytes:10,contentType:'image/png'},
   {path:'tyrano/images/button.png',key:'nested-img',sha256:sha('3'),url:origin+'/'+sha('3')+'.bin',bytes:11,contentType:'image/png'},
   {path:'imports/a.css',key:'root-css',sha256:sha('4'),url:origin+'/'+sha('4')+'.bin',bytes:12,contentType:'text/css'},
   {path:'tyrano/imports/a.css',key:'nested-css',sha256:sha('5'),url:origin+'/'+sha('5')+'.bin',bytes:13,contentType:'text/css'},
  ]};
 const resolver=createCasResolver(manifest,{id:'demo',versionId:manifest.versionId},{mainOrigin:'https://host.example'});
 assert.equal(resolver.path('images/button.png','tyrano/menu.css'),'tyrano/images/button.png');
 assert.equal(resolver.path('images/button.png'),'images/button.png');
 assert.match(resolver.url('images/button.png','tyrano/menu.css'),new RegExp(sha('3')));
 assert.match(resolver.url('images/button.png'),new RegExp(sha('2')));
 const rewritten=rewriteCasCssUrls('a{background:url(images/button.png)}','tyrano/menu.css',resolver);
 assert.match(rewritten,new RegExp(sha('3')));
 assert.doesNotMatch(rewritten,new RegExp(sha('2')));
 assert.equal(resolver.row('imports/a.css','tyrano/menu.css').path,'tyrano/imports/a.css');
 let importedPath;
 const css=await rewriteCasCss('@import "imports/a.css";','tyrano/menu.css',resolver,async path=>{importedPath=path;return '.x{color:red}'});
 assert.equal(importedPath,'tyrano/imports/a.css');
 assert.match(css,/\.x\{color:red\}/);
});
