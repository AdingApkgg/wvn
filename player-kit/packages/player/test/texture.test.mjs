import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installEmptyTextureGuard} from '../runtime/player/empty-texture.mjs';
const heap=new Uint8Array(1024);
const args=[3553,0,6408,0,32,0,6408,5121,heap,42];
function setup(pbo=null){
  const calls=[],ctx={getParameter(){return pbo},texImage2D(...a){assert.equal(this,ctx);calls.push(a);return 'native'}};
  const canvas={getContext(){return ctx}};
  return {canvas,ctx,calls};
}
test('零宽 RGBA 上传保留尺寸，用原生空源分配，同一个画布只安装一次',()=>{
  const {canvas,ctx,calls}=setup();
  installEmptyTextureGuard(canvas);installEmptyTextureGuard(canvas);
  assert.equal(canvas.getContext('webgl2'),ctx);
  assert.equal(ctx.texImage2D(...args),'native');
  assert.deepEqual(calls,[[...args.slice(0,8),null]]);
});
test('完整纹理、无效偏移和其他入口原样保留',()=>{
  for(const [i,v] of [[3,1],[4,-1],[5,1],[9,-1],[9,heap.length+1],[8,null],[7,5123],[6,6407],[0,0]]){
    const {canvas,calls}=setup(),a=args.slice();a[i]=v;
    installEmptyTextureGuard(canvas);canvas.getContext('webgl2').texImage2D(...a);
    assert.deepEqual(calls,[a]);
  }
  for(const [type,pbo] of [['webgl',null],['webgl2',{}]]){
    const {canvas,calls}=setup(pbo);
    installEmptyTextureGuard(canvas);canvas.getContext(type).texImage2D(...args);
    assert.deepEqual(calls,[args]);
  }
});
test('不替换原型、不拦异常、不操作邻近实例',()=>{
  const {canvas,ctx}=setup(),other=setup();
  ctx.texImage2D=()=>{throw Error('visible')};
  installEmptyTextureGuard(canvas);
  assert.throws(()=>canvas.getContext('webgl2').texImage2D(...args),/visible/);
  other.ctx.texImage2D(...args);
  assert.deepEqual(other.calls,[args]);
});
