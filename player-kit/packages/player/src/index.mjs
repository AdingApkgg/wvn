import {entryDocument} from './entry-document.mjs';
import {RateLimitError} from './public-get.mjs';
import {createSession} from './resources.mjs';
import {openLocalSaves} from './saves.mjs';
import {createCloudSession,validatePort} from './cloud.mjs';
import {abortable,check,runConcurrent} from './bytes.mjs';
import {nativeInputSpec,validatePlayerName} from '../runtime/player/native-input.mjs';
import {encodeRuntimeCasManifest} from '../runtime/player/cas-resources.mjs';
import {MAX_RENPY_CACHE_BYTES,isUint8Array} from '../runtime/player/renpy-compile-cache.mjs';
export {openReader,parseLaunch} from './resources.mjs';
export {validateSnapshot,snapshotDigest,openLocalSaves} from './saves.mjs';

// 内容只作为字符串交给隔离运行区。宿主 DOM 不解析作品 HTML。
function inertDocument(html){
  return html.replace(/<base\b[^>]*>/gi,'').replace(/<meta\b[^>]*http-equiv[^>]*>/gi,'')
    .replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi,(_,attrs,body)=>{
      const src=/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
      const value={src:src?.[1]??src?.[2]??src?.[3]??null,body:src?'':body};
      return '<script type="application/x-wg-script">'+JSON.stringify(value).replace(/</g,'\\u003c')+'</script>';
    }).replace(/<body\b([^>]*)>/i,'<div data-cas-body$1>').replace(/<\/body\s*>/i,'</div>');
}
const owners=new WeakMap();
const uuid=()=>crypto.randomUUID();
const RENPY_COMPILE_CACHE='wvn-kit-renpy-cache-v1';
export function createPlayer(container,options){
  check(container?.ownerDocument===document&&!owners.has(container),'CONTAINER_BUSY');
  const cloudPort=options.cloud;
  if(cloudPort!==undefined)validatePort(cloudPort);
  const base=new URL(options.policy.runtimeBase,location.href);
  check(base.origin===location.origin&&base.pathname.endsWith('/')&&!base.search&&!base.hash&&!base.username&&!base.password,'INVALID_RUNTIME_BASE');
  const lifetime=new AbortController(), signal=lifetime.signal;
  const listeners=new Set(),pending=new Map(),reads=new Map(),prefetched=new Map();
  let takeFirstFrame;
  let isOns=false,renpyCacheKeys=null,renpyCacheStored=false;
  let state='idle',session,storage,head,frame,port,boot,flush,closing,init,seq=0,writing=false,ackError;
  let cloud,editing=false;
  function emit(event){for(const listener of listeners)try{listener(Object.freeze(event))}catch(e){console.error('WVN listener',e)}}
  function switchTo(next){state=next;emit({type:'state',state})}
  function alive(){signal.throwIfAborted()}
  function resourceActivity(){emit({type:'resource-activity',active:reads.size})}
  function finishRead(id,controller){
    // 取消后同一编号可被复用，旧请求的 finally 不能移除新请求。
    if(reads.get(id)!==controller)return;
    reads.delete(id);
    resourceActivity();
  }
  function release(){
    lifetime.abort();boot?.reject(signal.reason);
    for(const ticket of pending.values())ticket.reject(signal.reason);
    pending.clear();
    cancelReads();
    prefetched.clear();
    port?.close();frame?.remove();session?.close();storage?.close();
    takeFirstFrame=undefined;isOns=false;renpyCacheKeys=null;renpyCacheStored=false;init=undefined;head=null;session=storage=frame=port=undefined;
    cloud=undefined;
  }
  function cancelReads(){
    if(reads.size){
      for(const read of reads.values())read.abort();
      reads.clear();
      resourceActivity();
    }
  }
  function fail(error){
    if(signal.aborted)return;
    release();switchTo('failed');
    emit({type:'error',scope:'foreground',code:String(error.message).slice(0,180),retryable:false});
  }
  function send(message){
    alive();port.postMessage({...message,pilot:init.pilot,nonce:init.nonce});
  }
  function request(timeout,code){
    let timer,resolve,reject;
    const promise=new Promise((ok,refuse)=>{resolve=ok;reject=refuse;timer=setTimeout(()=>refuse(Error(code)),timeout)});
    return {promise:promise.finally(()=>clearTimeout(timer)),resolve,reject};
  }
  function cloudEvent(result){
    if(result.status==='synced')emit({type:'saved',target:'cloud',revisionId:result.revisionId});
    if(result.status==='conflict')emit({type:'conflict',target:'cloud',conflict:result});
    if(result.status==='pending')emit({type:'error',scope:'save',code:result.code,retryable:true});
    return result;
  }
  async function importRemote(snapshot){
    const row=await storage.importSnapshot(head?.revision??0,snapshot,alive);
    alive();head=row;
  }
  async function prepare(ref,externalSignal){
    check(state==='idle','BAD_STATE');switchTo('preparing');
    const cancel=()=>lifetime.abort(externalSignal.reason);
    externalSignal?.addEventListener('abort',cancel,{once:true});
    try{
      externalSignal?.throwIfAborted();
      const s=await createSession({...options,ref,signal,progress:emit});
      if(signal.aborted){s.close();alive()}
      session=s;
      const {entry,versionId,profileKey,engineReleaseId,saveCompatibilityId}=s.version;
      const pilot=entry.id,engine=entry.runtimeKind??'ONS';
      const key={profileKey,versionId,pilotId:pilot,engineReleaseId,saveCompatibilityId};
      const db=await openLocalSaves(key);
      if(signal.aborted){db.close();alive()}
      storage=db;head=await storage.read();alive();
      if(cloudPort)cloud=createCloudSession(key,cloudPort,signal);
      const initial=cloud?await cloud.prepare(head,importRemote):null;
      alive();
      if(options.mode==='complete')await s.fill();
      const resourceFiles=[],targets=new Set(s.cas.engineResources.files.map(f=>f.sha256));
      for(const f of s.cas.ons?.files??[])if(!f.lazyload)targets.add(s.rows.get(f.path).sha256);
      const paths=s.version.startupPaths??[];
      check(Array.isArray(paths)&&paths.length<=256,'INVALID_STARTUP_PLAN');
      let plannedBytes=0;
      for(const path of paths){
        const row=s.rows.get(path);
        check(row&&(plannedBytes+=row.bytes)<=32*1024*1024,'INVALID_STARTUP_RESOURCE');
        targets.add(row.sha256);
      }
      const registered=new Set([...s.rows.values()].map(row=>row.sha256));
      // Artemis/WebGAL 的引擎与启动包登记在 entry 上，与其它准备目标一起并行读取。
      for(const files of [entry.engineFiles,entry.packageFiles]){
        if(!files||typeof files!=='object')continue;
        for(const sha256 of Object.values(files))if(registered.has(sha256))targets.add(sha256);
      }
      // Ren'Py 启动必须解包 game.zip，提前与引擎资源并行拉取；≤32MiB 直接并入预热包，大包非阻塞预取避免拖慢 iframe 启动。
      const gameZip=engine==='RenPy'?s.rows.get('game.zip'):null;
      if(gameZip&&registered.has(gameZip.sha256)&&!targets.has(gameZip.sha256)){
        if(gameZip.bytes<=32*1024*1024)targets.add(gameZip.sha256);
        else{
          const prefetchSha=gameZip.sha256;
          const job=s.byDigest(prefetchSha,signal);
          prefetched.set(prefetchSha,job);
          job.catch(()=>{if(prefetched.get(prefetchSha)===job)prefetched.delete(prefetchSha)});
        }
      }
      const targetShas=[...targets].filter(sha256=>registered.has(sha256));
      let renpyCompileCachePromise=null;
      if(engine==='RenPy'&&globalThis.caches&&options.policy.cache!==false){
        renpyCacheKeys={
          common:'/.wvn-kit/renpy-cache/v1/common/'+encodeURIComponent(engineReleaseId),
          bytecode:gameZip?'/.wvn-kit/renpy-cache/v1/bytecode/'+encodeURIComponent(engineReleaseId)+'/'+gameZip.sha256:null,
        };
        renpyCompileCachePromise=(async()=>{
          try{
            const cache=await caches.open(RENPY_COMPILE_CACHE);
            const readOne=async key=>{
              if(!key)return undefined;
              const res=await cache.match(new URL(key,base).href);
              if(!res)return undefined;
              const buf=new Uint8Array(await res.arrayBuffer());
              return buf.byteLength>0&&buf.byteLength<=MAX_RENPY_CACHE_BYTES?buf:undefined;
            };
            const [commonBundle,bytecode]=await Promise.all([readOne(renpyCacheKeys.common),readOne(renpyCacheKeys.bytecode)]);
            if(!commonBundle&&!bytecode)return undefined;
            return {...(commonBundle?{commonBundle}:{}),...(bytecode?{bytecode}:{})};
          }catch{return undefined}
        })();
      }
      const requiredStart=performance.now();
      const loading=runConcurrent(targetShas,6,async (sha256,index,workerSignal)=>({sha256,blob:await s.byDigest(sha256,workerSignal)}),signal);
      resourceFiles.push(...await loading);
      const extra={};
      if(renpyCompileCachePromise){
        const renpyCompileCache=await renpyCompileCachePromise;
        if(renpyCompileCache)extra.renpyCompileCache=renpyCompileCache;
      }
      isOns=engine==='ONS';
      if(!isOns){
        extra.documentSource=inertDocument(await entryDocument({entry,rows:s.rows,body:s.body}));
        if(engine==='RenPy'&&s.version.sharedEngine)extra.engineRelease={...s.cas.engineResources,kind:engine};
      }
      alive();
      if(options.firstFrameHints!==false&&s.version.firstFrameHints){
        const skip=new Set(targetShas);
        skip.add(s.rows.get('index.html')?.sha256);
        takeFirstFrame=s.prefetchFirstFrame(skip,performance.now()-requiredStart);
      }
      const casManifestBytes=encodeRuntimeCasManifest(s.cas);
      init={type:'WG_ONS_INIT',pilot,nonce:uuid(),entry,casManifestBytes,resourceBroker:true,resourceFiles,...extra};
      switchTo('prepared');
      return {engine,needsPlayerName:Boolean(nativeInputSpec(pilot)),...(initial?{cloud:cloudEvent(initial)}:{})};
    }catch(error){
      if(state!=='closed'){release();switchTo('failed')}
      throw error;
    }finally{externalSignal?.removeEventListener('abort',cancel)}
  }
  async function handleResource(d){
    const ons=d.type==='ons-resource',type=d.type+'-result',id=d.requestId;
    check(typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id)&&!reads.has(id)&&reads.size<128,'INVALID_RESOURCE_REQUEST');
    const c=new AbortController();reads.set(id,c);
    try{
      resourceActivity();
      if(c.signal.aborted)return;
      let blob;
      if(ons){
        check(isOns&&typeof d.key==='string','INVALID_ONS_RESOURCE');
        const path=d.key==='engine:wasm'?'onsyuri.wasm':d.key.startsWith('game:')?d.key.slice(5):null;
        blob=await session.body(session.rows.get(path),c.signal);
      }else{
        const job=prefetched.get(d.sha256);
        if(job){
          blob=await abortable(job,c.signal);
          if(prefetched.get(d.sha256)===job)prefetched.delete(d.sha256);
        }else blob=await session.byDigest(d.sha256,c.signal);
      }
      if(!c.signal.aborted)send({type,requestId:id,ok:true,sha256:d.sha256,blob});
    }catch(error){
      if(!c.signal.aborted&&!signal.aborted){
        send({type,requestId:id,ok:false,error:'RESOURCE_UNAVAILABLE'});
        if(state==='starting')boot?.reject(error);
        else emit({type:'error',scope:'foreground',code:error.message,retryable:error instanceof RateLimitError});
      }
    }finally{finishRead(id,c)}
  }
  async function onMessage({data:d}){
    if(signal.aborted||!d||d.nonce!==init.nonce||d.pilot!==init.pilot)return;
    if(d.type==='started'&&state==='starting'){
      switchTo('playing');
      emit({type:'started',engine:init.entry.runtimeKind??'ONS',versionId:init.entry.versionId});
      boot.resolve();
      if(options.mode==='background'&&options.autoPreload!==false&&state==='playing')session.resumePreload().catch(()=>{}); // 已通过事件报告。
    }
    if(d.type==='ended'){
      if(init.entry.runtimeKind==='Tyrano')return;
      if(state==='starting'){boot?.reject(Error('ENGINE_EXIT_BEFORE_START'));return}
      if(state!=='playing')return;
      const event={type:'ended',engine:init.entry.runtimeKind??'ONS',versionId:init.entry.versionId};
      if(Number.isInteger(d.exitCode))event.exitCode=d.exitCode;
      // 释放资源读取，但保留引擎和存档端口直到宿主完成最后一次快照。
      frame.inert=true;
      session.close();
      switchTo('ended');
      cancelReads();
      emit(event);
      return;
    }
    if(state==='ended'&&d.type!=='snapshot')return;
    if(d.type==='loading-progress'){
      if(d.stage==='failed')boot?.reject(Error(d.message||'ENGINE_FAILED'));
      else emit({type:'progress',phase:'engine',bytes:Number.isFinite(d.loaded)?d.loaded:0,total:Number.isFinite(d.total)?d.total:null});
    }
    if(['ons-resource','cache-resource'].includes(d.type))return handleResource(d);
    if(['ons-resource-cancel','cache-resource-cancel'].includes(d.type)){
      const read=reads.get(d.requestId);
      if(read){read.abort();finishRead(d.requestId,read)}
      return;
    }
    if(d.type==='renpy-compile-cache'){
      if(state!=='playing'||renpyCacheStored||!renpyCacheKeys||!globalThis.caches||options.policy.cache===false)return;
      renpyCacheStored=true;
      try{
        const cache=await caches.open(RENPY_COMPILE_CACHE);
        const writes=[];
        if(isUint8Array(d.commonBundle)&&d.commonBundle.byteLength>0&&d.commonBundle.byteLength<=MAX_RENPY_CACHE_BYTES){
          writes.push(cache.put(new URL(renpyCacheKeys.common,base).href,new Response(d.commonBundle)));
        }
        if(renpyCacheKeys.bytecode&&isUint8Array(d.bytecode)&&d.bytecode.byteLength>0&&d.bytecode.byteLength<=MAX_RENPY_CACHE_BYTES){
          writes.push(cache.put(new URL(renpyCacheKeys.bytecode,base).href,new Response(d.bytecode)));
        }
        await Promise.all(writes);
      }catch{ /* 本地编译缓存仅作加速，失败不影响游戏运行。 */ }
      return;
    }
    if(d.type!=='snapshot')return;
    check(!writing&&d.seq===seq+1,'INVALID_SNAPSHOT_SEQUENCE');
    seq++;writing=true;
    try{
      const previous=head?.revision??0;
      head=await storage.commit(previous,d.snapshot,alive);
      alive();ackError=null;send({type:'ack',seq,ok:true});
      if(head.revision!==previous)emit({type:'saved',target:'local',revisionId:head.id});
      pending.get(d.requestId)?.resolve({status:head.revision===previous?'unchanged':'local-only'});
    }catch(error){
      if(signal.aborted)return;
      ackError=error;send({type:'ack',seq,ok:false});
      pending.get(d.requestId)?.reject(error);
      emit({type:'error',scope:'save',code:'LOCAL_SAVE_FAILED',retryable:true});
    }finally{writing=false}
  }
  async function start(input){
    check(state==='prepared'&&!editing,'BAD_STATE');
    check(!cloud?.conflict,'CLOUD_CONFLICT');
    if(nativeInputSpec(init.pilot))init.nativeInput={playerName:validatePlayerName(input?.playerName)};
    check(Date.parse(session.version.expiresAt)>Date.now(),'LAUNCH_EXPIRED');
    const url=new URL(isOns?'shell/ons.html':'shell/game.html',base);
    url.searchParams.set('pilot',init.pilot);
    frame=document.createElement('iframe');frame.title=(init.entry.title??init.pilot)+' · 沙箱';
    frame.sandbox='allow-scripts';frame.allow='autoplay; fullscreen *; gamepad *';
    frame.referrerPolicy='no-referrer';frame.allowFullscreen=true;
    const pair=new MessageChannel();port=pair.port1;
    port.onmessage=event=>onMessage(event).catch(error=>{
      if(state==='starting')boot.reject(error);else emit({type:'error',scope:'foreground',code:error.message,retryable:false});
    });
    boot=request(300000,'ENGINE_START_TIMEOUT');
    frame.addEventListener('load',()=>{
      if(signal.aborted)return;
      try{
        const snapshot=head?.snapshot??{schema:1,pilot:init.pilot,files:[]};
        // 不透明沙箱没有可指定的目标 origin，只向本次创建的 frame 交付一次专属端口。
        // casManifestBytes 以 Transferable 零拷贝交付，避免大清单在主线程/iframe 之间做全量 Structured Clone。
        const transfer=[pair.port2];
        const bytes=init.casManifestBytes;
        if(bytes instanceof Uint8Array){
          const own=bytes.byteOffset===0&&bytes.byteLength===bytes.buffer.byteLength?bytes:bytes.slice();
          init.casManifestBytes=own;
          transfer.push(own.buffer);
        }
        if(init.renpyCompileCache){
          const next={};
          for(const key of ['commonBundle','bytecode']){
            const buf=init.renpyCompileCache[key];
            if(!isUint8Array(buf))continue;
            const own=buf.byteOffset===0&&buf.byteLength===buf.buffer.byteLength?buf:buf.slice();
            next[key]=own;
            transfer.push(own.buffer);
          }
          init.renpyCompileCache=Object.keys(next).length?next:undefined;
        }
        if(takeFirstFrame){
          init.resourceFiles.push(...takeFirstFrame());
          takeFirstFrame=undefined;
        }
        frame.contentWindow.postMessage({...init,snapshot},'*',transfer);
        init.resourceFiles=[];delete init.documentSource;delete init.casManifestBytes;delete init.renpyCompileCache;
      }catch(e){boot.reject(e)}
    },{once:true});
    frame.src=url.href;switchTo('starting');
    try{
      container.append(frame);
      await boot.promise;
    }catch(e){fail(e);throw e}finally{boot=null}
  }
  function flushSaves(localOnly=false){
    check(['playing','ended','closing'].includes(state),'BAD_STATE');
    if(flush)return flush;
    const id=uuid(),ticket=request(30000,'SAVE_TIMEOUT');
    pending.set(id,ticket);
    flush=ticket.promise.then(async result=>{
      if(!cloud||localOnly)return result;
      const current=head;
      const outcome=await cloud.push(current);
      alive();
      if(current!==head&&current?.id!==head?.id)throw Error('SAVE_PENDING');
      return cloudEvent(outcome);
    }).finally(()=>{pending.delete(id);flush=null});
    send({type:'snapshot',requestId:id});
    return flush;
  }
  async function closeOnce(localOnly){
    check(!editing,'BAD_STATE');
    if(state==='closed')return {closed:true};
    if(state==='playing'||state==='ended'){
      const beforeClose=state;
      switchTo('closing');frame.inert=true;
      let reason='failed';
      try{
        // 等退出前已在途的保存结束，再向已冻结交互的引擎取最终快照。
        if(flush){
          const previous=await flush;
          if(!localOnly&&['conflict','pending'].includes(previous.status)){
            reason=previous.status;
            throw Error('CLOUD_NOT_SYNCED');
          }
        }
        const result=await flushSaves(localOnly);
        if(ackError||writing)throw Error('SAVE_PENDING');
        if(result.status==='conflict'||result.status==='pending'){
          reason=result.status;
          throw Error('CLOUD_NOT_SYNCED');
        }
      }catch{
        frame.inert=beforeClose==='ended';switchTo(beforeClose);return {closed:false,reason};
      }
    }
    release();owners.delete(container);switchTo('closed');listeners.clear();
    return {closed:true};
  }
  const player={
    get state(){return state},prepare,start,flushSaves:()=>flushSaves(),
    onEvent(fn){listeners.add(fn);return ()=>listeners.delete(fn)},
    async resumePreload(){check(state==='playing','BAD_STATE');await session.resumePreload()},
    menu(){check(state==='playing','BAD_STATE');send({type:'menu'})},
    history(){check(storage,'BAD_STATE');return storage.history()},
    async restoreLocal(id){
      check(state==='prepared'&&!editing,'BAD_STATE');
      check(!cloud?.conflict,'CLOUD_CONFLICT');
      editing=true;
      try{head=await storage.restore(head?.revision??0,id,alive)}
      finally{editing=false}
    },
    async resolveCloud(conflict,choice){
      check(cloud&&state==='prepared'&&!editing,'BAD_STATE');
      editing=true;
      try{return cloudEvent(await cloud.resolve(conflict,choice,head,importRemote))}
      finally{editing=false}
    },
    close(options){return closing??=closeOnce(options?.localOnly===true).finally(()=>{closing=null})}
  };
  owners.set(container,player);
  return player;
}

export {createStaticCatalog} from './static-catalog.mjs';
export {createPublicSaves,readPublicSaveFile} from './public-saves.mjs';
