import {prepareDatabasePackManifest} from '../../scripts/lib/pack-database-manifest.mjs';
import {Hono} from 'hono';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {gzip} from 'node:zlib';
import {players} from '../../public/player/registry.mjs';
import assets from '../../ops/b2/public-assets.mjs';
import type {VersionResources} from '../platform/version-resources.server.ts';
import type {ResourceRepository} from '../resources/repository.ts';
import {ResourceRequestError, SHA256, validMetadata, validNamespace, type Resource} from '../resources/types.ts';
import {isAuditedLegacyAudioPath,isAuditedLegacyAudioResource} from '../../public/player/cas-legacy-audio.mjs';
import {validateConvertedOnsRegistration,type ConvertedRegistration} from './converted-registration.mjs';

const gzipAsync=promisify(gzip);
export const RENPY_RELEASE='renpy-b3b7d44e8352a8bcdb36adba5c307f3e7995e7ec7012b023fbe0809277554e96';
const ORIGIN='https://wvn-s3-zi0.saop.cc', RELEASE='releases/20261027-01/';
const MAX_ROWS=60000, MAX_BYTES=32*1024*1024;
export type ControlBundle={schema:number;entries:Record<string,{source:string;sha1:string;bytes:number;conversion?:unknown}>};
export type PackRolloutOptions={disabled?:boolean;allowedPilots?:Iterable<string>};
type Options={document:ControlBundle;namespace:string;inventorySha256:string;engineReleaseId:string;packRollout?:PackRolloutOptions};
type Entry=Resource & {path:string};
function pathOK(path:string){return typeof path==='string'&&path.length>0&&path.length<=12288&&!path.startsWith('/')&&!/[\\\u0000-\u001f\u007f]/.test(path)&&!path.split('/').some(p=>p==='.'||p==='..'||p==='');}
function checked(row:Resource,path:string,player?:unknown):Entry{
 if((!pathOK(path)&&!isAuditedLegacyAudioResource(player,{...row,path}))||!validMetadata(row,row.key)||!/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+(?:\s*;[^\r\n]*)?$/.test(row.contentType)||row.url!==`${ORIGIN}/${row.sha256}.bin`)throw Error('Invalid resource metadata');
 return {path,key:row.key,url:row.url,sha256:row.sha256,bytes:row.bytes,contentType:row.contentType};
}
function packAllowed(id:string,rollout?:PackRolloutOptions){
 const disabled=rollout?.disabled??(process.env.WG_CAS_PACK_DISABLED==='1');
 if(disabled)return false;
 if(rollout?.allowedPilots!==undefined){return new Set(rollout.allowedPilots).has(id);}
 const envPilots=process.env.WG_CAS_PACK_PILOTS?.trim();
 if(envPilots)return envPilots.split(',').map(v=>v.trim()).filter(Boolean).includes(id);
 return true;
}
// 仅组装已发布数据库元数据；不读取游戏、引擎和媒体正文，不缓存发布状态。
export class CasManifestService {
 constructor(private readonly versions:VersionResources,private readonly resources:ResourceRepository,private readonly options:Options,private readonly registeredPlayers:readonly (typeof players[number])[]=players){
  if(options.document.schema!==1||!validNamespace(options.namespace)||!SHA256.test(options.inventorySha256)||options.engineReleaseId!==RENPY_RELEASE)throw Error('Invalid CAS manifest configuration');
  for(const player of registeredPlayers)if('converted' in player&&player.converted)validateConvertedOnsRegistration(player,options.document.entries[player.id]);
 }
 private async published(namespace=this.options.namespace,version=this.options.inventorySha256){return !!await this.resources.manifest({namespace,version,limit:1});}
 private async dependency(originalPath:string,path:string,namespace=this.options.namespace){
  const row=await this.resources.findByOriginalPath(namespace,originalPath);if(!row)throw Error('Missing registered dependency');return checked(row,path);
 }
 private async resolveEngineFiles(kind:string,engineId:string,playerEngine:string){
  const engineFiles:Entry[]=[];
  if(kind==='RenPy')for(const file of ['renpy-pre.js','renpy.js','renpy.wasm','renpy.data'])engineFiles.push(await this.dependency(RELEASE+'engines/'+engineId+'/'+file,file));
  if(kind==='ONS')for(const file of ['onsyuri.js','onsyuri.wasm']){
   const row=await this.dependency(RELEASE+'games/clannad/'+file,file);if(file.endsWith('.wasm')&&row.sha256!==playerEngine)throw Error('ONS engine mismatch');engineFiles.push(row);
  }
  return engineFiles;
 }
 async packDocument(id:string,digest:string){
  if(!SHA256.test(digest))throw new ResourceRequestError('Invalid manifest digest');
  const pointerText=await this.manifest(id);if(pointerText===undefined)return;
  const pointer=JSON.parse(pointerText),meta=pointer.packManifest;
  if(pointer.delivery!=='cas-pack'||meta.sha256!==digest||meta.url!==`/api/player/${encodeURIComponent(id)}/pack-manifest/${digest}`)return;
  const body=await this.versions.packManifestBody(digest);if(body===undefined)throw Error('Registered manifest body missing');
  prepareDatabasePackManifest(body,{pilot:id,versionId:pointer.versionId,inventorySha256:pointer.inventorySha256,manifestSha256:digest,manifestBytes:meta.bytes,pageBytes:meta.pageBytes,smallFileMaxBytes:meta.smallFileMaxBytes,packCount:meta.packCount,entryCount:meta.entryCount});
  // 返回前重新检查公开状态和版本绑定；不缓存历史发布权限。
  const current=await this.manifest(id);if(current===undefined)return;if(current!==pointerText)throw Error('Pack binding changed');
  return body;
 }
 async manifest(id:string,engine?:string){
  const player=this.registeredPlayers.find(p=>p.id===id);if(!player)return;
  const conversion:ConvertedRegistration|undefined='converted' in player&&player.converted?validateConvertedOnsRegistration(player,this.options.document.entries[id]):undefined;
  const namespace=conversion?.namespace??this.options.namespace, expectedInventory=conversion?.inventorySha256??this.options.inventorySha256;
  const kind='runtimeKind' in player?player.runtimeKind:'ONS';
  const engineId=kind==='RenPy'?this.options.engineReleaseId:player.engine;
  if(engine!==undefined&&engine!==engineId)throw new ResourceRequestError();
  // 已启用混合 Pack 的版本直接单主键返回紧凑 CDN 静态清单指针，消除运行期逐文件分页扫库。
  if(!conversion&&packAllowed(id,this.options.packRollout)&&typeof this.versions.findPackBinding==='function'){
   const packBinding=await this.versions.findPackBinding(player.versionId);
   if(packBinding?.enabled){
    if(packBinding.namespace!==this.options.namespace||packBinding.inventorySha256!==this.options.inventorySha256)throw Error('Unregistered pack inventory');
    if(!SHA256.test(packBinding.manifestSha256)||!Number.isSafeInteger(packBinding.manifestBytes)||packBinding.manifestBytes<1||packBinding.manifestBytes>MAX_BYTES)throw Error('Invalid pack manifest binding');
    if(!await this.published())return;
    const engineFiles=await this.resolveEngineFiles(kind,engineId,player.engine);
    const finalPack=await this.versions.findPackBinding(player.versionId);
    if(!finalPack?.enabled||!await this.published())return;
    if(finalPack.manifestSha256!==packBinding.manifestSha256||finalPack.inventorySha256!==packBinding.inventorySha256)throw Error('Pack binding changed');
    return JSON.stringify({
     schema:1,
     delivery:'cas-pack',
     pilot:id,
     versionId:player.versionId,
     inventorySha256:packBinding.inventorySha256,
     resourceOrigin:ORIGIN,
     packManifest:{
      sha256:packBinding.manifestSha256,
      bytes:packBinding.manifestBytes,
      url:packBinding.manifestInDatabase?`/api/player/${encodeURIComponent(id)}/pack-manifest/${packBinding.manifestSha256}`:`${ORIGIN}/${packBinding.manifestSha256}.bin`,
      pageBytes:packBinding.pageBytes,
      smallFileMaxBytes:packBinding.smallFileMaxBytes,
      packCount:packBinding.packCount,
      entryCount:packBinding.entryCount,
     },
     engineResources:{id:engineId,files:engineFiles},
    });
   }
  }
  let cursor:string|undefined, inventory:string|undefined, bytes=0;
  const entries=new Map<string,Entry>(), cursors=new Set<string>();
  do {
   const page=await this.versions.manifest(player.versionId,{limit:500,cursor});if(!page)return;
   if(page.versionId!==player.versionId||!SHA256.test(page.inventorySha256)||inventory&&inventory!==page.inventorySha256)throw Error('Inconsistent inventory');
   inventory=page.inventorySha256;
   if(inventory!==expectedInventory)throw Error('Unregistered inventory');
   for(const row of page.resources){const item=checked(row,row.path,player);if(entries.has(item.path)||entries.size>=MAX_ROWS)throw Error('Invalid manifest size or duplicate');bytes+=Buffer.byteLength(JSON.stringify(item));if(bytes>MAX_BYTES)throw Error('Manifest too large');entries.set(item.path,item);}
   cursor=page.nextCursor??undefined;if(cursor){if(cursors.has(cursor))throw Error('Repeated cursor');cursors.add(cursor);}
  }while(cursor);
  if(!await this.published(namespace,expectedInventory))return;
  if(conversion&&entries.size!==conversion.resourceCount)throw Error('Converted inventory size differs');
  const aliases=assets.media as Record<string,string>;
  const gameAliases=conversion?[]:Object.entries(aliases).filter(([alias])=>alias.startsWith(id+'\0'));
  if(gameAliases.length){
   const byLower=new Map<string,string[]>();
   for(const path of entries.keys()){const key=path.toLowerCase();const list=byLower.get(key);if(list)list.push(path);else byLower.set(key,[path]);}
   for(const [alias,file] of gameAliases){
    const relative=alias.slice(id.length+1);if(!/^[0-9a-f]{64}\.(?:mp4|webm|opus|ogg|webp)$/.test(file))throw Error('Invalid media registration');
    const matches=byLower.get(relative);if(!matches||matches.length!==1)throw Error('Missing or ambiguous media alias');
    entries.set(matches[0],await this.dependency(RELEASE+'media/'+file,matches[0]));
   }
  }
  const engineFiles:Entry[]=[];
  if(kind==='RenPy')for(const file of ['renpy-pre.js','renpy.js','renpy.wasm','renpy.data'])engineFiles.push(await this.dependency(RELEASE+'engines/'+engineId+'/'+file,file));
  if(conversion)for(const expected of conversion.engineResources){
   const row=await this.dependency(expected.originalPath,expected.path,namespace);
   if(['key','sha256','bytes','contentType','url'].some(key=>row[key as keyof Entry]!==expected[key as keyof typeof expected]))throw Error('Converted engine metadata differs');
   engineFiles.push(row);
  }
  if(kind==='ONS'&&!conversion)for(const file of ['onsyuri.js','onsyuri.wasm']){
   const row=await this.dependency(RELEASE+'games/clannad/'+file,file);if(file.endsWith('.wasm')&&row.sha256!==player.engine)throw Error('ONS engine mismatch');engineFiles.push(row);
  }
  const source=this.options.document.entries[id];
  if(!source||source.bytes>MAX_BYTES||Buffer.byteLength(source.source)!==source.bytes||createHash('sha1').update(source.source).digest('hex')!==source.sha1)throw Error('Public control source differs');
  let ons;
  if(kind==='ONS'){
   const raw=JSON.parse(source.source);if(!Array.isArray(raw.files)||raw.files.length>MAX_ROWS||!Array.isArray(raw.args)||raw.args.length)throw Error('Invalid ONS manifest');
   const paths=new Set<string>();const files=raw.files.filter((f:{path:string})=>!/(^|\/)\.nomedia$/.test(f.path)).map((f:{path:string;url?:string;lazyload?:boolean})=>{
    if((!pathOK(f.path)&&!isAuditedLegacyAudioPath(player,f.path))||paths.has(f.path)||f.url&&f.url!==f.path&&f.url!=='./'+f.path||f.lazyload!==undefined&&typeof f.lazyload!=='boolean')throw Error('Unsafe ONS path');
    paths.add(f.path);const resource=entries.get(f.path);if(!resource)throw Error('Missing ONS resource');return {path:f.path,lazyload:f.lazyload??true,url:resource.url};
   });
   ons={pilot:id,title:player.title,versionId:player.versionId,engine:player.engine,...(conversion?{engineRelease:conversion.engineRelease}:{}),gamedir:'/game',savedir:'/save',args:[],resourceOrigin:ORIGIN,files};
  }
  // 页面遍历期间撤销发布也必须失败；复查只读状态，不缓存旧清单。
  const final=await this.versions.manifest(player.versionId,{limit:1});
  if(!final||!await this.published(namespace,expectedInventory))return;
  if(final.inventorySha256!==inventory)throw Error('Inventory changed');
  const result={schema:1,delivery:'cas',pilot:id,versionId:player.versionId,inventorySha256:inventory,resourceOrigin:ORIGIN,resources:[...entries.values()],engineResources:{id:conversion?.engineRelease.id??engineId,files:engineFiles},...(ons?{ons}:{})};
  const body=JSON.stringify(result);if(Buffer.byteLength(body)>MAX_BYTES)throw Error('Manifest too large');return body;
 }
}
function acceptsGzip(value:string){
 const values=new Map(value.toLowerCase().split(',').map(part=>{const [name,...params]=part.trim().split(/\s*;\s*/);const q=params.find(p=>p.startsWith('q='))?.slice(2)??'1';return [name,/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(q)?Number(q):0] as const;}));
 return (values.get('gzip')??values.get('*')??0)>0;
}
export function createCasManifestApp(service:CasManifestService){
 const app=new Hono();
 app.onError((error,c)=>c.json({error:error instanceof ResourceRequestError?'invalid_request':'resource_unavailable'},error instanceof ResourceRequestError?400:503));
 app.all('/api/player/:id/pack-manifest/:sha',async c=>{
  c.header('Cache-Control','no-store, no-transform');c.header('Access-Control-Allow-Origin','*');c.header('Cross-Origin-Resource-Policy','cross-origin');
  if(!['GET','HEAD'].includes(c.req.method))return c.body(null,405,{Allow:'GET, HEAD'});
  if(new URL(c.req.url).search)throw new ResourceRequestError('Unexpected query');
  const body=await service.packDocument(c.req.param('id'),c.req.param('sha'));if(body===undefined)return c.json({error:'not_found'},404);
  const compressed=acceptsGzip(c.req.header('Accept-Encoding')??''),data=compressed?new Uint8Array(await gzipAsync(body)):body;
  return new Response(c.req.method==='HEAD'?null:data,{headers:{'cache-control':'no-store, no-transform','content-type':'application/json; charset=utf-8','content-length':String(typeof data==='string'?Buffer.byteLength(data):data.byteLength),'access-control-allow-origin':'*','cross-origin-resource-policy':'cross-origin','x-content-type-options':'nosniff','vary':'Accept-Encoding',...(compressed?{'content-encoding':'gzip'}:{})}});
 });
 app.all('/api/player/:id/resources',async c=>{
  c.header('Cache-Control','no-store, no-transform');
  if(!['GET','HEAD'].includes(c.req.method))return c.body(null,405,{Allow:'GET, HEAD'});
  const query=new URL(c.req.url).searchParams;
  if([...query.keys()].some(key=>key!=='engine'||query.getAll(key).length!==1)||query.has('engine')&&!/^[A-Za-z0-9_-]{1,128}$/.test(query.get('engine')!))throw new ResourceRequestError();
  const body=await service.manifest(c.req.param('id'),query.get('engine')??undefined);if(body===undefined)return c.json({error:'not_found'},404);
  const compressed=acceptsGzip(c.req.header('Accept-Encoding')??'');const data=compressed?new Uint8Array(await gzipAsync(body)):body;
  return new Response(c.req.method==='HEAD'?null:data,{headers:{'cache-control':'no-store, no-transform','content-type':'application/json; charset=utf-8','content-length':String(typeof data==='string'?Buffer.byteLength(data):data.byteLength),'vary':'Accept-Encoding','x-content-type-options':'nosniff',...(compressed?{'content-encoding':'gzip'}:{})}});
 });return app;
}
