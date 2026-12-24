import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { B2CasBlobStore } from '../src/accounts/blob-b2.server.ts';

const bucketId='0'.repeat(24), bucketName='wvn-cas';
const bucketIdSha256='1aaa7999292f3795cc857ea24de1f4b299ba64b767338f5c8cbe6e93604cc5a5';
const region='https://s3.us-west-004.backblazeb2.com';
const bytes=Buffer.from('synthetic fixture');
const digest=(algo:string)=>createHash(algo).update(bytes).digest('hex');
const hash=digest('sha256'), owner='f'.repeat(64);
function fixture(opts:{ids?:any[];region?:string;wrong?:boolean;existing?:boolean;status?:number;bad?:boolean;prefix?:string}={}) {
  const calls:string[]=[];
  let exists=opts.existing;
  const obj={bucketId, fileName:hash+'.bin',fileId:'p1',contentLength:bytes.length,contentSha1:digest('sha1'),action:'upload'};
  const fetcher=(async (input:URL|string,init:RequestInit)=>{
    const u=new URL(input),path=u.pathname.split('/').pop()!;
    calls.push(path);
    assert.equal(init.redirect,'error');
    const hdr=new Headers(init.headers);
    const data=()=>JSON.parse(String(init.body));
    assert.notEqual(u.hostname,'cdn.galgame.ing');
    assert.ok(u.hostname.endsWith('.backblazeb2.com'));
    if(path==='b2_authorize_account')return Response.json({accountId:'account',authorizationToken:'session',apiInfo:{storageApi:{
      apiUrl:'https://api004.backblazeb2.com',downloadUrl:'https://f004.backblazeb2.com',s3ApiUrl:opts.region??region,
      allowed:{buckets:opts.ids??null,namePrefix:opts.prefix??null,capabilities:['listBuckets','readFiles','listFiles','writeFiles']}}}});
    if(path==='upload'){assert.equal(hdr.get('Authorization'),'put');exists=true;return Response.json(obj);}
    assert.equal(hdr.get('Authorization'),'session');
    if(path==='b2_list_buckets'){
      assert.deepEqual(data(),{accountId:'account',bucketName});
      return Response.json({buckets:[{bucketName,bucketId:opts.wrong?'different':bucketId}]},{status:opts.status??200});
    }
    if(path==='b2_download_file_by_id'){assert.equal(u.searchParams.get('fileId'),'p1');return new Response(opts.bad?Buffer.alloc(bytes.length):bytes);}
    assert.equal(data().bucketId,bucketId);
    if(path==='b2_list_file_names')return Response.json({files:exists?[obj]:[]});
    if(path==='b2_get_upload_url')return Response.json({bucketId,authorizationToken:'put',uploadUrl:'https://pod-1.backblazeb2.com/upload'});
    throw Error('unexpected');
  }) as typeof fetch;
  return {store:new B2CasBlobStore({bucketId,bucketName,applicationKeyId:'test',applicationKey:'test'},{bucketIdSha256,fetcher}),calls};
}
test('account-wide key resolves just the pinned bucket before write, verifies and reuses it',async()=>{
  const {store,calls}=fixture();
  await store.write(owner,hash,bytes);await store.write('b'.repeat(64),hash,bytes);
  assert.deepEqual(calls,['b2_authorize_account','b2_list_buckets','b2_list_file_names','b2_get_upload_url','upload','b2_download_file_by_id','b2_list_file_names']);
});
test('bucket bound credential reads existing body by authenticated version with both digests',async()=>{
  const {store,calls}=fixture({existing:true,ids:[{id:bucketId,name:bucketName}]});
  assert.deepEqual(await store.read(owner,hash),bytes);assert.deepEqual(calls,['b2_authorize_account','b2_list_file_names','b2_download_file_by_id']);
  await assert.rejects(fixture({existing:true,bad:true}).store.read(owner,hash));
});
test('wrong bucket, prefix, region and restricted keys do not reach object calls',async()=>{
  for(const f of [{wrong:true},{ids:[{id:'different',name:'other'}]},{prefix:'other/'},{region:'https://s3.us-east-005.backblazeb2.com'}]){
    const {store,calls}=fixture(f);
    await assert.rejects(store.free());
    assert.equal(calls.length,f.wrong?2:1);
  }
});
test('no retries or fallback after lookup throttling',async()=>{
  for(const status of [429,503]){
    const {store,calls}=fixture({status});await assert.rejects(store.free());
    assert.deepEqual(calls,['b2_authorize_account','b2_list_buckets']);
  }
});

test('a synthetic binding needs both an injected transport and an exact pin',()=>{
  const config={bucketId,bucketName,applicationKeyId:'test',applicationKey:'test'};
  const fetcher=(async()=>{throw Error('network disabled')}) as unknown as typeof fetch;
  const denied=/Invalid B2 CAS storage configuration/;
  assert.throws(()=>new B2CasBlobStore(config),denied);
  assert.throws(()=>new B2CasBlobStore(config,{fetcher:fetch,bucketIdSha256}),denied);
  assert.throws(()=>new B2CasBlobStore(config,{fetcher,bucketIdSha256:'f'.repeat(64)}),denied);
  assert.throws(()=>new B2CasBlobStore({...config,bucketName:'other'},{fetcher,bucketIdSha256}),denied);
  assert.throws(()=>new B2CasBlobStore({...config,bucketId:'a'.repeat(24)},{fetcher,bucketIdSha256}),denied);
  assert.throws(()=>new B2CasBlobStore({...config,bucketId:'not-a-bucket'},{fetcher,bucketIdSha256:createHash('sha256').update('not-a-bucket').digest('hex')}),denied);
});
test('a protected credential file cannot supply its own bucket pin or test transport',async()=>{
  const {configuredBlobBackend}=await import('../src/accounts/blob-backend.server.ts');
  const directory=mkdtempSync(join(tmpdir(),'wvn-b2-credentials-'));
  try {
    const file=join(directory,'synthetic.json');
    writeFileSync(file,JSON.stringify({bucketId,bucketName,bucketIdSha256,fetcher:'mock',
      applicationKeyId:'test',applicationKey:'test'}),{mode:0o600});
    assert.throws(()=>configuredBlobBackend({WG_BLOB_STORAGE:'b2-cas',WG_B2_BLOB_CREDENTIALS_FILE:file}),
      /B2 blob credential configuration is unavailable or invalid/);
  } finally {rmSync(directory,{recursive:true,force:true});}
});
