import {abortable,check,digest,sha,bytesOf} from './bytes.mjs';
import {partition,validateSnapshot,snapshotDigest} from './saves.mjs';

const unchanged=Object.freeze({status:'unchanged'});
const unavailable=Object.freeze({status:'pending',code:'CLOUD_UNAVAILABLE'});
const nonempty=row=>row?.snapshot.files.some(f=>f.data.byteLength>0);
const equal=(a,b)=>a.head===b.head&&a.generation===b.generation&&a.digest===b.digest;

export function validatePort(port){
  check(['head','read','commit'].every(k=>typeof port?.[k]==='function'),'INVALID_CLOUD_PORT');
}

// 游标只在当前实例内有效。重进时若两端不同，必须由宿主明确选择，不能猜哪份更新。
export function createCloudSession(input,port,signal){
  validatePort(port);
  const key=Object.freeze({...input}),scope=partition(key);
  let base,conflict;
  function cursor(value){
    const {partition,head,generation,digest:hash}=value??{};
    check(partition===scope&&Number.isSafeInteger(generation)&&generation>=0&&
      (generation===0 ? head===null&&hash===null :
        typeof head==='string'&&head.length>0&&head.length<=256&&digest(hash)),'INVALID_CLOUD_CURSOR');
    return Object.freeze({partition,head,generation,digest:hash});
  }
  async function call(method,...args){
    signal.throwIfAborted();
    const op=new AbortController();
    const cancel=()=>op.abort();
    signal.addEventListener('abort',cancel,{once:true});
    const timer=setTimeout(cancel,30000);
    try{
      const value=await abortable(Promise.resolve().then(()=>{
        op.signal.throwIfAborted();
        return port[method](key,...args,op.signal);
      }),op.signal);
      signal.throwIfAborted();
      return value;
    }catch{
      signal.throwIfAborted();
      // 宿主异常可能含账号或请求细节，不转发给游戏和事件。
      return unavailable;
    }finally{
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
    }
  }
  function diverged(local,current){
    conflict=Object.freeze({status:'conflict',code:'CLOUD_CONFLICT',localId:local?.id??null,current});
    return conflict;
  }
  async function pull(current,restore){
    const result=await call('read',current.head);
    if(result===unavailable)return unavailable;
    check(equal(cursor(result?.cursor),current),'INVALID_CLOUD_REVISION');
    const copy=validateSnapshot(result.snapshot,key);
    check(nonempty({snapshot:copy})&&await snapshotDigest(copy)===current.digest,'INVALID_CLOUD_SNAPSHOT');
    signal.throwIfAborted();
    await restore(copy);
    signal.throwIfAborted();
    base=current;conflict=undefined;
    return {status:'restored',revisionId:current.head};
  }
  async function prepare(local,restore){
    const raw=await call('head');
    if(raw===unavailable)return unavailable;
    const current=cursor(raw);
    if(current.head&&local?.digest!==current.digest){
      if(!nonempty(local)&&restore)return pull(current,restore);
      return diverged(local,current);
    }
    base=current;
    return nonempty(local)&&!current.head?{status:'local-only'}:unchanged;
  }
  async function push(local){
    if(conflict)return conflict;
    if(!nonempty(local))return unchanged;
    if(!base){
      const state=await prepare(local);
      if(!base)return state;
    }
    if(local.digest===base.digest)return unchanged;
    const snapshot=validateSnapshot(local.snapshot,key);
    check(await snapshotDigest(snapshot)===local.digest,'CORRUPT_SAVE');
    const expected=base;
    const captureId=sha(bytesOf(JSON.stringify([scope,local.id,local.digest,expected.head,expected.generation])));
    const result=await call('commit',{expected,captureId,digest:local.digest,snapshot});
    if(result===unavailable)return unavailable;
    if(result?.status==='conflict'){
      const current=cursor(result.current);
      check(current.generation>expected.generation,'INVALID_CLOUD_CONFLICT');
      if(current.digest!==local.digest)return diverged(local,current);
      base=current;
      return unchanged;
    }
    check(result?.status==='committed','INVALID_CLOUD_ACK');
    const next=cursor(result.cursor);
    check(next.generation===expected.generation+1&&next.head!==expected.head&&next.digest===local.digest,'INVALID_CLOUD_ACK');
    base=next;
    return {status:'synced',revisionId:next.head};
  }
  return {
    prepare,push,
    get conflict(){return conflict},
    async resolve(token,choice,local,restore){
      check(conflict&&token===conflict&&token.localId===(local?.id??null),'STALE_CLOUD_CONFLICT');
      if(choice==='cloud')return pull(token.current,restore);
      check(choice==='local'&&nonempty(local),'INVALID_CLOUD_CHOICE');
      base=token.current;conflict=undefined;
      return push(local);
    }
  };
}
