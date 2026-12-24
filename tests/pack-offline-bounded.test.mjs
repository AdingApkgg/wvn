import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {createHash} from 'node:crypto';
import {convertVerifiedEntry} from '../ops/pack-db-20261202/bounded-pack.mjs';
import {buildHybridPacks} from '../scripts/migration/pack-cas.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
test('bounded converter matches existing pack bytes, preserves duplicates and never copies large direct files',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'pack-bounded-'));
 try{
 const id='tyrano-test',versionId='legacy-'+ '1'.repeat(24),inventorySha256='2'.repeat(64),engineResources={id:'3'.repeat(64),files:[]};
 const input=[['voice/1.ogg',Buffer.alloc(100000,1)],['voice/2.ogg',Buffer.alloc(100000,1)],['voice/3.ogg',Buffer.alloc(190000,2)],['image/large.png',Buffer.alloc(300000,3)]];
 const files=[];for(const [name,data] of input){const file=path.join(root,name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,data);const st=await fs.stat(file,{bigint:true});files.push({path:name,source:file,bytes:data.length,sha256:sha(data),ino:String(st.ino),mtimeNs:String(st.mtimeNs)})}
 const metadata={pilot:id,versionId,inventorySha256,engineResources,resources:files.map(f=>({...f,url:`https://wvn-s3-zi0.saop.cc/${f.sha256}.bin`,contentType:f.path.endsWith('.png')?'image/png':'audio/ogg'}))};
 const output=path.join(root,'out');const actual=await convertVerifiedEntry({entry:{id,title:'test',runtimeKind:'Tyrano'},metadata,files,output});
 const expected=await buildHybridPacks({pilot:id,title:'test',runtimeKind:'Tyrano',versionId,inventorySha256,engine:engineResources.id,engineResources,items:input.map(([name,data])=>({path:name,data,sha256:sha(data),bytes:data.length,lazyload:true,contentType:name.endsWith('.png')?'image/png':'audio/ogg'}))});
 assert.equal(actual.manifestSha256,expected.manifestSha256);assert.equal(actual.passed,true);assert.equal(actual.pageBytes,524288);
 const objects=await fs.readdir(path.join(output,'objects'));assert(!objects.includes(files[3].sha256+'.bin'));assert(!objects.includes(actual.manifestSha256+'.bin'));assert.equal(actual.packedEntries,3);
 const document=JSON.parse(await fs.readFile(actual.manifestFile,'utf8'));assert.deepEqual(document.entries[0].slice(5),document.entries[1].slice(5));
 await fs.appendFile(files[0].source,'changed');await assert.rejects(convertVerifiedEntry({entry:{id,title:'test',runtimeKind:'Tyrano'},metadata,files,output:path.join(root,'bad')}),/changed|mismatch/i);
 }finally{await fs.rm(root,{recursive:true,force:true})}
});
