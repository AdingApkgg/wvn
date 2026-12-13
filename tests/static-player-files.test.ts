import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileResponse } from '../src/server/resources.ts';

test('仅静态目录、公钥与摘要清单允许匿名跨域读取', async t=>{
  const root=await mkdtemp(join(tmpdir(),'wvn-sc-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const prefix='/assets/wvn-player/catalog/v1/';
  const dir=join(root,prefix);
  await mkdir(dir,{recursive:true});
  const get=(name:string,init?:RequestInit)=>fileResponse(new Request('https://test.example'+prefix+name,init),root,prefix+name);
  for(const name of ['catalog.json','public-key.json','a'.repeat(64)+'.bin']){
    await writeFile(join(dir,name),'body');
    const r=await get(name);
    assert.equal(r.status,200);assert.equal(await r.text(),'body');
    assert.equal(r.headers.get('access-control-allow-origin'),'*');
    assert.equal(r.headers.get('access-control-allow-credentials'),null);
    assert.match(r.headers.get('cache-control')!,name.endsWith('.bin')?/immutable/:/must-revalidate/);
    const tag=r.headers.get('etag')!;
    assert.equal((await get(name,{headers:{'If-None-Match':tag}})).status,304);
    assert.equal((await get(name,{method:'HEAD'})).body,null);
    const part=await get(name,{headers:{Range:'bytes=1-2'}});
    assert.equal(part.status,206);assert.equal(await part.text(),'od');
  }
  for(const name of ['other.json','not-a-hash.bin']){
    await writeFile(join(dir,name),'x');
    const r=await get(name);
    assert(!r.headers.has('access-control-allow-origin'));
    assert.match(r.headers.get('cache-control')!,/private/);await r.body?.cancel();
  }
  assert.equal((await get('../catalog.json')).status,404);
});
