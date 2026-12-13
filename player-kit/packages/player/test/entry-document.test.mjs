import test from 'node:test';
import assert from 'node:assert/strict';
import {entryDocument} from '../src/entry-document.mjs';
const p={entry:{runtimeKind:'Artemis',sourceImport:'webgal-20261027',title:'</title><script>bad()</script>'},
  rows:new Map(['artemis.js','artemis.wasm','artemis.data','hashlist.txt'].map(f=>[f,{}]))};
test('无 HTML 的登记归档只生成固定启动页，忽略不可信标题和脚本',async()=>{
  const html=await entryDocument(p);
  assert.match(html,/id="canvas"/);assert.match(html,/src="artemis.js"/);assert(!html.includes('bad()'));
});
test('缺少归档依赖、未登记或其他引擎缺失入口时停止',async()=>{
  await assert.rejects(entryDocument({...p,rows:new Map()}),/ENTRY_UNAVAILABLE/);
  await assert.rejects(entryDocument({...p,entry:{}}),/ENTRY_UNAVAILABLE/);
  await assert.rejects(entryDocument({...p,entry:{...p.entry,runtimeKind:'RenPy'}}),/ENTRY_UNAVAILABLE/);
});
test('普通版本使用已核验正文',async()=>{
  const file={bytes:4};
  assert.equal(await entryDocument({entry:{},rows:new Map([['index.html',file]]),body:f=>{assert.equal(f,file);return new Blob(['test'])}}),'test');
});
