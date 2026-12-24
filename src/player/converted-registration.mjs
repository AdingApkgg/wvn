import {createHash} from 'node:crypto';
import {isAuditedLegacyAudioPath} from '../../public/player/cas-legacy-audio.mjs';

const H=/^[a-f0-9]{64}$/, UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const ORIGIN='https://wvn-s3-zi0.saop.cc', MAX_BYTES=32*1024*1024, MAX_FILES=60000;
const digest=(s,algorithm='sha256')=>createHash(algorithm).update(s).digest('hex');
const integer=x=>Number.isSafeInteger(x)&&x>0;
const pathOK=x=>typeof x==='string'&&x.length>0&&x.length<=12288&&!x.startsWith('/')&&!/[\\\u0000-\u001f\u007f]/.test(x)&&!x.split('/').some(p=>p===''||p==='.'||p==='..');
function keys(value,required,optional=[]){return value!==null&&typeof value==='object'&&!Array.isArray(value)&&required.every(k=>Object.hasOwn(value,k))&&Object.keys(value).every(k=>required.includes(k)||optional.includes(k));}
function requireValid(value){if(!value)throw Error('Invalid converted ONS registration');}

// 此处只验证受信发布清单的绑定；实时对象证明和发布事务仍由发布器核验。
export function validateConvertedOnsRegistration(player,control){
 try{
  requireValid(player?.converted===true&&UUID.test(player.versionId)&&/^v[1-9][0-9]*$/.test(player.workId)&&H.test(player.engine)&&H.test(player.runtimeSHA256));
  requireValid(keys(control,['source','bytes','sha1','conversion'])&&typeof control.source==='string'&&integer(control.bytes)&&control.bytes<=MAX_BYTES&&Buffer.byteLength(control.source)===control.bytes&&/^[a-f0-9]{40}$/.test(control.sha1)&&digest(control.source,'sha1')===control.sha1);
  const c=control.conversion;
  requireValid(keys(c,['schema','workId','versionId','pilot','namespace','inventorySha256','manifestSHA256','gamePrefix','enginePrefix','runtimeSHA256','engineIdentity','resourceCount','engineRelease','engineResources','proof']));
  requireValid(c.schema===1&&c.workId===player.workId&&c.versionId===player.versionId&&c.pilot===player.id&&c.namespace==='converted/'+player.versionId&&c.gamePrefix==='game/'&&c.enginePrefix==='engine/'&&H.test(c.inventorySha256)&&H.test(c.manifestSHA256)&&c.runtimeSHA256===player.runtimeSHA256&&c.engineIdentity===player.engine&&integer(c.resourceCount)&&c.resourceCount<=MAX_FILES);
  const proof=c.proof;
  requireValid(keys(proof,['complete','expectedObjects','verifiedObjects','missingObjects','differenceCount','pendingVersionBindings','receiptSHA256','nativeAcceptanceSHA256'])&&proof.complete===true&&integer(proof.expectedObjects)&&proof.verifiedObjects===proof.expectedObjects&&proof.missingObjects===0&&proof.differenceCount===0&&proof.pendingVersionBindings===0&&H.test(proof.receiptSHA256)&&H.test(proof.nativeAcceptanceSHA256));
  const raw=JSON.parse(control.source);
  requireValid(keys(raw,['args','files'])&&Array.isArray(raw.args)&&raw.args.length===0&&Array.isArray(raw.files)&&raw.files.length===c.resourceCount);
  const seen=new Set();
  const files=raw.files.map(f=>{requireValid(keys(f,['path'],['lazyload'])&&(pathOK(f.path)||isAuditedLegacyAudioPath(player,f.path))&&!seen.has(f.path)&&(f.lazyload===undefined||typeof f.lazyload==='boolean'));seen.add(f.path);return {path:f.path,lazyload:f.lazyload??true};});
  const release=c.engineRelease;
  requireValid(JSON.stringify(player.registeredEngineRelease)===JSON.stringify(release));
  requireValid(keys(release,['id','kind','mode','files','sourceCapability','sourceCommit','sdk'])&&release.kind==='ONS'&&release.mode==='factory'&&release.sourceCapability==='source-build'&&/^[a-f0-9]{40}$/.test(release.sourceCommit)&&/^emsdk-[0-9]+\.[0-9]+\.[0-9]+-linux-x64$/.test(release.sdk)&&Array.isArray(release.files)&&release.files.length===2);
  const engineFiles=release.files.map(f=>{requireValid(keys(f,['path','sha256'])&&['onsyuri.js','onsyuri.wasm'].includes(f.path)&&H.test(f.sha256));return {path:f.path,sha256:f.sha256};}).sort((a,b)=>a.path.localeCompare(b.path,'en'));
  requireValid(engineFiles[0].path==='onsyuri.js'&&engineFiles[1].path==='onsyuri.wasm'&&release.id==='ons-'+digest(JSON.stringify({kind:'ONS',mode:'factory',files:engineFiles})));
  requireValid(keys(player.engineFiles,['onsyuri.js','onsyuri.wasm'])&&engineFiles.every(f=>player.engineFiles[f.path]===f.sha256)&&Array.isArray(c.engineResources)&&c.engineResources.length===2);
  const resourceKeys=new Set(),resourcePaths=new Set();
  for(const f of c.engineResources){
   requireValid(keys(f,['key','path','sha256','originalPath','bytes','contentType','url'])&&UUID.test(f.key)&&!resourceKeys.has(f.key)&&!resourcePaths.has(f.path)&&engineFiles.some(e=>e.path===f.path&&e.sha256===f.sha256)&&f.originalPath==='engine/'+f.path&&integer(f.bytes)&&f.contentType===(f.path==='onsyuri.js'?'text/javascript':'application/wasm')&&f.url===ORIGIN+'/'+f.sha256+'.bin');
   resourceKeys.add(f.key);resourcePaths.add(f.path);
  }
  return {...c,files,runtimeFile:c.runtimeSHA256+'.js'};
 }catch{throw Error('Invalid converted ONS registration');}
}
