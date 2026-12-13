// 这是合作站自己的页面。替换站点配置、启动描述和清单接口即可。
import {createPlayer} from '../packages/player/src/index.mjs';
import {readBounded} from '../packages/player/src/bytes.mjs';
const el=id=>document.getElementById(id);
const show=text=>{el('status').textContent=text};
const start=el('start'),exit=el('exit'),menu=el('menu');
const site=async (path,limit,signal)=>{
  const response=await fetch(path,{mode:'same-origin',credentials:'same-origin',cache:'no-store',redirect:'error',signal});
  if(response.status!==200)throw Error('HOST_HTTP_'+response.status);
  return readBounded(response,limit);
};
const json=async (url,signal)=>JSON.parse(new TextDecoder().decode(await site(url,65536,signal)));
// 接入时替换为宿主的 CloudPort。默认没有云端请求。
const cloud=undefined;
async function mount(){
  const config=await json('./site.json');
  const player=createPlayer(el('game'),{
    cloud,
    policy:config.policy,mode:config.mode,
    catalog:{
      resolve:({versionId},signal)=>json('./launch/'+encodeURIComponent(versionId),signal),
      readManifest:(v,signal)=>site('./manifest/'+v.manifest.sha256,v.manifest.bytes,signal)
    },
    objects:{locate:({sha256})=>new URL('/objects/'+sha256+'.bin',config.policy.assetOrigins[0])}
  });
  player.onEvent(event=>{
    if(event.type==='state')document.body.dataset.state=event.state;
    if(event.type==='progress')show('加载中 · '+Math.floor(event.bytes/1024)+' KiB');
    if(event.type==='error'){show(event.code);console.error(event.code)}
    if(event.type==='started'){
      show('游戏已启动');start.hidden=true;exit.hidden=menu.hidden=false;
      document.querySelector('nav').classList.add('playing');
    }
    if(event.type==='saved')show(event.target==='cloud'?'云存档已同步':'存档已写入本机');
  });
  const info=await player.prepare({versionId:config.versionId});
  let sync=info.cloud;
  while(sync?.status==='conflict'){
    const choice=prompt('两端进度不同。输入 1 读入云端，输入 2 将本机存为新的云端版本。取消则退出。');
    if(choice!=='1'&&choice!=='2'){await player.close();show('已取消，存档未修改');return}
    sync=await player.resolveCloud(sync,choice==='1'?'cloud':'local');
    if(sync.status==='pending'){await player.close();show('未确认同步结果，保留本机进度，请联网后重进核对');return}
  }
  el('title').textContent=info.engine;
  el('name').hidden=!info.needsPlayerName;
  start.disabled=false;show(info.cloud?.status==='pending'?'云端暂不可用，使用本机存档':'存档已就绪');
  start.onclick=async()=>{
    start.disabled=true;start.blur();
    try{await player.start({playerName:el('name').value})}
    catch(error){show(error.message);start.disabled=player.state!=='prepared'}
  };
  menu.onclick=()=>player.menu();
  exit.onclick=async()=>{
    exit.disabled=true;
    let result=await player.close();
    if(!result.closed&&result.reason!=='failed'&&confirm('尚未同步。只保存到本机并退出？重进时请核对两端进度。')){
      result=await player.close({localOnly:true});
    }
    if(result.closed){document.querySelector('nav').classList.remove('playing');exit.hidden=menu.hidden=true;show('已退出，刷新后可重进')}
    else{show('保存未完成，请保留页面');exit.disabled=false}
  };
}
mount().catch(error=>{show(error.message);document.body.dataset.state='failed';console.error(error.message)});
