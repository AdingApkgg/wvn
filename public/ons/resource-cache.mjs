import {createResourcePlan} from '../cache/resource-plan.mjs';
import {createCasResolver,resourceOriginForManifest} from '../player/resource-location.mjs';
// 资源缓存独立于账号与存档数据库。仅允许可信页面核准的本作资源清单、Packfile 和固定 WASM。
const digest=async data=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',data))].map(x=>x.toString(16).padStart(2,'0')).join('');
function resourcePath(path){return typeof path==='string'&&path.length>0&&path.length<=240&&!/[\\%:?\u0000-\u001f\u007f]/u.test(path)&&path.split('/').every((part,index,all)=>part&&part!=='.'&&part!=='..'&&(!part.startsWith('.')||index===all.length-1&&/^\.[^.]+\.(?:ogg|opus)$/i.test(part)))&&(!path.includes('#')||/\.(ogg|opus|mp3|wav)$/i.test(path))&&!/\.(html?|[cm]?js|wasm|svg|exe|ps1|py)$/i.test(path)}
export async function createOnsResourcePlan(pilot,manifest,origin,release,casManifest){
 if(!pilot||!/^[a-z0-9-]{1,100}$/.test(pilot.id)||!/^https?:$/.test(new URL(origin).protocol)||new URL(origin).origin!==origin||manifest?.pilot!==pilot.id||manifest.versionId!==pilot.versionId||manifest.engine!==pilot.engine||!/^[a-f0-9]{64}$/.test(manifest.engine)||!Array.isArray(manifest.files)||manifest.files.length>60000)throw Error('资源缓存清单不匹配');
 const assetOrigin=resourceOriginForManifest(manifest.resourceOrigin,origin),direct=assetOrigin!==origin;
 const cas=casManifest?createCasResolver(casManifest,pilot):null;
 const files=[],names=new Set();
 for(const row of manifest.files){
  if((cas?!cas.files.has(row?.path):!resourcePath(row?.path))||names.has(row.path.toLowerCase())||typeof row.lazyload!=='boolean'||row.url!==(cas?cas.files.get(row.path)?.url:(direct?assetOrigin:"")+`/__ons/data/${pilot.id}/`+row.path.split('/').map(encodeURIComponent).join('/')))throw Error('资源缓存路径无效');
  names.add(row.path.toLowerCase());files.push({path:row.path,url:row.url,lazyload:row.lazyload});
 }
 let wasmHash=pilot.engine,engine=`/__ons/engine/${pilot.engine}/`;
 if(manifest.engineRelease){
  if(!release||release.id!==manifest.engineRelease.id||!/^ons-[a-f0-9]{64}$/.test(release.id))throw Error('资源缓存引擎版本不匹配');
  const wasm=release.files?.find(f=>f.path==='onsyuri.wasm');if(!/^[a-f0-9]{64}$/.test(wasm?.sha256))throw Error('资源缓存引擎校验缺失');wasmHash=wasm.sha256;engine=`/__engines/resource/${release.id}/`;
 }
 const packManifest=casManifest?.packManifest;
 const revisionInput=packManifest?[pilot.id,pilot.versionId,packManifest.sha256??packManifest.packs.map(p=>p.sha256),files]:[pilot.id,pilot.versionId,files];
 const revision=await digest(new TextEncoder().encode(JSON.stringify(revisionInput))),namespace=`game/${pilot.id}/${pilot.versionId}/${revision}`,resources=new Map();
 // CAS走公共计划，只适配旧ONS的键与命名空间，已有页缓存可继续复用。
 if(casManifest){
  const common=await createResourcePlan(casManifest,pilot,{sharedEngine:false});
  for(const file of files){const row=common.resources.get('game:'+file.path);if(!row)throw Error('资源缓存文件不匹配');resources.set('game:'+file.path,{...row,key:namespace+'/'+file.path,namespace,lazy:file.lazyload})}
  const wasm=cas.engines.get('onsyuri.wasm');if(!wasm||wasm.sha256!==wasmHash)throw Error('资源缓存引擎校验缺失');
  resources.set('engine:wasm',{...wasm,kind:'engine',key:`engine/${wasmHash}/onsyuri.wasm`,namespace:'engine/'+wasmHash});
  return {...common,revision,namespace,resources,candidates:files.filter(f=>f.lazyload&&/\.(png|jpe?g|webp|ogg|opus|mp3|wav)$/i.test(f.path)).map(f=>'game:'+f.path),manifest};
 }
 for(const file of files)resources.set('game:'+file.path,{key:namespace+'/'+file.path,namespace,url:new URL(file.url,origin).href,path:file.path,kind:'game',lazy:file.lazyload});
 resources.set('engine:wasm',{key:`engine/${wasmHash}/onsyuri.wasm`,namespace:'engine/'+wasmHash,url:assetOrigin+engine+'onsyuri.wasm',kind:'engine',sha256:wasmHash});
 return {pilot:pilot.id,versionId:pilot.versionId,revision,namespace,resources,candidates:files.filter(f=>f.lazyload&&/\.(png|jpe?g|webp|ogg|opus|mp3|wav)$/i.test(f.path)).map(f=>'game:'+f.path),manifest};
}
// 兼容旧ONS调用；公共会话/存储只有一个实现。
export {createResourceSession as createOnsResourceSession,openResourceCacheStore,clearResourceCache as clearOnsResourceCache} from '../cache/resource-session.mjs';
