import {installEmptyTextureGuard} from './empty-texture.mjs';
import {ninninInput} from './ninnin-input.mjs';
import {createCasResolver,decodeRuntimeCasManifest} from './cas-resources.mjs';
import {installContentVisibility} from './content-visibility.mjs';
import {installCasBrowser} from './cas-dom.mjs';
import {prepareWebgalResolver,installWebgalProbeFallback} from './webgal-artemis.mjs';
import {installWebgalShaderCompatibility} from './webgal-shaders.mjs';
import {runtimeResourceOrigin,verifyDirectEngine} from './resource-location.mjs';
import {createResilientFetch,installResilientXHR} from './resource-download.mjs';
import {createResourceReporter} from '../ons/resource-loading.mjs';
import {createLoadingReporter,observeStartupRequests} from '../ons/loading.mjs';
import {createEmscriptenDriver,engineResourcesForSession,resolveEngineResource} from './emscripten.mjs';

import {validateSnapshot} from '../ons/protocol.mjs';
import {installNativeInput} from './native-input.mjs';
import {installRenpyResourcePreparation,prepareRenpyVideoRuntime,prepareAuditedRenpySaveState} from './renpy-resources.mjs';
import {prepareRenpyAudio,prepareRenpyAudioAtNamespace} from './renpy-audio.mjs';
import {installRenpyGameZipUnpack} from './renpy-unpack.mjs';
import {prepareRenpyStartup,RENPY_COMMON_PRECOMPILED_MARKER} from './renpy-startup.mjs';
import {applyRenpyCompileCache,collectRenpyCompileCache} from './renpy-compile-cache.mjs';
import {installTyranoViewportCompatibility,createMemoryStorage,storageSnapshot,restoreStorage,installMemoryPersistence,sandboxThumbnail,installAnonymousMedia,requestNativeMenu,installTyranoLoadCompatibility,installTyranoAudioCompatibility,installTyranoLayerSerialization,installTyranoResourcePreparation,selectTyranoAudioSource,waitForTyranoReady,memoizePublicBinaryLoader} from './adapters.mjs';
const origin=new URL(location.href).origin,id=new URL(location.href).searchParams.get('pilot');
let initialized=false;
addEventListener('message',async function initialize(event){
  const init=event.data,entry=init?.entry;
  if(initialized||event.source!==parent||parent===window||event.origin!==origin||init?.type!=='WG_ONS_INIT'||init.pilot!==id||!/^[a-f0-9-]{36}$/.test(init.nonce)||event.ports.length!==1||!entry?.runtimeKind||entry.id!==id)return;
  initialized=true;removeEventListener('message',initialize);
  const port=event.ports[0],nonce=init.nonce;let seq=0,queue=Promise.resolve(),capture,failed=false;
  const resourcePort=init.resourceBroker?(await import('./resource-port.mjs')).createResourcePort(port,{pilot:id,nonce}):null;
  const acknowledgements=new Map(),send=message=>port.postMessage({...message,pilot:id,nonce});
  const status=message=>send({type:'status',message:String(message).slice(0,500)});
  const contentVisibility=installContentVisibility(window);
  let transferAt=0,localResources,cacheInitError,cacheClosed=false;const pendingCacheFiles=[],cacheEnabled=Object.hasOwn(init,'resourceFiles');
  const resources=createResourceReporter(send),loading=createLoadingReporter(send);let stopObserving=()=>{};loading.phase('connecting');
  function persist(files,requestId){
    // Serialize snapshots, retaining the bytes as they were at the native fsync.
    const snapshot=validateSnapshot({schema:1,pilot:id,files},id);
    const operation=queue.then(()=>new Promise((resolve,reject)=>{
      const number=++seq,timer=setTimeout(()=>{acknowledgements.delete(number);reject(Error('本机存档确认超时'))},28000);
      acknowledgements.set(number,{resolve,reject,timer});send({type:'snapshot',seq:number,snapshot,requestId});
    }));
    queue=operation.catch(error=>{failed=true;status('保存失败：'+error.message)});return operation;
  }
  port.onmessage=({data})=>{
    if(!data||data.nonce!==nonce||data.pilot!==id)return;if(data.type==='content-visibility'&&typeof data.visible==='boolean'){void contentVisibility.setVisible(data.visible);return;}if(resourcePort?.receive(data))return;
    if(data.type==='cache-files'){
      if(!cacheEnabled||cacheClosed)return;
      try{if(!Array.isArray(data.files)||data.files.length>128)throw Error('Invalid local resource batch');if(localResources){for(const file of data.files)localResources.put(file)}else{if(pendingCacheFiles.length+data.files.length>4096)throw Error('Local resource initialization queue full');pendingCacheFiles.push(...data.files)}}catch(error){if(!localResources)cacheInitError=error;status('资源缓存回执无效：'+error.message)}return;
    }
    if(data.type==='ack'){
      const ack=acknowledgements.get(data.seq);if(!ack)return;clearTimeout(ack.timer);acknowledgements.delete(data.seq);
      if(data.ok){failed=false;ack.resolve();status('本机存档已保留')}else ack.reject(Error('存档写入失败，请保留页面并导出备份'));
    }else if(data.type==='snapshot'&&/^[a-f0-9-]{36}$/.test(data.requestId)){
      try{if(!capture)throw Error('引擎存档尚未就绪');void persist(capture(),data.requestId).catch(()=>{})}catch(e){status(e.message)}
    }else if(data.type==='menu'){
      const canvas=document.getElementById('canvas')??document.body;
      void requestNativeMenu(window,entry.runtimeKind,canvas).catch(error=>status(error.message));
    }
  };
  try{
    const snapshot=validateSnapshot(init.snapshot,id);
    const base=document.createElement('base');
    base.href='https://objects.wvn.invalid/__player/resource/'+id+'/';
    document.head.prepend(base);
    const carrier=document.createElement('script');
    carrier.type='application/json';carrier.id='wg-cas-document';
    carrier.textContent=JSON.stringify(init.documentSource);
    document.body.append(carrier);
    loading.phase('restoring');
    installNativeInput(window,id,init.nativeInput);
    const casManifest=init.casManifestBytes instanceof Uint8Array||Object.prototype.toString.call(init.casManifestBytes)==='[object Uint8Array]'?decodeRuntimeCasManifest(init.casManifestBytes):init.casManifest;
    if(!casManifest)installAnonymousMedia(window);
    const assetOrigin=runtimeResourceOrigin(document.baseURI,entry,origin);
    if(assetOrigin==='https://objects.wvn.invalid'&&!casManifest)throw Error('CAS resource manifest required');
    let cas=casManifest?createCasResolver(casManifest,entry,{mainOrigin:origin,sharedEngine:entry.runtimeKind!=='RenPy'||!!init.engineRelease}):null;
    if(cas&&cacheEnabled){if(!Array.isArray(init.resourceFiles))throw Error('Invalid local resource initialization');const {createLocalResources}=await import('./local-resources.mjs');if(cacheInitError)throw cacheInitError;const core=cas;let effective=core;const delegate={...core,row:(...args)=>effective.row(...args)};localResources=createLocalResources(delegate,[...init.resourceFiles,...pendingCacheFiles],{load:resourcePort?(sha,signal)=>resourcePort.read(sha,{signal}):undefined});pendingCacheFiles.length=0;const create=localResources.createURL;window.URL.createObjectURL=create;window.URL.revokeObjectURL=localResources.revokeURL;addEventListener('pagehide',()=>{cacheClosed=true;pendingCacheFiles.length=0;resourcePort?.close();localResources.close()},{once:true});cas={...core,url:localResources.resolve,fetch:localResources.fetch,prepare:localResources.prepare,has:localResources.has,path:localResources.path,logical:localResources.logical,workerURL:localResources.workerURL,attachWorker:localResources.attachWorker,detachWorker:localResources.detachWorker};
      if(entry.sourceImport==='webgal-20261027'){effective=await prepareWebgalResolver(core,{fetcher:localResources.fetch});cas={...effective,url:localResources.resolve,fetch:localResources.fetch,prepare:localResources.prepare,has:localResources.has,path:localResources.path,logical:localResources.logical,workerURL:localResources.workerURL,attachWorker:localResources.attachWorker,detachWorker:localResources.detachWorker};}
    }
    if(entry.sourceImport==='webgal-20261027'){
      if(!cas)throw Error('WebGAL import requires CAS resources');
      if(!localResources){const manifestResolver=cas;cas=await prepareWebgalResolver(cas,{fetcher:createResilientFetch({fetcher:fetch.bind(window),allowed:value=>{try{return !!manifestResolver.row(String(value))}catch{return false}}})});}
      installWebgalShaderCompatibility(window,entry);
    }
    // 原版RenPy的载入图由还原HTML直接创建；先准备登记的小图，避免原生Image绕过按需缓存。
    if(localResources&&entry.runtimeKind==='RenPy'&&cas.files.has('web-presplash.jpg'))await localResources.prepare('web-presplash.jpg');
    const browser=cas?installCasBrowser(window,cas,{bindMovie:ninninInput(window,entry),prepareScript:localResources?.prepare,prepareFont:localResources?.prepare,prepareResource:entry.runtimeKind==='Tyrano'?localResources?.prepare:undefined,clearRenpyVideoSources:entry.runtimeKind==='RenPy'}):null;
    if(browser)await browser.restoreDocument();
    if(entry.runtimeKind==='RenPy')installEmptyTextureGuard(document.getElementById('canvas'));
    const memory=createMemoryStorage(()=>{if(entry.runtimeKind==='Tyrano')queueMicrotask(()=>{if(!failed)void persist(storageSnapshot(memory)).catch(()=>{})})});
    if(entry.runtimeKind==='Tyrano'){restoreStorage(memory,snapshot.files);capture=()=>storageSnapshot(memory)}
    Object.defineProperty(window,'localStorage',{value:memory});Object.defineProperty(window,'sessionStorage',{value:createMemoryStorage()});
    // Optional upstream PWA caching is disabled; never register a worker on the
    // credentialed site. Resources are served by the scoped read-only projection.
    Object.defineProperty(navigator,'serviceWorker',{value:undefined});
    const publicResource=resource=>{const url=new URL(typeof resource==='string'?resource:resource?.url??resource?.href,document.baseURI);if(cas){try{return !!cas.row(url.href)}catch{return false}}return url.origin===assetOrigin&&(url.pathname.startsWith('/__player/resource/'+id+'/')||url.pathname.startsWith('/__engines/resource/'))};
    const nativeFetch=fetch.bind(window),resilientFetch=createResilientFetch({fetcher:nativeFetch,allowed:publicResource});window.fetch=(resource,options)=>resilientFetch(resource,{...options,credentials:'omit'});
    installResilientXHR(window,publicResource);
    if(entry.sourceImport==='webgal-20261027')installWebgalProbeFallback(window,cas);
    stopObserving=observeStartupRequests(window,loading,resource=>{
      const url=new URL(typeof resource==='string'?resource:resource?.url??resource?.href??'',document.baseURI);
      if(cas){try{const row=cas.row(url.href);return (init.engineRelease?.files.some(file=>file.path===row.path)||Object.hasOwn(entry.engineFiles,row.path))?'engine':'game'}catch{return null}}
      if(url.origin!==assetOrigin)return null;
      if(url.pathname.startsWith('/__engines/resource/'))return 'engine';
      if(!url.pathname.startsWith('/__player/resource/'+id+'/'))return null;
      return /\/(?:renpy|artemis)(?:-pre)?\.(?:js|wasm|data)$/.test(url.pathname)?'engine':'game';
    },resources,event=>{
      if(entry.runtimeKind==='RenPy'&&event.kind==='game'&&event.progress)transferAt=Date.now();
    });
    let driver,hadPrecompiledCommon=false,hadCachedCommon=false;
    // 在 observeStartupRequests 之后包装 fetch：保留真实 game.zip 的下载进度与停滞心跳，同时并行解包并交回空 ZIP。
    if(entry.runtimeKind==='RenPy')installRenpyGameZipUnpack(window,{isGameZip:input=>{try{const raw=typeof input==='string'?input:input?.url;if(!raw)return false;if(cas)return cas.path(raw)==='game.zip';return new URL(raw,document.baseURI).pathname.endsWith('/game.zip')}catch{return false}},getFS:()=>driver?.module?.FS??window.FS,onProgress:()=>{transferAt=Date.now()}});
    if(localResources&&entry.runtimeKind==='RenPy')installRenpyResourcePreparation(window,(path,signal)=>localResources.prepare(path,signal),error=>{resources.begin().end(true);loading.fail(error.message);status('资源读取失败：'+error.message)},{allowed:publicResource,onNamespaceReady:()=>{try{if(!driver?.module)throw Error('RenPy Module is unavailable at native namespace initialization');prepareRenpyAudioAtNamespace(driver.module,entry.id,casManifest?.engineResources?.id);prepareRenpyVideoRuntime(driver.module,{id:entry.id,prepare:localResources.prepare,has:localResources.has,onFailure:error=>{resources.begin().end(true);loading.fail(error.message);status('资源读取失败：'+error.message)}})}catch(error){loading.fail(error.message);status('资源读取失败：'+error.message);throw error}}});
    const engineResources=cas?{resolve:path=>cas.url(path),path:value=>cas.path(value)}:engineResourcesForSession(init.engineRelease,entry.runtimeKind,assetOrigin);
    const engineBytes=await verifyDirectEngine(entry,init.engineRelease,assetOrigin,{resolver:cas,...(localResources?{fetcher:localResources.fetch}:{})});
    function instrument(){
      const FS=window.FS??driver.module.FS,IDBFS=window.IDBFS??driver.module.IDBFS,MEMFS=window.MEMFS??driver.module.MEMFS;
      if(!FS||!IDBFS||!MEMFS)throw Error('引擎文件系统尚未初始化');
      if(capture)return;
      capture=installMemoryPersistence({FS,IDBFS,MEMFS,mount:entry.mount,extraMount:entry.extraMount,files:snapshot.files,persist:files=>persist(files)});
      if(['Artemis','RenPy'].includes(entry.runtimeKind)&&typeof window.readAsync==='function')window.readAsync=memoizePublicBinaryLoader(window.readAsync,publicResource,{prepare:localResources?.prepare});
      loading.phase('restoring');status('存档适配已连接');
    }
    if(entry.runtimeKind!=='Tyrano'){
      driver=createEmscriptenDriver({onExit:exitCode=>send({type:'ended',exitCode}),kind:entry.runtimeKind,engineBytes,prepareFilesystem:instrument,prepareRuntime:module=>{if(entry.runtimeKind==='RenPy'){const FS=module?.FS??window.FS;try{FS?.stat(RENPY_COMMON_PRECOMPILED_MARKER);hadPrecompiledCommon=true}catch{hadPrecompiledCommon=false}}prepareRenpyAudio(module,init.engineRelease?.id);prepareRenpyStartup(module,init.engineRelease?.id??casManifest?.engineResources?.id);if(entry.runtimeKind==='RenPy'){const applied=applyRenpyCompileCache(module,init.renpyCompileCache);hadCachedCommon=applied.commonApplied>0;delete init.renpyCompileCache}},resources:engineResources,progress:event=>loading.engine(event),status:state=>{if(state==='failed')loading.fail('引擎加载失败，请取消后重试');else if(['initializing','initialized'].includes(state))loading.phase('initializing')}});
      driver.installGlobal(window);
    }
    if(entry.runtimeKind==='Tyrano')Object.defineProperty(document,'readyState',{configurable:true,get:()=>"loading"});
    const scripts=[...document.querySelectorAll('script[type="application/x-wg-script"]')];
    for(const [index,placeholder] of scripts.entries()){
      // 原生执行顺序不变，只预热后面两个小脚本；避免串行等完网络才发现下一项。
      browser?.scriptPreloads.warm(scripts.slice(index+1,index+3).map(node=>JSON.parse(node.textContent).src).filter(Boolean));
      const config=JSON.parse(placeholder.textContent),script=document.createElement('script');
      if(config.src){
        await localResources?.prepare(config.src);
        const url=new URL(config.src,document.baseURI),prefix=`${assetOrigin}/__player/resource/${id}/`;
        if(!cas&&!url.href.startsWith(prefix))throw Error('脚本路径不属于当前游戏');
        if(entry.runtimeKind!=='Tyrano'&&/\/(?:artemis|renpy)\.js$/.test(url.pathname)){
          // These audited Emscripten builds unshift preRun callbacks internally,
          // so the final array callback must install persistence first.
          driver.beforeScript();
        }
        const engineFile=cas?cas.path(config.src):url.pathname.slice(`/__player/resource/${id}/`.length);
        loading.phase('downloading','engine');
        script.src=cas?cas.url(config.src):engineResources?.files.includes(engineFile)?resolveEngineResource(engineFile,engineResources):url.href;script.crossOrigin='anonymous';
        const digest=init.engineRelease?.files.find(f=>f.path===engineFile)?.sha256??entry.engineFiles[engineFile]??cas?.row(config.src).sha256;if(digest)script.integrity='sha256-'+btoa(String.fromCharCode(...digest.match(/../g).map(h=>parseInt(h,16))));
        await new Promise((resolve,reject)=>{script.onload=()=>{
          if(entry.runtimeKind==='Tyrano'&&/\/html2canvas(?:\.min)?\.js$/i.test(url.pathname))window.html2canvas=sandboxThumbnail(()=>document.createElement('canvas'),()=>({title:entry.title,text:window.TYRANO?.kag?.stat?.current_save_str||window.TYRANO?.kag?.stat?.current_message_str||''}));
          resolve();
        };script.onerror=()=>reject(Error('游戏脚本加载失败'));placeholder.replaceWith(script)}).finally(()=>browser?.scriptPreloads.release(config.src));
      }else{script.textContent=config.body;placeholder.replaceWith(script)}
    }
    browser?.scriptPreloads.close();
    const prepareTyranoResources=({startup=false}={})=>{if(!localResources)return;const audio=new Audio();return installTyranoResourcePreparation(window,id,source=>localResources.prepare(selectTyranoAudioSource(source,cas,type=>audio.canPlayType(type))),error=>{resources.begin().end(true);loading.fail(error.message);status('资源读取失败：'+error.message)},{startup,prepareMarkup:browser.prepareMarkupResources})};
    if(entry.runtimeKind==='Tyrano'){installTyranoLoadCompatibility(window,id);if(localResources){installTyranoLayerSerialization(window,browser.serializeMarkup);installTyranoAudioCompatibility(window,id,cas);await prepareTyranoResources({startup:true})}delete document.readyState;document.dispatchEvent(new Event('DOMContentLoaded'));}
    // Tyrano entry handlers were declared after the inert document finished.
    if(typeof window.onload==='function')window.onload(new Event('load'));
    loading.phase('initializing');status('正在准备游戏；较大的作品可能需要数分钟');
    if(driver){
      await driver.waitReady(()=>driver.module.calledRun&&(document.getElementById('canvas')?.width??0)>400,{timeout:['renpy-v562-2','renpy-v3144-1'].includes(entry.id)?1800000:180000,...(entry.runtimeKind==='RenPy'?{progressAt:()=>transferAt,totalTimeout:1800000}:{})});
    }else{
      // 此版本先异步加载插件/角色定义；这些场景含标签，但尚不是可读的初始画面。
      await waitForTyranoReady(()=>window.TYRANO?.kag,{initialScenario:id==='tyrano-v49795-1'?'title.ks':undefined,initialTag:id==='tyrano-v49795-1'?'p':undefined});
      installTyranoViewportCompatibility(window,id);
      if(id==='tyrano-v18636-1')installTyranoLoadCompatibility(window,id);
      if(localResources){installTyranoLayerSerialization(window,browser.serializeMarkup);prepareTyranoResources()}
    }
    if(entry.runtimeKind==='RenPy'&&entry.id==='renpy-v3144-1'){
      const controller=new AbortController(),closed=()=>controller.abort(new DOMException('Sandbox closed','AbortError'));
      addEventListener('pagehide',closed,{once:true});
      try{await prepareAuditedRenpySaveState(window,{id:entry.id,manifest:casManifest,signal:controller.signal,execute:source=>typeof renpy_exec==='function'?renpy_exec(source):{ready:false}})}
      finally{removeEventListener('pagehide',closed)}
    }
    loading.complete();send({type:'started'});resources.activate();
    if(entry.runtimeKind==='RenPy'&&cacheEnabled){
      let cacheTimer=setTimeout(()=>{
        cacheTimer=null;
        void collectRenpyCompileCache(window,driver?.module,{needCommon:!hadPrecompiledCommon&&!hadCachedCommon,needBytecode:true}).then(payload=>{
          if(!payload||cacheClosed)return;
          const transfer=[];
          for(const key of ['commonBundle','bytecode']){
            const buf=payload[key];
            if(!buf)continue;
            const own=buf.byteOffset===0&&buf.byteLength===buf.buffer.byteLength?buf:buf.slice();
            payload[key]=own;
            transfer.push(own.buffer);
          }
          try{port.postMessage({type:'renpy-compile-cache',...payload,pilot:id,nonce},transfer)}catch{}
        }).catch(()=>{});
      },1200);
      addEventListener('pagehide',()=>{if(cacheTimer){clearTimeout(cacheTimer);cacheTimer=null}},{once:true});
    }
    status('游戏已启动；请在游戏内保存进度');
  }catch(error){cacheClosed=true;pendingCacheFiles.length=0;resourcePort?.close();localResources?.close();loading.fail(error.message);resources.close();stopObserving();status('启动失败：'+error.message);console.error('WG runtime',error)}
});
