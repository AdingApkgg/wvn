import fs from 'node:fs/promises';import path from 'node:path';
import {enabledCdnConfig,initialCdnConfig} from '../../public/cache/cdn.mjs';
export const cacheBridgeModules=Object.freeze(['cache/bridge.mjs','cache/cdn.mjs','cache/client.mjs','cache/worker.mjs','cache/scheduler.mjs','cache/plan.mjs','cache/store.mjs','cache/download.mjs','cache/vendor/noble-hashes/sha2.js','cache/vendor/noble-hashes/_md.js','cache/vendor/noble-hashes/_u64.js','cache/vendor/noble-hashes/utils.js','player/cas-resources.mjs','player/cas-legacy-audio.mjs','cache/pack-download.mjs','cache/resource-plan.mjs','cache/resource-session.mjs','ons/resource-cache.mjs','player/resource-location.mjs','player/resource-download.mjs','player/pack-manifest.mjs']);
const modules=new Set(cacheBridgeModules);
export function createCacheBridgeHandler({parentOrigin,root=path.resolve('public'),getLines=()=>initialCdnConfig}){
 if(new URL(parentOrigin).origin!==parentOrigin||!parentOrigin.startsWith('https://'))throw Error('Invalid parent origin');
 const policy=hosts=>`default-src 'none'; script-src 'self'; worker-src 'self'; connect-src ${hosts}; frame-ancestors ${parentOrigin}; base-uri 'none'; object-src 'none'`;
 const headers={'cross-origin-embedder-policy':'require-corp','cross-origin-resource-policy':'same-origin','cache-control':'no-store, no-transform','x-content-type-options':'nosniff','referrer-policy':'no-referrer','content-security-policy':policy('https://wvn-s3-zi0.saop.cc')};
 return async request=>{
  const requestOrigin=request.headers.get('Origin');if(requestOrigin&&requestOrigin!==parentOrigin)return new Response(null,{status:403,headers});
  if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers});
  const url=new URL(request.url),prefix='/__wvn_cache/';if(!url.pathname.startsWith(prefix)||url.search)return new Response(null,{status:404,headers});const file=url.pathname.slice(prefix.length);

  let responseHeaders=headers;
  if(file==='lines.json'||file==='cache/worker.mjs'){
   const config=enabledCdnConfig(await getLines());
   if(file==='lines.json')return new Response(request.method==='HEAD'?null:JSON.stringify(config),{headers:{...headers,'content-type':'application/json; charset=utf-8'}});
   const hosts=new Set(['https://wvn-s3-zi0.saop.cc',...config.lines.map(line=>new URL(line.template).origin)]);
   if(config.lines.some(line=>line.signed==='oss-hk'))hosts.add(parentOrigin+'/__wvn_cache/oss-hk/');
   responseHeaders={...headers,'content-security-policy':policy([...hosts].join(' '))};
  }
  if(!modules.has(file))return new Response(null,{status:404,headers});
  try{return new Response(request.method==='HEAD'?null:await fs.readFile(path.join(root,file)),{headers:{...responseHeaders,'content-type':'text/javascript; charset=utf-8'}})}catch{return new Response(null,{status:404,headers})}
 };
}
