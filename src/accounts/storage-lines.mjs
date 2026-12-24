import {normalizeCdnConfig,enabledCdnConfig} from '../../public/cache/cdn.mjs';

function cleanStore(store) {
  const {id,name,provider,bucket,region,endpoint,objectPath}=store;
  if(!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)||typeof id!=='string'||typeof name!=='string'||
     !name.trim()||name.length>36||/[\p{Cc}\p{Cf}]/u.test(name)||
     !['b2','oss','s3','custom'].includes(provider))throw Error('请填写有效的存储名称和类型');
  if(typeof bucket!=='string'||!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)||bucket.includes('..')||
     typeof region!=='string'||!/^[a-z0-9-]{0,63}$/.test(region))throw Error('桶名或区域无效');
  if(typeof endpoint!=='string'||typeof objectPath!=='string'||objectPath.startsWith('/')||
     objectPath.length>230||endpoint.length>250||/[{}]/.test(objectPath.replace('{sha256}',''))||
     /[{}]/.test(endpoint.replace('{bucket}','')))throw Error('请检查存储端点和对象路径');
  const result={id,name:name.trim(),provider,bucket,region,endpoint:endpoint.trim().replace(/\/$/,''),objectPath};
  if(endpoint&&!result.endpoint.startsWith('https://'))throw Error('公开读取端点需使用 https://');
  const url=(result.endpoint||'https://storage.example.com').replace('{bucket}',bucket)+'/'+objectPath;
  normalizeCdnConfig({defaultId:id,revision:0,lines:[{id,name,enabled:true,match:'',template:url}]});
  return result;
}

export function lineTemplate(line,store) {
  if(!store)throw Error('线路关联的对象存储不存在');
  if(line.kind==='direct'){
    if(!store.endpoint||line.template!=='')throw Error('存储直连需要公开读取端点，并使用存储的对象路径');
    return store.endpoint.replace('{bucket}',store.bucket)+'/'+store.objectPath;
  }
  if(line.kind!=='cdn'||!line.template)throw Error('请填写 CDN URL 模板');
  return line.template.replace('{key}',store.objectPath).replace('{bucket}',store.bucket);
}

// 只发布展开后的公开读地址。存储信息、禁用线路和凭据均不属于播放器协议。
export function playerLines(input) {
  return enabledCdnConfig({...input,lines:input.lines.map(line=>({
    ...line,template:lineTemplate(line,input.stores.find(store=>store.id===line.storeId)),
    signed:line.storeId==='oss'&&line.kind==='direct'&&
      input.stores.some(s=>s.id==='oss'&&s.provider==='oss'&&s.region==='cn-hongkong'&&s.bucket==='webgal'&&
        s.endpoint==='https://{bucket}.oss-cn-hongkong.aliyuncs.com'&&s.objectPath==='{sha256}.bin')?'oss-hk':undefined,
  }))});
}

export function normalizeSettings(input) {
  if(!Array.isArray(input.stores)||!input.stores.length||input.stores.length>16)throw Error('请配置 1 至 16 个对象存储');
  const stores=input.stores.map(cleanStore);
  for(const field of ['id','name'])if(new Set(stores.map(s=>s[field])).size!==stores.length)throw Error('存储名称和标识不能重复');
  const lines=input.lines.map(line=>{
    const {id,name,enabled,match,kind,storeId}=line;
    const raw=line.template.trim();
    const template=raw&&!raw.startsWith('https://')?'https://'+raw:raw;
    if(template.length>512)throw Error('CDN URL 模板过长');
    return {id,name:name.trim(),enabled,match,kind,storeId,template};
  });
  const normalized={revision:input.revision,defaultId:input.defaultId,stores,lines};
  playerLines(normalized);
  return normalized;
}
