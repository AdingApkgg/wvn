#!/usr/bin/env node
// Plan A only. No writes or object requests by default. See docs/renpy-cutover.md.
import {randomUUID} from 'node:crypto';
import {open,readFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Readable} from 'node:stream';
import {createReadStream} from 'node:fs';
import {isDeepStrictEqual,parseArgs} from 'node:util';
import source from './renpy-plan-a-source.json' with {type:'json'};
import approved from './renpy-plan-a-stable-receipt.json' with {type:'json'};
import {names,buildChange,ensure,releaseObjects,sha256Hex,verifyScope,verifyBodies} from './renpy-cutover-plan.mjs';
export {releaseObjects,verifyScope,sha256Hex,verifyBodies,rewritePackManifestEngine} from './renpy-cutover-plan.mjs';

const prefix='releases/20261027-01/engines/'+source.targetReleaseId+'/';
const mime=['text/javascript; charset=utf-8','text/javascript; charset=utf-8','application/wasm','application/octet-stream'];
const readJson=async path=>JSON.parse(await readFile(path,'utf8'));

export async function persistRollback(path,data){
  const file=await open(path,'wx',0o600);
  try{
    await file.writeFile(JSON.stringify(data,null,2)+'\n');
    await file.sync();
  }finally{await file.close()}
  const folder=await open(dirname(path),'r');
  try{await folder.sync()}finally{await folder.close()}
}

export async function replaceBinding(client,versionId,from,to){
  const result=await client.query(
    `UPDATE resources.wvn_version_pack_bindings SET manifest_sha256=$1,manifest_bytes=$2,entry_count=$3,updated_at=clock_timestamp()
     WHERE version_id=$4 AND enabled AND namespace=$5 AND inventory_sha256=$6
       AND manifest_sha256=$7 AND manifest_bytes=$8 AND entry_count=$9
     RETURNING manifest_sha256,manifest_bytes,entry_count,enabled`,
    [to.sha256,to.bytes,to.count,versionId,source.namespace,source.inventorySha256,from.sha256,from.bytes,from.count]);
  ensure(result.rowCount===1&&matches(result.rows[0],to),'Binding changed: '+versionId);
}
function matches(row,v){
  return row.enabled&&row.manifest_sha256===v.sha256&&Number(row.manifest_bytes)===v.bytes&&row.entry_count===v.count;
}

async function engineRows(client,lock){
  const {rows}=await client.query(
    `SELECT r.original_path,r.key,r.sha256,o.bytes,r.content_type,r.content_sha1
     FROM resources.wvn_resources r JOIN resources.wvn_resource_objects o ON r.sha256=o.sha256
     WHERE r.namespace=$1 AND starts_with(r.original_path,$2)`+(lock?' FOR SHARE OF r,o':''),
    [source.namespace,prefix]);
  const current=new Map();
  for(const row of rows){
    const path=row.original_path.slice(prefix.length);
    ensure(names.includes(path)&&!current.has(path)&&row.sha256===approved.files[path]&&
      Number(row.bytes)===approved.fileBytes[path]&&row.content_type===mime[names.indexOf(path)],
      'Conflicting engine registration: '+path);
    current.set(path,row);
  }
  return current;
}

async function inspect(client,files,rollback,lock=false){
  const {rows}=await client.query(
    `SELECT v.id AS version_id,b.namespace,b.inventory_sha256,b.enabled,b.manifest_sha256,
        b.manifest_bytes,b.entry_count,b.page_bytes,b.small_file_max_bytes,b.pack_count,d.bytes,d.body
     FROM catalog.versions v
     JOIN resources.wvn_version_pack_bindings b ON b.version_id=v.id
     JOIN resources.wvn_version_resources r ON r.version_id=v.id AND r.namespace=b.namespace AND r.inventory_sha256=b.inventory_sha256
     JOIN resources.wvn_resource_snapshots s ON s.namespace=b.namespace AND s.inventory_sha256=b.inventory_sha256 AND s.published
     JOIN resources.wvn_pack_manifest_documents d ON d.manifest_sha256=b.manifest_sha256
     WHERE v.engine='RenPy' AND v.status='published' AND b.enabled
     ORDER BY v.id`+(lock?' FOR UPDATE OF b FOR SHARE OF v,r,s,d':''));
  verifyScope(rows);
  // Count even disabled/unbound published versions. An incomplete JOIN must not hide an unexpected pilot.
  const published=await client.query("SELECT id FROM catalog.versions WHERE engine='RenPy' AND status='published' ORDER BY id");
  ensure(isDeepStrictEqual(published.rows.map(r=>r.id),rows.map(r=>r.version_id)),'Unbound published version');
  const changes=[];
  for(const r of rows){
    const id=r.version_id;
    ensure(sha256Hex(r.body)===r.manifest_sha256&&Buffer.byteLength(r.body)===Number(r.bytes)&&
      Number(r.bytes)===Number(r.manifest_bytes),'Current document mismatch: '+id);
    let original=r.body;
    if(rollback){
      const prev=await client.query('SELECT body,bytes FROM resources.wvn_pack_manifest_documents WHERE manifest_sha256=$1'+
        (lock?' FOR SHARE':''),[source.versions[id].manifestSha256]);
      ensure(prev.rows.length===1&&Buffer.byteLength(prev.rows[0].body)===Number(prev.rows[0].bytes),'Missing original: '+id);
      original=prev.rows[0].body;
    }
    const c=buildChange(id,original,files);
    ensure(matches(r,rollback?c.after:c.before)&&r.page_bytes===c.pageBytes&&
      r.small_file_max_bytes===c.smallFileMaxBytes&&r.pack_count===c.packCount,'Stale binding: '+id);
    changes.push(c);
  }
  const snapshot={schema:2,namespace:source.namespace,inventorySha256:source.inventorySha256,
    from:source.sourceReleaseId,to:source.targetReleaseId,
    bindings:changes.map(({versionId,before,after})=>({versionId,before,after}))};
  if(rollback)ensure(isDeepStrictEqual(rollback,snapshot),'Rollback snapshot does not match the active release');
  return {snapshot,changes};
}

function requiredRecord(f,records){
  const meta=records?.[f.path];
  ensure(meta&&meta.sha256===f.sha256&&/^[0-9a-f]{40}$/.test(meta.contentSha1)&&
    [meta.sourceFileId,meta.targetFileId].every(v=>typeof v==='string'&&v.trim().length>0&&v.length<=2048),
    'Required verified file IDs missing: '+f.path);
  return meta;
}

async function register(client,files,checked,records){
  for(const {sha256,bytes} of checked.values()){
    await client.query('INSERT INTO resources.wvn_resource_objects(sha256,bytes) VALUES($1,$2) ON CONFLICT(sha256) DO NOTHING',[sha256,bytes]);
  }
  const objects=await client.query('SELECT sha256,bytes FROM resources.wvn_resource_objects WHERE sha256=ANY($1::text[]) FOR SHARE',[[...checked.keys()]]);
  ensure(objects.rows.length===checked.size&&objects.rows.every(r=>checked.get(r.sha256)?.bytes===Number(r.bytes)),'Conflicting object size');
  const existing=await engineRows(client,true);
  for(const f of files){
    const row=existing.get(f.path);
    const {sha1}=checked.get(f.sha256);
    if(row){
      ensure(row.key===f.key&&row.content_sha1===sha1,'Engine registration changed: '+f.path);
      continue;
    }
    const meta=requiredRecord(f,records);
    ensure(meta.contentSha1===sha1,'Engine SHA-1 mismatch: '+f.path);
    const inserted=await client.query(
      `INSERT INTO resources.wvn_resources(key,namespace,original_path,sha256,content_type,source_file_id,target_file_id,content_sha1)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [f.key,source.namespace,prefix+f.path,f.sha256,f.contentType,meta.sourceFileId,meta.targetFileId,sha1]);
    ensure(inserted.rowCount===1,'Engine insert failed: '+f.path);
  }
}

// verifyBodies is deliberately outside the write transaction. Recompute every binding under lock afterwards.
export async function cutover(client,{receipt,rollback,prepared,apply=false,saveRollback,records,readObject}){
  ensure(Boolean(receipt)!==Boolean(rollback),'Specify exactly one operation');
  const objects=releaseObjects(receipt??approved);
  if(prepared!==undefined){
    const keys=prepared?.keys;
    ensure(!rollback&&keys&&Object.keys(keys).length===names.length&&
      names.every(p=>typeof keys[p]==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(keys[p]))&&
      new Set(Object.values(keys)).size===names.length,'Invalid prepared engine keys');
  }
  const current=await engineRows(client,false);
  if(prepared)for(const [path,row] of current)ensure(prepared.keys[path]===row.key,'Prepared key conflicts with registration');
  if(rollback)ensure(current.size===names.length,'Missing active engine registration');
  const files=names.map((path,i)=>({path,key:current.get(path)?.key??prepared?.keys[path]??randomUUID(),
    sha256:approved.files[path],bytes:approved.fileBytes[path],contentType:mime[i]}));
  const plan=await inspect(client,files,rollback);
  if(prepared)ensure(isDeepStrictEqual(prepared.snapshot,plan.snapshot),'Prepared bindings do not match');
  const summary={versions:plan.changes.length,mode:rollback?'rollback':'forward',applied:false,
    requiredBodies:rollback?0:objects.length,verifiedBodies:0};
  summary.missingRegistrations=files.filter(f=>!current.has(f.path)).map(f=>f.path);
  if(apply&&!rollback){
    ensure(saveRollback&&readObject,'Verified bodies and exclusive rollback file required');
    for(const f of files)if(!current.has(f.path))requiredRecord(f,records);
  }
  const checked=!rollback&&readObject?await verifyBodies(objects,readObject):null;
  if(checked)summary.verifiedBodies=checked.size;
  if(!apply)return summary;
  await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  try{
    const locked=await inspect(client,files,rollback,true);
    ensure(isDeepStrictEqual(plan.snapshot,locked.snapshot),'Plan changed');
    if(!rollback)await register(client,files,checked,records);
    const registered=await engineRows(client,true);
    ensure(registered.size===files.length&&files.every(f=>registered.get(f.path)?.key===f.key),'Engine keys changed');
    for(const c of locked.changes){
      if(!rollback){
        await client.query('INSERT INTO resources.wvn_pack_manifest_documents(manifest_sha256,body,bytes) VALUES($1,$2,$3) ON CONFLICT(manifest_sha256) DO NOTHING',
          [c.after.sha256,c.body,c.after.bytes]);
        const stored=await client.query('SELECT body,bytes FROM resources.wvn_pack_manifest_documents WHERE manifest_sha256=$1 FOR SHARE',[c.after.sha256]);
        ensure(stored.rows.length===1&&stored.rows[0].body===c.body&&Number(stored.rows[0].bytes)===c.after.bytes,'Conflicting target document');
      }
      await replaceBinding(client,c.versionId,rollback?c.after:c.before,rollback?c.before:c.after);
    }
    // Detect triggers changing a different row. Verify both directions before committing.
    const final=await inspect(client,files,rollback?null:locked.snapshot,true);
    ensure(isDeepStrictEqual(final.snapshot,locked.snapshot),'Binding readback failed');
    if(!rollback)await persistRollback(saveRollback,locked.snapshot);
    await client.query('COMMIT');
    return {...summary,applied:true};
  }catch(e){
    await client.query('ROLLBACK');
    throw e;
  }
}

export function cdnBody({sha256}){
  ensure(/^[0-9a-f]{64}$/.test(sha256),'Invalid object digest');
  return fetch('https://cdn.galgame.ing/'+sha256+'.bin',{credentials:'omit',redirect:'error',
    headers:{'Accept-Encoding':'identity'},signal:AbortSignal.timeout(180000)});
}
export const localBody=dir=>({sha256})=>new Response(Readable.toWeb(createReadStream(join(dir,sha256+'.bin'))));

async function main(){
  const str={type:'string'},flag={type:'boolean'};
  const {values:a}=parseArgs({options:{receipt:str,'rollback-file':str,'save-rollback':str,'database-url':str,
    'prepared-plan':str,'engine-records':str,'cas-dir':str,'verify-cdn':flag,'dry-run':flag,apply:flag}});
  ensure(!a.apply||!a['dry-run'],'Conflicting operation');
  ensure(!!a.receipt!==!!a['rollback-file'],'Use --receipt or --rollback-file. Engine-only rollback is unsafe.');
  ensure(!a['cas-dir']||(!a.apply&&!a['verify-cdn']),'Local verification is dry-run only');
  ensure(!a.apply||!a.receipt||(a['verify-cdn']&&a['save-rollback']),'Apply requires --verify-cdn and --save-rollback');
  const receipt=a.receipt&&await readJson(a.receipt);
  const rollback=a['rollback-file']&&await readJson(a['rollback-file']);
  const prepared=a['prepared-plan']===undefined?undefined:await readJson(a['prepared-plan']);
  const records=a['engine-records']&&await readJson(a['engine-records']);
  const connectionString=a['database-url']||process.env.WG_RESOURCE_DATABASE_URL||process.env.DATABASE_URL;
  ensure(connectionString,'Missing database URL');
  const {default:pg}=await import('pg');
  const client=new pg.Client({connectionString});
  await client.connect();
  try{
    const result=await cutover(client,{receipt,rollback,prepared,records,apply:a.apply,saveRollback:a['save-rollback'],
      readObject:a['cas-dir']?localBody(a['cas-dir']):a['verify-cdn']?cdnBody:null});
    console.log(JSON.stringify(result));
  }finally{await client.end()}
}
if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
  main().catch(error=>{console.error(error.code??error.message);process.exitCode=1});
}
