type FileIndex = {sha256:string; bytes:number};
type Get = (url:string, init:RequestInit)=>Promise<Response>;

// Only a verified digest leaves the host. Never forward account headers or a filename.
export async function readPublicSave(file: FileIndex, signal: AbortSignal, check:()=>void, get:Get=fetch):Promise<Blob> {
  const {sha256,bytes}=file;
  if(typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256)||!Number.isSafeInteger(bytes)||bytes<0||bytes>32*1024**2)
    throw Error('存档索引无效');
  check();
  const r=await get('https://cdn.galgame.ing/'+sha256+'.bin',
    {mode:'cors',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal});
  if(r.status!==200||!r.body){
    await r.body?.cancel().catch(()=>{});
    throw Error('存档读取失败');
  }
  const reader=r.body.getReader();
  const buffer=new Uint8Array(bytes);
  let n=0;
  try{
    for(;;){
      check();
      const {done,value}=await reader.read();
      if(done)break;
      if(n+value.length>bytes)throw Error('存档长度不符');
      buffer.set(value,n);
      n+=value.length;
    }
  }finally{await reader.cancel().catch(()=>{})}
  check();
  if(n!==bytes)throw Error('存档不完整');
  const hash=await crypto.subtle.digest('SHA-256',buffer);
  check();
  if(Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')!==sha256)
    throw Error('存档摘要不符');
  return new Blob([buffer]);
}
