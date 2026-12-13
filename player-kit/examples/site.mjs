// 合作站后端示例。作品资源由浏览器向对象存储取，本站只提供配置、启动授权和清单。
import {sha} from '../packages/player/src/bytes.mjs';
import {parseLaunch,openReader} from '../packages/player/src/resources.mjs';

export async function createSite({origin,assetOrigin,entry,manifest,saveCompatibilityId,
    sharedEngine=false,startupPaths=[],mode='demand',identify}){
  if(![origin,assetOrigin].every(s=>new URL(s).origin===s&&s.startsWith('https://')))throw Error('INVALID_ORIGIN');
  if(!(manifest instanceof Uint8Array)||manifest.length>32*1024*1024)throw Error('INVALID_MANIFEST');
  const bytes=new Uint8Array(manifest);
  const m=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  // 只选取作品登记表里的公开字段，不能把数据库行或 URL 凭据传给浏览器。
  const fields=['id','versionId','title','engine','runtimeKind','mount','extraMount','legacyDirectory','engineFiles','packageFiles','sourceImport'];
  const safeEntry=structuredClone(Object.fromEntries(fields.filter(k=>Object.hasOwn(entry,k)).map(k=>[k,entry[k]])));
  const versionId=safeEntry.versionId,digest=sha(bytes);
  const version={entry:safeEntry,manifest:{sha256:digest,bytes:bytes.length},manifestOrigin:m.resourceOrigin,
    inventorySha256:m.inventorySha256,engineReleaseId:m.engineResources.id,saveCompatibilityId,sharedEngine,startupPaths:[...startupPaths]};
  const policy={runtimeBase:'/packages/player/',assetOrigins:[assetOrigin],versions:[version]};
  const grant=profileKey=>({versionId,manifestSha256:digest,profileKey,expiresAt:new Date(Date.now()+300000).toISOString()});
  // 启动时核对原始清单绑定、格式和登记范围。此处不下载游戏。
  const reader=await openReader({ref:{versionId},policy:{...policy,cache:false},mode:'demand',
    catalog:{resolve:async()=>grant('schema-check'),readManifest:async()=>bytes},
    objects:{locate:()=>{throw Error('UNEXPECTED_ASSET_READ')}}});
  reader.close();
  if(!['demand','background','complete'].includes(mode)||typeof identify!=='function')throw Error('INVALID_SETTINGS');
  const json=v=>new Response(JSON.stringify(v),{headers:{'Content-Type':'application/json','Cache-Control':'private, no-store'}});
  const launchPath='/examples/launch/'+encodeURIComponent(versionId), manifestPath='/examples/manifest/'+digest;
  return async request=>{
    const u=new URL(request.url);
    if(u.origin!==origin||u.search||![launchPath,manifestPath,'/examples/site.json'].includes(u.pathname))return null;
    if(request.method!=='GET')return new Response(null,{status:405,headers:{Allow:'GET'}});
    const profile=await identify(request,versionId);
    if(!profile)return new Response(null,{status:403,headers:{'Cache-Control':'no-store'}});
    if(u.pathname===launchPath){
      const info=grant(profile);
      parseLaunch(info,{versionId},policy);
      return json(info);
    }
    if(u.pathname===manifestPath)return new Response(bytes,{headers:{'Content-Type':'application/json','Cache-Control':'private, no-store'}});
    return json({versionId,mode,policy});
  };
}

// 只在该示例的公共静态文件路径上应用这些响应头。业务 API 不开放跨域。
export function staticHeaders(origin,pathname){
  if(new URL(origin).origin!==origin||!origin.startsWith('https://'))throw Error('INVALID_ORIGIN');
  const headers={'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
  const runtime='/packages/player/runtime/';
  if(['/packages/player/shell/game.html','/packages/player/shell/ons.html'].includes(pathname)){
    return {...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':[
      'sandbox allow-scripts',"default-src 'none'","script-src "+origin+runtime+" 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: data:",
      'connect-src blob:',"style-src 'unsafe-inline' blob:",'img-src data: blob:','media-src data: blob:',
      'font-src data: blob:','worker-src blob: data:',"object-src 'none'",'base-uri https://objects.wvn.invalid',
      "form-action 'none'","frame-src 'none'",'frame-ancestors '+origin
    ].join('; ')};
  }
  if(/^\/packages\/player\/runtime\/(?:ons|player|hash)\/[\w-]+\.m?js$/.test(pathname)){
    return {...headers,'Content-Type':'text/javascript; charset=utf-8','Access-Control-Allow-Origin':'*','Cross-Origin-Resource-Policy':'cross-origin'};
  }
  return null;
}
