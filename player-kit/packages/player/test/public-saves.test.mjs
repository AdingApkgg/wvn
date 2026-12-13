import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPublicSaves,readPublicSaveFile} from '../src/index.mjs';
import {sha} from '../src/bytes.mjs';
const origin='https://host.example';
const row={id:'s1',mode:'public',work:{id:'v1'},version:{id:'v2'},title:'终章',description:'演示',
  progress:'complete',spoiler:true,bytes:3,files:[{name:'private'}],secret:'excluded'};
function mock(t,output){
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    calls.push(String(url));assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');
    assert.equal(opts.cache,'no-store');assert.equal(opts.referrerPolicy,'no-referrer');
    return output();
  });
  return calls;
}
test('公开列表和详情沿用动态审核结果，忽略服务端附加字段',async t=>{
 const responses=[{items:[row],next:'next'},row];
 const calls=mock(t,()=>Response.json(responses.shift()));
 const client=createPublicSaves(origin);
 const first=await client.list('v1',{versionId:'v2',cursor:'qa'});
 assert.equal(first.next,'next');assert.deepEqual(first.items[0],await client.get('s1'));
 assert.equal(first.items[0].url,origin+'/s/s1');
 assert.doesNotMatch(JSON.stringify(first),/secret|private|files/);
 assert.deepEqual(calls,[origin+'/api/public/works/v1/save-shares?versionId=v2&cursor=qa',origin+'/api/public/save-shares/s1']);
});
test('拒绝撤回的分享、口令分享、错版和路径穿越',async t=>{
 const responses=[()=>new Response(null,{status:404}),()=>Response.json({...row,mode:'link'}),()=>Response.json({items:[row],next:null})];
 const calls=mock(t,()=>responses.shift()());
 const c=createPublicSaves(origin);
 await assert.rejects(c.get('s1'),/404/);await assert.rejects(c.get('s1'),/NOT_PUBLIC/);
 await assert.rejects(c.list('v1',{versionId:'other'}),/MISMATCH/);
 await assert.rejects(c.get('../me'));assert.equal(calls.length,3);
 assert.throws(()=>createPublicSaves('http://host.example'));
});
test('仅凭已知 SHA-256 直读对象，校验大小和正文，拒绝错误字节和重定向状态',async t=>{
 const b=Uint8Array.of(1,2,3),file={origin,sha256:sha(b),bytes:3};
 const responses=[new Response(b),new Response([4,5,6].join('')),new Response(b.slice(1)),new Response(null,{status:302})];
 const calls=mock(t,()=>responses.shift());
 assert.deepEqual(await readPublicSaveFile(file),b);
 assert.equal(calls[0],origin+'/'+file.sha256+'.bin');
 await assert.rejects(readPublicSaveFile(file),/INTEGRITY/);
 await assert.rejects(readPublicSaveFile(file),/INTEGRITY/);
 await assert.rejects(readPublicSaveFile(file),/302/);
 await assert.rejects(readPublicSaveFile({...file,bytes:40*1024*1024}));assert.equal(calls.length,4);
});
