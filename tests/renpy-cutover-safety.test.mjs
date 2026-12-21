import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as cut from '../scripts/switch-renpy-engine-release.mjs';
import source from '../scripts/renpy-plan-a-source.json' with {type:'json'};
import original from '../scripts/renpy-plan-a-track-2-receipt.json' with {type:'json'};
import receipt from '../scripts/renpy-plan-a-stable-receipt.json' with {type:'json'};

const [versionId,first]=Object.entries(source.versions)[0];
const files=Object.entries(receipt.files).map(([path,sha256])=>({path,sha256,key:path,bytes:receipt.fileBytes[path],contentType:'application/octet-stream'}));
const slim=receipt.slimVersions[versionId], ext=slim.externalized[0];
const doc={schema:1,format:'wvn-pack-manifest-v1',versionId,pilot:first.pilot,inventorySha256:source.inventorySha256,
 resourceOrigin:'https://old.example',engineResources:{id:source.sourceReleaseId,files:[]},
 mimeTable:['application/zip'],entries:[['game.zip',0,slim.gameZip.origBytes,first.gameZipSha256,1]]};
const change=(props={},patch={})=>cut.rewritePackManifestEngine(JSON.stringify({...doc,...props}),
 {targetReleaseId:source.targetReleaseId,engineFiles:files,slim,sourceReleaseId:source.sourceReleaseId,expected:first,...patch});
test('来源错配、原 game.zip 摘要改变及同路径覆盖必须拒绝',()=>{
 assert.throws(()=>change({engineResources:{id:'other'}}),/source release/i);
 assert.throws(()=>change({entries:[['game.zip',0,slim.gameZip.origBytes,'b'.repeat(64),1]]}),/game.zip/i);
 assert.throws(()=>change({entries:[...doc.entries,[ext.path,0,10,'b'.repeat(64),1]]}),/collision/i);
 assert.throws(()=>change({entries:[...doc.entries,...doc.entries]}),/duplicate/i);
 assert.throws(()=>change({},{slim:{...slim,externalized:[{...ext,path:'game/../x'}]}}),/path/i);
});
test('固定 15 个发布版本、来源清单和整份目标回执，14 个瘦身版本，1 个只换引擎',()=>{
 const list=cut.releaseObjects(receipt);
 assert.equal(list.length,382);
 for(const edit of [r=>delete r.slimVersions[versionId],r=>r.slimVersions.extra=slim,r=>r.files['renpy.data']='a'.repeat(64),
  r=>r.slimVersions[versionId].externalized[0].sha256='c'.repeat(64),r=>r.slimVersions[versionId].gameZip.origBytes++]){
  const r=structuredClone(receipt);edit(r);
  assert.throws(()=>cut.releaseObjects(r));
 }
 const rows=Object.keys(source.versions).map(version_id=>({version_id,namespace:source.namespace,inventory_sha256:source.inventorySha256}));
 cut.verifyScope(rows);
 for(const bad of [rows.slice(1),[...rows,rows[0]],rows.map(v=>({...v,namespace:'other'})),rows.map(v=>({...v,inventory_sha256:'b'.repeat(64)}))]){
  assert.throws(()=>cut.verifyScope(bad));
 }
});
const object={sha256:cut.sha256Hex('abc'),bytes:3};
test('完整正文校验拒绝同长度替换、截断、过长、分段响应和空响应，允许没有长度头的真实全量流',async()=>{
 const get=body=>async()=>new Response(body);
 await cut.verifyBodies([object],get('abc'));
 for(const body of ['abd','ab','abcd',null])await assert.rejects(cut.verifyBodies([object],get(body)));
 await assert.rejects(cut.verifyBodies([object],async()=>new Response('abc',{status:206})));
 await assert.rejects(cut.verifyBodies([object],async()=>new Response('abc',{headers:{'content-length':'4'}})));
 for(const status of [429,503]){
  let n=0;
  await assert.rejects(cut.verifyBodies([object,{bytes:2,sha256:cut.sha256Hex('xy')}],async()=>{n++;return new Response(null,{status})}),new RegExp(String(status)));
  assert.equal(n,1);
 }
});
test('回退文件独占写入，不能覆盖原始回执',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'wvn-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'rollback.json');
 await cut.persistRollback(file,{test:1});
 await assert.rejects(cut.persistRollback(file,{test:2}),{code:'EEXIST'});
 assert.deepEqual(JSON.parse(await readFile(file,'utf8')),{test:1});
});
test('条件更新影响行数必须是 1，包括回退',async()=>{
 for(const rowCount of [0,2]){
  const client={async query(){return {rowCount}}};
  await assert.rejects(cut.replaceBinding(client,versionId,{sha256:'a',bytes:10,count:1},{sha256:'b',bytes:20,count:2}),/binding/i);
 }
});

test('稳定发行仅更新引擎胶水与数据包，旧回执不能授权切换',()=>{
 assert.notEqual(receipt.engineReleaseId,original.engineReleaseId);
 assert.equal(receipt.sourceReleaseId,original.sourceReleaseId);
 assert.deepEqual(receipt.slimVersions,original.slimVersions);
 assert.deepEqual(Object.keys(receipt.files).filter(n=>receipt.files[n]!==original.files[n]),['renpy.js','renpy.data']);
 assert.equal(receipt.outputDataBytes,receipt.fileBytes['renpy.data']);
 assert.equal(receipt.engineReleaseId,'renpy-'+cut.sha256Hex(JSON.stringify(receipt.files)));
 assert.throws(()=>cut.releaseObjects(original),/Unapproved receipt/);
});

test('已排练的资源键必须完整且互不重复，回退不能另传发布计划',async()=>{
 const keys=Object.fromEntries(files.map(f=>[f.path,'69803f0d-2194-4517-a522-ce4f58388f22']));
 for(const prepared of [null,{}, {keys}, {keys:{...keys,other:'unknown'}}]){
  await assert.rejects(cut.cutover(null,{receipt,prepared}),/Invalid prepared engine keys/);
 }
 await assert.rejects(cut.cutover(null,{rollback:{},prepared:{keys}}),/Invalid prepared engine keys/);
});
