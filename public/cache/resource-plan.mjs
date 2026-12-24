import {createCasResolver} from '../player/cas-resources.mjs';
import {validatePackManifest,PACK_MANIFEST_FORMAT} from '../player/pack-manifest.mjs';
import {makeResourcePlan} from './plan.mjs';
const digest=async text=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))].map(x=>x.toString(16).padStart(2,'0')).join('');

// 与文件下载队列采用同一原/共享引擎选择；不依赖引擎名称或固定wasm路径。
export async function createResourcePlan(manifest,entry,{sharedEngine=true}={}){
 if(typeof sharedEngine!=='boolean')throw Error('Invalid shared engine selection');
 const selected=makeResourcePlan(manifest,entry,{sharedEngine}),resolver=createCasResolver(manifest,entry,{sharedEngine});
 const metadata=manifest.packManifest;let packs,pageBytes;
 if(metadata){
  if(!Array.isArray(metadata.packs))throw Error('Invalid Pack list');
  const packIndices=new Map(metadata.packs.map((pack,index)=>[pack.id,index]));
  const types=[...new Set(manifest.resources.map(row=>row.contentType))],indices=new Map(types.map((type,index)=>[type,index]));
  const doc={schema:1,format:PACK_MANIFEST_FORMAT,pilot:manifest.pilot,versionId:manifest.versionId,inventorySha256:manifest.inventorySha256,resourceOrigin:manifest.resourceOrigin,pageBytes:metadata.pageBytes,smallFileMaxBytes:metadata.smallFileMaxBytes,mimeTable:types,packs:metadata.packs,engineResources:manifest.engineResources,entries:manifest.resources.map(row=>{
   const tuple=[row.path,indices.get(row.contentType),row.bytes,row.sha256,1];if(!row.pack)return tuple;
   const index=packIndices.get(row.pack.id);
   if(index===undefined||row.pack.index!==undefined&&row.pack.index!==index)throw Error('Invalid Pack resource index');
   return [...tuple,index,row.pack.offset];
  })};
  const checked=validatePackManifest(doc);packs=new Map(checked.packs.map(pack=>[pack.id,pack]));pageBytes=checked.pageBytes;
 }
 const revision=await digest(JSON.stringify([selected.id,metadata?.sha256??null,selected.rows]));
 const namespace=`game/${entry.id}/${entry.versionId}/${revision}`,resources=new Map(),effective=new Map(resolver.files);
 if(sharedEngine)for(const [path,row]of resolver.engines)effective.set(path,row);
 const lazy=new Map(manifest.ons?.files?.map(row=>[row.path,row.lazyload])??[]);
 for(const [path,row]of effective){
  const engine=sharedEngine&&resolver.engines.get(path)===row;
  let pack;if(!engine&&row.pack){const source=packs?.get(row.pack.id);if(!source)throw Error('Pack resource has no registered pack');pack={id:source.id,kind:source.kind,sha256:source.sha256,bytes:source.bytes,url:source.url,pageBytes:source.pageBytes,offset:row.pack.offset}}
  const kind=engine?'engine':'game',key=kind+':'+path;
  resources.set(key,{key:namespace+'/'+kind+'/'+path,namespace,url:row.url,path,kind,lazy:!engine&&(pack?.kind==='stream'||lazy.get(path)===true),sha256:row.sha256,bytes:row.bytes,contentType:row.contentType,...(pack?{pack}:{})});
 }
 return{pilot:entry.id,versionId:entry.versionId,revision,namespace,resources,candidates:[...resources].filter(([,row])=>row.lazy&&/\.(png|jpe?g|webp|ogg|mp3|wav)$/i.test(row.path)).map(([key])=>key),manifest,...(packs?{packs,pageBytes}:{})};
}
