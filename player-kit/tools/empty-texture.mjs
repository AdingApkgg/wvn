// 仅安装到 RenPy 沙箱中的游戏画布。保留原生分配及错误传播，不修改 WebGL 原型。
const installed=new WeakSet();
export function installEmptyTextureGuard(canvas){
  if(typeof canvas?.getContext!=='function'||installed.has(canvas))return;
  installed.add(canvas);
  const get=canvas.getContext;
  canvas.getContext=function(...params){
    const context=get.apply(this,params);
    if(this===canvas&&params[0]==='webgl2'&&context&&!installed.has(context)){
      installed.add(context);
      const upload=context.texImage2D;
      context.texImage2D=function(...args){
        // Emscripten 以整个 WASM 堆和偏移量传入空行。宽为零时没有像素可读。
        // 限定已观察到的 2D RGBA8 形状。常规上传、无效参数和 PBO 路径不变。
        if(this===context&&args.length===10&&args[3]===0&&
          args[0]===0x0de1&&args[1]===0&&args[2]===0x1908&&
          Number.isSafeInteger(args[4])&&args[4]>0&&args[5]===0&&
          args[6]===0x1908&&args[7]===0x1401&&args[8] instanceof Uint8Array&&
          Number.isSafeInteger(args[9])&&args[9]>=0&&args[9]<=args[8].length&&
          context.getParameter(0x88ef)===null){
          return upload.call(this,...args.slice(0,8),null);
        }
        return upload.apply(this,args);
      };
    }
    return context;
  };
}
