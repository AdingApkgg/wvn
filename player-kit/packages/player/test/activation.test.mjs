import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ninninInput} from '../runtime/player/ninnin-input.mjs';
const entry={id:'artemis-v26310-1',engineFiles:{'artemis.js':'d41a25c78fcd5577b473f3a78abc78f0e0828ce5301d40c932a32b76bd17f9d0'}};
function fixture(error){
  const button={style:{},remove(){this.removed=true}};
  const document={createElement:()=>button,body:{appendChild(){button.shown=true}}};
  let tries=0;
  const video={ownerDocument:document,getAttribute:()=>video.src,src:'blob:one',
    async play(){if(!tries++)throw error},addEventListener(){},removeEventListener(){}};
  const win={};
  ninninInput(win,entry)(video,'movie/logo_emote.mpg');
  return {win,video,button,tries:()=>tries};
}
test('限定版本和标准输入，无需获取弹窗权限',()=>{
  const w={};assert.equal(ninninInput(w,{}),undefined);assert.equal(w.prompt,undefined);
  ninninInput(w,entry);assert.equal(w.prompt('Input: '),null);assert.throws(()=>w.prompt('other'));
});
test('只有媒体策略拒绝才显示继续按钮，等待真实操作再调用原播放函数',async()=>{
  const f=fixture(new DOMException('blocked','NotAllowedError'));
  const result=f.video.play();
  await new Promise(r=>setTimeout(r,0));assert(f.button.shown);assert.equal(f.tries(),1);
  f.button.onclick({isTrusted:false});assert.equal(f.tries(),1);
  f.button.onclick({isTrusted:true});await result;assert.equal(f.tries(),2);assert(f.button.removed);
});
test('解码错误保持失败，换源后不触发旧的播放',async()=>{
  const invalid=fixture(new Error('decode'));await assert.rejects(invalid.video.play(),/decode/);assert(!invalid.button.shown);
  const f=fixture(new DOMException('blocked','NotAllowedError'));const result=f.video.play();
  await new Promise(r=>setTimeout(r,0));f.video.src='blob:two';f.button.onclick({isTrusted:true});
  await assert.rejects(result,/source changed/);assert.equal(f.tries(),1);assert(f.button.removed);
});

test('此版本的可取消文本对话框保持系统取消语义',()=>{
  const f=fixture(new Error('unused'));assert.equal(f.win.prompt('name','default'),null);
});
test('只对已核验的 MP4/AAC 片头调整本地 Blob 类型，保持正文',async()=>{
  const {createLocalResources}=await import('../runtime/player/local-resources.mjs');
  const row={path:'movie/logo_emote.mpg',sha256:'0cf41f5c49e6edf2e40dc130d940f2d722d8092336a0eab160f094417387f98b',bytes:881,contentType:'video/mpeg'};
  for(const [sha256,mime] of [[row.sha256,'audio/mp4'],['b'.repeat(64),'video/mpeg']]){
    const file={...row,sha256};
    const original=new Blob([new Uint8Array(row.bytes)],{type:row.contentType});
    let actual;
    const local=createLocalResources({files:new Map([[row.path,file]]),engines:new Map(),row:()=>file},[{sha256,blob:original}],{urls:{createObjectURL(b){actual=b;return 'blob:local'},revokeObjectURL(){}}});
    local.resolve(row.path);assert.equal(actual.type,mime);assert.deepEqual(await actual.arrayBuffer(),await original.arrayBuffer());
    local.close();
  }
});

test('仅为无画面的 881 字节片头提供和实测解码逐字节相同的 PCM，其他媒体不变',async()=>{
 const {introPCM}=await import('../runtime/player/ninnin-input.mjs');
 const row={path:'movie/logo_emote.mpg',sha256:'0cf41f5c49e6edf2e40dc130d940f2d722d8092336a0eab160f094417387f98b',bytes:881};
 assert.equal(introPCM({...row,sha256:'0'.repeat(64)}),null);
 const wav=introPCM(row),pcm=new Uint8Array(await wav.arrayBuffer());
 assert.equal(wav.type,'audio/wav');assert.equal(pcm.length,44+12288);
 assert.equal(new DataView(pcm.buffer).getUint32(24,true),48000);
 assert(!pcm.subarray(44).some(Boolean));
});
test('无视频帧的片头不传给 WebGL，其他元素、恢复画面和错误仍走原生',async()=>{
  const {audioOnlyIntro}=await import('../runtime/player/ninnin-input.mjs');
  const video={videoWidth:0},calls=[];
  const gl={texImage2D(...args){if(args[5]===null)throw Error('invalid');calls.push(args)}};
  const native=gl.texImage2D;
  audioOnlyIntro(gl,video,()=>true);
  const draw=v=>gl.texImage2D(3553,0,6408,6408,5121,v);
  draw(video);assert.equal(calls.length,0);
  draw({videoWidth:0});assert.equal(calls.length,1);
  video.videoWidth=2;draw(video);assert.equal(calls.length,2);
  assert.throws(()=>draw(null),/invalid/);
  assert.equal(gl.texImage2D,native);
});
