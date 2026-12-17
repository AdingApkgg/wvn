import {abortable} from './bytes.mjs';

const cooldowns=new Map();
const retryLimit=2,maxWait=120_000;

export class RateLimitError extends Error {}

function retryAfter(headers,now){
  const raw=headers.get('Retry-After')?.trim();
  if(!raw)return 0;
  if(/^\d+$/.test(raw))return Number(raw)*1000;
  // Date.parse 也会接受小数、负数和本地日期。仅接收 HTTP 日期的三种格式。
  if(!/^(?:[a-z]{3}, \d{2} [a-z]{3} \d{4} \d\d:\d\d:\d\d GMT|[a-z]+, \d{2}-[a-z]{3}-\d{2} \d\d:\d\d:\d\d GMT|[a-z]{3} [a-z]{3} [ \d]\d \d\d:\d\d:\d\d \d{4})$/i.test(raw))return 0;
  const date=Date.parse(raw.includes(',')?raw:raw+' GMT');
  const server=Date.parse(headers.get('Date'));
  return Number.isFinite(date)?date-(Number.isFinite(server)?server:now):0;
}

function wait(ms,signal){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{
      signal?.removeEventListener('abort',stop);
      resolve();
    },ms);
    function stop(){clearTimeout(timer);reject(signal.reason)}
    signal?.addEventListener('abort',stop,{once:true});
  });
}

// 仅限 SDK 自有的匿名 GET。同一模块内按 origin 共享冷却，不共享凭据、正文或会话。
export async function publicGet(url,options,prefix='HTTP_'){
  const {signal}=options,origin=new URL(url).origin;
  let attempts=0,deadline;
  for(;;){
    signal?.throwIfAborted();
    const gate=cooldowns.get(origin);
    let release;
    if(gate){
      if(gate.probe){await abortable(gate.probe,signal);continue}
      const now=Date.now(),remaining=gate.until-now;
      if(remaining>0){
        deadline??=now+maxWait;
        if(gate.exhausted||gate.until>deadline)throw new RateLimitError(prefix+gate.status);
        await wait(remaining,signal);
        continue;
      }
      // 窗口到期后只允许一个请求先行，其他读取等它拿到响应头再判断。
      gate.probe=new Promise(resolve=>{release=resolve});
    }
    try{
      const response=await fetch(url,options);
      const {status}=response;
      if(status!==429&&status!==503){
        if(gate&&cooldowns.get(origin)===gate)cooldowns.delete(origin);
        return response;
      }
      const now=Date.now(),current=cooldowns.get(origin);
      const round=Math.max(++attempts,gate&&!gate.exhausted?gate.round+1:1);
      const floor=10_000*2**(round-1);
      const delay=Math.max(retryAfter(response.headers,now),floor+Math.floor(Math.random()*1000));
      // 并发在途响应只能延长已有冷却，不能缩短等待、重置次数或冲掉终止状态。
      const other=current!==gate?current:undefined;
      const exhausted=round>retryLimit||delay>maxWait||Boolean(other?.exhausted);
      const next={
        until:Math.max(other?.until??0,Math.min(Number.MAX_SAFE_INTEGER,now+delay)),
        round:Math.max(round,other?.round??0),status,exhausted
      };
      // 迟到的错误可延长同一探测窗口。探测成功时也不能抹掉这笔更新。
      if(other?.probe){
        next.probe=other.probe;
        next.probe.then(()=>{next.probe=undefined});
      }
      for(const [key,state] of cooldowns){
        if(!state.probe&&state.until+maxWait<now)cooldowns.delete(key);
      }
      cooldowns.set(origin,next);
      response.body?.cancel().catch(()=>{});
      signal?.throwIfAborted();
      if(exhausted)throw new RateLimitError(prefix+status);
    }finally{
      // fetch 自身拒绝或被取消时也必须让出探测权。
      if(release){gate.probe=undefined;release()}
    }
  }
}
