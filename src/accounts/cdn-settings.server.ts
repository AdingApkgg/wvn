import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import type {PgDatabase} from '../database/postgres.ts';
import {initialCdnConfig} from '../../public/cache/cdn.mjs';
import {normalizeSettings,playerLines,type StorageSource,type CredentialChange,type DeliverySettings} from './storage-lines.mjs';
import {AccountError} from './errors.server.ts';

const defaults:DeliverySettings={
  revision:0,defaultId:'primary',
  stores:[
    {id:'b2',name:'Backblaze B2',provider:'b2',bucket:'wvn-cas',region:'us-west-004',endpoint:'https://{bucket}.s3.us-west-004.backblazeb2.com',objectPath:'{sha256}.bin'},
    {id:'oss',name:'香港 OSS',provider:'oss',bucket:'webgal',region:'cn-hongkong',endpoint:'https://{bucket}.oss-cn-hongkong.aliyuncs.com',objectPath:'{sha256}.bin'},
  ],
  lines:[
    {...initialCdnConfig.lines[0],kind:'cdn',storeId:'b2'},
    {id:'oss-hk',name:'香港 OSS',kind:'direct',storeId:'oss',enabled:false,template:'',match:''},
  ],
};

function masterKey() {
  const value=process.env.WVN_STORAGE_CREDENTIAL_KEY;
  if(!value||!/^[A-Za-z0-9+/]{43}=$/.test(value))return null;
  const key=Buffer.from(value,'base64');
  return key.length===32&&key.toString('base64')===value?key:null;
}
function binding(s:StorageSource) {
  return JSON.stringify(['wvn-storage-v1',s.id,s.provider,s.bucket,s.region,s.endpoint]);
}
type Pair={keyId:string;secret:string};
function seal(store:StorageSource, credentials:Pair){
  const key=masterKey();
  if(!key)throw new AccountError(503,'STORAGE_KEY_UNAVAILABLE');
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(binding(store)));
  const data=Buffer.concat([cipher.update(JSON.stringify(credentials),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64');
}
function unseal(store:StorageSource, value:string):Pair {
  const key=masterKey();
  if(!key)throw new AccountError(503,'STORAGE_KEY_UNAVAILABLE');
  try{
    const body=Buffer.from(value,'base64');
    const cipher=createDecipheriv('aes-256-gcm',key,body.subarray(0,12));
    cipher.setAAD(Buffer.from(binding(store)));cipher.setAuthTag(body.subarray(12,28));
    return JSON.parse(Buffer.concat([cipher.update(body.subarray(28)),cipher.final()]).toString('utf8'));
  }catch{throw new AccountError(503,'STORAGE_KEY_UNAVAILABLE')}
}
async function load(db:PgDatabase){
  const row=await db.prepare('SELECT document FROM wg_cdn_settings WHERE id=1').get();
  return normalizeSettings(row?row.document:defaults);
}
export async function readPlayerLines(db:PgDatabase){
  return playerLines(await load(db));
}
export async function readCdnSettings(db:PgDatabase){
  const settings=await load(db);
  const rows=await db.prepare('SELECT storage_id FROM wg_cdn_credentials ORDER BY storage_id').all();
  return {...settings,credentialedIds:rows.map(row=>String(row.storage_id)),canEncrypt:!!masterKey()};
}

// 仅供服务端的存储客户端使用。公开读取、管理接口、审计均不经过此函数。
export async function readStorageConnection(db:PgDatabase,id:string,revision?:number){
  const row=await db.prepare('SELECT document, ciphertext FROM wg_cdn_settings LEFT JOIN wg_cdn_credentials ON storage_id=$1 WHERE id=1').get(id);
  const config=normalizeSettings(row?.document??defaults);
  if(revision!==undefined&&revision!==config.revision)throw new AccountError(409,'CDN_CONFLICT');
  const store=config.stores.find(s=>s.id===id);
  if(!store)throw new AccountError(404,'STORAGE_NOT_FOUND');
  return {store,credentials:row?.ciphertext?unseal(store,String(row.ciphertext)):null};
}

export async function saveCdnSettings(db:PgDatabase,input:DeliverySettings&{credentials?:CredentialChange[]},authorized:()=>Promise<boolean>){
  let next:DeliverySettings;
  try{next=normalizeSettings(input)}catch{throw new AccountError(400,'INVALID_CDN')}
  const changes=input.credentials??[];
  const ids=new Set(changes.map(c=>c.id));
  if(ids.size!==changes.length)throw new AccountError(400,'INVALID_CDN');
  return db.transaction(async()=>{
    if(!await authorized())throw new AccountError(403,'ADMIN_REQUIRED');
    const current=await readCdnSettings(db);
    if(next.revision!==current.revision)throw new AccountError(409,'CDN_CONFLICT');
    for(const previous of current.stores){
      if(!current.credentialedIds.includes(previous.id)||ids.has(previous.id))continue;
      const updated=next.stores.find(s=>s.id===previous.id);
      if(!updated||binding(previous)!==binding(updated))throw new AccountError(409,'STORAGE_REBIND_REQUIRED');
    }
    for(const change of changes){
      if('clear' in change){
        if(!current.credentialedIds.includes(change.id))throw new AccountError(400,'INVALID_CDN');
        await db.prepare('DELETE FROM wg_cdn_credentials WHERE storage_id=$1').run(change.id);
      }else{
        const store=next.stores.find(s=>s.id===change.id);
        if(!store)throw new AccountError(400,'INVALID_CDN');
        const ciphertext=seal(store,{keyId:change.keyId,secret:change.secret});
        await db.prepare('INSERT INTO wg_cdn_credentials(storage_id,ciphertext) VALUES($1,$2) ON CONFLICT(storage_id) DO UPDATE SET ciphertext=excluded.ciphertext,updated_at=now()').run(store.id,ciphertext);
      }
    }
    const saved={...next,revision:next.revision+1};
    await db.prepare('INSERT INTO wg_cdn_settings(id,document) VALUES(1,$1::jsonb) ON CONFLICT(id) DO UPDATE SET document=excluded.document,updated_at=now()')
      .run(JSON.stringify(saved));
    return readCdnSettings(db);
  },{lock:'wvn:admin-roles'});
}
