// 公共资源由主站可信Worker管理；游戏沙箱仍通过受限接口取得资源。
export function resourceCacheOrigin(value:string|undefined,parentOrigin:string):string|null{
 if(!value)return null;
 let cache:URL,parent:URL;try{cache=new URL(value);parent=new URL(parentOrigin)}catch{throw Error('WG_RESOURCE_CACHE_ORIGIN must be the main HTTPS origin')}
 if(cache.protocol!=='https:'||cache.origin!==value||parent.origin!==parentOrigin||cache.username||cache.password||cache.origin!==parent.origin)throw Error('WG_RESOURCE_CACHE_ORIGIN must be the main HTTPS origin');
 return cache.origin;
}

// 反向代理可用HTTP回源；来源边界使用服务端配置的公网HTTPS地址。
export function resourceCacheOriginForRequest(value:string|undefined,accountOrigin:string|undefined,requestUrl?:string):string|null{
 return resourceCacheOrigin(value,accountOrigin??(requestUrl?new URL(requestUrl).origin:''));
}
