import test from 'node:test';
import assert from 'node:assert/strict';
import {planFirstFrame} from '../src/resources.mjs';

const M=1024*1024,sha=i=>i.toString(16).padStart(64,'0');
function plan(files,required=[]){
 const rows=new Map(files.map(f=>[f.sha256,f]));
 const packs=new Map([['p',{id:'p',sha256:sha(99),pageBytes:M/2,bytes:7*M}]]);
 const version={versionId:'v',manifest:{sha256:sha(100)},firstFrameHints:{versionId:'v',manifestSha256:sha(100),digests:[...rows.keys()]}};
 return planFirstFrame(version,rows,packs,new Set(required)).map(row=>row.sha256);
}
const packed=(i,offset,bytes=1)=>({sha256:sha(i),bytes,pack:{id:'p',offset}});
test('按实际窗口计费，共享窗口只计一次，跨窗和尾窗按范围计费',()=>{
 assert.deepEqual(plan([packed(1,0),packed(2,1),packed(3,2*M-1,2),packed(4,4*M)]),[sha(1),sha(2),sha(3)]);
 assert.deepEqual(plan([packed(1,6*M),packed(2,0),{bytes:M,sha256:sha(3)}]),[sha(1),sha(2),sha(3)]);
});
test('启动必需对象不重复读取，跳过超预算的大文件，最多开启八次可选请求',()=>{
 const many=Array.from({length:12},(_,i)=>({sha256:sha(i+1),bytes:1}));
 assert.deepEqual(plan([{sha256:sha(77),bytes:5*M},...many],[sha(1)]),[2,3,4,5,6,7,8,9].map(sha));
});
test('小文件共享窗口也不能超过四 MiB 的保留正文上限',()=>{
 assert.deepEqual(plan([packed(1,0,2*M),packed(2,0,2*M),packed(3,0)]),[sha(1),sha(2)]);
});

test('识别已测桌面内核，未知、移动端、伪装或无法识别时停用',async()=>{
 const {firstFrameKernel}=await import('../src/resources.mjs');
 const web='Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) ';
 assert.equal(firstFrameKernel({userAgent:web+'Version/27.2 Safari/605.1.15'}),'webkit');
 assert.equal(firstFrameKernel({userAgent:web+'HeadlessChrome/152.0.0.0 Safari/537.36'}),'chromium');
 assert.equal(firstFrameKernel({userAgent:'Mozilla/5.0 Gecko/20100101 Firefox/157.0'}),'firefox');
 for(const userAgent of ['',web+'CriOS/18.0 Mobile Safari/605',web+'Version/18 Mobile/15 Safari/605',
   'Mozilla/5.0 (Android) Gecko/20100101 Firefox/157.0',web+'Safari/605','curl/8.0']){
   assert.equal(firstFrameKernel({userAgent}),undefined);
 }
 assert.equal(firstFrameKernel({get userAgent(){throw Error('blocked')}}),undefined);
});
