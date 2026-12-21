import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

test('预编译必须在解释脚本和启动浏览器前校验输入的四个原始文件',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'renpy-input-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const names=['renpy-pre.js','renpy.js','renpy.wasm','renpy.data'];
 for(const name of names)await writeFile(join(dir,name),'untrusted');
 const script=fileURLToPath(new URL('../scripts/precompile-renpy-engine.mjs',import.meta.url));
 await assert.rejects(promisify(execFile)(process.execPath,[script,'--input-dir',dir,'--output-dir',join(dir,'out')]),
   {stderr:/Unexpected source engine bytes/});
 assert.deepEqual((await readdir(dir)).sort(),names.sort());
});
