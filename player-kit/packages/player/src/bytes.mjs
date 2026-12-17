import {sha256} from '../runtime/hash/sha2.js';
export const hex = bytes => Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
export const sha = bytes => hex(sha256(bytes));
export const digest = x => typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
export function check(ok,code){ if(!ok) throw Object.assign(new Error(code),{code}); }
export const bytesOf = text=>new TextEncoder().encode(text);
export function abortable(promise,signal){
  if(!signal)return promise;
  if(signal.aborted)return Promise.reject(signal.reason);
  return new Promise((resolve,reject)=>{
    const cancel=()=>reject(signal.reason);
    signal.addEventListener('abort',cancel,{once:true});
    promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',cancel));
  });
}

export async function readBounded(response,maxBytes){
  check(response.body&&Number.isSafeInteger(maxBytes)&&maxBytes>0&&maxBytes<=32*1024*1024,'INVALID_LENGTH');
  const reader=response.body.getReader(),out=new Uint8Array(maxBytes);
  let offset=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)return out.subarray(0,offset);
      if(value.length>maxBytes-offset){await reader.cancel();throw Error('HOST_BODY_LIMIT')}
      out.set(value,offset);offset+=value.length;
    }
  }finally{reader.releaseLock()}
}
export async function sha256HexAsync(bytes){
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return hex(new Uint8Array(digest));
}
export async function runConcurrent(items,limit=4,worker,signal){
  const list=[...items],results=new Array(list.length);
  if(!list.length)return results;
  const width=Number.isFinite(limit)?Math.min(Math.max(1,Math.trunc(limit)),list.length):Math.min(4,list.length);
  const controller=new AbortController();
  const abort=()=>controller.abort(signal?.reason);
  if(signal?.aborted)controller.abort(signal.reason);
  else signal?.addEventListener('abort',abort,{once:true});
  let next=0,failure=null;
  const runners=Array.from({length:width},async()=>{
    for(;;){
      if(failure||controller.signal.aborted)return;
      const index=next++;
      if(index>=list.length)return;
      try{results[index]=await worker(list[index],index,controller.signal);}
      catch(error){if(!failure)failure=error;controller.abort(error);return;}
    }
  });
  try{
    await Promise.all(runners);
    if(failure)throw failure;
    if(signal?.aborted)throw signal.reason??new DOMException('The operation was aborted.','AbortError');
    return results;
  }finally{signal?.removeEventListener('abort',abort);}
}
