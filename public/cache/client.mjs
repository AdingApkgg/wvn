export {createCdnRouter} from './cdn.mjs';
import {makeResourcePlan} from './plan.mjs';
import {sanitizeResourceFailure} from './download.mjs';
export function createCacheClient({origin,cdn,parentOrigin=location.origin,manifest,entry,sharedEngine=true,onProgress=()=>{},onFile=()=>{},WorkerClass=globalThis.Worker}){
 const url=new URL(origin);if(url.origin!==origin||url.protocol!=='https:'||origin!==parentOrigin)throw Error('Invalid same-origin cache origin');
 const plan=makeResourcePlan(manifest,entry,{sharedEngine}),allowed=new Map(plan.rows.map(row=>[row.sha256,row])),nonce=crypto.randomUUID(),pending=new Map();let closed=false,connected=false,worker,terminated=false,failure,resolveReady,rejectReady,closingId,closingTimer,closingPromise,resolveClose;
 const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject});ready.catch(()=>{});
 const timer=setTimeout(()=>fail(Error('资源缓存连接超时')),30000);
 function terminate(){if(!terminated){terminated=true;worker?.terminate()}}
 function fail(error){if(failure)return;failure=error;connected=false;clearTimeout(timer);rejectReady(error);for(const job of pending.values()){job.stop();job.reject(error)}pending.clear();terminate();if(closingPromise)dispose(false)}
 function receive(data){
  if(!data||data.nonce!==undefined&&data.nonce!==nonce||data.planId!==undefined&&data.planId!==plan.id)return;
  if(closingId&&data.id===closingId&&data.type==='response'){dispose(data.ok===true);return}if(closed||failure)return;
  if(data.type==='ready'){connected=true;clearTimeout(timer);resolveReady(data);return}
  if(data.type==='progress'){onProgress(data);return}
  if(data.type==='file'){const row=allowed.get(data.sha256);if(!row||!(data.blob instanceof Blob)||data.blob.size!==row.bytes){fail(Error('Invalid cache file proof'));return}onFile({sha256:row.sha256,blob:data.blob});return}
  if(data.type==='response'&&!data.id&&!data.ok){const error=Error(data.error??'资源缓存连接失败');error.name=data.name??'Error';fail(error);return}
  const job=pending.get(data.id);if(!job)return;pending.delete(data.id);job.stop();
  if(data.ok){if(job.sha256){const row=allowed.get(job.sha256),value=data.value;if(value?.sha256!==row.sha256||!(value.blob instanceof Blob)||value.blob.size!==row.bytes){job.reject(Error('Invalid cache file proof'));return}onFile(value)}job.resolve(data.value)}
  else{const error=Error(data.error??'资源缓存失败');error.name=data.name??'Error';const details=sanitizeResourceFailure(data.resourceFailure);if(details)error.resourceFailure=details;job.reject(error)}
 }
 try{
  if(typeof WorkerClass!=='function')throw new DOMException('资源缓存线程不可用','NotSupportedError');
  worker=new WorkerClass(new URL('/__wvn_cache/cache/worker.mjs',origin),{type:'module',credentials:'omit',name:'wvn-public-resource-cache'});
  worker.onmessage=({data})=>receive(data);worker.onerror=event=>{event.preventDefault?.();fail(Error('资源缓存线程失败'))};worker.onmessageerror=()=>fail(Error('资源缓存消息不可读取'));
  worker.postMessage({type:'init',nonce,cdn,manifest,entry,sharedEngine,planId:plan.id});
 }catch(error){queueMicrotask(()=>fail(error))}
 function dispose(graceful=false){clearTimeout(closingTimer);terminate();resolveClose?.({graceful})}
 async function command(type,value={},signal){
  if(failure)throw failure;if(closed)throw Error('Cache client closed');signal?.throwIfAborted();await ready;if(failure)throw failure;if(closed)throw Error('Cache client closed');signal?.throwIfAborted();const id=crypto.randomUUID();
  return new Promise((resolve,reject)=>{const abort=()=>{pending.delete(id);worker.postMessage({type:'cancel',id,nonce,planId:plan.id});reject(signal.reason)};pending.set(id,{resolve,reject,sha256:type==='get'?value.sha256:null,stop:()=>signal?.removeEventListener('abort',abort)});signal?.addEventListener('abort',abort,{once:true});try{worker.postMessage({type,id,nonce,planId:plan.id,...value})}catch(error){pending.delete(id);signal?.removeEventListener('abort',abort);reject(error)}});
 }
 return {plan,ready,command,get(sha256,{signal}={}){if(!allowed.has(sha256))throw Error('Unregistered cache object');return command('get',{sha256},signal)},close(){if(closingPromise)return closingPromise;closed=true;clearTimeout(timer);rejectReady(Error('Cache client closed'));for(const job of pending.values()){job.stop();job.reject(Error('Cache client closed'))}pending.clear();closingPromise=new Promise(resolve=>resolveClose=resolve);if(!connected||failure)dispose();else{closingId=crypto.randomUUID();closingTimer=setTimeout(()=>dispose(),3000);try{worker.postMessage({type:'pause',disconnect:true,id:closingId,nonce,planId:plan.id})}catch{dispose()}}return closingPromise}};
}

// 仅在缓存写入空间耗尽时放弃持久化；不吞掉摘要错误、非法键或主动取消。
export function createForegroundReader({client,files,onFallback=()=>{}}){
 const rows=new Map(client.plan.rows.map(row=>[row.sha256,row]));let unwritable=false;
 const validate=(value,row)=>{if(value?.sha256!==row.sha256||!(value.blob instanceof Blob)||value.blob.size!==row.bytes)throw Error('Invalid foreground resource proof');return value};
 return {
  async read(sha256,{signal}={}){signal?.throwIfAborted();const row=rows.get(sha256);if(!row)throw Error('Unregistered foreground resource');if(files.has(sha256))return validate(files.get(sha256),row);if(unwritable)return {sha256,direct:true};try{return validate(await client.get(sha256,{signal}),row)}catch(error){signal?.throwIfAborted();if(error.name!=='QuotaExceededError')throw error;onFallback(error);unwritable=true;return {sha256,direct:true}}},
  reset(){unwritable=false},
 };
}
