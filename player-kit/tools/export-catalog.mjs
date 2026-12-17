// 只导出公开元数据。调用者提供数据库已批准的登记行和原始清单，不接收对象存储写入凭据。
import {link,mkdir,readFile,rename,rm,writeFile,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {bytesOf,check,digest,sha} from '../packages/player/src/bytes.mjs';
import {firstFramePolicy as calibratedPolicy} from './first-frame-policy.mjs';
import {openReader,validFirstFrameKernels} from '../packages/player/src/resources.mjs';
import {validateCatalog,signedBytes,catalogLimit} from '../packages/player/src/static-catalog.mjs';

const fields=['id','versionId','title','engine','runtimeKind','mount','extraMount','legacyDirectory','engineFiles','packageFiles','sourceImport'];
const pick=(row,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(row,k)).map(k=>[k,row[k]]));
// 只信任已登记且属于同一版清单的资源。永远不发布验收原始请求、网址或用户数据。
function firstFrameHints(m,manifestSha256,traces,policy){
  if(!Array.isArray(traces)||!Array.isArray(policy))return;
  const rules=policy.filter(r=>r?.versionId===m.versionId&&r.manifestSha256===manifestSha256);
  if(rules.length!==1)return;
  const {kernels,digests:measured}=rules[0];
  if(!validFirstFrameKernels(kernels)||!Array.isArray(measured)||!measured.length||measured.length>64)return;
  const matching=traces.filter(t=>t?.versionId===m.versionId&&t.manifestSha256===manifestSha256&&Array.isArray(t.reads));
  if(!matching.length)return;
  const files=new Map(m.entries?.map(r=>[r[0],r[3]])??m.resources.map(r=>[r.path,r.sha256]));
  const allowed=new Set(measured.filter(d=>digest(d)));
  if(allowed.size!==measured.length)return;
  const registered=new Set(files.values());
  const counts=new Map();
  for(const trace of matching){
    const seen=new Set();
    for(const request of trace.reads){
      const key=request?.key;
      const digest=m.ons&&typeof key==='string'&&key.startsWith('game:')?files.get(key.slice(5)):request?.sha256;
      if(allowed.has(digest)&&registered.has(digest))seen.add(digest);
    }
    for(const d of seen)counts.set(d,(counts.get(d)??0)+1);
  }
  // 优先保留跨样本反复命中的文件，同频时沿用实际读取顺序。
  const digests=[...counts].filter(([,n])=>n*2>matching.length)
    .sort((a,b)=>b[1]-a[1]).slice(0,64).map(([d])=>d);
  if(digests.length)return {versionId:m.versionId,manifestSha256,kernels:[...kernels],digests};
}
async function register(row,assetOrigins,traces,policy){
  const {manifest:body,manifestSha256,saveCompatibilityId,sharedEngine=false}=row;
  const startupPaths=[...(row.startupPaths??[])];
  check(body instanceof Uint8Array&&body.length<=32*1024*1024&&sha(body)===manifestSha256,'MANIFEST_INTEGRITY');
  const m=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));
  const entry=pick(row.entry,fields);
  if(entry.runtimeKind==='Artemis'){
    // 旧包从 HTMLMediaElement 同步取片头。只准备清单中明确登记的短片头，完整剧情视频按需读取。
    const intro='movie/logo_emote.mpg';
    const bytes=m.entries?.find(f=>f[0]===intro)?.[2]??m.resources?.find(f=>f.path===intro)?.bytes;
    if(bytes>0&&bytes<=1024*1024&&!startupPaths.includes(intro))startupPaths.push(intro);
    const boot=entry.sourceImport==='webgal-20261027'?'artemis.data':'root.pfs';
    const digest=m.entries?.find(f=>f[0]===boot)?.[3]??m.resources?.find(f=>f.path===boot)?.sha256;
    if(digest){
      check(!entry.packageFiles?.[boot]||entry.packageFiles[boot]===digest,'BOOTSTRAP_BINDING');
      entry.packageFiles={...entry.packageFiles,[boot]:digest};
    }
  }
  if(row.entry.converted){
    const factory=row.entry.registeredEngineRelease;
    check(!entry.runtimeKind&&factory?.kind==='ONS'&&factory.mode==='factory'&&
      factory.id===m.ons?.engineRelease?.id&&factory.id===m.engineResources.id&&
      m.ons.engine===entry.engine&&factory.files.length===2&&m.engineResources.files.length===2&&
      ['onsyuri.js','onsyuri.wasm'].every(path=>{
        const hash=entry.engineFiles?.[path];
        return hash&&[factory.files,m.engineResources.files,m.ons.engineRelease.files].every(files=>
          files.some(f=>f.path===path&&f.sha256===hash));
      }),'CONVERTED_ENGINE_BINDING');
  }
  const registration={entry,manifest:{sha256:manifestSha256,bytes:body.length},manifestOrigin:m.resourceOrigin,
    inventorySha256:m.inventorySha256,engineReleaseId:m.engineResources.id,sharedEngine,saveCompatibilityId,startupPaths};
  const hints=firstFrameHints(m,manifestSha256,traces,policy);
  if(hints)registration.firstFrameHints=hints;
  const reader=await openReader({ref:{versionId:entry.versionId},policy:{versions:[registration],assetOrigins,cache:false},
    catalog:{resolve:async()=>({versionId:entry.versionId,profileKey:'export-check',manifestSha256,
      expiresAt:new Date(Date.now()+60000).toISOString()}),readManifest:async()=>body},
    objects:{locate(){throw Error('UNEXPECTED_OBJECT_READ')}}});
  reader.close();
  return {workId:row.workId,editionLabel:row.editionLabel,
    externalIds:pick(row.externalIds??{},['vndb','bangumi']),registration};
}

// 新对象以硬链接原子落盘，已存在的对象只对账。目录切换仅在最后一次 rename。
async function publish(dir,name,bytes,immutable){
  const file=join(dir,name);
  async function reuse(){
    const stat=await lstat(file);
    check(stat.isFile()&&stat.size===bytes.length&&sha(await readFile(file))===sha(bytes),'EXISTING_MANIFEST');
    return false;
  }
  if(immutable){
    try{return await reuse()}catch(e){if(e.code!=='ENOENT')throw e}
  }
  const tmp=join(dir,'.'+crypto.randomUUID()+'.tmp');
  await writeFile(tmp,bytes,{flag:'wx',mode:0o644});
  try{
    if(!immutable)await rename(tmp,file);
    else try{await link(tmp,file)}catch(e){if(e.code!=='EEXIST')throw e;return await reuse()}
    return true;
  }finally{await rm(tmp,{force:true})}
}

export async function exportCatalog({items,dir,assetOrigins,objectUrlTemplate='{origin}/{sha256}.bin',
  signingKey,firstFrameTraces,firstFramePolicy=calibratedPolicy,generatedAt=new Date().toISOString()}){
  const doc={schema:1,format:'wvn-static-catalog-v1',generatedAt,assetOrigins,objectUrlTemplate,items:[]};
  await mkdir(dir,{recursive:true});
  const manifests=new Set();
  let created=0;
  for await(const row of items){
    if(row.publicDistribution!==true)continue;
    const bytes=new Uint8Array(row.manifest);
    const item=await register({...row,manifest:bytes},assetOrigins,firstFrameTraces,firstFramePolicy);
    doc.items.push(item);
    const {sha256}=item.registration.manifest;
    if(!manifests.has(sha256)){
      if(await publish(dir,sha256+'.bin',bytes,true))created++;
      manifests.add(sha256);
    }
  }
  validateCatalog(doc);
  async function encode(){
    if(signingKey){
      check(signingKey.algorithm?.namedCurve==='P-256','INVALID_SIGNING_KEY');
      const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},signingKey,signedBytes(doc));
      doc.signature=Buffer.from(sig).toString('base64url');
    }
    return bytesOf(JSON.stringify(doc)+'\n');
  }
  let body=await encode();
  // 可选提示不能挤掉必需的目录内容。裁剪后重新覆盖整个目录签名。
  if(body.length>catalogLimit&&doc.items.some(row=>row.registration.firstFrameHints)){
    for(const row of doc.items)delete row.registration.firstFrameHints;
    body=await encode();
  }
  check(body.length<=catalogLimit,'CATALOG_SIZE');
  await publish(dir,'catalog.json',body,false);
  return {versions:doc.items.length,created,reused:manifests.size-created,sha256:sha(body),signed:!!signingKey};
}
