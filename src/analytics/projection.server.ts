import {createApiClient} from '../api/client.ts';
import {publicProjectionFetch} from '../accounts/public-projection.server.ts';
import {WORK_STATS_BATCH_SIZE,type WorkCounts} from '../accounts/work-stats.server.ts';
export async function projectWorkCounts(ids:string[],viewer?:Request):Promise<Record<string,WorkCounts>|null>{
 if(!ids.length)return {};
 if(new Set(ids).size!==ids.length)return null;
 const origin=process.env.WG_SHARE_ACCOUNT_ORIGIN??process.env.WG_ACCOUNT_ORIGIN;if(!origin)return null;
 try{
  const send=publicProjectionFetch(viewer)??fetch;
  const api=createApiClient({baseUrl:origin,fetch:(request,init)=>send(request,{...init,redirect:'error'})});
  // 首页可见作品数可能超过单次接口上限。各批共用本次请求的资格和总超时。
  const signal=AbortSignal.timeout(2500);
  const counts:Record<string,WorkCounts>={};
  for(let start=0;start<ids.length;start+=WORK_STATS_BATCH_SIZE){
   signal.throwIfAborted();
   const batch=ids.slice(start,start+WORK_STATS_BATCH_SIZE);
   const data=await api.statsGet({query:{ids:batch.join(',')}},{signal});
   for(const id of batch){
    const row=data[id];
    if(!row||![row.reads,row.likes,row.favorites].every(n=>Number.isSafeInteger(n)&&n>=0))return null;
    counts[id]={reads:row.reads,likes:row.likes,favorites:row.favorites};
   }
  }
  return counts;
 }catch{return null}
}
