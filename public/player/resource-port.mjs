// 运行区仅按当前清单内容键请求公共资源，不能传任意URL或账号数据。
export function createResourcePort(port,{pilot,nonce}){
 const pending=new Map(),waiting=[];let closed=false,active=0,pumping=false;
 // 在途仍限64；突发最多保留256个轻量请求，不提前读取或缓存额外正文。
 function pump(){
  if(closed||pumping)return;pumping=true;
  try{while(active<64&&waiting.length){
   const item=waiting.shift();if(!pending.has(item.requestId))continue;
   item.sent=true;active++;
   try{port.postMessage({type:'cache-resource',pilot,nonce,requestId:item.requestId,sha256:item.sha256})}
   catch(error){item.cleanup();item.reject(error)}
  }}finally{pumping=false}
 }
 function cancel(item){if(item.sent)port.postMessage({type:'cache-resource-cancel',pilot,nonce,requestId:item.requestId})}
 return {
  read(sha256,{signal}={}){
   if(closed)return Promise.reject(new DOMException('Resource port closed','AbortError'));
   if(!/^[a-f0-9]{64}$/.test(sha256))return Promise.reject(Error('Invalid public resource key'));
   signal?.throwIfAborted();if(pending.size>=256)return Promise.reject(Error('Too many public resource requests'));
   const requestId=crypto.randomUUID();return new Promise((resolve,reject)=>{
    let item;
    const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);if(!pending.delete(requestId))return;if(item.sent)active--;else{const i=waiting.indexOf(item);if(i>=0)waiting.splice(i,1)};pump()},
     abort=()=>{if(!pending.has(requestId))return;cancel(item);cleanup();reject(signal.reason)},
     timer=setTimeout(()=>{if(!pending.has(requestId))return;cancel(item);cleanup();reject(Error('公共资源读取超时'))},180000);
    item={requestId,sha256,resolve,reject,cleanup,sent:false};pending.set(requestId,item);waiting.push(item);
    signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();else pump();
   });
  },
  receive(data){
   if(data?.pilot!==pilot||data.nonce!==nonce||data.type!=='cache-resource-result')return false;
   const item=pending.get(data.requestId);if(!item||!item.sent)return true;item.cleanup();
   if(!data.ok){item.reject(Object.assign(Error(String(data.error??'公共资源暂不可用').slice(0,240)),{name:data.name??'Error'}));return true}
   if(data.sha256!==item.sha256||!(data.blob instanceof Blob)&&data.direct!==true){item.reject(Error('Invalid public resource receipt'));return true}item.resolve(data.direct===true?{sha256:data.sha256,direct:true}:{sha256:data.sha256,blob:data.blob});return true;
  },
  close(){if(closed)return;closed=true;for(const item of [...pending.values()]){item.cleanup();cancel(item);item.reject(new DOMException('Resource port closed','AbortError'))}waiting.length=0},
 };
}
