import type {Hono} from 'hono';
import {resourceCacheOrigin} from './cache-config.server.ts';
import {createCacheBridgeHandler} from './cache-bridge.server.mjs';
/** Only fixed public modules are exposed; game bytes remain on the registered CDN. */
export function registerSameOriginResourceCache(app:Hono,{origin,cacheOrigin,root,getLines}:{origin:string;cacheOrigin?:string;root?:string;getLines?:()=>Promise<import('../../public/cache/cdn.mjs').CdnConfig>}){
 if(!resourceCacheOrigin(cacheOrigin,origin))return false;
 const handle=createCacheBridgeHandler({parentOrigin:origin,root,getLines});
 app.all('/__wvn_cache/*',c=>handle(c.req.raw));
 return true;
}
