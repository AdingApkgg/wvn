// 不把 Bun 的服务端全局类型注入浏览器项目。
type Signer = new (options:Record<string,string|boolean>)=>{
  file(path:string):{presign(options:{method:"HEAD";expiresIn:number}):string}
};
import { AccountError } from "./errors.server.ts";
import type { StorageSource } from "./storage-lines.mjs";

type Connection = { store: StorageSource; credentials: {keyId:string;secret:string}|null };
type Head = (url:string,init:RequestInit) => Promise<Response>;

// 凭据只向已知厂商的官方区域 API 签名，绝不信任面板中的任意公开读取域名。
export async function probeStoredObject({store,credentials}:Connection,digest:string,head:Head=fetch) {
  const {bucket,region,provider,objectPath}=store;
  if (!credentials) throw new AccountError(409,"STORAGE_CREDENTIAL_REQUIRED");
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) ||
      !/^[a-z]{2,6}(?:-[a-z0-9]+){1,4}$/.test(region) || region.length>46 ||
      !/^[a-f0-9]{64}$/.test(digest) || !objectPath.includes("{sha256}"))
    throw new AccountError(400,"INVALID_STORAGE_PROBE");
  const path=objectPath.replace("{sha256}",digest);
  if (!/^[a-zA-Z0-9_./~-]+$/.test(path) || path.split("/").some(s=>!s||s==="."||s===".."))
    throw new AccountError(400,"INVALID_STORAGE_PROBE");
  const domain=provider==="b2"?"s3."+region+".backblazeb2.com":
    provider==="oss"?"oss-"+region+".aliyuncs.com":
    provider==="s3"?"s3."+region+".amazonaws.com":null;
  if(!domain) throw new AccountError(400,"UNSUPPORTED_STORAGE_PROBE");
  const endpoint="https://"+bucket+"."+domain;
  const start=performance.now();
  try {
    const {S3Client}=(globalThis as unknown as {Bun:{S3Client:Signer}}).Bun;
    const s3=new S3Client({endpoint,region,virtualHostedStyle:true,
      accessKeyId:credentials.keyId,secretAccessKey:credentials.secret});
    const signed=s3.file(path).presign({method:"HEAD",expiresIn:30});
    const url=new URL(signed);
    if(url.origin!==endpoint||url.pathname!=="/"+path||!url.searchParams.has("X-Amz-Signature"))throw Error();
    const response=await head(signed,{method:"HEAD",redirect:"error",credentials:"omit",
      signal:AbortSignal.timeout(6500),cache:"no-store",referrerPolicy:"no-referrer"});
    const length=response.headers.get("content-length");
    const bytes=length && /^\d+$/.test(length) && Number.isSafeInteger(Number(length)) ? Number(length) : null;
    return {status:response.status,bytes:response.status===200?bytes:null,elapsedMs:Math.round(performance.now()-start)};
  } catch {
    // 底层网络错误可能包含带签名的 URL。
    throw new AccountError(503,"STORAGE_PROBE_FAILED");
  }
}
