import test from 'node:test';
import assert from 'node:assert/strict';
import * as reader from '../src/resources.mjs';

const fixtures=[
 ['Tyrano','legacy-512eb028c2f298f534d2de34','dd271eecd907577905bee24b9c71f6c7fe6692c21feec1ea1cbdc8c03a43f6be','chromium'],
 ['Artemis','legacy-22f82f586933328e09f8545a','134b9929781394a7fb57f1d9b0c41489e19a705b5bf0ab3a30c8f578902d673f','webkit'],
];
const chromium={userAgent:'Mozilla/5.0 AppleWebKit/537.36 Chrome/155.0.0.0 Safari/537.36'};
const webkit={userAgent:'Mozilla/5.0 AppleWebKit/605.1.15 Version/27.2 Safari/605.1.15'};
for(const [runtimeKind,versionId,manifestSha256,kernel] of fixtures){
 test(runtimeKind+' 只在目标清单和已测内核启用，弱网和慢启动跳过',()=>{
  const h={versionId,manifestSha256,kernels:[kernel],digests:['a'.repeat(64)]};
  const v={versionId,entry:{versionId,runtimeKind},manifest:{sha256:manifestSha256},firstFrameHints:h};
  const agent=kernel==='chromium'?chromium:webkit;
  const enabled=(props={},ua=agent,elapsed=300,mode='demand')=>reader.firstFrameEnabled({...v,...props},mode,elapsed,ua);
  assert.equal(enabled(),true);
  assert.equal(enabled({},agent,100,'background'),true);
  for(const props of [{firstFrameHints:undefined},{versionId:'unlisted'},{entry:{}},{entry:{runtimeKind:'RenPy'}},
     {manifest:{sha256:'b'.repeat(64)}},{firstFrameHints:{...h,versionId:'another'}},
     {firstFrameHints:{...h,kernels:['chromium','webkit']}},{firstFrameHints:{...h,digests:[]}}]){
   assert.equal(enabled(props),false);
  }
  for(const ua of [agent===webkit?chromium:webkit,{...agent,userAgent:agent.userAgent+' Mobile'},
    ...[{saveData:true},{effectiveType:'2g'},{effectiveType:'3g'},{get saveData(){throw Error('blocked')}}].map(connection=>({...agent,connection}))]){
   assert.equal(enabled({},ua),false);
  }
  assert.equal(enabled({},agent,1500),false);
  assert.equal(enabled({},agent,10,'complete'),false);
 });
}
test('旧版 CLANNAD 的合法提示不能重新启用 ONS 预取',()=>{
 const versionId='legacy-a1a835ec6184bfd5142f454f', manifestSha256='e4055415a87b40fe55292958261e94bd97bfc7a96d536bba82e1664b95fabf28';
 const v={versionId,entry:{},manifest:{sha256:manifestSha256},firstFrameHints:{versionId,manifestSha256,kernels:['firefox'],digests:['f'.repeat(64)]}};
 assert.equal(reader.firstFrameEnabled(v,'demand',10,{userAgent:'Mozilla/5.0 Gecko/20100101 Firefox/157.0'}),false);
});
