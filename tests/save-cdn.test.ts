import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readPublicSave} from '../src/accounts/save-cdn.ts';

const hash = createHash('sha256').update('abc').digest('hex');
const file = {sha256:hash, bytes:3, name:'not-sent.sav'};
const signal=new AbortController().signal;
const stable=()=>{};
test('the CDN only gets the hash and anonymous GET', async()=>{
  let n=0;
  const b=await readPublicSave(file,signal,stable,async (url,opts)=>{
    n++; assert.equal(url,'https://cdn.galgame.ing/'+hash+'.bin');
    assert.deepEqual(opts,{mode:'cors',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal});
    return new Response('abc');
  });
  assert.equal(await b.text(),'abc');assert.equal(n,1);
});
test('invalid or oversized index entries cannot initiate network I/O',async()=>{
  let n=0;
  for(const f of [{...file,sha256:'../'+hash},{...file,bytes:33554433},{...file,bytes:-1},{...file,bytes:NaN}])
    await assert.rejects(readPublicSave(f,signal,stable,async()=>{n++;throw Error()}));
  assert.equal(n,0);
});
test('bounded size, exact status and digest, never retry or relay after failure',async()=>{
  for(const r of [new Response('bad'),new Response('x'),new Response('abcd'),new Response('abc',{status:206}),...[403,429,503].map(status=>new Response('no',{status}))]){
    let n=0;
    await assert.rejects(readPublicSave(file,signal,stable,async()=>{n++;return r}));
    assert.equal(n,1);
  }
});
test('account change stops a read before sending or returning the body',async()=>{
  let n=0;
  const fail=()=>{throw Error('identity')};
  await assert.rejects(readPublicSave(file,signal,fail,async()=>{n++;throw Error()}),/identity/);
  assert.equal(n,0);
  await assert.rejects(readPublicSave(file,signal,()=>{if(n)fail()},async()=>{n++;return new Response('abc')}),/identity/);
  assert.equal(n,1);
});
