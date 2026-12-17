import {check,digest} from '../packages/player/src/bytes.mjs';

// 只用于单播放器、全新测试身份的验收页面。由 Playwright 在导航前注入，独立于 SDK 发行包。
// 端口由 SDK 自己启动；不调用 start，不读取消息正文、存档或输入值。
export function observeFirstFrameReads(){
  if(window!==window.top)return;
  const reads=[];
  window.wvnFirstFrameReads=reads;
  window.MessageChannel=class extends MessageChannel{
    constructor(){
      super();
      this.port1.addEventListener('message',({data})=>{
        if(data?.type==='cache-resource')reads.push({time:Date.now(),sha256:data.sha256});
        if(data?.type==='ons-resource')reads.push({time:Date.now(),key:data.key});
      });
    }
  };
}

// frame 由验收器在实际可见游戏画面时标记，不能用引擎 started 代替。
export function firstFrameTrace({versionId,manifestSha256,begin,frame,reads}){
  check(typeof versionId==='string'&&versionId&&digest(manifestSha256)&&Array.isArray(reads)&&
    Number.isFinite(begin)&&Number.isFinite(frame)&&frame>=begin,'INVALID_FIRST_FRAME_TRACE');
  const safe=[];
  for(const item of reads){
    if(!Number.isFinite(item?.time)||item.time<begin||item.time>frame)continue;
    if(digest(item.sha256))safe.push({sha256:item.sha256});
    else if(typeof item.key==='string'&&item.key.startsWith('game:')&&item.key.length<=1024)safe.push({key:item.key});
  }
  return {versionId,manifestSha256,reads:safe};
}
