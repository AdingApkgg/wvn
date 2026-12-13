// 只在临时 QA 浏览器中运行。每次生成独立身份和版本，完全不加载游戏。
import {openLocalSaves,createPlayer} from '../packages/player/src/index.mjs';

export async function checkStorage(){
  const uid=crypto.randomUUID(),id='demo';
  const key={profileKey:'qa-'+uid,versionId:uid,pilotId:id,engineReleaseId:'sample',saveCompatibilityId:'1'};
  const snapshot=n=>({schema:1,pilot:id,files:[{path:'slot/1.dat',data:new Uint8Array([n])}]});
  const results=[];
  function verify(ok,name){if(!ok)throw Error(name);results.push(name)}
  const a=await openLocalSaves(key),peer=await openLocalSaves(key);
  const other=await openLocalSaves({...key,profileKey:'new-'+uid});
  try{
    const first=await a.commit(0,snapshot(1));
    verify(first.revision===1&&await other.read()===null,'separate profiles');
    const duplicate=await a.commit(1,snapshot(1));
    verify(duplicate.id===first.id&&(await peer.history()).length===1,'no duplicate revision');
    const second=await peer.commit(1,snapshot(2));
    verify(second.revision===2,'updated revision');
    await a.commit(1,snapshot(3)).then(()=>{throw Error('stale commit accepted')},e=>verify(/另一个页面/.test(e.message),'reject stale writer'));
    await a.commit(2,{schema:1,pilot:id,files:[]}).then(()=>{throw Error('empty accepted')},e=>verify(/空存档/.test(e.message),'protect nonempty head'));
    await other.restore(0,first.id).then(()=>{throw Error('cross-profile restore accepted')},e=>verify(/不属于/.test(e.message),'reject foreign revision'));
    const restored=await a.restore(2,first.id);
    verify(restored.revision===3&&restored.reason==='restore'&&restored.digest===first.digest&&(await peer.read()).snapshot.files[0].data[0]===1,'restore as new revision');
    verify((await a.history()).map(x=>x.revision).join()==='3,2,1','keep original history');
    const root=document.createElement('div'),opts={policy:{runtimeBase:'/packages/player/'}};
    const one=createPlayer(root,opts);
    let busy=false;
    try{createPlayer(root,opts)}catch(error){busy=error.code==='CONTAINER_BUSY'}
    verify(busy,'reject concurrent mounts');
    await one.close();
    const two=createPlayer(root,opts);
    verify((await two.close()).closed,'release mount');
    return results;
  }finally{a.close();peer.close();other.close()}
}
