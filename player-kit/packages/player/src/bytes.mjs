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
