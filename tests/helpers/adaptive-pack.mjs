import {createHash} from 'node:crypto';
import {createOnsResourcePlan,createOnsResourceSession} from '../../public/ons/resource-cache.mjs';
import {validatePackManifest,hydrateCasManifestFromPack,casOrigin} from '../../public/player/pack-manifest.mjs';
export const sha=data=>createHash('sha256').update(data).digest('hex');
export class PackStore{
  rows=new Map();
  async get(key){return structuredClone(this.rows.get(key)??null)}
  async list(){return [...this.rows.values()].map(({data,...row})=>({...row}))}
  async putBounded(row,max){return this.putBoundedBatch([row],max)}
  async putBoundedBatch(batch,max){for(const row of batch){if(row.size>max)continue;this.rows.delete(row.key);while([...this.rows.values()].reduce((n,r)=>n+r.size,0)+row.size>max){this.rows.delete(this.rows.keys().next().value)}this.rows.set(row.key,structuredClone(row))}return [...this.rows.values()].reduce((n,r)=>n+r.size,0)}
  async remove(keys){for(const k of keys)this.rows.delete(k)}
  async touch(key,time){const row=this.rows.get(key);if(row)row.accessedAt=time}
  close(){}
}
export async function adaptiveFixture(options={}){
 const pageBytes=65536,pageCount=options.pageCount??16,body=Buffer.alloc(pageBytes*pageCount);
 for(let i=0;i<pageCount;i++)body.fill(i,i*pageBytes,(i+1)*pageBytes);
 const hashes=Array.from({length:pageCount},(_,i)=>sha(body.subarray(i*pageBytes,(i+1)*pageBytes))),packSha=sha(body),engineSha=sha('engine-fixture'),pilot={id:'clannad',versionId:'legacy-a1a835ec6184bfd5142f454f',engine:engineSha};
 const doc={schema:1,format:'wvn-pack-manifest-v1',pilot:pilot.id,versionId:pilot.versionId,inventorySha256:'a'.repeat(64),resourceOrigin:casOrigin,pageBytes,smallFileMaxBytes:262144,mimeTable:['audio/ogg'],packs:[{id:'stream-0',kind:'stream',sha256:packSha,bytes:body.length,url:`${casOrigin}/${packSha}.bin`,pageBytes,pageHashes:hashes}],entries:hashes.map((h,i)=>[`voice/${String(i).padStart(3,'0')}.ogg`,0,pageBytes,h,1,0,i*pageBytes]),engineResources:{id:engineSha,files:[{path:'onsyuri.js',key:'e-js',url:`${casOrigin}/${engineSha}.bin`,sha256:engineSha,bytes:14,contentType:'text/javascript'},{path:'onsyuri.wasm',key:'e-wasm',url:`${casOrigin}/${engineSha}.bin`,sha256:engineSha,bytes:14,contentType:'application/wasm'}]},ons:{pilot:pilot.id,title:'Fixture',versionId:pilot.versionId,engine:engineSha,gamedir:'/game',savedir:'/save',args:[]}};
 const manifest=hydrateCasManifestFromPack(validatePackManifest(doc),sha(JSON.stringify(doc))),plan=await createOnsResourcePlan(pilot,manifest.ons,'https://localhost',undefined,manifest);
 const store=options.store??new PackStore(),calls=[];
 const fetcher=async(url,init)=>{const range=new Headers(init.headers).get('range'),m=/^bytes=(\d+)-(\d+)$/.exec(range??'');if(!m)throw Error('Unexpected non-Range request');const start=+m[1],end=+m[2],call={url,range,start,end,signal:init.signal};calls.push(call);
  if(options.respond)return options.respond({url,init,start,end,call,body});
  return new Response(body.subarray(start,end+1),{status:206,headers:{'content-range':`bytes ${start}-${end}/${body.length}`,'content-length':String(end-start+1)}});
 };
 const session=createOnsResourceSession({plan,store,fetcher,idleMs:options.idleMs??1,prefetchBytes:options.prefetchBytes??8*pageBytes,streamReadBytes:pageBytes,...options.session});
 const load=index=>session.load(`game:voice/${String(index).padStart(3,'0')}.ogg`);
 return{plan,store,body,doc,manifest,pilot,fetcher,calls,session,load,pageBytes,packSha};
}
