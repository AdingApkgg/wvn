import { test } from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {shareHttpFixture} from './helpers/share-http.ts';
import {B2CasBlobStore} from '../src/accounts/blob-b2.server.ts';
import {saveHistorySchema} from '../src/api/contracts/saves.ts';

test('authenticated history advertises direct CAS only to the owner on B2, without a body read', async () => {
 const f=await shareHttpFixture();
 try{
  const who=await f.register('QA Backup Owner'), other=await f.register('QA Other');
  const uid=(await (await f.api('/api/me',who)).json()).user.id;
  const saves=f.service.saves!, profile=await saves.createProfile(uid,'version-a');
  const data='WVN public synthetic object credential switch 20261217 r1\n';
  const sha256=createHash('sha256').update(data).digest('hex');
  assert.equal(sha256,'83afe25181e647f9554addabcf808dcf604d130514ef9bbcb655444884a19c3c');
  const files=[{name:'slot-1.bin',bytes:data.length,sha256}];
  const upload=await saves.reserve(uid,profile.id,{expectedHead:null,generation:1,captureId:'capture-direct-a',files});
  await saves.write(uid,upload.id,upload.files[0].id,new Blob([data]).stream());
  await saves.commit(uid,upload.id);
  const path='/api/me/save-profiles/'+profile.id+'/revisions';
  assert.equal((await (await f.api(path,who)).json()).current.delivery,undefined);
  f.service.config.blobBackend=new B2CasBlobStore({bucketId:'0'.repeat(24),bucketName:'wvn-cas',
    applicationKeyId:'test',applicationKey:'test'},{bucketIdSha256:'1aaa7999292f3795cc857ea24de1f4b299ba64b767338f5c8cbe6e93604cc5a5',
    fetcher:(async()=>{throw Error('no storage request')}) as unknown as typeof fetch});
  const r=await f.api(path,who);
  assert.equal(r.status,200);
  assert.match(r.headers.get('cache-control')??'',/no-store/);
  const page=saveHistorySchema.parse(await r.json());
  assert.equal(page.current?.delivery,'public-cas');assert.equal(page.items[0].delivery,'public-cas');
  assert.deepEqual(page.current?.files,files);
  for(const visitor of ['',other]){
    const reply=await f.api(path,visitor);
    assert.ok([401,403,404].includes(reply.status));
    assert.ok(!(await reply.text()).includes(sha256));
  }
 }finally{await f.close()}
});
