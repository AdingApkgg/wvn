import {buildHybridPacks} from '../../scripts/migration/pack-cas.mjs';
import {validatePackManifest,hydrateCasManifestFromPack,casOrigin} from '../../public/player/pack-manifest.mjs';
import {sha} from './adaptive-pack.mjs';

export async function allEnginePackFixture(runtimeKind){
 const objects=new Map(),engine=sha(runtimeKind+'-engine'),pilot={id:'fixture-'+runtimeKind.toLowerCase(),versionId:'legacy-a1a835ec6184bfd5142f454f',engine,runtimeKind};
 const enginePaths=runtimeKind==='ONS'?['onsyuri.js','onsyuri.wasm']:runtimeKind==='RenPy'?['renpy-pre.js','renpy.js','renpy.wasm','renpy.data']:[];
 const files=enginePaths.map(path=>{const data=Buffer.from(runtimeKind+'-'+path),digest=sha(data);objects.set(`${casOrigin}/${digest}.bin`,data);return{path,key:'engine:'+path,url:`${casOrigin}/${digest}.bin`,sha256:digest,bytes:data.length,contentType:path.endsWith('.js')?'text/javascript':path.endsWith('.wasm')?'application/wasm':'application/octet-stream'}});
 if(runtimeKind==='ONS')pilot.engine=files.find(f=>f.path==='onsyuri.wasm').sha256;
 const items=Array.from({length:16},(_,n)=>({path:`voice/${String(n).padStart(3,'0')}.ogg`,data:Buffer.alloc(65536,n),contentType:'audio/ogg',lazyload:true}));
 if(runtimeKind==='RenPy')items.push({path:'renpy.js',data:Buffer.from('original-renpy-source'),contentType:'text/javascript',lazyload:false});
 const built=await buildHybridPacks({runtimeKind,pilot:pilot.id,title:runtimeKind+' resource contract',versionId:pilot.versionId,inventorySha256:'a'.repeat(64),engine:pilot.engine,engineResources:{id:engine,files},items});
 for(const item of items)objects.set(`${casOrigin}/${sha(item.data)}.bin`,item.data);
 for(const pack of built.packs)objects.set(pack.descriptor.url,pack.data);
 const manifest=hydrateCasManifestFromPack(validatePackManifest(built.manifest),built.manifestSha256);
 return{pilot,manifest,objects,packURLs:new Set(built.packs.map(p=>p.descriptor.url))};
}
