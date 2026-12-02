// 资格失效只暂停展示和音频，不销毁运行实例或改写存档。
export function installContentVisibility(scope){
 let visible=true;
 const contexts=new Set(),playing=new Set(),pausedLoops=new Set(),started=new Set(),listened=new WeakSet();
 const media=()=>new Set([...started,...(scope.document?.querySelectorAll('audio,video')??[])]);
 const pruneContexts=()=>{for(const entry of contexts)if(entry.context.state==='closed')contexts.delete(entry)};
 for(const name of ['AudioContext','webkitAudioContext']){
  const Native=scope[name];if(typeof Native!=='function')continue;
  scope[name]=new Proxy(Native,{construct(target,args,newTarget){
   pruneContexts();
   const context=Reflect.construct(target,args,newTarget),resume=context.resume.bind(context);
   context.resume=()=>visible?resume():Promise.resolve();
   const entry={context,resume};contexts.add(entry);
   if(typeof context.close==='function'){const close=context.close.bind(context);context.close=(...a)=>{contexts.delete(entry);return close(...a)}}
   if(!visible)void context.suspend().catch(()=>{});return context;
  }});
 }
 const proto=scope.HTMLMediaElement?.prototype;
 if(proto?.play){const play=proto.play;proto.play=function(...args){
  if(!visible)return Promise.resolve();
  started.add(this);
  if(!listened.has(this)&&typeof this.addEventListener==='function'){
   listened.add(this);
   // 仅在可见状态下游戏主动暂停/结束/清空媒体时释放引用，避免大量短 Opus 语音与 WebM 元素泄漏。
   const release=()=>{started.delete(this)};
   this.addEventListener('ended',release);
   this.addEventListener('emptied',release);
   this.addEventListener('pause',()=>{if(visible&&this.paused)started.delete(this)});
  }
  const result=play.apply(this,args);
  if(result&&typeof result.then==='function')result.then(undefined,()=>{if(this.paused)started.delete(this)});
  return result;
 }}
 const pauseMedia=()=>{if(visible)return;for(const item of media()){if(!item.paused)playing.add(item);item.pause()}};
 const observer=scope.MutationObserver?new scope.MutationObserver(pauseMedia):null;
 observer?.observe(scope.document.documentElement,{childList:true,subtree:true});
 return {
  async setVisible(value){
   if(visible===value)return;visible=value;
   pruneContexts();
   if(!visible){
    pauseMedia();
    await Promise.allSettled([...contexts].map(({context})=>context.suspend()));
    for(const loop of [scope.Module,scope.g_onsyuri_module])if(loop?.pauseMainLoop&&!pausedLoops.has(loop)){try{loop.pauseMainLoop();pausedLoops.add(loop)}catch{}}
   }else{
    await Promise.allSettled([...contexts].map(({context,resume})=>context.state==='suspended'?resume():Promise.resolve()));
    for(const item of playing)try{await item.play()}catch{}playing.clear();
    for(const loop of pausedLoops)try{loop.resumeMainLoop?.()}catch{}pausedLoops.clear();
   }
  },
  dispose(){observer?.disconnect();started.clear();playing.clear();contexts.clear();pausedLoops.clear()},
 };
}
