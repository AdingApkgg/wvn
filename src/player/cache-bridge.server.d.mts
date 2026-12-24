export const cacheBridgeModules:readonly string[];
export function createCacheBridgeHandler(options:{parentOrigin:string;root?:string;getLines?:()=>Promise<import('../../public/cache/cdn.mjs').CdnConfig>}):(request:Request)=>Promise<Response>;
