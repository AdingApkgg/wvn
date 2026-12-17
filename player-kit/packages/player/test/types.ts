import {createPlayer,openReader,openLocalSaves,type PlayerOptions,type SaveKey} from '@web-visual-novel/player';
import {parseLaunch} from '@web-visual-novel/player/resources';
import {partition,type CloudPort} from '@web-visual-novel/player/saves';
async function withPartner(options:PlayerOptions,cloud:CloudPort,versionId:string){
  const plan=options.policy.versions[0]?.firstFrameHints;
  const enabled=plan?.versionId===versionId&&plan.digests.length>0;
  const player=createPlayer(document.body,{...options,cloud,firstFrameHints:enabled});
  player.onEvent(event=>{
    if(event.type==='ended')void player.close();
    if(event.type==='error'&&event.scope==='background'&&event.retryable)void player.resumePreload();
  });
  const result=await player.prepare({versionId});
  if(result.cloud?.status==='conflict')await player.resolveCloud(result.cloud,'cloud');
  return player.close({localOnly:true});
}
async function embed(options:PlayerOptions,key:SaveKey){
  const ref={versionId:key.versionId};
  const player=createPlayer(document.body,options);
  const off=player.onEvent(e=>{
    if(e.type==='saved')console.log(e.revisionId);
    if(e.type==='resource-activity')document.body.setAttribute('aria-busy',String(e.active>0));
  });
  await player.prepare(ref);
  await player.start();
  await player.flushSaves();
  if((await player.close()).closed)off();
  const reader=await openReader({...options,ref});
  try{await reader.read('index.html',{offset:0,length:1})}finally{reader.close()}
  const store=await openLocalSaves(key);
  try{await store.history()}finally{store.close()}
  return {partition:partition(key),parseLaunch};
}
import {createStaticCatalog} from '@web-visual-novel/player';
async function staticPlayer(url:string,key:JsonWebKey){
  const library=await createStaticCatalog({catalogUrl:url,publicKey:key,assetOrigins:['https://cdn.example']});
  const entry=library.find({vndb:'v1'});
  if(entry)await createPlayer(document.body,library.forOrigin(library.origins[0])).prepare(entry);
}
import {createPublicSaves,readPublicSaveFile} from '@web-visual-novel/player';
async function sharedSave(origin:string,sha256:string){
  const card=(await createPublicSaves(origin).list('v1')).items[0];
  return readPublicSaveFile({origin,sha256,bytes:card.bytes});
}
