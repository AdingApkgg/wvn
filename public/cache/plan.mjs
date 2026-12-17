import {createCasResolver} from '../player/cas-resources.mjs';

// 后台缓存分层稳定排序：核心脚本/小数据优先，WebP 图片与 Opus 音频次之，大体积 WebM/视频靠后，防止大视频阻塞小资源预热。
function cacheTier(row){
 const type=String(row.contentType??'').toLowerCase();
 if(/^video\//.test(type)||row.bytes>16*1024**2&&/^(?:video|audio)\//.test(type))return 2;
 if(/^(?:image|audio)\//.test(type))return 1;
 return row.bytes>16*1024**2?2:0;
}
export function makeResourcePlan(manifest,entry,{sharedEngine=true}={}){
 const resolver=createCasResolver(manifest,entry,{sharedEngine});
 const effective=new Map(resolver.files);if(sharedEngine)for(const [name,row] of resolver.engines)effective.set(name,row);
 const unique=new Map();
 for(const [path,row] of effective){
  const existing=unique.get(row.sha256);if(existing&&existing.bytes!==row.bytes)throw Error('Conflicting immutable resource size');
  if(existing)existing.paths.push(path);else unique.set(row.sha256,{...row,paths:[path]});
 }
 const rows=[...unique.values()].sort((a,b)=>cacheTier(a)-cacheTier(b)),totalBytes=rows.reduce((n,r)=>n+r.bytes,0);if(!Number.isSafeInteger(totalBytes))throw Error('Resource plan exceeds size limit');
 return {id:[entry.id,entry.versionId,manifest.inventorySha256,manifest.engineResources.id,sharedEngine?'shared':'original'].join('/'),pilot:entry.id,versionId:entry.versionId,inventorySha256:manifest.inventorySha256,engineId:manifest.engineResources.id,rows,totalBytes};
}
