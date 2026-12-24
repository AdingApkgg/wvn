import {createResourcePlan} from './resource-plan.mjs';
import {createResourceSession} from './resource-session.mjs';
import {downloadObject,sanitizeResourceFailure} from './download.mjs';

// 只转换已发布Pack的传输形式；文件摘要、租约、提交及三模式进度仍由原下载器负责。
export async function createPackDownloadTransport({manifest,entry,fetcher=globalThis.fetch,onNetworkBytes=()=>{},sharedEngine=true}){
 if(!manifest.packManifest)return null;
 const plan=await createResourcePlan(manifest,entry,{sharedEngine}),keys=new Map();
 for(const [key,row]of plan.resources)if(row.pack&&!keys.has(row.sha256))keys.set(row.sha256,key);
 const pages=new Map(),active=new Set();let bytes=0,networkBytes=0,cache,mode='background',started=false,paused=false,busy=false,terminal=null,lastFailure;
 // 瞬时页缓存有界；不用第二个IndexedDB/OPFS持久库，存档完全不在此接口内。
 const pageStore={
  async get(key){return pages.get(key)??null},
  async list(){return [...pages.values()].map(({data,...row})=>row)},
  async putBoundedBatch(batch,max){for(const row of batch){if(row.size>max)continue;const prior=pages.get(row.key);if(prior)bytes-=prior.size;pages.delete(row.key);while(bytes+row.size>max&&pages.size){const [key,old]=pages.entries().next().value;pages.delete(key);bytes-=old.size}pages.set(row.key,row);bytes+=row.size}return bytes},
  async remove(list){for(const key of list){const row=pages.get(key);if(row)bytes-=row.size;pages.delete(key)}},
  async touch(key,time){const row=pages.get(key);if(row){row.accessedAt=time;pages.delete(key);pages.set(key,row)}},
 };
 const stopped=()=>Object.assign(Error('资源服务返回 HTTP '+terminal+'，已停止资源请求'),{name:'RateLimitError',resourceFailure:lastFailure??{httpStatus:terminal}});
 const guarded=async(url,options)=>{
  if(terminal)throw stopped();const response=await fetcher(url,options);
  if(response.status===429||response.status===503){terminal=response.status;lastFailure=sanitizeResourceFailure({httpStatus:terminal,requestId:response.headers.get('x-amz-request-id')??response.headers.get('x-bz-request-id'),edgeRay:response.headers.get('cf-ray')});const error=stopped();for(const controller of active)controller.abort(error);cache.close();void response.body?.cancel().catch(()=>{});throw error}
  if(!response.body)return response;
  const reader=response.body.getReader();let done=false;
  const release=()=>{if(!done){done=true;reader.releaseLock()}};
  return new Response(new ReadableStream({async pull(output){try{const part=await reader.read();if(part.done){release();output.close();return}networkBytes+=part.value.byteLength;try{onNetworkBytes(networkBytes)}catch{}output.enqueue(part.value)}catch(error){release();output.error(error)}},async cancel(reason){try{await reader.cancel(reason)}finally{release()}}}),{status:response.status,statusText:response.statusText,headers:response.headers});
 };
 const create=()=>{cache=createResourceSession({plan,store:pageStore,fetcher:guarded,maxBytes:8*1024**2,prefetchBytes:8*1024**2});cache.pausePrefetch()};create();
 // 严格按需不做投机；完整模式由原全量队列推进，避免两套后台调度竞争。
 const sync=()=>{if(terminal)return;if(started&&mode==='background'&&!paused&&!busy){cache.startPrefetch();cache.resumePrefetch()}else cache.pausePrefetch()};
 return{
  async download(row,options={}){
   const upstream=options.signal,controller=new AbortController(),abort=()=>controller.abort(upstream.reason);active.add(controller);upstream?.addEventListener('abort',abort,{once:true});if(upstream?.aborted)abort();options={...options,signal:controller.signal};
   try{
   const key=keys.get(row.sha256);
   if(!key)return await downloadObject(row,{...options,fetcher:guarded,retries:0});
   try{return await downloadObject(row,{...options,retries:0,fetcher:async(url,init)=>{
    if(url!==row.url)throw Error('Unregistered logical resource');if(terminal)throw stopped();
    const result=await cache.load(key,()=>{},{signal:init.signal});init.signal?.throwIfAborted();
    if(!(result.data instanceof Uint8Array)||result.data.byteLength!==row.bytes)throw Error('Invalid Pack slice');
    const range=new Headers(init.headers).get('range');let offset=0;
    if(range){const match=/^bytes=(\d+)-$/.exec(range);if(!match||Number(match[1])>=row.bytes)throw Error('Invalid logical resume range');offset=Number(match[1])}
    // 已校验切片交回原文件下载器；这不是网络回源，也不改变SDK原生HTTP事件。
    return new Response(result.data.subarray(offset),{status:range?206:200,headers:{'content-length':String(row.bytes-offset),'content-type':row.contentType,...(range?{'content-range':`bytes ${offset}-${row.bytes-1}/${row.bytes}`}:{})}});
   }})}catch(error){if(terminal)throw stopped();throw error}
   }finally{upstream?.removeEventListener('abort',abort);active.delete(controller)}
  },
  setMode(next){mode=next;sync()},
  start({resume=false}={}){if(resume&&terminal){terminal=null;lastFailure=undefined;create()}started=true;if(resume)paused=false;sync()},
  pause(){paused=true;cache.pausePrefetch()},
  foregroundBusy(value){busy=value;sync()},
  stats(){return{...cache.stats(),networkBytes,transientPageBytes:bytes,terminalStatus:terminal}},
  close(){const error=new DOMException('Resource transport closed','AbortError');for(const controller of active)controller.abort(error);cache.close();pages.clear();bytes=0},
 };
}
