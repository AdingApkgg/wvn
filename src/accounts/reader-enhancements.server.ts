import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { PgDatabase } from '../database/postgres.ts';
import { readingDay } from '../database/reader-enhancements.ts';
import { readerEnhancementContract,readerOrganizeSchema,readerCollectionCreateSchema,type ReaderLibraryEntry,type ReaderStatisticsData,type ReaderOverviewData } from '../api/contracts/reader-enhancements.ts';
import { registerJsonRoute } from '../api/route.server.ts';
import type { CatalogItem,LibraryStore } from './library.server.ts';
import type { AccountService } from './service.server.ts';
import { AccountError } from './errors.server.ts';
import { profileIdentity } from './saves.server.ts';

type Kind='tag'|'group';
type Organization=z.infer<typeof readerOrganizeSchema>;
export class ReaderEnhancementStore {
 constructor(private db:PgDatabase,private source:LibraryStore,private now=Date.now){}
 async coverageStart(){return Number((await this.db.prepare('SELECT coverage_start FROM wg_reader_metadata WHERE singleton=true').get())!.coverage_start)}
 async collections(owner:string){
  const rows=await this.db.prepare('SELECT id,kind,name FROM wg_reader_collections WHERE owner=$1 ORDER BY name,id').all(owner);
  const project=(kind:Kind)=>rows.filter(r=>r.kind===kind).map(r=>({id:String(r.id),name:String(r.name)}));
  return {tags:project('tag'),groups:project('group')};
 }
 async createCollection(owner:string,kind:Kind,name:string){
  const input=readerCollectionCreateSchema.safeParse({kind,name});if(!input.success)throw new AccountError(400,'COLLECTION_INVALID');
  return this.db.transaction(async()=>{
   const count=await this.db.prepare('SELECT count(*) AS n FROM wg_reader_collections WHERE owner=$1 AND kind=$2').get(owner,kind);
   if(Number(count!.n)>=(kind==='tag'?100:50))throw new AccountError(409,'COLLECTION_LIMIT');
   if(await this.db.prepare('SELECT 1 FROM wg_reader_collections WHERE owner=$1 AND kind=$2 AND name=$3').get(owner,kind,input.data.name))throw new AccountError(409,'COLLECTION_EXISTS');
   const id=randomUUID();await this.db.prepare('INSERT INTO wg_reader_collections(owner,id,kind,name) VALUES($1,$2,$3,$4)').run(owner,id,kind,input.data.name);
   return {id,name:input.data.name};
  },{lock:'wvn:library:'+owner});
 }
 async renameCollection(owner:string,kind:Kind,id:string,name:string){
  const input=readerCollectionCreateSchema.safeParse({kind,name});if(!input.success)throw new AccountError(400,'COLLECTION_INVALID');
  return this.db.transaction(async()=>{
   if(!await this.db.prepare('SELECT 1 FROM wg_reader_collections WHERE owner=$1 AND kind=$2 AND id=$3').get(owner,kind,id))throw new AccountError(404,'COLLECTION_NOT_FOUND');
   if(await this.db.prepare('SELECT 1 FROM wg_reader_collections WHERE owner=$1 AND kind=$2 AND name=$3 AND id<>$4').get(owner,kind,input.data.name,id))throw new AccountError(409,'COLLECTION_EXISTS');
   await this.db.prepare('UPDATE wg_reader_collections SET name=$1 WHERE owner=$2 AND kind=$3 AND id=$4').run(input.data.name,owner,kind,id);
   return {id,name:input.data.name};
  },{lock:'wvn:library:'+owner});
 }
 async deleteCollection(owner:string,kind:Kind,id:string){
  return this.db.transaction(async()=>{
   if(!await this.db.prepare('SELECT 1 FROM wg_reader_collections WHERE owner=$1 AND kind=$2 AND id=$3').get(owner,kind,id))throw new AccountError(404,'COLLECTION_NOT_FOUND');
   await this.db.prepare(`UPDATE wg_library SET revision=revision+1 WHERE user_id=$1 AND work_id IN (SELECT work_id FROM wg_reader_memberships WHERE owner=$1 AND collection_id=$2)`).run(owner,id);
   await this.db.prepare('DELETE FROM wg_reader_collections WHERE owner=$1 AND kind=$2 AND id=$3').run(owner,kind,id);
   return {ok:true as const};
  },{lock:'wvn:library:'+owner});
 }
 async library(owner:string,catalog?:CatalogItem[]):Promise<ReaderLibraryEntry[]>{
  const base=await this.source.list(owner);
  const metadata=await this.db.prepare('SELECT work_id,added_at,pinned FROM wg_library WHERE user_id=$1').all(owner);
  const memberships=await this.db.prepare(`SELECT m.work_id,m.collection_id,c.kind FROM wg_reader_memberships m JOIN wg_reader_collections c ON c.owner=m.owner AND c.id=m.collection_id WHERE m.owner=$1`).all(owner);
  const byId=new Map(metadata.map(r=>[String(r.work_id),r]));
  const visible=catalog?new Map(catalog.map(w=>[w.id,new Set(w.versions.map(v=>v.id))])):null;
  const plays=(await this.db.prepare('SELECT work_id,version_id,started_at,last_activity_at,seconds FROM wg_plays WHERE user_id=$1').all(owner)).filter(p=>!visible||visible.get(String(p.work_id))?.has(String(p.version_id)));
  return base.filter(e=>!visible||visible.has(e.workId)).map(e=>{
   const m=byId.get(e.workId)!,workPlays=plays.filter(p=>p.work_id===e.workId);
   const played=workPlays.filter(p=>p.last_activity_at!==null).map(p=>Number(p.last_activity_at)),opened=workPlays.map(p=>Number(p.started_at));
   return {...e,seconds:visible?workPlays.reduce((n,p)=>n+Number(p.seconds),0):e.seconds,
    lastVersionId:visible&&e.lastVersionId&&!visible.get(e.workId)?.has(e.lastVersionId)?null:e.lastVersionId,
    addedAt:m.added_at===null?null:Number(m.added_at),pinned:Boolean(m.pinned),lastPlayedAt:played.length?played.reduce((a,b)=>Math.max(a,b),0):null,lastOpenedAt:opened.length?opened.reduce((a,b)=>Math.max(a,b),0):null,
    tagIds:memberships.filter(r=>r.work_id===e.workId&&r.kind==='tag').map(r=>String(r.collection_id)),groupIds:memberships.filter(r=>r.work_id===e.workId&&r.kind==='group').map(r=>String(r.collection_id))};
  });
 }
 async organize(owner:string,input:Organization,catalog?:CatalogItem[]):Promise<ReaderLibraryEntry[]>{
  const parsed=readerOrganizeSchema.safeParse(input);if(!parsed.success)throw new AccountError(400,'LIBRARY_INVALID');
  const body=parsed.data;
  return this.db.transaction(async()=>{
   // 与单作品修改、会话计时共享 owner 锁；统一排序使行锁顺序确定。
   const items=[...body.items].sort((a,b)=>a.workId.localeCompare(b.workId));
   for(const item of items){
    const row=await this.db.prepare('SELECT revision FROM wg_library WHERE user_id=$1 AND work_id=$2 FOR UPDATE').get(owner,item.workId);
    if(!row||Number(row.revision)!==item.revision)throw new AccountError(409,'CONTENT_CONFLICT');
   }
   for(const [kind,ids] of [['tag',body.tagIds],['group',body.groupIds]] as const)if(ids){
    if(new Set(ids).size!==ids.length)throw new AccountError(400,'LIBRARY_INVALID');
    for(const id of ids)if(!await this.db.prepare('SELECT 1 FROM wg_reader_collections WHERE owner=$1 AND kind=$2 AND id=$3').get(owner,kind,id))throw new AccountError(404,'COLLECTION_NOT_FOUND');
   }
   for(const item of items){
    await this.db.prepare(`UPDATE wg_library SET status=COALESCE($1,status),pinned=COALESCE($2,pinned),revision=revision+1,updated_at=$3 WHERE user_id=$4 AND work_id=$5`).run(body.status??null,body.pinned??null,this.now(),owner,item.workId);
    for(const [kind,ids] of [['tag',body.tagIds],['group',body.groupIds]] as const)if(ids){
     await this.db.prepare(`DELETE FROM wg_reader_memberships WHERE owner=$1 AND work_id=$2 AND collection_id IN (SELECT id FROM wg_reader_collections WHERE owner=$1 AND kind=$3)`).run(owner,item.workId,kind);
     for(const id of ids)await this.db.prepare('INSERT INTO wg_reader_memberships VALUES($1,$2,$3)').run(owner,item.workId,id);
    }
   }
   return (await this.library(owner,catalog)).filter(e=>items.some(i=>i.workId===e.workId));
  },{lock:'wvn:library:'+owner});
 }
 async statistics(owner:string,input:{year?:number}={},catalog?:CatalogItem[]):Promise<ReaderStatisticsData>{
  return this.db.transaction(async()=>{
  const now=this.now(),today=readingDay(now),year=input.year??Number(today.slice(0,4));
  if(!Number.isInteger(year)||year<1970||year>9999)throw new AccountError(400,'YEAR_INVALID');
  const current=catalog??await this.source.currentCatalog(),byId=new Map(current.map(w=>[w.id,w]));
  const entries=await this.library(owner,current);
  const versions=new Map(current.map(w=>[w.id,new Set(w.versions.map(v=>v.id))]));
  const rows=(await this.db.prepare('SELECT work_id,version_id,day,seconds FROM wg_reading_days WHERE owner=$1 ORDER BY day').all(owner)).filter(r=>versions.get(String(r.work_id))?.has(String(r.version_id)));
  const works=entries.map(e=>({workId:e.workId,title:byId.get(e.workId)!.title,url:byId.get(e.workId)!.url,seconds:e.seconds,status:e.status})).sort((a,b)=>b.seconds-a.seconds||a.workId.localeCompare(b.workId));
  const days=new Map<string,number>();for(const r of rows)if(String(r.day).startsWith(String(year)+'-'))days.set(String(r.day),(days.get(String(r.day))??0)+Number(r.seconds));
  const totalSeconds=works.reduce((n,w)=>n+w.seconds,0),tracked=rows.reduce((n,r)=>n+Number(r.seconds),0);
  const statuses=new Map<string,number>();for(const e of entries)statuses.set(e.status,(statuses.get(e.status)??0)+1);
  return {timeZone:'Asia/Shanghai',coverageStart:await this.coverageStart(),totalSeconds,historicalSeconds:Math.max(0,totalSeconds-tracked),monthSeconds:rows.filter(r=>String(r.day).startsWith(today.slice(0,7)+'-')).reduce((n,r)=>n+Number(r.seconds),0),yearSeconds:[...days.values()].reduce((n,s)=>n+s,0),year,workCount:works.length,completedCount:statuses.get('completed')??0,statuses:[...statuses].map(([status,count])=>({status,count})),works,days:[...days].map(([day,seconds])=>({day,seconds}))};
  },{lock:'wvn:library:'+owner});
 }
 async overview(owner:string,catalog?:CatalogItem[]):Promise<ReaderOverviewData>{
  const current=catalog??await this.source.currentCatalog(),entries=await this.library(owner,current),stats=await this.statistics(owner,{},current);
  const backupRows=await this.db.prepare(`SELECT p.version_id,max(r.created) AS created FROM wg_save_profiles p JOIN wg_save_revisions r ON r.owner=p.owner AND r.profile=p.id AND r.id=p.head WHERE p.owner=$1 AND p.deleted=0 GROUP BY p.version_id`).all(owner);
  const backups=new Map<string,number>();
  for(const row of backupRows){
   const {versionId}=profileIdentity(String(row.version_id));
   backups.set(versionId,Math.max(backups.get(versionId)??0,Number(row.created)));
  }
  const recent=entries.filter(e=>e.lastOpenedAt!==null||e.lastPlayedAt!==null).sort((a,b)=>Math.max(b.lastOpenedAt??0,b.lastPlayedAt??0)-Math.max(a.lastOpenedAt??0,a.lastPlayedAt??0)||a.workId.localeCompare(b.workId)).slice(0,6).map(e=>{
   const work=current.find(w=>w.id===e.workId)!,version=work.versions.find(v=>v.id===e.lastVersionId)??null;
   return {workId:e.workId,title:work.title,url:work.url,version,lastPlayedAt:e.lastPlayedAt,lastOpenedAt:e.lastOpenedAt,lastBackupAt:version?(backups.get(version.id)??null):null,activity:(e.lastPlayedAt!==null&&e.lastPlayedAt>=(e.lastOpenedAt??0)?'played':'opened') as 'played'|'opened'};
  });
  return {timeZone:'Asia/Shanghai',coverageStart:stats.coverageStart,monthSeconds:stats.monthSeconds,recent};
 }
 async exportData(owner:string){return {collections:await this.db.prepare('SELECT id,kind,name FROM wg_reader_collections WHERE owner=$1 ORDER BY kind,name').all(owner),memberships:await this.db.prepare('SELECT work_id,collection_id FROM wg_reader_memberships WHERE owner=$1 ORDER BY work_id,collection_id').all(owner),days:await this.db.prepare('SELECT work_id,version_id,day,seconds FROM wg_reading_days WHERE owner=$1 ORDER BY day,work_id,version_id').all(owner),coverageStart:await this.coverageStart()}}
}

export function mountReaderEnhancements(service:AccountService&{readerEnhancements:ReaderEnhancementStore;visibleCatalog:(request:Request)=>Promise<CatalogItem[]>}){
 const {app,player,readerEnhancements:reader}=service;
 const visible=async(request:Request)=>service.visibleCatalog(request);
 registerJsonRoute(app,readerEnhancementContract.readerOverview,async c=>c.json(await reader.overview((await player(c)).session.user.id,await visible(c.req.raw))));
 registerJsonRoute(app,readerEnhancementContract.readerStatistics,async c=>c.json(await reader.statistics((await player(c)).session.user.id,{year:c.req.query('year')===undefined?undefined:Number(c.req.query('year'))},await visible(c.req.raw))));
 registerJsonRoute(app,readerEnhancementContract.readerLibrary,async c=>{
  const owner=(await player(c)).session.user.id;return c.json({entries:await reader.library(owner,await visible(c.req.raw)),...await reader.collections(owner)});
 });
 registerJsonRoute(app,readerEnhancementContract.readerOrganize,async (c, requestInput) =>{
  const owner=(await player(c)).session.user.id,body=requestInput.body,catalog=await visible(c.req.raw),allowed=new Set(catalog.map(w=>w.id));
  if(Array.isArray(body?.items)&&body.items.some((i:{workId:string})=>!allowed.has(i.workId)))throw new AccountError(404,'WORK_NOT_FOUND');
  return c.json(await reader.organize(owner,body,catalog));
 },{invalidCode:'LIBRARY_INVALID'});
 registerJsonRoute(app,readerEnhancementContract.readerCollectionCreate,async (c, requestInput) =>{const owner=(await player(c)).session.user.id,body=requestInput.body;return c.json(await reader.createCollection(owner,body.kind,body.name))},{invalidCode:'COLLECTION_INVALID'});
 registerJsonRoute(app,readerEnhancementContract.readerCollectionRename,async (c, requestInput) =>{const owner=(await player(c)).session.user.id,body=requestInput.body;return c.json(await reader.renameCollection(owner,body.kind,c.req.param('id')!,body.name))},{invalidCode:'COLLECTION_INVALID'});
 registerJsonRoute(app,readerEnhancementContract.readerCollectionDelete,async (c, requestInput) =>{const owner=(await player(c)).session.user.id,body=requestInput.body;return c.json(await reader.deleteCollection(owner,body.kind,c.req.param('id')!))});
}
