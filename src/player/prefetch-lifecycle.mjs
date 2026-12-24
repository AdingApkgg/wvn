export function bindPrefetchLifecycle(session,{page=globalThis.document,signal,isPaused=()=>false}={}){
 const sync=()=>{if(signal?.aborted)return;if(page.visibilityState!=='visible'||isPaused())session.pausePrefetch();else session.resumePrefetch()};
 page.addEventListener('visibilitychange',sync,{signal});sync();return sync;
}
