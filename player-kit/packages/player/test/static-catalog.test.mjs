import test from 'node:test';
import assert from 'node:assert/strict';
import {createStaticCatalog,openReader} from '../src/index.mjs';
import {sha,bytesOf} from '../src/bytes.mjs';
import {exportCatalog} from '../../../tools/export-catalog.mjs';
import {mkdtemp,readFile,rm,writeFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const a='https://assets.example',b='https://mirror.example',url='https://host.example/lib/catalog.json';
const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
const publicKey=await crypto.subtle.exportKey('jwk',key.publicKey);
const origin='https://old.example';
const id='legacy-'+'2'.repeat(24);
const body=bytesOf('real object'),hash=sha(body);
function item(versionId=id){
  const doc={schema:1,delivery:'cas',pilot:'demo',versionId,resourceOrigin:origin,inventorySha256:'1'.repeat(64),
    engineResources:{id:'build-1',files:[]},resources:[{key:'key',path:'demo.txt',url:origin+'/'+hash+'.bin',sha256:hash,bytes:body.length,contentType:'text/plain'}]};
  const manifest=bytesOf(JSON.stringify(doc,null,2));
  return {publicDistribution:true,workId:'demo',editionLabel:'test',externalIds:{vndb:'v12',bangumi:'412'},manifest,
    entry:{id:'demo',versionId,title:'Demo',engine:'runtime',runtimeKind:'Tyrano',privateField:'secret'},saveCompatibilityId:'save-1',manifestSha256:sha(manifest)};
}
async function setup(t,items=[item()]){
  const dir=await mkdtemp(join(tmpdir(),'static-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const firstFramePolicy=[{versionId:id,manifestSha256:item().manifestSha256,kernels:['chromium'],digests:[hash]}];
  const conf={dir,firstFramePolicy,assetOrigins:[a,b],items,signingKey:key.privateKey};
  await exportCatalog(conf);
  const raw=await readFile(join(dir,'catalog.json'));
  const requests=[];
  t.mock.method(globalThis,'fetch',async (target,init)=>{
    assert.equal(init.credentials,'omit'); assert.equal(init.redirect,'error');
    const u=new URL(target);requests.push(u.href);
    if(u.host==='host.example')return new Response(await readFile(join(dir,u.pathname.split('/').pop())));
    assert.equal(u.origin,b); assert.equal(u.pathname,'/'+hash+'.bin');
    return new Response(body);
  });
  return {conf,dir,requests,raw,opts:{catalogUrl:url,publicKey,assetOrigins:[b],profileKey:'anon'}};
}
test('仅导出明确允许的版本，保留清单原文，不改写已有文件',async t=>{
  const {conf,dir,raw}=await setup(t,[item(),{publicDistribution:false},{entry:{}}]);
  const doc=JSON.parse(raw);
  assert.equal(doc.items.length,1);assert(!raw.includes('secret'));
  assert.equal((await readdir(dir)).length,2);
  const file=join(dir,item().manifestSha256+'.bin');
  assert.deepEqual(new Uint8Array(await readFile(file)),item().manifest);
  const receipt=await exportCatalog(conf);
  assert.equal(receipt.reused,1);assert.equal(receipt.created,0);
  await writeFile(file,'bad');
  const before=await readFile(join(dir,'catalog.json'));
  await assert.rejects(exportCatalog(conf),/EXISTING_MANIFEST/);
  assert.deepEqual(await readFile(join(dir,'catalog.json')),before);
  assert.equal(await readFile(file,'utf8'),'bad');
});
test('验签、外部编号、镜像切换、精确字节读取与本地存档分区',async t=>{
  const {opts,requests}=await setup(t);
  const library=await createStaticCatalog(opts);
  const ref=library.find({vndb:'v12'});
  assert.equal(ref.versionId,id);assert.equal(library.find({bangumi:'412'}).workId,'demo');
  assert.equal(library.find({vndb:'v13'}),undefined);
  assert.throws(()=>library.forOrigin(a),/UNTRUSTED/);
  assert.equal((await library.source.catalog.resolve(ref,new AbortController().signal)).profileKey,'anon');
  const reader=await openReader({...library.source,ref});
  assert.deepEqual(await reader.read('demo.txt',{offset:0,length:body.length}),body);
  reader.close();assert.deepEqual(requests,[url,url.replace('catalog.json',item().manifestSha256+'.bin'),b+'/'+hash+'.bin']);
});
test('同作品多版本不隐式选版，签名外的宿主身份单独解析',async t=>{
  const other='legacy-'+'3'.repeat(24);
  const {opts}=await setup(t,[item(),item(other)]);
  const lib=await createStaticCatalog({...opts,assetOrigins:[a,b],resolveLaunch:async()=>{throw Error('NOT_AUTHORIZED')}});
  assert.equal(lib.findAll({workId:'demo'}).length,2);
  assert.throws(()=>lib.find({vndb:'v12'}),/AMBIGUOUS/);
  assert.equal(lib.find({versionId:other}).versionId,other);
  assert.equal(lib.forOrigin(b).objects.locate({sha256:hash,bytes:5}).origin,b);
  await assert.rejects(openReader({...lib.source,ref:{versionId:id}}),/NOT_AUTHORIZED/);
});
test('摘要固定、验签、防替换和不可信节点',async t=>{
  const {opts,raw,dir}=await setup(t);
  await assert.rejects(createStaticCatalog({catalogUrl:url,assetOrigins:[a]}),/CATALOG_TRUST/);
  assert.equal((await createStaticCatalog({...opts,publicKey:undefined,sha256:sha(raw)})).items.length,1);
  await assert.rejects(createStaticCatalog({...opts,assetOrigins:[origin]}),/UNTRUSTED/);
  await writeFile(join(dir,'catalog.json'),raw.toString().replace('Demo','Fake'));
  await assert.rejects(createStaticCatalog(opts),/CATALOG_SIGNATURE/);
  await assert.rejects(createStaticCatalog({...opts,sha256:sha(raw)}),/CATALOG_DIGEST/);
});
test('拒绝重复版本、非法模板或错误原始摘要，不切换目录',async t=>{
  const {conf,dir,raw}=await setup(t);
  await assert.rejects(exportCatalog({...conf,items:[item(),item()]}),/DUPLICATE/);
  await assert.rejects(exportCatalog({...conf,objectUrlTemplate:'{origin}/../{sha256}.bin'}),/TEMPLATE/);
  await assert.rejects(exportCatalog({...conf,items:[{...item(),manifestSha256:hash}]}),/MANIFEST_INTEGRITY/);
  assert.deepEqual(await readFile(join(dir,'catalog.json')),raw);
});

test('Artemis 同步引擎包指纹和开场媒体来自当前清单，不预读所有影片',async t=>{
  const row=item();
  row.entry={...row.entry,runtimeKind:'Artemis'};
  const doc=JSON.parse(new TextDecoder().decode(row.manifest));
  doc.resources=['root.pfs','movie/logo_emote.mpg','data/movie/other.mpg'].map((path,i)=>({...doc.resources[0],key:'file'+i,path}));
  row.manifest=bytesOf(JSON.stringify(doc));row.manifestSha256=sha(row.manifest);
  const {raw,conf}=await setup(t,[row]);
  const v=JSON.parse(raw).items[0].registration;
  assert.deepEqual(v.entry.packageFiles,{'root.pfs':hash});
  assert.deepEqual(v.startupPaths,['movie/logo_emote.mpg']);
  row.entry.packageFiles={'root.pfs':'a'.repeat(64)};
  await assert.rejects(exportCatalog(conf),/BOOTSTRAP_BINDING/);
});

test('数据库发布仅选允许行，导出期间版本变化时保留上个目录',async t=>{
  const {exportDatabaseCatalog}=await import('../../../tools/database-catalog.mjs');
  const {dir,raw}=await setup(t);
  const row=item();
  const dbrow={id,work_id:'demo',title:'test',engine:'Tyrano',inventory_sha256:'1'.repeat(64)};
  let reads=0;
  const config={dir,players:[{...row.entry,workId:'demo'}],assetOrigins:[a,b],signingKey:key.privateKey,
    allow:r=>r.id===id,readCas:async()=>row.manifest,expectedVersions:1,
    client:{async query(sql){assert.match(sql,/v.status='published'/);reads++;return {rows:[dbrow,{id:'private'}]}}}};
  await assert.rejects(exportDatabaseCatalog({...config,allow:()=>false}),/EMPTY_PUBLICATION/);
  await assert.rejects(exportDatabaseCatalog({...config,readCas:async()=>{throw Error('changed')} }),/changed/);
  await assert.rejects(exportDatabaseCatalog({...config,client:{query:async()=>({rows:reads++===2?[dbrow]:[]})}}),/PUBLICATION_CHANGED/);
  assert.deepEqual(await readFile(join(dir,'catalog.json')),raw);
  const saved=await exportDatabaseCatalog(config);
  assert.equal(saved.versions,1);assert.equal(saved.reused,1);
});

test('首帧验收记录经版本和清单绑定、登记过滤和去重后随目录签名，正文不变',async t=>{
 const {conf,dir,opts}=await setup(t);
 const trace={versionId:id,manifestSha256:item().manifestSha256,reads:[{sha256:hash},{sha256:hash},{sha256:'f'.repeat(64)},{key:'game:../../secret'}]};
 const catalog=join(dir,'catalog.json');
 const write=firstFrameTraces=>exportCatalog({...conf,firstFrameTraces});
 const result=await write([trace]);
 assert.equal(result.reused,1);assert.equal(result.created,0);
 const lib=await createStaticCatalog(opts);
 const v=lib.source.policy.versions[0];
 assert.deepEqual(v.firstFrameHints,{versionId:id,manifestSha256:trace.manifestSha256,kernels:['chromium'],digests:[hash]});
 assert.deepEqual(v.startupPaths,[]);
 const changed=JSON.parse(await readFile(catalog));
 changed.items[0].registration.firstFrameHints.digests=[];
 await writeFile(catalog,JSON.stringify(changed));
 await assert.rejects(createStaticCatalog(opts),/SIGNATURE/);
 await write([{...trace,manifestSha256:'a'.repeat(64)},{...trace,versionId:'other'}]);
 assert.equal((await createStaticCatalog(opts)).source.policy.versions[0].firstFrameHints,undefined);
});

test('缺少校准、清单变化、未验收的摘要或规则不明确时不签发首帧提示',async t=>{
 const {conf,dir,opts}=await setup(t);
 const [rule]=conf.firstFramePolicy;
 const firstFrameTraces=[{versionId:id,manifestSha256:rule.manifestSha256,reads:[{sha256:hash}]}];
 for(const firstFramePolicy of [undefined,[],[rule,rule],[{...rule,versionId:'other'}],[{...rule,manifestSha256:'a'.repeat(64)}],
   [{...rule,digests:['0'.repeat(64)]}],[{...rule,kernels:[]}],[{...rule,kernels:['chromium','bogus']}]]){
  await exportCatalog({...conf,firstFrameTraces,firstFramePolicy});
  assert.equal((await createStaticCatalog(opts)).source.policy.versions[0].firstFrameHints,undefined);
 }
 await exportCatalog({...conf,firstFrameTraces});
 const catalog=join(dir,'catalog.json'),changed=JSON.parse(await readFile(catalog));
 changed.items[0].registration.firstFrameHints.kernels=['webkit'];
 await writeFile(catalog,JSON.stringify(changed));
 await assert.rejects(createStaticCatalog(opts),/SIGNATURE/);
});

test('验收采集只导出首幅画面之前的公开资源标识，排除存档和其它端口消息',async()=>{
 const tools=await import('../../../tools/first-frame-trace.mjs');
 const a={versionId:id,manifestSha256:item().manifestSha256};
 const reads=[{time:20,key:'game:zy.jpg',payload:'discard'},{time:22,sha256:hash},
  {time:25,sha256:'b'.repeat(64)},{time:26,key:'game:other'},{time:9,key:'save'},{time:19,sha256:'invalid'}];
 assert.deepEqual(tools.firstFrameTrace({...a,begin:10,frame:22,reads}),
   {...a,reads:[{key:'game:zy.jpg'},{sha256:hash}]});
 assert.throws(()=>tools.firstFrameTrace({...a,begin:50,frame:3,reads}),/FRAME/);
});

test('同一版按验收轮次过半才采用，单轮重复消息只计一票',async t=>{
 const {conf,opts}=await setup(t);
 const sample=n=>({versionId:id,manifestSha256:item().manifestSha256,reads:Array(n).fill({sha256:hash})});
 const hints=async list=>{
  await exportCatalog({...conf,firstFrameTraces:list.map(sample)});
  return (await createStaticCatalog(opts)).source.policy.versions[0].firstFrameHints;
 };
 assert.equal(await hints([3,0]),undefined);
 assert.deepEqual((await hints([2,0,1])).digests,[hash]);
});

test('提示超出目录总预算时撤下提示并保留原有签名校验',async t=>{
 const {conf,opts,raw}=await setup(t);
 const row=item(),limit=4*1024*1024;
 row.saveCompatibilityId='x'.repeat(limit-raw.length-10);
 const firstFrameTraces=[{versionId:id,manifestSha256:row.manifestSha256,reads:[{sha256:hash}]}];
 await exportCatalog({...conf,items:[row],firstFrameTraces});
 const version=(await createStaticCatalog(opts)).source.policy.versions[0];
 assert.equal(version.firstFrameHints,undefined);
 assert.equal(version.saveCompatibilityId,row.saveCompatibilityId);
 row.saveCompatibilityId+='x'.repeat(100);
 await assert.rejects(exportCatalog({...conf,items:[row],firstFrameTraces}),/CATALOG_SIZE/);
});

test('离线归集只接受有首帧图且没有启用提示的成功验收，不纳入用户信息',async t=>{
 const {collectFirstFrameTraces}=await import('../../../tools/collect-first-frame.mjs');
 const {dir}=await setup(t);
 const reportFile=join(dir,'report.json');
 const trace={versionId:id,manifestSha256:item().manifestSha256};
 const report={...trace,mode:'trace',frame:123,firstSha256:hash,passed:true,errors:[],foreign:[],
  app:{times:{begin:100},errors:[],reads:[{time:121,sha256:hash,user:'unused'}]}};
 const run=async overrides=>{
  await writeFile(reportFile,JSON.stringify({...report,...overrides}));
  return collectFirstFrameTraces([reportFile]);
 };
 await writeFile(join(dir,'first.png'),body);
 assert.deepEqual(await run({}),[{...trace,reads:[{sha256:hash}]}]);
 for(const bad of [{mode:'on'},{hints:{}},{passed:false},{foreign:['host']},{errors:['failed']},{app:{errors:['error']}},{firstSha256:'a'.repeat(64)}]){
  await assert.rejects(run(bad),/FIRST_FRAME/);
 }
 await run({});
 await assert.rejects(collectFirstFrameTraces([reportFile,reportFile]),/DUPLICATE/);
});
