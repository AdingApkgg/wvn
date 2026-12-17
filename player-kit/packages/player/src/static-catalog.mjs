import {bytesOf, check, digest, readBounded, sha} from './bytes.mjs';
import {validateRegistration} from './resources.mjs';
import {publicGet} from './public-get.mjs';

export const catalogLimit=4*1024*1024;
const httpsOrigin=s=>typeof s==='string'&&s.startsWith('https://')&&new URL(s).origin===s;
const text=s=>typeof s==='string'&&s.length>0&&s.length<=512&&!/[\u0000-\u001f]/.test(s);
const keys=['versionId','workId','vndb','bangumi'];
const signing={name:'ECDSA',hash:'SHA-256'};
export function signedBytes(doc){
  const {signature,...payload}=doc;
  return bytesOf(JSON.stringify(payload));
}
function freeze(value){
  if(value&&typeof value==='object'){
    if(Object.isFrozen(value))return value;
    for(const child of Object.values(value))freeze(child);
    Object.freeze(value);
  }
  return value;
}

export function validateCatalog(doc){
  check(doc?.schema===1&&doc.format==='wvn-static-catalog-v1'&&
    text(doc.generatedAt)&&Number.isFinite(Date.parse(doc.generatedAt))&&
    Array.isArray(doc.items)&&doc.items.length<=10000,'INVALID_CATALOG');
  check(Array.isArray(doc.assetOrigins)&&doc.assetOrigins.length>0&&doc.assetOrigins.length<=32&&
    doc.assetOrigins.every(httpsOrigin)&&new Set(doc.assetOrigins).size===doc.assetOrigins.length,'INVALID_ORIGIN');
  check(typeof doc.objectUrlTemplate==='string'&&doc.objectUrlTemplate.length<=512&&
    /^\{origin\}\/(?:[a-zA-Z0-9_-]+\/)*\{sha256\}\.bin$/.test(doc.objectUrlTemplate),'INVALID_TEMPLATE');
  const seen=new Set();
  for(const row of doc.items){
    const v=row?.registration,e=v?.entry,ids=row?.externalIds??{};
    check(text(row?.workId)&&text(e?.title)&&text(e.engine)&&text(e.versionId)&&
      (row.editionLabel===undefined||text(row.editionLabel))&&
      typeof ids==='object'&&!Array.isArray(ids)&&Object.keys(ids).every(k=>['vndb','bangumi'].includes(k))&&
      (ids.vndb===undefined||text(ids.vndb)&&/^v[1-9]\d*$/.test(ids.vndb))&&
      (ids.bangumi===undefined||text(ids.bangumi)&&/^[1-9]\d*$/.test(ids.bangumi)),'INVALID_ITEM');
    validateRegistration(v);
    check(!seen.has(e.versionId),'DUPLICATE_VERSION');
    seen.add(e.versionId);
    check((v.sharedEngine===undefined||typeof v.sharedEngine==='boolean')&&
      (v.startupPaths===undefined||Array.isArray(v.startupPaths)&&v.startupPaths.length<=256&&v.startupPaths.every(text)),'INVALID_REGISTRATION');
  }
}

async function get(url,limit,signal,cache){
  const r=await publicGet(url,{signal,cache,redirect:'error',credentials:'omit',referrerPolicy:'no-referrer'},'CATALOG_HTTP_');
  if(r.status!==200){await r.body?.cancel();throw Error('CATALOG_HTTP_'+r.status)}
  return readBounded(r,limit);
}
async function verify(doc,key){
  try{
    check(typeof doc.signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(doc.signature)&&!key.d,'CATALOG_SIGNATURE');
    const sig=Uint8Array.from(atob(doc.signature.replace(/-/g,'+').replace(/_/g,'/')+'=='),c=>c.charCodeAt(0));
    const pub=await crypto.subtle.importKey('jwk',key,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
    if(await crypto.subtle.verify(signing,pub,sig,signedBytes(doc)))return;
  }catch{}
  check(false,'CATALOG_SIGNATURE');
}

export async function createStaticCatalog({catalogUrl,publicKey,sha256,assetOrigins,signal,
    profileKey='local-guest',resolveLaunch,runtimeBase='/packages/player/',mode='demand',cache=true}){
  const url=new URL(catalogUrl);
  check(httpsOrigin(url.origin)&&!url.username&&!url.password&&!url.hash&&url.protocol==='https:','INVALID_CATALOG_URL');
  check((publicKey||digest(sha256))&&(sha256===undefined||digest(sha256)),'CATALOG_TRUST');
  check(Array.isArray(assetOrigins)&&assetOrigins.length&&assetOrigins.every(httpsOrigin),'UNTRUSTED_ORIGIN');
  const raw=await get(url,catalogLimit,signal,'no-cache');
  if(sha256!==undefined)check(sha(raw)===sha256,'CATALOG_DIGEST');
  const doc=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  if(publicKey)await verify(doc,publicKey);
  signal?.throwIfAborted();
  validateCatalog(doc);
  const origins=[...new Set(assetOrigins.filter(o=>doc.assetOrigins.includes(o)))];
  check(origins.length,'UNTRUSTED_ORIGIN');
  const versions=doc.items.map(row=>row.registration);
  const byId=new Map(versions.map(v=>[v.entry.versionId,v]));
  const items=doc.items.map(({registration:v,...other})=>({...other,versionId:v.entry.versionId,
    title:v.entry.title,engine:v.entry.runtimeKind??'ONS'}));
  freeze(items);freeze(versions);Object.freeze(origins);
  function findAll(query){
    const entries=Object.entries(query);
    check(entries.length&&entries.every(([k,v])=>keys.includes(k)&&text(v)),'INVALID_QUERY');
    return items.filter(row=>entries.every(([k,v])=>(k==='vndb'||k==='bangumi'?row.externalIds?.[k]:row[k])===v));
  }
  const catalog=Object.freeze({
    async resolve(ref,s){
      s.throwIfAborted();
      const version=byId.get(ref.versionId);
      check(version,'VERSION_NOT_REGISTERED');
      if(resolveLaunch)return resolveLaunch(ref,s);
      return {versionId:ref.versionId,manifestSha256:version.manifest.sha256,profileKey,
        expiresAt:new Date(Date.now()+300000).toISOString()};
    },
    async readManifest(v,s){
      const approved=byId.get(v.versionId);
      check(approved&&approved.manifest.sha256===v.manifest.sha256,'VERSION_NOT_REGISTERED');
      const {sha256,bytes}=approved.manifest;
      // 由会话的统一解码入口核对长度、摘要及版本绑定，避免重复哈希。
      return get(new URL(sha256+'.bin',url),bytes,s,'default');
    }
  });
  function forOrigin(origin){
    check(origins.includes(origin),'UNTRUSTED_ORIGIN');
    return freeze({mode,catalog,policy:{runtimeBase,assetOrigins:[origin],versions,cache},
      objects:{locate({sha256}){
        check(digest(sha256),'INVALID_OBJECT');
        return new URL(doc.objectUrlTemplate.replace('{origin}',origin).replace('{sha256}',sha256));
      }}});
  }
  return Object.freeze({generatedAt:doc.generatedAt,items,origins,findAll,forOrigin,source:forOrigin(origins[0]),
    find(query){const matches=findAll(query);check(matches.length<=1,'AMBIGUOUS_VERSION');return matches[0]}});
}
