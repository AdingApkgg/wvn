// 此构建在标准输入没有终端时尝试调用 prompt。沙箱没有终端，保留 EOF，不授予弹窗权限。
export function ninninInput(win,entry){
  if(entry.id!=='artemis-v26310-1'||entry.engineFiles?.['artemis.js']!=='d41a25c78fcd5577b473f3a78abc78f0e0828ce5301d40c932a32b76bd17f9d0')return;
  Object.defineProperty(win,'prompt',{value(message){
    // 此版本的 CDialog 显式传入两个字符串，并在 null 时使用游戏内的取消分支。
    if(message==='Input: '||(arguments.length===2&&typeof message==='string'&&typeof arguments[1]==='string'))return null;
    throw Error('Unregistered game input');
  }});
  const seen=new WeakSet();
  return (video,path,resolver,setSource)=>{
    if(path!=='movie/logo_emote.mpg'||seen.has(video))return;
    seen.add(video);
    const play=video.play;
    let attempted=false,source=video.getAttribute('src');
    video.play=async function(...args){
      if(this!==video||source!==video.getAttribute('src'))return play.apply(this,args);
      try{return await play.apply(this,args)}
      catch(error){
        if(error.name==='NotSupportedError'&&!attempted&&source?.startsWith('blob:')&&
          source===video.getAttribute('src')&&setSource){
          const pcm=introPCM(resolver.row(path));
          if(pcm){
            attempted=true;
            source=win.URL.createObjectURL(pcm);
            const canvas=video.ownerDocument.querySelector('#canvas');
            audioOnlyIntro(canvas?.getContext('webgl'),video,()=>video.getAttribute('src')===source);
            setSource.call(video,source);
            return video.play(...args);
          }
        }
        if(error.name!=='NotAllowedError'||source!==video.getAttribute('src'))throw error;
        const doc=video.ownerDocument,button=doc.createElement('button');
        button.type='button';button.textContent='点击播放片头';
        button.style.cssText='position:fixed;z-index:2147483647;left:50%;top:50%;transform:translate(-50%,-50%);padding:14px 28px;border-radius:12px;background:white;color:black;font-size:18px;cursor:pointer';
        // 只有用户在游戏内点击才重新调用原生 play，媒体解码错误和再次拒绝仍交给引擎。
        return new Promise((resolve,reject)=>{
          function cleanup(){
            button.remove();button.onclick=null;
            video.removeEventListener('emptied',changed);
            video.removeEventListener('playing',playing);
            video.removeEventListener('error',failed);
          }
          function changed(){cleanup();reject(new DOMException('Video source changed','AbortError'))}
          function playing(){cleanup();resolve()}
          function failed(){cleanup();reject(video.error??Error('Video failed'))}
          button.onclick=event=>{
            if(!event.isTrusted)return;
            event.stopPropagation?.();
            if(video.getAttribute('src')!==source)return changed();
            cleanup();
            try{resolve(play.apply(video,args))}catch(e){reject(e)}
          };
          video.addEventListener('emptied',changed);
          video.addEventListener('playing',playing);
          video.addEventListener('error',failed);
          doc.body.appendChild(button);
        });
      }
    };
  };
}

// 这一个旧片头没有画面。核对原始文件后解码得到 3 × 1024 个双声道采样，全为零。
// 仅在浏览器拒绝该容器时使用等价的无损 WAV。进度、播放和结束事件仍由媒体元素产生。
export function introPCM(row){
  if(row?.path!=='movie/logo_emote.mpg'||row.bytes!==881||
    row.sha256!=='0cf41f5c49e6edf2e40dc130d940f2d722d8092336a0eab160f094417387f98b')return null;
  const size=3072*4,buf=new ArrayBuffer(44+size),v=new DataView(buf);
  v.setUint32(0,0x52494646);v.setUint32(4,36+size,true);v.setUint32(8,0x57415645);
  v.setUint32(12,0x666d7420);v.setUint32(16,16,true);v.setUint16(20,1,true);
  v.setUint16(22,2,true);v.setUint32(24,48000,true);v.setUint32(28,192000,true);
  v.setUint16(32,4,true);v.setUint16(34,16,true);v.setUint32(36,0x64617461);v.setUint32(40,size,true);
  return new Blob([buf],{type:'audio/wav'});
}

// 该引擎的全屏播放器收到音频 timeupdate 也会提交视频纹理。
// 只略过这一个已核实没有任何视频帧的元素。正常帧与其他调用保留原生行为。
export function audioOnlyIntro(gl,video,current){
  if(!gl)return;
  const original=gl.texImage2D;
  function upload(...args){
    const active=current()&&video.videoWidth===0;
    if(active&&this===gl&&args.length===6&&args[5]===video&&args[0]===3553&&
      args[1]===0&&args[2]===6408&&args[3]===6408&&args[4]===5121)return;
    if(!active&&gl.texImage2D===upload)gl.texImage2D=original;
    return original.apply(this,args);
  }
  gl.texImage2D=upload;
}
