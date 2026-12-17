import test from 'node:test';
import assert from 'node:assert/strict';
import {openReader,createSession} from '../src/resources.mjs';
import {sha,bytesOf} from '../src/bytes.mjs';
import {partition} from '../src/saves.mjs';
const page=512*1024;
const payload=Uint8Array.from({length:page*5+29},(_,i)=>i%253);
const pageHashes=[];
for(let i=0;i<payload.length;i+=page)pageHashes.push(sha(payload.subarray(i,i+page)));
const source='https://old.example',cdn='https://assets.example';
const versionId='legacy-'+'0'.repeat(24), entry={id:'demo',versionId,runtimeKind:'Tyrano'};
const inventorySha256='1'.repeat(64),engineReleaseId='2'.repeat(64);
const pack={id:'test',kind:'stream',pageBytes:page,sha256:sha(payload),bytes:payload.length,pageHashes};
function fixture(){
  const doc={schema:1,format:'wvn-pack-manifest-v1',pilot:entry.id,versionId,inventorySha256,resourceOrigin:source,
    pageBytes:page,smallFileMaxBytes:256*1024,mimeTable:['application/octet-stream'],
    packs:[{...pack,url:source+'/'+pack.sha256+'.bin'}],engineResources:{id:engineReleaseId,files:[]},
    entries:[['segment',0,14,sha(payload.slice(4*page-6,4*page+8)),1,0,4*page-6]]};
  const data=bytesOf(JSON.stringify(doc));
  const v={entry,manifest:{bytes:data.length,sha256:sha(data)},manifestOrigin:source,inventorySha256,engineReleaseId,saveCompatibilityId:'v1'};
  return {ref:{versionId},policy:{versions:[v],assetOrigins:[cdn]},objects:{locate:f=>new URL(cdn+'/'+f.sha256+'.bin')},
    catalog:{async resolve(){return {versionId,profileKey:'guest',manifestSha256:sha(data),expiresAt:new Date(Date.now()+60000).toISOString()}},async readManifest(){return data}}};
}
function partial(start,end,corrupt=false){
  const bytes=payload.slice(start,end+1);
  if(corrupt)bytes[0]^=1;
  return new Response(bytes,{status:206,headers:{'content-range':'bytes '+start+'-'+end+'/'+payload.length}});
}
test('同片并发去重，跨窗口分两次 Range。第二次读不重复发起',async t=>{
  const reader=await openReader(fixture()),calls=[];
  t.mock.method(globalThis,'fetch',async (url,o)=>{
    assert.equal(url.origin,cdn);assert.equal(o.credentials,'omit');assert.equal(o.redirect,'error');
    const [,a,b]=/^bytes=(\d+)-(\d+)$/.exec(o.headers.Range);
    calls.push([+a,+b]);return partial(+a,+b);
  });
  const read=()=>reader.read('segment',{offset:0,length:14});
  const [a,b]=await Promise.all([read(),read()]);
  assert.deepEqual(a,payload.slice(4*page-6,4*page+8));assert.deepEqual(a,b);
  assert.deepEqual(await reader.read('segment',{offset:1,length:4}),a.slice(1,5));
  assert.deepEqual(calls,[[0,4*page-1],[4*page,payload.length-1]]);
  reader.close();await assert.rejects(read(),{name:'AbortError'});
});
test('错误范围、截断和篡改的页都不能交给引擎',async t=>{
  const reader=await openReader(fixture());
  const read=()=>reader.read('segment',{offset:0,length:2});
  let response;
  t.mock.method(globalThis,'fetch',async()=>response);
  response=partial(0,page-1);await assert.rejects(read(),/INVALID_RANGE/);
  response=new Response('a',{status:206,headers:{'content-range':'bytes 0-2097151/'+payload.length}});await assert.rejects(read(),/OBJECT_INTEGRITY/);
  response=partial(0,4*page-1,true);await assert.rejects(read(),/PAGE_INTEGRITY/);
  reader.close();
});
test('Pack 受限只重取原窗口，恢复后仍检查字节范围和页摘要',async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{now+=ms;queueMicrotask(fn);return 1});
  const reader=await openReader(fixture()),calls=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    calls.push([url.href,opts.headers.Range]);
    if(calls.length===1)return partial(0,4*page-1);
    if(calls.length===2)return new Response(null,{status:503,headers:{'Retry-After':'13'}});
    return partial(4*page,payload.length-1,true);
  });
  await assert.rejects(reader.read('segment',{offset:0,length:14}),/PAGE_INTEGRITY/);
  assert.equal(calls.length,3);
  assert.deepEqual(calls[2],calls[1]);assert.notDeepEqual(calls[1],calls[0]);
  reader.close();
});
test('HTTP 403 会话停止，无重试',async t=>{
  const status=403;
  const reader=await openReader(fixture());let count=0;
  t.mock.method(globalThis,'fetch',async()=>{count++;return new Response(null,{status})});
  for(let i=0;i<2;i++)await assert.rejects(reader.read('segment',{offset:0,length:1}),new RegExp('HTTP_'+status));
  assert.equal(count,1);reader.close();
});
test('拒绝非登记目标、失效描述和清单篡改',async t=>{
  const f=fixture();f.objects.locate=()=>new URL('https://other.example/a');
  const reader=await openReader(f);
  const req=t.mock.method(globalThis,'fetch',async()=>{throw Error('NETWORK')});
  await assert.rejects(reader.read('segment',{offset:0,length:1}),/UNTRUSTED_ORIGIN/);
  await assert.rejects(reader.read('segment',{offset:14,length:1}),/INVALID_SLICE/);
  reader.close();
  const expired=fixture(),raw=await expired.catalog.resolve();
  expired.catalog.resolve=()=>({...raw,expiresAt:'2000-01-01T00:00:00Z'});
  await assert.rejects(openReader(expired),/LAUNCH_EXPIRED/);
  const tampered=fixture();tampered.catalog.readManifest=()=>new Uint8Array();
  await assert.rejects(openReader(tampered),/MANIFEST_INTEGRITY/);
  assert.equal(req.mock.callCount(),0);
});
test('不同身份和不同存档兼容标识严格分区',()=>{
 const key={versionId,engineReleaseId,profileKey:'a',pilotId:'demo',saveCompatibilityId:'v1'};
 assert.notEqual(partition(key),partition({...key,profileKey:'b'}));
 assert.notEqual(partition(key),partition({...key,saveCompatibilityId:'v2'}));
});
function loose(){
  const opt=fixture(),v=opt.policy.versions[0];
  const file={path:'movie',key:'movie',sha256:sha(payload),bytes:payload.length,contentType:'video/webm',url:source+'/'+sha(payload)+'.bin'};
  const data=bytesOf(JSON.stringify({schema:1,delivery:'cas',pilot:entry.id,versionId,resourceOrigin:source,inventorySha256,engineResources:{id:engineReleaseId,files:[]},resources:[file]}));
  v.manifest={sha256:sha(data),bytes:data.length};
  opt.catalog.resolve=async()=>({versionId,manifestSha256:sha(data),profileKey:'demo',expiresAt:new Date(Date.now()+30000).toISOString()});
  opt.catalog.readManifest=async()=>data;
  return opt;
}
test('大 CAS 对象分窗传输，整件核验后才返回局部数据，越界不发请求',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async (url,o)=>{
    calls++;
    const [,a,b]=/^bytes=(\d+)-(\d+)$/.exec(o.headers.Range);
    assert(+b- +a+1<=2097152);
    return partial(+a,+b);
  });
  const reader=await openReader(loose());
  await assert.rejects(reader.read('movie',{offset:-1,length:1}),/INVALID_SLICE/);
  assert.equal(calls,0);
  assert.deepEqual(await reader.read('movie',{offset:10,length:14}),payload.slice(10,24));
  assert.equal(calls,2);reader.close();
});
test('大 CAS 最后一窗损坏也不得返回第一窗数据',async t=>{
  t.mock.method(globalThis,'fetch',async (url,o)=>{
    const [,a,b]=/^bytes=(\d+)-(\d+)$/.exec(o.headers.Range);
    return partial(+a,+b,+a>0);
  });
  const reader=await openReader(loose());
  await assert.rejects(reader.read('movie',{offset:0,length:4}),/OBJECT_INTEGRITY/);
  reader.close();
});
for(const mode of ['background','complete'])test(mode+' 能读回缓存，断网后命中已核验页',async t=>{
  const rows=new Map();
  const cache={async match(k){return rows.get(k)?.clone()},async put(k,r){rows.set(k,r)},async delete(k){return rows.delete(k)}};
  const cacheDescriptor=Object.getOwnPropertyDescriptor(globalThis,'caches'),locationDescriptor=Object.getOwnPropertyDescriptor(globalThis,'location');
  Object.defineProperty(globalThis,'location',{value:{origin:'https://app.example'},configurable:true});
  Object.defineProperty(globalThis,'caches',{value:{open:async()=>cache},configurable:true});
  t.after(()=>{
    for(const [name,old] of [['location',locationDescriptor],['caches',cacheDescriptor]])if(old)Object.defineProperty(globalThis,name,old);else delete globalThis[name];
  });
  let calls=0,done;
  const filled=new Promise(resolve=>{done=resolve});
  t.mock.method(globalThis,'fetch',async(url,o)=>{
    assert(++calls<=2,'重复传输');
    const [,a,b]=/^bytes=(\d+)-(\d+)$/.exec(o.headers.Range);
    return partial(+a,+b);
  });
  const first=await openReader({...fixture(),mode,progress:event=>{if(event.type==='progress'&&event.bytes===event.total)done()}});
  if(mode==='background')await filled;
  assert.equal(calls,2);first.close();
  const second=await openReader(fixture());
  assert.deepEqual(await second.read('segment',{offset:0,length:14}),payload.slice(4*page-6,4*page+8));
  assert.equal(calls,2);
  second.close();
});

test('禁用持久缓存时，同一 2 MiB 窗口内的 64 KiB 小页预取只发一个 Range',async t=>{
  const options=fixture(), size=64*1024;
  const data=payload.slice(0,2*1024*1024);
  const doc=JSON.parse(new TextDecoder().decode(await options.catalog.readManifest()));
  doc.pageBytes=size;
  const p=doc.packs[0];
  Object.assign(p,{pageBytes:size,sha256:sha(data),bytes:data.length,url:source+'/'+sha(data)+'.bin',
    pageHashes:Array.from({length:data.length/size},(_,i)=>sha(data.subarray(i*size,(i+1)*size)))});
  doc.entries=Array.from({length:7},(_,i)=>['f'+i,0,10,sha(data.subarray(i*size,i*size+10)),1,0,i*size]);
  const spec=bytesOf(JSON.stringify(doc)),manifestSha256=sha(spec);
  const v=options.policy.versions[0];
  v.manifest={sha256:manifestSha256,bytes:spec.length};
  const old=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Mozilla/5.0 Gecko/20100101 Firefox/157.0'}});
  t.after(()=>{if(old)Object.defineProperty(globalThis,'navigator',old);else delete globalThis.navigator});
  v.firstFrameHints={versionId,manifestSha256,kernels:['firefox'],digests:doc.entries.map(f=>f[3])};
  options.policy.cache=false;
  const initial=await options.catalog.resolve();
  options.catalog={resolve:async()=>({...initial,manifestSha256}),readManifest:async()=>spec};
  const calls=[];
  t.mock.method(globalThis,'fetch',async (url,o)=>{
    calls.push(o.headers.Range);
    return new Response(data,{status:206,headers:{'content-range':'bytes 0-2097151/2097152'}});
  });
  const done=Promise.withResolvers();
  const session=await createSession({...options,progress(e){if(e.bytes===70)done.resolve()}});
  t.after(()=>session.close());
  const take=session.prefetchFirstFrame(new Set());
  const timeout=setTimeout(()=>done.reject(Error('missing files')),2000);
  try{await done.promise}finally{clearTimeout(timeout)}
  await new Promise(r=>setImmediate(r));
  assert.equal(take().length,7);
  assert.deepEqual(calls,['bytes=0-2097151']);
});
