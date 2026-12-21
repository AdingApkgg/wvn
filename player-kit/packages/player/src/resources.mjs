import {sha256} from '../runtime/hash/sha2.js';
import {sha,digest,check,abortable,sha256HexAsync,runConcurrent} from './bytes.mjs';
import {publicGet} from './public-get.mjs';
import {validatePackManifest,hydrateCasManifestFromPack,computePageSpans,parseStrictContentRange,casOrigin} from '../runtime/player/pack-manifest.mjs';
import {createCasResolver} from '../runtime/player/cas-resources.mjs';

const MiB=1024*1024,windowBytes=2*MiB;
function packWindow(pack,index){
  const size=pack.pageBytes;
  const perWindow=Math.max(1,Math.floor(windowBytes/size));
  const first=Math.floor(index/perWindow)*perWindow;
  return {first,start:first*size,end:Math.min(pack.bytes,(first+perWindow)*size)-1};
}

// 内核识别只决定可选优化。移动端、未知环境和不完整的校准数据沿用按需读取。
export function firstFrameKernel(agent=globalThis.navigator){
  try{
    const ua=agent?.userAgent;
    if(typeof ua!=='string'||/Mobile|Android|iPhone|iPad|iPod/i.test(ua))return;
    if(/\bGecko\/\d+ .*Firefox\/\d+/.test(ua))return 'firefox';
    if(!ua.includes('AppleWebKit/'))return;
    if(/\b(?:HeadlessChrome|Chrome|Chromium)\/\d+/.test(ua))return 'chromium';
    if(/\bVersion\/\d+[\d.]* Safari\/\d+/.test(ua)&&!agent.maxTouchPoints)return 'webkit';
  }catch{ /* 浏览器限制识别时不预取。 */ }
}

// 目录中可能还带着旧版提示。只对回归对照中确认受益的版本、清单及桌面内核放行。
const profiles=[
  ['legacy-22f82f586933328e09f8545a','134b9929781394a7fb57f1d9b0c41489e19a705b5bf0ab3a30c8f578902d673f','webkit','Artemis'],
  ['legacy-512eb028c2f298f534d2de34','dd271eecd907577905bee24b9c71f6c7fe6692c21feec1ea1cbdc8c03a43f6be','chromium','Tyrano'],
];
export function firstFrameProfile(entry,manifestSha256){
  return profiles.find(([id,hash,,engine])=>id===entry.versionId&&hash===manifestSha256&&engine===entry.runtimeKind)?.[2];
}
export function firstFrameEnabled(v,mode,elapsed,agent=globalThis.navigator){
  const h=v.firstFrameHints;
  if(!h||mode==='complete'||elapsed>=1500||h.versionId!==v.versionId||h.manifestSha256!==v.manifest.sha256||
     !Array.isArray(h.digests)||!h.digests.length||h.digests.length>64||!Array.isArray(h.kernels)||h.kernels.length!==1)return false;
  const kernel=firstFrameProfile(v.entry,v.manifest.sha256);
  if(!kernel||h.kernels[0]!==kernel||firstFrameKernel(agent)!==kernel)return false;
  try{
    const connection=agent?.connection;
    return !connection?.saveData&&!['slow-2g','2g','3g'].includes(connection?.effectiveType);
  }catch{return false}
}

// 只从已校验的清单取地址和大小。Pack 按实际 Range 计费，另限制送往沙箱的正文总量。
export function planFirstFrame(version,byHash,packs,required){
  const h=version.firstFrameHints;
  if(!h||h.versionId!==version.versionId||h.manifestSha256!==version.manifest.sha256||
     !Array.isArray(h.digests)||h.digests.length>64)return [];
  const windows=new Set(),plan=[];
  let bytes=0,retained=0;
  for(const d of new Set(h.digests)){
    const row=byHash.get(d);
    if(!row||required.has(d)||!row.bytes||retained+row.bytes>4*MiB)continue;
    const cost=new Map();
    if(row.pack){
      const pack=packs.get(row.pack.id);
      const limit=row.pack.offset+row.bytes;
      for(let pos=row.pack.offset;pos<limit;){
        const {start,end}=packWindow(pack,Math.floor(pos/pack.pageBytes));
        const key=pack.sha256+'/'+start;
        if(!windows.has(key))cost.set(key,end-start+1);
        pos=end+1;
      }
    }else{
      for(let pos=0;pos<row.bytes;pos+=windowBytes)cost.set(d+'/'+pos,Math.min(windowBytes,row.bytes-pos));
    }
    const added=[...cost.values()].reduce((a,b)=>a+b,0);
    if(windows.size+cost.size>8||bytes+added>4*MiB)continue;
    for(const key of cost.keys())windows.add(key);
    bytes+=added;retained+=row.bytes;
    plan.push(row);
  }
  return plan;
}

const format=/^[a-z0-9-]{1,100}$/;
const httpOrigin=s=>{const u=new URL(s);return u.origin===s&&u.protocol==='https:'};
const assetKey=o=>o.sha256+'.bin';
function trusted(policy,ref){
  const list=policy.versions.filter(v=>v.entry.versionId===ref.versionId);
  check(list.length===1,'VERSION_NOT_REGISTERED');
  return validateRegistration(structuredClone(list[0]));
}
export function validateRegistration(v){
  const e=v.entry;
  check(format.test(e.id)&&typeof e.versionId==='string'&&e.versionId.length>0&&
    (!e.runtimeKind||['Tyrano','RenPy','Artemis'].includes(e.runtimeKind))&&!e.converted,'UNSUPPORTED_RUNTIME');
  check(digest(v.manifest.sha256)&&Number.isSafeInteger(v.manifest.bytes)&&
    v.manifest.bytes>0&&v.manifest.bytes<=32*MiB&&httpOrigin(v.manifestOrigin)&&
    digest(v.inventorySha256)&&typeof v.engineReleaseId==='string'&&v.engineReleaseId.length>0&&
    typeof v.saveCompatibilityId==='string'&&v.saveCompatibilityId.length>0,'INVALID_REGISTRATION');
  return v;
}
export function parseLaunch(raw,ref,policy){
  const v=trusted(policy,ref);
  check(raw?.versionId===ref.versionId&&raw.manifestSha256===v.manifest.sha256&&
    typeof raw.profileKey==='string'&&raw.profileKey.length>=1&&raw.profileKey.length<=256,'INVALID_LAUNCH');
  check(Number.isFinite(Date.parse(raw.expiresAt))&&Date.parse(raw.expiresAt)>Date.now(),'LAUNCH_EXPIRED');
  return {...v,versionId:ref.versionId,profileKey:raw.profileKey,expiresAt:raw.expiresAt};
}
async function decode(raw,v){
  check(raw instanceof Uint8Array&&raw.length===v.manifest.bytes&&await sha256HexAsync(raw)===v.manifest.sha256,'MANIFEST_INTEGRITY');
  const m=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  check(m.resourceOrigin===v.manifestOrigin&&m.engineResources?.id===v.engineReleaseId&&
    m.pilot===v.entry.id&&m.versionId===v.versionId&&m.inventorySha256===v.inventorySha256,'MANIFEST_BINDING');
  // 摘要校验在前。仅转换严格匹配的对象地址，沙箱内逻辑地址永远不用于联网。
  function mapObject(row){
    check(digest(row.sha256)&&row.url===v.manifestOrigin+'/'+assetKey(row),'INVALID_OBJECT');
    row.url=casOrigin+'/'+assetKey(row);
  }
  m.resourceOrigin=casOrigin;
  for(const f of m.engineResources.files)mapObject(f);
  let cas;
  if(m.format==='wvn-pack-manifest-v1'){
    for(const p of m.packs)mapObject(p);
    cas=hydrateCasManifestFromPack(validatePackManifest(m),v.manifest.sha256);
  }else{
    check(m.delivery==='cas'&&!m.packManifest,'INVALID_FORMAT');
    for(const f of m.resources){check(!f.pack,'INVALID_FORMAT');mapObject(f)}
    if(m.ons){
      check(m.ons.resourceOrigin===v.manifestOrigin,'INVALID_OBJECT');
      m.ons.resourceOrigin=casOrigin;
      const files=new Map(m.resources.map(f=>[f.path,f]));
      for(const f of m.ons.files){
        const row=files.get(f.path);
        check(row&&f.url===v.manifestOrigin+'/'+assetKey(row),'INVALID_OBJECT');
        f.url=row.url;
      }
    }
    cas=m;
  }
  check(Boolean(cas.ons)===!v.entry.runtimeKind,'ENGINE_MISMATCH');
  const shared=v.entry.runtimeKind!=='RenPy'||v.sharedEngine===true;
  const resolver=createCasResolver(cas,v.entry,{sharedEngine:shared});
  const rows=new Map(resolver.files);
  if(shared)for(const [path,row] of resolver.engines)rows.set(path,row);
  return {cas,rows};
}
async function responseBlob(res,size,expected,signal){
  check(res.body&&Number.isSafeInteger(size)&&size>=0,'INVALID_LENGTH');
  const reader=res.body.getReader(),chunks=[];
  let bytes=0;
  try{
    for(;;){
      signal.throwIfAborted();
      const {done,value}=await reader.read();
      if(done)break;
      bytes+=value.length;
      check(bytes<=size,'OBJECT_OVERFLOW');
      chunks.push(value);
    }
    check(bytes===size,'OBJECT_INTEGRITY');
    if(!expected)return new Blob(chunks);
    const out=new Uint8Array(bytes);
    let offset=0;for(const chunk of chunks){out.set(chunk,offset);offset+=chunk.length}
    check(await sha256HexAsync(out)===expected,'OBJECT_INTEGRITY');
    return new Blob([out]);
  }catch(e){await reader.cancel().catch(()=>{});throw e}
  finally{reader.releaseLock()}
}
export async function createSession({catalog,objects,ref,policy,signal,mode='demand',progress=()=>{}}){
  check(['demand','background','complete'].includes(mode),'INVALID_MODE');
  const controller=new AbortController();
  const stop=()=>controller.abort(signal?.reason);
  signal?.throwIfAborted();
  signal?.addEventListener('abort',stop,{once:true});
  const active=controller.signal;
  const close=()=>{signal?.removeEventListener('abort',stop);controller.abort()};
  try{
    const input=Object.freeze({versionId:ref.versionId});
    const raw=await catalog.resolve(input,active);
    active.throwIfAborted();
    const version=parseLaunch(raw,input,policy);
    const {cas,rows}=await decode(await catalog.readManifest(structuredClone(version),active),version);
    active.throwIfAborted();
    const byHash=new Map(),packs=new Map((cas.packManifest?.packs??[]).map(p=>[p.id,p]));
    for(const row of rows.values()){
      const prev=byHash.get(row.sha256);
      check(!prev||prev.bytes===row.bytes,'SIZE_MISMATCH');
      if(!prev||row.pack)byHash.set(row.sha256,row);
    }
    const origins=new Set(policy.assetOrigins);
    check(origins.size&&[...origins].every(httpOrigin),'INVALID_ORIGIN');
    const jobs=new Map(),hot=new Map();
    let completed=0,cache,foreground=0;
    const finished=new Set(), total=[...byHash.values()].reduce((sum,f)=>sum+f.bytes,0);
    if(globalThis.caches&&policy.cache!==false){
      try{cache=await caches.open('wvn-kit-verified-v1')}catch{if(mode==='complete')throw Error('CACHE_UNAVAILABLE')}
    }
    check(mode!=='complete'||cache,'CACHE_UNAVAILABLE');
    async function flight(key,operation,subscriber){
      active.throwIfAborted();
      subscriber?.throwIfAborted();
      let job=jobs.get(key);
      if(!job){
        const owner=new AbortController();
        const stopJob=()=>owner.abort(active.reason);
        active.addEventListener('abort',stopJob,{once:true});
        const task=Promise.resolve().then(()=>operation(owner.signal)).finally(()=>{
          active.removeEventListener('abort',stopJob);
          if(jobs.get(key)===job)jobs.delete(key);
        });
        job={owner,task,readers:0};
        jobs.set(key,job);
      }
      // 同一窗口可能有多个文件在读。只在最后一个订阅者离开时取消底层请求和退避。
      job.readers++;
      try{return await abortable(job.task,subscriber)}
      finally{
        if(--job.readers===0&&jobs.get(key)===job){
          jobs.delete(key);
          job.owner.abort(subscriber?.reason);
        }
      }
    }
    async function fetchBody(asset,signal,range){
      signal.throwIfAborted();
      const url=new URL(objects.locate({sha256:asset.sha256,bytes:asset.bytes}));
      check(origins.has(url.origin)&&!url.username&&!url.password&&!url.hash,'UNTRUSTED_ORIGIN');
      const headers=range?{Range:'bytes='+range.start+'-'+range.end}:{};
      // 429/503 仅限当前读取。publicGet 按源保留冷却，命中本地缓存不需要等待。
      const res=await publicGet(url,{credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',headers,signal});
      if(res.status===403){res.body?.cancel().catch(()=>{});throw Error('HTTP_403')}
      const ok=range?res.status===206&&parseStrictContentRange(res.headers.get('Content-Range'),range.start,range.end,asset.bytes):res.status===200;
      if(!ok){await res.body?.cancel();throw Error(range?'INVALID_RANGE':'HTTP_'+res.status)}
      return responseBlob(res,range?range.end-range.start+1:asset.bytes,range?null:asset.sha256,signal);
    }
    function keyOf(d){return new URL('/.wvn-kit/verified/'+d,location.origin).href}
    function remember(d,blob){
      if(blob.size>4*MiB)return;
      hot.set(d,blob);
      while(hot.size>8)hot.delete(hot.keys().next().value);
    }
    async function cached(d,size){
      if(hot.has(d))return hot.get(d);
      if(!cache)return;
      const res=await cache.match(keyOf(d));
      if(!res)return;
      try{
        const blob=await responseBlob(res,size,d,active);
        remember(d,blob);return blob;
      }catch(e){
        if(!['OBJECT_OVERFLOW','OBJECT_INTEGRITY'].includes(e.code))throw e;
        await cache.delete(keyOf(d));
      }
    }
    async function put(d,blob){
      active.throwIfAborted();remember(d,blob);
      if(cache)try{await cache.put(keyOf(d),new Response(blob))}
      catch(e){if(mode==='complete')throw e;cache=undefined;progress({type:'error',scope:'cache',code:'CACHE_WRITE_FAILED',retryable:true})}
    }
    function page(pack,index,subscriber,windows){
      const size=pack.pageBytes, start=index*size;
      const {first,end}=packWindow(pack,index);
      const digest=pack.pageHashes[index],key='range/'+pack.sha256+'/'+first;
      const pinned=windows?.get(key);
      if(pinned)return pinned[index-first];
      return flight('page/'+digest,async pageSignal=>{
        const hit=await cached(digest,Math.min(size,pack.bytes-start));
        if(hit)return hit;
        const parts=await flight(key,async rangeSignal=>{
          const body=await fetchBody(pack,rangeSignal,{start:first*size,end}), parts=[];
          for(let offset=0;offset<body.size;offset+=size)parts.push(body.slice(offset,offset+size));
          const hashes=await Promise.all(parts.map(part=>part.arrayBuffer().then(buf=>sha256HexAsync(new Uint8Array(buf)))));
          for(let i=0;i<parts.length;i++)check(hashes[i]===pack.pageHashes[first+i],'PAGE_INTEGRITY');
          for(const [i,part] of parts.entries())await put(pack.pageHashes[first+i],part);
          return parts;
        },pageSignal);
        windows?.set(key,parts);
        return parts[index-first];
      },subscriber);
    }
    async function direct(row,signal,limit=6){
      if(row.bytes<=windowBytes)return row.bytes?fetchBody(row,signal):new Blob();
      // 独立对象只有全文件摘要。分窗并行读取，全部通过后才交给引擎。
      const windows=[];
      for(let start=0;start<row.bytes;start+=windowBytes)windows.push({start,end:Math.min(row.bytes,start+windowBytes)-1});
      const out=new Uint8Array(row.bytes);
      await runConcurrent(windows,limit,async (win,index,workerSignal)=>{
        const part=await fetchBody(row,workerSignal,{start:win.start,end:win.end});
        const bytes=new Uint8Array(await part.arrayBuffer());
        check(bytes.length===win.end-win.start+1,'OBJECT_INTEGRITY');
        out.set(bytes,win.start);
      },signal);
      check(await sha256HexAsync(out)===row.sha256,'OBJECT_INTEGRITY');
      return new Blob([out]);
    }
    async function slice(row,offset,length,signal,limit,windows){
      check(row&&Number.isSafeInteger(offset)&&Number.isSafeInteger(length)&&offset>=0&&length>=0&&offset<=row.bytes&&length<=row.bytes-offset,'INVALID_SLICE');
      if(!row.pack){
        const hit=await cached(row.sha256,row.bytes);
        if(hit)return hit.slice(offset,offset+length);
        const blob=await direct(row,signal,limit??6);
        if(!row.bytes)check(row.sha256===sha(new Uint8Array()),'EMPTY_HASH');
        await put(row.sha256,blob);
        return blob.slice(offset,offset+length);
      }
      const p=packs.get(row.pack.id),spans=computePageSpans(row.pack.offset+offset,length,p.pageBytes,p.bytes);
      const blobs=await runConcurrent(spans,limit??4,(span,index,workerSignal)=>page(p,span.pageIndex,workerSignal,windows),signal);
      return new Blob(spans.map((span,index)=>blobs[index].slice(span.sliceStart,span.sliceEnd)));
    }
    // 同一请求可供预取和前台共用。只有必需读取的 403 才终止会话。
    function requiredFailure(error){
      if(error?.message==='HTTP_403')controller.abort(error);
      throw error;
    }
    async function body(row,abort,limit,windows){
      abort?.throwIfAborted();
      check(row,'UNREGISTERED_RESOURCE');
      const blob=await flight('body/'+row.sha256,async signal=>{
        const b=await slice(row,0,row.bytes,signal,limit,windows);
        if(row.pack)check(await sha256HexAsync(new Uint8Array(await b.arrayBuffer()))===row.sha256,'FILE_INTEGRITY');
        if(!finished.has(row.sha256)){
          finished.add(row.sha256);completed+=row.bytes;
          progress({type:'progress',phase:'cache',bytes:completed,total});
        }
        return b;
      },abort).catch(error=>{if(windows)throw error;requiredFailure(error)});
      active.throwIfAborted();
      return blob.slice(0,blob.size,row.contentType);
    }
    function prefetchFirstFrame(required,elapsed){
      if(!firstFrameEnabled(version,mode,elapsed))return;
      const plan=planFirstFrame(version,byHash,packs,required);
      if(!plan.length)return;
      // 一个窗口可能有 32 页，超过常规热缓存。仅本批持有验证过的窗口，最多 4 MiB。
      const budget=new AbortController(),ready=[],windows=new Map();
      const timer=setTimeout(()=>budget.abort(),1500);
      let handedOff=false;
      // 一次最多两个低并发读取。交付后不再排新请求，已开始的可由前台接管。
      async function worker(){
        while(plan.length&&!handedOff&&!active.aborted&&!budget.signal.aborted){
          const row=plan.shift();
          try{
            const blob=await body(row,budget.signal,1,windows);
            if(!handedOff)ready.push({sha256:row.sha256,blob});
          }catch{
            // 提示失败不能成为启动门槛。撤销本批订阅，保留已加入的前台读取。
            budget.abort();
          }
        }
      }
      Promise.all([worker(),worker()]).finally(()=>{clearTimeout(timer);windows.clear()});
      return ()=>{handedOff=true;return ready.splice(0)};
    }
    async function waitForegroundIdle(signal){
      while(foreground>0){
        signal.throwIfAborted();
        await new Promise(resolve=>setTimeout(resolve,20));
      }
    }
    async function fill(){
      for(const row of byHash.values()){
        active.throwIfAborted();
        if(foreground>0)await waitForegroundIdle(active);
        if(!finished.has(row.sha256))await body(row,undefined,1);
      }
    }
    let preload;
    function resumePreload(){
      check(mode==='background','INVALID_MODE');
      active.throwIfAborted();
      // 每次只运行一轮。失败后由宿主决定何时继续，已完成的摘要不会重复读取。
      return preload??=fill().catch(error=>{
        if(!active.aborted||error.message==='HTTP_403'){
          progress({type:'error',scope:'background',code:error.message,retryable:!active.aborted});
        }
        throw error;
      }).finally(()=>{preload=undefined});
    }
    return {
      version,cas,rows,body,fill,resumePreload,prefetchFirstFrame,
      byDigest:(d,s)=>{
        foreground++;
        return body(byHash.get(d),s).finally(()=>{foreground--;});
      },
      read:async(path,{offset,length},s)=>{
        foreground++;
        try{
          active.throwIfAborted();s?.throwIfAborted();
          const row=rows.get(path);
          check(row&&length<=32*MiB,'INVALID_READ');
          check(Number.isSafeInteger(length)&&Number.isSafeInteger(offset)&&offset>=0&&length>=0&&offset<=row.bytes-length,'INVALID_SLICE');
          const whole=offset===0&&length===row.bytes;
          const b=whole||!row.pack?await body(row,s):await slice(row,offset,length,s).catch(requiredFailure);
          return new Uint8Array(await (whole||row.pack?b:b.slice(offset,offset+length)).arrayBuffer());
        }finally{foreground--;}
      },
      close(){close();hot.clear()}
    };
  }catch(e){close();throw e}
}
export async function openReader(options){
  const session=await createSession(options);
  try{
    if(options.mode==='complete')await session.fill();
    if(options.mode==='background')session.resumePreload().catch(()=>{}); // 已通过 progress 报告。
    return {read:session.read,resumePreload:session.resumePreload,close:session.close};
  }catch(e){session.close();throw e}
}
