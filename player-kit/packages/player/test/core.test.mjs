import test from 'node:test';
import assert from 'node:assert/strict';
import {validateSnapshot, snapshotDigest} from '../src/saves.mjs';
import {createPlayer,openReader} from '../src/index.mjs';
import {sha} from '../src/bytes.mjs';

test('无 DOM 环境仅导入模块，不自动启动播放器',()=>{
  assert.equal(typeof createPlayer,'function');
  assert.equal(typeof openReader,'function');
});
test('独立快照检查拒绝串档、越界和重名，调用者不能改写快照',async()=>{
  const file={path:'slot/save1.dat',data:new Uint8Array([1,2])};
  const key={pilotId:'test-1'};
  const sample={schema:1,pilot:key.pilotId,files:[file]};
  const copy=validateSnapshot(sample,key);
  const digest=await snapshotDigest(copy);
  file.data.fill(0);
  assert.equal(await snapshotDigest(copy),digest);
  assert.notEqual(await snapshotDigest(sample),digest);
  assert.throws(()=>validateSnapshot(sample,{pilotId:'other'}));
  for(const path of ['../x','/root','x.js','sLot/SAVE1.dat'])
    assert.throws(()=>validateSnapshot({...sample,files:[file,{...file,path}]},key));
});
test('SHA-256 采用标准小写十六进制',()=>{
  assert.equal(sha(new Uint8Array()),'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});
