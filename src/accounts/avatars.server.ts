import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { PgDatabase } from '../database/postgres.ts';
import { registerJsonRoute } from '../api/route.server.ts';
import { ownProfileEnhancementSchema, profileEnhancementContract, profileEnhancementInputSchema, type OwnProfileEnhancement, type PublicProfileShowcase } from '../api/contracts/profile-enhancements.ts';
import { PUBLIC_CONTENT_ACCESS, restrictedAllowed } from '../content/policy.ts';
import type { AccountService } from './service.server.ts';
import type { ShareView } from './share-types.ts';
import { AccountError } from './errors.server.ts';
import { validUid } from './profiles.server.ts';

export const AVATAR_INPUT_LIMIT = 2 * 1024 ** 2;
export const AVATAR_OUTPUT_LIMIT = 1024 ** 2;
const MAX_DIMENSION = 4096;
const MAX_FRAMES = 24;
const MAX_PIXELS = 16 * 1024 ** 2;
const MAX_CONVERSIONS = 2;
let conversions = 0;
type VariantFormat = 'avif' | 'webp' | 'png' | 'jpeg';
type ConvertedAvatar = {animated:boolean;variants:{format:VariantFormat;bytes:Buffer}[]};
const decoderOptions = {failOn:'warning' as const,limitInputPixels:MAX_PIXELS,sequentialRead:true};

function imageMagic(input:Buffer) {
  if(input.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'png';
  if(input[0]===255&&input[1]===216&&input[2]===255)return 'jpeg';
  if(['GIF87a','GIF89a'].includes(input.subarray(0,6).toString('ascii')))return 'gif';
  if(input.subarray(0,4).toString('ascii')==='RIFF'&&input.subarray(8,12).toString('ascii')==='WEBP')return 'webp';
  if(input.subarray(4,8).toString('ascii')==='ftyp'){
    const size=input.readUInt32BE(0);
    if(size>=16&&size<=input.length&&size<=256){
      for(let offset=8;offset+4<=size;offset+=4)if(['avif','avis'].includes(input.subarray(offset,offset+4).toString('ascii')))return 'heif';
    }
  }
  throw new AccountError(400,'AVATAR_FORMAT_INVALID');
}
/** 所有输入只在有上限的内存缓冲中解码；输出没有上传原件或元数据。 */
export async function convertAvatar(input:Buffer):Promise<ConvertedAvatar>{
  if(input.length>=AVATAR_INPUT_LIMIT)throw new AccountError(413,'AVATAR_TOO_LARGE');
  if(!input.length)throw new AccountError(400,'AVATAR_FORMAT_INVALID');
  if(conversions>=MAX_CONVERSIONS)throw new AccountError(429,'AVATAR_BUSY');
  conversions++;
  try{
    const format=imageMagic(input);
    const metadata=await sharp(input,{...decoderOptions,animated:true}).timeout({seconds:5}).metadata();
    if(metadata.format!==format || format==='heif'&&metadata.compression!=='av1')throw new AccountError(400,'AVATAR_FORMAT_INVALID');
    const pages=metadata.pages??1,width=metadata.width??0,height=metadata.pageHeight??metadata.height??0;
    if(!width||!height||width>MAX_DIMENSION||height>MAX_DIMENSION||pages>MAX_FRAMES||width*height*pages>MAX_PIXELS)
      throw new AccountError(400,'AVATAR_DIMENSIONS_INVALID');
    if(pages>1&&format!=='gif')throw new AccountError(400,'AVATAR_ANIMATION_INVALID');
    const variants:ConvertedAvatar['variants']=[];
    const first=()=>sharp(input,{...decoderOptions,pages:1}).rotate().resize({width:512,height:512,fit:'inside',withoutEnlargement:true}).timeout({seconds:5});
    if(format==='gif'){
      variants.push({format:'webp',bytes:await sharp(input,{...decoderOptions,animated:true}).resize({width:256,height:256,fit:'inside',withoutEnlargement:true}).webp({quality:70,effort:0,loop:metadata.loop,delay:metadata.delay}).timeout({seconds:5}).toBuffer()});
      variants.push({format:'png',bytes:await first().png({palette:true,quality:70}).toBuffer()});
    }else{
      variants.push({format:'avif',bytes:await first().avif({quality:70,effort:0}).toBuffer()});
      variants.push({format:'webp',bytes:await first().webp({quality:70,effort:0}).toBuffer()});
      variants.push(metadata.hasAlpha
        ?{format:'png',bytes:await first().png({palette:true,quality:70}).toBuffer()}
        :{format:'jpeg',bytes:await first().jpeg({quality:70}).toBuffer()});
    }
    if(variants.reduce((sum,v)=>sum+v.bytes.length,0)>AVATAR_OUTPUT_LIMIT)throw new AccountError(400,'AVATAR_OUTPUT_TOO_LARGE');
    return {animated:format==='gif',variants};
  }catch(error){
    if(error instanceof AccountError)throw error;
    throw new AccountError(400,'AVATAR_DECODE_FAILED');
  }finally{conversions--}
}

export async function readAvatarBody(request:Request){
  const length=request.headers.get('content-length');
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>=AVATAR_INPUT_LIMIT))throw new AccountError(413,'AVATAR_TOO_LARGE');
  const reader=request.body?.getReader();
  if(!reader)throw new AccountError(400,'AVATAR_FORMAT_INVALID');
  const chunks:Uint8Array[]=[];let total=0;
  try{
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      total+=value.length;
      if(total>=AVATAR_INPUT_LIMIT)throw new AccountError(413,'AVATAR_TOO_LARGE');
      chunks.push(value);
    }
    return Buffer.concat(chunks,total);
  }finally{await reader.cancel().catch(()=>{})}
}

export class AvatarProfileStore{
  constructor(private db:PgDatabase){}
  async readOwn(owner:string):Promise<OwnProfileEnhancement>{
    const row=await this.db.prepare(`SELECT p.*,v.id AS image_id,v.animated,v.fallback FROM "user" u
      LEFT JOIN wg_profile_preferences p ON p.user_id=u.id
      LEFT JOIN wg_avatar_versions v ON v.id=p.avatar_version AND v.owner=u.id WHERE u.id=$1`).get(owner);
    if(!row)throw new AccountError(404,'PROFILE_UNAVAILABLE');
    return ownProfileEnhancementSchema.parse({revision:Number(row.revision??0),avatar:{preset:row.preset??'indigo',version:row.image_id??null,animated:row.animated??false,fallback:row.fallback??null},featuredWorkIds:row.featured_work_ids??[],featuredShareIds:row.featured_share_ids??[],libraryPublic:row.library_public??false,statisticsPublic:row.statistics_public??false});
  }
  async exportData(owner:string){
    return this.db.transaction(async()=>{
      const settings=await this.readOwn(owner);
      const rows=await this.db.prepare(`SELECT v.format,v.bytes FROM wg_avatar_variants v JOIN wg_profile_preferences p ON p.user_id=v.owner AND p.avatar_version=v.version WHERE v.owner=$1 ORDER BY v.format`).all(owner);
      return {settings,images:rows.map(row=>({format:String(row.format),base64:Buffer.from(row.bytes).toString('base64')}))};
    },{lock:'wvn:profile-enhancements:'+owner});
  }
  async update(owner:string,input:unknown,validate:(workIds:string[],shareIds:string[])=>Promise<void>){
    const parsed=profileEnhancementInputSchema.safeParse(input);
    if(!parsed.success)throw new AccountError(400,'PROFILE_INVALID');
    const body=parsed.data;
    // 目录与访客资格读取在取得资料行锁前完成，避免跨领域锁顺序反转。
    await validate(body.featuredWorkIds,body.featuredShareIds);
    return this.db.transaction(async()=>{
      await this.ensure(owner);
      const row=await this.db.prepare('SELECT revision FROM wg_profile_preferences WHERE user_id=$1 FOR UPDATE').get(owner);
      if(Number(row?.revision)!==body.revision)throw new AccountError(409,'PROFILE_CONFLICT');
      await this.db.prepare(`UPDATE wg_profile_preferences SET preset=$2,featured_work_ids=$3::jsonb,featured_share_ids=$4::jsonb,
        library_public=$5,statistics_public=$6,revision=revision+1 WHERE user_id=$1`).run(owner,body.preset,JSON.stringify(body.featuredWorkIds),JSON.stringify(body.featuredShareIds),body.libraryPublic,body.statisticsPublic);
      return this.readOwn(owner);
    },{lock:'wvn:profile-enhancements:'+owner});
  }
  private ensure(owner:string){return this.db.prepare('INSERT INTO wg_profile_preferences(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING').run(owner)}
  async replace(owner:string,converted:ConvertedAvatar){
    return this.db.transaction(async()=>{
      await this.ensure(owner);
      const old=await this.db.prepare('SELECT avatar_version FROM wg_profile_preferences WHERE user_id=$1 FOR UPDATE').get(owner);
      const id=randomUUID(),fallback=converted.variants.at(-1)!.format;
      await this.db.prepare('INSERT INTO wg_avatar_versions(id,owner,animated,fallback,total_bytes) VALUES($1,$2,$3,$4,$5)').run(id,owner,converted.animated,fallback,converted.variants.reduce((n,v)=>n+v.bytes.length,0));
      for(const variant of converted.variants)await this.db.prepare('INSERT INTO wg_avatar_variants(version,owner,format,bytes) VALUES($1,$2,$3,$4)').run(id,owner,variant.format,variant.bytes);
      await this.db.prepare('UPDATE wg_profile_preferences SET avatar_version=$2,revision=revision+1 WHERE user_id=$1').run(owner,id);
      if(old?.avatar_version)await this.db.prepare('DELETE FROM wg_avatar_versions WHERE owner=$1 AND id=$2').run(owner,old.avatar_version);
      return this.readOwn(owner);
    },{lock:'wvn:profile-enhancements:'+owner});
  }
  async remove(owner:string){
    return this.db.transaction(async()=>{
      await this.ensure(owner);
      await this.db.prepare('UPDATE wg_profile_preferences SET avatar_version=NULL,revision=revision+1 WHERE user_id=$1').run(owner);
      await this.db.prepare('DELETE FROM wg_avatar_versions WHERE owner=$1').run(owner);
      return this.readOwn(owner);
    },{lock:'wvn:profile-enhancements:'+owner});
  }
  async variant(owner:string,version:string,format:string){
    if(!/^[a-f0-9-]{36}$/.test(version)||!['avif','webp','png','jpeg'].includes(format))throw new AccountError(404,'AVATAR_UNAVAILABLE');
    const row=await this.db.prepare(`SELECT v.bytes FROM wg_avatar_variants v JOIN wg_profile_preferences p ON p.user_id=v.owner AND p.avatar_version=v.version
      WHERE v.owner=$1 AND v.version=$2 AND v.format=$3`).get(owner,version,format);
    if(!row)throw new AccountError(404,'AVATAR_UNAVAILABLE');
    return new Response(new Uint8Array(row.bytes),{headers:{'content-type':'image/'+format,'cache-control':'private, no-store','vary':'Cookie','x-content-type-options':'nosniff'}});
  }
}

export function mountProfileEnhancements(service:AccountService){
  const {app,db,player,profiles,sharing}=service;
  const store=new AvatarProfileStore(db);
  async function validShares(owner:string,ids:string[],request:Request,visitor=false){
    if(!sharing||!ids.length)return [];
    await sharing.catalog.refresh();
    const catalog=await service.visibleCatalog(request,visitor),byId=new Map(catalog.map(work=>[work.id,work]));
    const access=visitor?PUBLIC_CONTENT_ACCESS:await service.getContentAccess(request);
    const selected=await db.prepare(`SELECT id FROM wg_save_shares WHERE owner=$1 AND id=ANY($2::text[])
      AND mode='public' AND state='active' AND approved IS NOT NULL AND (expires IS NULL OR expires>$3)`).all(owner,ids,Date.now());
    const available=new Set(selected.map(row=>String(row.id))),result:ShareView[]=[];
    for(const id of ids){
      if(!available.has(id))continue;
      if(service.config.contentGate&&!restrictedAllowed(access)&&await service.content.shareSuitability(id)!=='sfw')continue;
      try{
        const share=await sharing.inspect(id),work=byId.get(share.work.id),version=work?.versions.find(v=>v.id===share.version.id);
        if(!work||!version)continue;
        // 访客资格重新投影当前标题；分享父来源标题不跨越其独立审核边界。
        result.push({...share,work:{id:work.id,title:work.title,url:work.url},version:{...share.version,title:version.title,url:version.url},...(!restrictedAllowed(access)&&service.config.contentGate?{files:[],publicSource:null,contentRedacted:true}:{} )});
      }catch(error){if(!(error instanceof AccountError&&error.status===404))throw error}
    }
    return result;
  }
  async function showcase(owner:string,request:Request,visitor=false):Promise<PublicProfileShowcase>{
    const [profile,settings,catalog]=await Promise.all([profiles.readOwn(owner),store.readOwn(owner),service.visibleCatalog(request,visitor)]);
    const summary=(work:{id:string;title:string;url:string})=>({id:work.id,title:work.title,url:work.url});
    const byId=new Map(catalog.map(work=>[work.id,work]));
    const library=settings.libraryPublic||settings.statisticsPublic?(await service.library.list(owner)).filter(row=>byId.has(row.workId)):[];
    // 作品有可见版本不代表其全部版本的游玩时长均可公开。
    const visibleVersions=catalog.flatMap(work=>work.versions.map(version=>version.id));
    const timing=settings.statisticsPublic?await db.prepare('SELECT work_id,COALESCE(sum(seconds),0) AS seconds FROM wg_plays WHERE user_id=$1 AND version_id=ANY($2::text[]) GROUP BY work_id').all(owner,visibleVersions):[];
    const secondsByWork=new Map(timing.map(row=>[String(row.work_id),Number(row.seconds)]));
    const publicProfile={uid:profile.uid,name:profile.name,bio:profile.bio,joinedAt:profile.joinedAt};
    return {...publicProfile,avatar:settings.avatar,featuredWorks:settings.featuredWorkIds.flatMap(id=>{const work=byId.get(id);return work?[summary(work)]:[]}),
      featuredShares:await validShares(owner,settings.featuredShareIds,request,visitor),
      library:settings.libraryPublic?library.map(row=>({work:summary(byId.get(row.workId)!),status:row.status})):null,
      statistics:settings.statisticsPublic?{seconds:library.reduce((n,row)=>n+(secondsByWork.get(row.workId)??0),0),completed:library.filter(row=>row.status==='completed').length,workCount:library.length}:null};
  }
  registerJsonRoute(app,profileEnhancementContract.profileEnhancementGet,async c=>c.json(await store.readOwn((await player(c)).session.user.id)));
  registerJsonRoute(app,profileEnhancementContract.profileEnhancementUpdate,async c=>{
    const owner=(await player(c)).session.user.id;
    return c.json(await store.update(owner,await c.req.json(),async(workIds,shareIds)=>{
      const allowed=new Set((await service.visibleCatalog(c.req.raw)).map(work=>work.id));
      if(workIds.some(id=>!allowed.has(id))||(await validShares(owner,shareIds,c.req.raw)).length!==shareIds.length)throw new AccountError(400,'PROFILE_SELECTION_INVALID');
    }));
  },{invalidCode:'PROFILE_INVALID'});
  registerJsonRoute(app,profileEnhancementContract.profileEnhancementChoices,async c=>{
    const owner=(await player(c)).session.user.id;
    const works=(await service.visibleCatalog(c.req.raw)).map(work=>({id:work.id,title:work.title,url:work.url}));
    const rows=await db.prepare(`SELECT id FROM wg_save_shares WHERE owner=$1 AND mode='public' AND state='active' AND approved IS NOT NULL AND (expires IS NULL OR expires>$2) ORDER BY created DESC LIMIT 20`).all(owner,Date.now());
    const shares=(await validShares(owner,rows.map(row=>String(row.id)),c.req.raw)).map(share=>({id:share.id,title:share.title}));
    return c.json({works,shares});
  });
  registerJsonRoute(app,profileEnhancementContract.profileVisitorPreview,async c=>c.json(await showcase((await player(c)).session.user.id,c.req.raw,true)));
  registerJsonRoute(app,profileEnhancementContract.publicProfileShowcase,async c=>{
    const uid=c.req.param('uid')!;
    await profiles.publicProfile(uid);
    const row=await db.prepare('SELECT user_id FROM wg_public_profiles WHERE uid=$1 AND published=true').get(uid);
    if(!row)throw new AccountError(404,'PROFILE_UNAVAILABLE');
    return c.json(await showcase(String(row.user_id),c.req.raw));
  });
  app.put('/api/me/profile/avatar',async c=>{
    const owner=(await player(c)).session.user.id;
    return c.json(await store.replace(owner,await convertAvatar(await readAvatarBody(c.req.raw))));
  });
  registerJsonRoute(app,profileEnhancementContract.profileAvatarRemove,async c=>c.json(await store.remove((await player(c)).session.user.id)));
  app.get('/api/me/profile/avatar/:version/:format',async c=>store.variant((await player(c)).session.user.id,c.req.param('version'),c.req.param('format')));
  app.get('/api/public/users/:uid/avatar/:version/:format',async c=>{
    const uid=c.req.param('uid');
    if(!validUid(uid))throw new AccountError(404,'PROFILE_UNAVAILABLE');
    const row=await db.prepare('SELECT user_id FROM wg_public_profiles WHERE uid=$1 AND published=true').get(uid);
    if(!row)throw new AccountError(404,'PROFILE_UNAVAILABLE');
    return store.variant(String(row.user_id),c.req.param('version'),c.req.param('format'));
  });
  return store;
}
