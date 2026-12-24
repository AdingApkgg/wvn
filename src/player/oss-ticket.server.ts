import {createHmac,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import type {PgDatabase} from '../database/postgres.ts';
import {readPlayerLines, readStorageConnection} from '../accounts/cdn-settings.server.ts';

const host='webgal.oss-cn-hongkong.aliyuncs.com';
const digestPattern=/^[0-9a-f]{64}$/;
const hash=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex');
const hmac=(key:Buffer|string,data:string)=>createHmac('sha256',key).update(data).digest();
type Pair={keyId:string;secret:string};

// 使用经签名目录生成的有序二进制索引，绝不以猜中某个摘要作为读取权限。
export function publicObjects(index:Buffer, expected:string) {
  if(!index.length||index.length%32||!digestPattern.test(expected)||hash(index)!==expected)
    throw Error('公开资源索引不匹配');
  return (digest:string)=>{
    if(!digestPattern.test(digest)) return false;
    const target=Buffer.from(digest,'hex');
    let lo=0,hi=index.length/32;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      const cmp=index.compare(target,0,32,mid*32,mid*32+32);
      if(!cmp)return true;
      if(cmp<0)lo=mid+1;
      else hi=mid;
    }
    return false;
  };
}

export function signOssObject(keys:Pair, digest:string, method:string, now=new Date()){
  if(!digestPattern.test(digest)||!['GET','HEAD'].includes(method)||!keys.keyId||!keys.secret)
    throw Error('无效资源请求');
  const date=now.toISOString().replace(/[-:]/g,'').slice(0,15)+'Z';
  const scope=date.slice(0,8)+'/cn-hongkong/oss/aliyun_v4_request';
  const algorithm='OSS4-HMAC-SHA256', path='/'+digest+'.bin';
  const query='x-oss-additional-headers=host&x-oss-credential='+encodeURIComponent(keys.keyId+'/'+scope)+
    '&x-oss-date='+date+'&x-oss-expires=300&x-oss-signature-version='+algorithm;
  const canonical=[method,'/webgal'+path,query,'host:'+host+'\n','host','UNSIGNED-PAYLOAD'].join('\n');
  let key:Buffer=Buffer.from('aliyun_v4'+keys.secret);
  for(const part of scope.split('/'))key=hmac(key,part);
  const signature=hmac(key,[algorithm,date,scope,hash(canonical)].join('\n')).toString('hex');
  return 'https://'+host+path+'?'+query+'&x-oss-signature='+signature;
}

export function createOssTicket(origin:string, contains:(digest:string)=>boolean, resolve:()=>Promise<Pair|null>){
  const headers={'content-type':'application/json','cache-control':'private, no-store, no-transform',
    'cross-origin-resource-policy':'same-origin','referrer-policy':'no-referrer','x-content-type-options':'nosniff'};
  const deny=(status:number)=>new Response(null,{headers,status});
  return async (request:Request)=>{
    const url=new URL(request.url);
    if(request.method!=='GET')return deny(405);
    const site=request.headers.get('sec-fetch-site');
    if((site&&site!=='same-origin')||(request.headers.has('origin')&&request.headers.get('origin')!==origin))return deny(403);
    const match=/^\/__wvn_cache\/oss-hk\/(GET|HEAD)\/([0-9a-f]{64})\.json$/.exec(url.pathname);
    if(url.search||!match||!contains(match[2]))return deny(404);
    try {
      const keys=await resolve();
      if(!keys)return deny(404);
      return new Response(JSON.stringify({url:signOssObject(keys,match[2],match[1])}),{headers});
    }catch{return deny(503)}
  };
}

export function deployedOssTicket(origin:string, db:PgDatabase){
  const expected=process.env.WVN_OSS_INDEX_SHA256;
  if(!expected)return undefined;
  const catalog=readFileSync('build/client/assets/wvn-player/catalog/v1/catalog.json');
  if(hash(catalog)!==process.env.WVN_OSS_CATALOG_SHA256)throw Error('签名目录版本不匹配');
  const contains=publicObjects(readFileSync('oss-objects.bin'),expected);
  return createOssTicket(origin,contains,async()=>{
    const {lines,revision}=await readPlayerLines(db);
    if(!lines.some(line=>line.signed==='oss-hk'))return null;
    const {store,credentials}=await readStorageConnection(db,'oss',revision);
    if(store.provider!=='oss'||store.bucket!=='webgal'||store.region!=='cn-hongkong'||
      store.objectPath!=='{sha256}.bin'||store.endpoint!=='https://{bucket}.oss-cn-hongkong.aliyuncs.com')return null;
    return credentials;
  });
}
