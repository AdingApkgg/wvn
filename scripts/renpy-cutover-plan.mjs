// This cutover is pinned to one reviewed source inventory and one Track 2 receipt.
import crypto from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import source from './renpy-plan-a-source.json' with {type:'json'};
import approved from './renpy-plan-a-track-2-receipt.json' with {type:'json'};
import {casOrigin,validatePackManifest,MAX_MANIFEST_BYTES} from '../player-kit/packages/player/runtime/player/pack-manifest.mjs';

export const names=['renpy-pre.js','renpy.js','renpy.wasm','renpy.data'];
export const sha256Hex=buf=>crypto.createHash('sha256').update(buf).digest('hex');
export const ensure=(ok,reason)=>{if(!ok)throw Error(reason)};
const digest=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
function exactSet(actual,expected){
  return actual.length===expected.length&&new Set(actual).size===actual.length&&actual.every(x=>expected.includes(x));
}

export function releaseObjects(receipt){
  ensure(isDeepStrictEqual(receipt,approved)&&sha256Hex(JSON.stringify(approved))===source.receiptSha256,'Unapproved receipt');
  const {sourceReleaseId,engineReleaseId,files,fileBytes,slimVersions}=receipt;
  ensure(sourceReleaseId===source.sourceReleaseId&&engineReleaseId===source.targetReleaseId&&
    engineReleaseId==='renpy-'+sha256Hex(JSON.stringify(Object.fromEntries(names.map(n=>[n,files[n]])))),'Invalid release');
  const versions=Object.entries(source.versions).filter(([,v])=>!v.engineOnly).map(([id])=>id);
  ensure(versions.length===14&&exactSet(Object.keys(slimVersions),versions),'Unexpected slim set');
  const objects=new Map();
  function add(sha256,bytes,kind){
    ensure(digest(sha256)&&Number.isSafeInteger(bytes)&&bytes>0,'Invalid object');
    const other=objects.get(sha256);
    ensure(!other||other.bytes===bytes,'Conflicting object sizes');
    if(!other)objects.set(sha256,{sha256,bytes,kind});
  }
  for(const name of names)add(files[name],fileBytes[name],'engine');
  for(const [id,slim] of Object.entries(slimVersions)){
    ensure(slim.pilot===source.versions[id].pilot,'Pilot mismatch');
    add(slim.gameZip.sha256,slim.gameZip.bytes,'zip');
    for(const f of slim.externalized)add(f.sha256,f.bytes,'media');
  }
  return [...objects.values()];
}

export function verifyScope(rows){
  ensure(exactSet(rows.map(x=>x.version_id),Object.keys(source.versions)),'Unexpected published RenPy set');
  for(const r of rows)ensure(r.namespace===source.namespace&&r.inventory_sha256===source.inventorySha256,
    'Wrong binding namespace or inventory: '+r.version_id);
}

// Keep the stored origin intact. Normalize only the validator input, exactly as the reader does.
function validate(body,versionId,expected){
  const doc=JSON.parse(body);
  ensure(doc.resourceOrigin==='https://wvn-s3-zi0.saop.cc'&&Buffer.byteLength(body)<=MAX_MANIFEST_BYTES,'Invalid manifest envelope');
  for(const row of [...doc.packs,...doc.engineResources.files]){
    ensure(row.url===doc.resourceOrigin+'/'+row.sha256+'.bin','Object URL mismatch');
    row.url=casOrigin+'/'+row.sha256+'.bin';
  }
  doc.resourceOrigin=casOrigin;
  validatePackManifest(doc,{versionId,pilot:expected.pilot,inventorySha256:source.inventorySha256});
  ensure(exactSet(doc.engineResources.files.map(f=>f.path),names)&&!doc.ons,'Wrong engine files');
  return doc;
}

function ensureMime(types,type){
  if(!types.includes(type))types.push(type);
  return types.indexOf(type);
}

export function rewritePackManifestEngine(bodyText,{targetReleaseId,engineFiles,slim=null,sourceReleaseId,expected}){
  const doc=JSON.parse(bodyText);
  ensure(doc.schema===1&&doc.format==='wvn-pack-manifest-v1','Invalid pack manifest');
  const previousReleaseId=doc.engineResources?.id;
  if(sourceReleaseId)ensure(previousReleaseId===sourceReleaseId,'Unexpected source release');
  if(expected)ensure(doc.pilot===expected.pilot,'Unexpected pilot');
  ensure(exactSet(engineFiles.map(f=>f.path),names),'Unexpected engine file set');
  const nextFiles=names.map(name=>{
    const {path,key,sha256,bytes,contentType}=engineFiles.find(f=>f.path===name);
    ensure(digest(sha256)&&Number.isSafeInteger(bytes)&&bytes>0&&key&&contentType,'Invalid engine record');
    return {path,key,url:doc.resourceOrigin+'/'+sha256+'.bin',sha256,bytes,contentType};
  });
  const entries=new Map(doc.entries.map(row=>[row[0],row]));
  ensure(entries.size===doc.entries.length,'Duplicate source path');
  const gz=entries.get('game.zip');
  if(expected)ensure(gz?.length===5&&gz[3]===expected.gameZipSha256,'Unexpected source game.zip');
  let extAdded=0;
  if(slim){
    const same=previousReleaseId===targetReleaseId;
    ensure(gz&&(!slim.gameZip.origBytes||same||gz[2]===slim.gameZip.origBytes),'Invalid game.zip length');
    const {gameZip,externalized=[]}=slim;
    const next=['game.zip',ensureMime(doc.mimeTable,gameZip.contentType),gameZip.bytes,gameZip.sha256,1];
    if(same)ensure(isDeepStrictEqual(gz,next),'Conflicting game.zip');
    entries.set('game.zip',next);
    const paths=new Set();
    for(const f of externalized){
      ensure(typeof f.path==='string'&&f.path.startsWith('game/')&&!/[\\\x00-\x1f]/.test(f.path)&&
        f.path.split('/').every(x=>x&&x!=='.'&&x!=='..')&&!paths.has(f.path),'Invalid or duplicate external path');
      paths.add(f.path);
      const tuple=[f.path,ensureMime(doc.mimeTable,f.contentType),f.bytes,f.sha256,1];
      if(entries.has(f.path)){
        ensure(same&&isDeepStrictEqual(entries.get(f.path),tuple),'External path collision: '+f.path);
      }else{
        ensure(!same,'Missing external path');
        entries.set(f.path,tuple);extAdded++;
      }
    }
    doc.entries=[...entries.values()].sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  }
  doc.engineResources={id:targetReleaseId,files:nextFiles};
  const body=JSON.stringify(doc);
  return {body,bytes:Buffer.byteLength(body),entryCount:doc.entries.length,manifestSha256:sha256Hex(body),
    previousReleaseId,nextReleaseId:targetReleaseId,unchanged:body===bodyText,slimApplied:!!slim,extAdded};
}

export function buildChange(versionId,body,engineFiles){
  const expected=source.versions[versionId];
  ensure(expected&&sha256Hex(body)===expected.manifestSha256,'Original manifest mismatch: '+versionId);
  const old=validate(body,versionId,expected);
  const slim=approved.slimVersions[versionId];
  ensure(expected.engineOnly===!slim,'Missing slim plan');
  const next=rewritePackManifestEngine(body,{expected,sourceReleaseId:source.sourceReleaseId,
    targetReleaseId:source.targetReleaseId,engineFiles,slim});
  validate(next.body,versionId,expected);
  return {versionId,body:next.body,pageBytes:old.pageBytes,smallFileMaxBytes:old.smallFileMaxBytes,packCount:old.packs.length,
    before:{sha256:expected.manifestSha256,bytes:Buffer.byteLength(body),count:old.entries.length},
    after:{sha256:next.manifestSha256,bytes:next.bytes,count:next.entryCount}};
}

// A successful HEAD cannot establish integrity. Verify every distinct body before any transaction.
export async function verifyBodies(objects,open){
  const result=new Map();
  for(const o of objects){
    const res=await open(o);
    const size=res.headers.get('content-length');
    if(res.status!==200||!res.body||(size!==null&&size!==String(o.bytes))){
      await res.body?.cancel().catch(()=>{});
      throw Error('Expected full body, HTTP '+res.status+' for '+o.sha256);
    }
    const hash=crypto.createHash('sha256'),sha1=crypto.createHash('sha1');
    let n=0;
    for await(const chunk of res.body){
      n+=chunk.byteLength;
      ensure(n<=o.bytes,'Oversize body: '+o.sha256);
      hash.update(chunk);sha1.update(chunk);
    }
    ensure(n===o.bytes&&hash.digest('hex')===o.sha256,'Body integrity: '+o.sha256);
    result.set(o.sha256,{...o,sha1:sha1.digest('hex')});
  }
  return result;
}
