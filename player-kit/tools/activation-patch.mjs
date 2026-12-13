export function activationPatch(name,code){
  const edit=(old,next)=>{
    if(code.split(old).length!==2)throw Error('未识别的播放器版本 '+name);
    code=code.replace(old,next);
  };
  if(name==='local-resources'){
    edit('const url=createURL(mime(blob.type)===mime(row.contentType)?blob:blob.slice(0,blob.size,row.contentType));',`
   // 扩展名是 mpg，实际为只有 AAC 音轨的 ISO BMFF。仅标注本机 Blob，不改清单和原始对象。
   const type=row.sha256==='0cf41f5c49e6edf2e40dc130d940f2d722d8092336a0eab160f094417387f98b'&&row.path==='movie/logo_emote.mpg'&&row.bytes===881?'audio/mp4':row.contentType;
   const url=createURL(mime(blob.type)===mime(type)?blob:blob.slice(0,blob.size,type));`);
  }else if(name==='cas-dom'){
    edit('prepareResource,clearRenpyVideoSources=false','prepareResource,bindMovie,clearRenpyVideoSources=false');
    edit('d.set.call(this,attr(this,prop,String(value)));',`d.set.call(this,attr(this,prop,String(value)));
   if(bindMovie&&prop==='src'&&this instanceof win.HTMLVideoElement&&value)bindMovie(this,resolver.path(String(value)),resolver,d.set);`);
  }else if(name==='runtime'){
    code="import {ninninInput} from './ninnin-input.mjs';\n"+code;
    edit('installCasBrowser(window,cas,{prepareScript:', 'installCasBrowser(window,cas,{bindMovie:ninninInput(window,entry),prepareScript:');
  }
  return code;
}
