import {createCasResolver,resourceOriginForManifest} from '../player/resource-location.mjs';
import {createResilientFetch} from '../player/resource-download.mjs';
import {EMPTY_SHA256,computePageSpans,parseStrictContentRange} from '../player/pack-manifest.mjs';
// 资源缓存独立于账号与存档数据库。仅允许可信页面核准的本作资源清单、Packfile 和固定 WASM。
const MiB=1024*1024,DB='wvn-public-resource-cache-v1';
const digest=async data=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',data))].map(x=>x.toString(16).padStart(2,'0')).join('');
function resourcePath(path){return typeof path==='string'&&path.length>0&&path.length<=240&&!/[\\%:?\u0000-\u001f\u007f]/u.test(path)&&path.split('/').every((part,index,all)=>part&&part!=='.'&&part!=='..'&&(!part.startsWith('.')||index===all.length-1&&/^\.[^.]+\.ogg$/i.test(part)))&&(!path.includes('#')||/\.(ogg|mp3|wav)$/i.test(path))&&!/\.(html?|[cm]?js|wasm|svg|exe|ps1|py)$/i.test(path)}
export async function createOnsResourcePlan(pilot,manifest,origin,release,casManifest){
 if(!pilot||!/^[a-z0-9-]{1,100}$/.test(pilot.id)||!/^https?:$/.test(new URL(origin).protocol)||new URL(origin).origin!==origin||manifest?.pilot!==pilot.id||manifest.versionId!==pilot.versionId||manifest.engine!==pilot.engine||!/^[a-f0-9]{64}$/.test(manifest.engine)||!Array.isArray(manifest.files)||manifest.files.length>60000)throw Error('资源缓存清单不匹配');
 const assetOrigin=resourceOriginForManifest(manifest.resourceOrigin,origin),direct=assetOrigin!==origin;
 const cas=casManifest?createCasResolver(casManifest,pilot):null;
 const files=[],names=new Set();
 for(const row of manifest.files){
  if((cas?!cas.files.has(row?.path):!resourcePath(row?.path))||names.has(row.path.toLowerCase())||typeof row.lazyload!=='boolean'||row.url!==(cas?cas.files.get(row.path)?.url:(direct?assetOrigin:"")+`/__ons/data/${pilot.id}/`+row.path.split('/').map(encodeURIComponent).join('/')))throw Error('资源缓存路径无效');
  names.add(row.path.toLowerCase());files.push({path:row.path,url:row.url,lazyload:row.lazyload});
 }
 let wasmHash=pilot.engine,engine=`/__ons/engine/${pilot.engine}/`;
 if(manifest.engineRelease){
  if(!release||release.id!==manifest.engineRelease.id||!/^ons-[a-f0-9]{64}$/.test(release.id))throw Error('资源缓存引擎版本不匹配');
  const wasm=release.files?.find(f=>f.path==='onsyuri.wasm');if(!/^[a-f0-9]{64}$/.test(wasm?.sha256))throw Error('资源缓存引擎校验缺失');wasmHash=wasm.sha256;engine=`/__engines/resource/${release.id}/`;
 }
 const packManifest=cas&&casManifest?.packManifest?casManifest.packManifest:null;
 let packs=null,pageBytes=null;
 if(packManifest){
  if(!Array.isArray(packManifest.packs)||!packManifest.packs.length||!Number.isSafeInteger(packManifest.pageBytes)||packManifest.pageBytes<65536)throw Error('Pack 清单无效');
  packs=new Map();pageBytes=packManifest.pageBytes;
  for(const pack of packManifest.packs){
   if(!pack||typeof pack.id!=='string'||packs.has(pack.id)||(pack.kind!=='boot'&&pack.kind!=='stream')||!/^[a-f0-9]{64}$/.test(pack.sha256)||pack.url!==assetOrigin+'/'+pack.sha256+'.bin'||!Number.isSafeInteger(pack.bytes)||pack.bytes<1||pack.bytes>32*MiB||pack.pageBytes!==pageBytes||!Array.isArray(pack.pageHashes)||pack.pageHashes.length!==Math.ceil(pack.bytes/pageBytes))throw Error('Pack 描述无效');
   packs.set(pack.id,pack);
  }
 }
 const revisionInput=packManifest?[pilot.id,pilot.versionId,packManifest.sha256??packManifest.packs.map(p=>p.sha256),files]:[pilot.id,pilot.versionId,files];
 const revision=await digest(new TextEncoder().encode(JSON.stringify(revisionInput))),namespace=`game/${pilot.id}/${pilot.versionId}/${revision}`,resources=new Map();
 for(const file of files){
  const casRow=cas?.files.get(file.path);
  let packRef;
  if(packs&&casRow?.pack){
   const pack=packs.get(casRow.pack.id);
   if(!pack||!Number.isSafeInteger(casRow.pack.offset)||casRow.pack.offset<0||casRow.pack.offset+casRow.bytes>pack.bytes)throw Error('Pack 资源偏移无效');
   packRef={id:pack.id,kind:pack.kind,sha256:pack.sha256,bytes:pack.bytes,url:pack.url,pageBytes:pack.pageBytes,offset:casRow.pack.offset};
  }
  resources.set('game:'+file.path,{key:namespace+'/'+file.path,namespace,url:new URL(file.url,origin).href,path:file.path,kind:'game',lazy:file.lazyload,...(casRow?{sha256:casRow.sha256,bytes:casRow.bytes,contentType:casRow.contentType}:{}),...(packRef?{pack:packRef}:{})});
 }
 resources.set('engine:wasm',{key:`engine/${wasmHash}/onsyuri.wasm`,namespace:'engine/'+wasmHash,url:cas?cas.url('onsyuri.wasm'):assetOrigin+engine+'onsyuri.wasm',kind:'engine',sha256:wasmHash,...(cas?{bytes:cas.engines.get('onsyuri.wasm').bytes,contentType:cas.engines.get('onsyuri.wasm').contentType}:{})});
 const candidates=files.filter(f=>f.lazyload&&/\.(png|jpe?g|webp|ogg|mp3|wav)$/i.test(f.path)).map(f=>'game:'+f.path);
 return {pilot:pilot.id,versionId:pilot.versionId,revision,namespace,resources,candidates,manifest,...(packs?{packs,pageBytes}:{})};
}
// 浏览器给出的是解压后的数据；压缩长度或缺失的 Content-Length 不能作为解码大小。
function decodedLength(response){const encoding=response.headers.get('content-encoding')?.trim().toLowerCase(),raw=response.headers.get('content-length');if(encoding&&encoding!=='identity'||raw===null||!/^\d+$/.test(raw))return null;const value=Number(raw);return Number.isSafeInteger(value)&&value>=0?value:null}
const result=request=>new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});
export async function openResourceCacheStore(idb=globalThis.indexedDB){
 if(!idb)throw Error('资源缓存不可用');
 const request=idb.open(DB,1);request.onupgradeneeded=()=>{request.result.createObjectStore('entries',{keyPath:'key'});request.result.createObjectStore('blobs',{keyPath:'key'})};const db=await result(request);db.onversionchange=()=>db.close();
 function transaction(stores,mode,run){return new Promise((resolve,reject)=>{const tx=db.transaction(stores,mode);let value;tx.oncomplete=()=>resolve(value);tx.onabort=()=>reject(tx.error??Error('资源缓存写入失败'));tx.onerror=()=>{};try{run(tx,x=>value=x)}catch(error){tx.abort();reject(error)}})}
 function putBatchInTx(tx,batch,maxBytes,done){
  const entries=tx.objectStore('entries'),blobs=tx.objectStore('blobs'),req=entries.getAll();
  req.onsuccess=()=>{
   const incoming=new Map();for(const row of batch)if(row.size<=maxBytes)incoming.set(row.key,row);
   const list=[...incoming.values()];let incomingBytes=list.reduce((n,x)=>n+x.size,0);
   while(list.length&&incomingBytes>maxBytes){const drop=list.shift();incomingBytes-=drop.size;incoming.delete(drop.key)}
   const rows=req.result.filter(x=>!incoming.has(x.key)).sort((a,b)=>a.accessedAt-b.accessedAt);
   let used=rows.reduce((n,x)=>n+x.size,0);
   while(rows.length&&used+incomingBytes>maxBytes){const old=rows.shift();used-=old.size;entries.delete(old.key);blobs.delete(old.key)}
   for(const row of list){const {data,...meta}=row;entries.put(meta);blobs.put({key:row.key,data})}
   done(used+incomingBytes);
  };
 }
 return {
  async get(key){return transaction(['entries','blobs'],'readonly',(tx,done)=>{let meta,data;const a=tx.objectStore('entries').get(key),b=tx.objectStore('blobs').get(key);a.onsuccess=()=>{meta=a.result;if(data!==undefined)done(meta?{...meta,data:data?.data}:null)};b.onsuccess=()=>{data=b.result??null;if(meta!==undefined)done(meta?{...meta,data:data?.data}:null)}})},
  async list(){return result(db.transaction('entries','readonly').objectStore('entries').getAll())},
  async put(row){const {data,...meta}=row;return transaction(['entries','blobs'],'readwrite',tx=>{tx.objectStore('entries').put(meta);tx.objectStore('blobs').put({key:row.key,data})})},
  async putBounded(row,maxBytes){return transaction(['entries','blobs'],'readwrite',(tx,done)=>putBatchInTx(tx,[row],maxBytes,done))},
  async putBoundedBatch(rows,maxBytes){return transaction(['entries','blobs'],'readwrite',(tx,done)=>putBatchInTx(tx,rows,maxBytes,done))},
  async remove(keys){return transaction(['entries','blobs'],'readwrite',tx=>{for(const key of keys){tx.objectStore('entries').delete(key);tx.objectStore('blobs').delete(key)}})},
  async touch(key,time){return transaction(['entries','blobs'],'readwrite',tx=>{const store=tx.objectStore('entries'),req=store.get(key);req.onsuccess=()=>{if(req.result)store.put({...req.result,accessedAt:time})}})},
  close(){db.close()},
 };
}
export function createOnsResourceSession({plan,store=null,fetcher=globalThis.fetch,now=()=>Date.now(),maxBytes=256*MiB,maxFileBytes=32*MiB,ttl=7*86400000,prefetchFiles=6,prefetchPages,prefetchBytes=8*MiB,idleMs=1000,onStats=()=>{}}){
 const registered=new Set([...plan.resources.values()].map(row=>row.url));
 const lengths=new Map([...plan.resources.values()].filter(row=>row.sha256&&Number.isSafeInteger(row.bytes)).map(row=>[row.url,row.bytes]));
 if(plan.packs)for(const pack of plan.packs.values()){registered.add(pack.url);lengths.set(pack.url,pack.bytes)}
 const transfer=createResilientFetch({fetcher,allowed:value=>typeof value==='string'&&value.startsWith('https://wvn-s3-zi0.saop.cc/')&&registered.has(value),expectedBytes:value=>lengths.get(value)});
 const flights=new Map(),pageFlights=new Map(),packFlights=new Map(),queue=[],queued=new Set(),waiters=[];
 let closed=false,foreground=0,background=null,timer=null,idleHandle=null,started=false,attempts=0,preloadBudget=prefetchBytes;
 const maxPrefetchCount=plan.packs?(prefetchPages??Math.min(16,Math.max(1,Math.floor(prefetchBytes/(plan.pageBytes??512*1024))))):prefetchFiles;
 const writes=new Map(),hotPages=new Map(),lastTouched=new Map();const MAX_HOT_PAGES=8,TOUCH_DEBOUNCE_MS=60000;let pendingBytes=0,writeQueue=Promise.resolve();
 const stats={available:!!store,hits:0,downloads:0,preloaded:0,pageHits:0,pageDownloads:0,pagePreloaded:0,bytes:0,maxBytes,prefetching:false};
 const publish=()=>{try{onStats({...stats})}catch{/* 状态显示不影响游戏。 */}},remove=async keys=>{for(const key of keys){hotPages.delete(key);lastTouched.delete(key)}if(store&&keys.length)try{await store.remove(keys)}catch{stats.available=false;publish()}},meta=async()=>{try{return await store?.list()??[]}catch{stats.available=false;return []}};
 const initial=meta().then(rows=>{stats.bytes=rows.reduce((n,r)=>n+r.size,0);publish()});
 const pageKey=(pack,pageIndex)=>`${plan.namespace}/pack/${pack.sha256}/page/${pageIndex}`;
 const pageFlightKey=(pack,pageIndex)=>`${pack.sha256}:${pageIndex}`;
 const pageQueueKey=(packId,pageIndex)=>`pack-page:${packId}:${pageIndex}`;
 function check(){if(closed)throw new DOMException('播放器已关闭','AbortError')}
 function rememberHotPage(key,entry){
  hotPages.delete(key);hotPages.set(key,entry);
  while(hotPages.size>MAX_HOT_PAGES)hotPages.delete(hotPages.keys().next().value);
 }
 function touchDebounced(key,time){
  const prev=lastTouched.get(key)??-Infinity;
  if(stats.bytes<maxBytes*0.75&&time-prev<TOUCH_DEBOUNCE_MS)return;
  lastTouched.set(key,time);
  void store?.touch(key,time).catch(()=>{stats.available=false});
 }
 function preemptBackground(keepKey,keepPageFlightKeys){
  if(!background)return;
  if(background.kind==='file'){
   const active=flights.get(background.key);
   if(background.key===keepKey){if(active)active.mode='demand';background=null}
   else if(active?.mode==='prefetch')active.controller.abort();
  }else if(background.kind==='page'){
   const active=pageFlights.get(background.flightKey);
   if(keepPageFlightKeys?.has(background.flightKey)){if(active)active.mode='demand';background=null}
   else if(active?.mode==='prefetch')active.controller.abort();
  }
 }
 function cancelIdle(){
  if(timer){clearTimeout(timer);timer=null}
  if(idleHandle!==null){if(typeof globalThis.cancelIdleCallback==='function')globalThis.cancelIdleCallback(idleHandle);idleHandle=null}
 }
 async function write(row){
  if(!store||row.size>maxBytes)return;
  try{
   if(store.putBounded){check();stats.bytes=await store.putBounded(row,maxBytes);publish();return}
   const rows=(await meta()).filter(x=>x.key!==row.key).sort((a,b)=>a.accessedAt-b.accessedAt);let used=rows.reduce((n,x)=>n+x.size,0),evicted=[];
   while(rows.length&&used+row.size>maxBytes){const old=rows.shift();used-=old.size;evicted.push(old.key)}
   await remove(evicted);check();await store.put(row);stats.bytes=used+row.size;
  }catch{stats.available=false}publish();
 }
 async function writeBatch(batch){
  if(!store||!batch.length)return;
  const eligible=batch.filter(row=>row.size<=maxBytes);if(!eligible.length)return;
  try{
   if(store.putBoundedBatch){check();stats.bytes=await store.putBoundedBatch(eligible,maxBytes);publish();return}
   for(const row of eligible)await write(row);
  }catch{stats.available=false;publish()}
 }
 function persist(row){
  // 已验证的公开字节可先交给引擎；队列仅保留有限内存，不接触存档数据库。
  if(!store||row.size>maxBytes||pendingBytes+row.size>Math.min(maxBytes,64*MiB))return;
  pendingBytes+=row.size;writes.set(row.key,row);
  writeQueue=writeQueue.then(()=>write(row)).finally(()=>{pendingBytes-=row.size;if(writes.get(row.key)===row)writes.delete(row.key);settle()});
 }
 function persistBatch(batch){
  if(!store||!batch.length)return;
  const budget=Math.min(maxBytes,64*MiB),selected=[];let total=0;
  for(const row of batch){if(row.size<=maxBytes&&pendingBytes+total+row.size<=budget){selected.push(row);total+=row.size}}
  if(!selected.length)return;
  pendingBytes+=total;for(const row of selected)writes.set(row.key,row);
  writeQueue=writeQueue.then(()=>writeBatch(selected)).finally(()=>{pendingBytes-=total;for(const row of selected)if(writes.get(row.key)===row)writes.delete(row.key);settle()});
 }
 async function readCachedPage(pack,pageIndex){
  const pKey=pageKey(pack,pageIndex);
  const pageStart=pageIndex*pack.pageBytes,expectedLen=Math.min(pack.bytes-pageStart,pack.pageBytes),expectedSha=pack.pageHashes[pageIndex];
  const timestamp=now();
  // 热页已在入库/首次命中时校验过完整页 SHA-256；仅在未过期且未超出当前缓存配额时复用，避免逐句重复读 IDB。
  const hot=hotPages.get(pKey);
  if(hot&&hot.expiresAt>timestamp&&hot.sha256===expectedSha&&hot.data.byteLength===expectedLen&&(!store||stats.bytes<=maxBytes)){
   // 当预算极小且发生过跨页淘汰时仍以持久化状态为准。
   if(maxBytes>=pack.pageBytes*MAX_HOT_PAGES){
    rememberHotPage(pKey,hot);touchDebounced(pKey,timestamp);return hot.data;
   }
  }
  let row=writes.get(pKey);if(!row)try{row=await store?.get(pKey)}catch{stats.available=false}
  check();
  if(!row){hotPages.delete(pKey);return null}
  if(row.expiresAt>timestamp&&row.data instanceof Uint8Array&&row.data.byteLength===expectedLen&&row.size===expectedLen&&row.sha256===expectedSha&&await digest(row.data)===expectedSha){
   rememberHotPage(pKey,{data:row.data,sha256:expectedSha,expiresAt:row.expiresAt});
   touchDebounced(row.key,timestamp);
   return row.data;
  }
  await remove([pKey]);
  return null;
 }
 async function fetchStreamPage(pack,pageIndex,getMode,signal,notifyPage){
  check();await initial;
  const cached=await readCachedPage(pack,pageIndex);
  if(cached){stats.pageHits++;publish();return {data:cached,source:'cache'}}
  const start=pageIndex*pack.pageBytes,end=Math.min(pack.bytes-1,start+pack.pageBytes-1),expectedLen=end-start+1,expectedSha=pack.pageHashes[pageIndex];
  if(expectedLen>maxFileBytes)throw Error('Pack 页大小超出安全上限');
  notifyPage(0,expectedLen);
  const headers=new Headers();headers.set('range',`bytes=${start}-${end}`);
  const response=await fetcher(pack.url,{method:'GET',headers,credentials:'omit',redirect:'error',cache:'force-cache',signal});
  check();
  // 流式 Pack 仅接受严格匹配的 206 单范围、无压缩编码且长度/摘要完全一致的响应；异常绝不入库。
  if(response.status!==206){void response.body?.cancel?.().catch(()=>{});throw Error('Pack Range 响应状态无效 '+response.status)}
  const encoding=response.headers.get('content-encoding')?.trim().toLowerCase();
  if(encoding&&encoding!=='identity'){void response.body?.cancel?.().catch(()=>{});throw Error('Pack Range 不接受压缩响应')}
  if(!parseStrictContentRange(response.headers.get('content-range'),start,end,pack.bytes)){void response.body?.cancel?.().catch(()=>{});throw Error('Pack Content-Range 无效')}
  const rawLength=response.headers.get('content-length');
  if(rawLength!==null&&(!/^\d+$/.test(rawLength)||Number(rawLength)!==expectedLen)){void response.body?.cancel?.().catch(()=>{});throw Error('Pack Range 声明长度不符')}
  const reader=response.body?.getReader(),chunks=[];let received=0;
  if(reader){
   try{for(;;){const part=await reader.read();check();if(part.done)break;received+=part.value.byteLength;if(received>expectedLen){await reader.cancel().catch(()=>{});throw Error('Pack Range 响应超出声明长度')}chunks.push(part.value);notifyPage(received,expectedLen)}}finally{reader.releaseLock()}
  }else{
   const raw=new Uint8Array(await response.arrayBuffer());received=raw.byteLength;if(received!==expectedLen)throw Error('Pack Range 响应长度不符');chunks.push(raw);notifyPage(received,expectedLen);
  }
  check();if(received!==expectedLen)throw Error('Pack Range 响应长度残缺');
  const data=chunks.length===1&&chunks[0].byteOffset===0&&chunks[0].byteLength===chunks[0].buffer.byteLength?chunks[0]:new Uint8Array(received);
  if(data!==chunks[0]){let at=0;for(const chunk of chunks){data.set(chunk,at);at+=chunk.byteLength}}
  if(await digest(data)!==expectedSha)throw Error('Pack 页校验失败');
  const timestamp=now(),pKey=pageKey(pack,pageIndex);
  const saved={key:pKey,namespace:plan.namespace,size:expectedLen,sha256:expectedSha,data,accessedAt:timestamp,expiresAt:timestamp+ttl};
  rememberHotPage(pKey,{data,sha256:expectedSha,expiresAt:saved.expiresAt});
  lastTouched.set(pKey,timestamp);
  if(store?.putBounded)persist(saved);else await write(saved);
  check();stats.pageDownloads++;if(getMode()==='prefetch'){stats.preloaded++;stats.pagePreloaded++;preloadBudget-=expectedLen}publish();
  return {data,source:'network'};
 }
 async function obtainPage(pack,pageIndex,mode,listener=()=>{}){
  check();
  const start=pageIndex*pack.pageBytes,expectedLen=Math.min(pack.bytes-start,pack.pageBytes);
  if(mode==='prefetch'&&expectedLen>preloadBudget)return {skipped:true};
  const fKey=pageFlightKey(pack,pageIndex);
  let flight=pageFlights.get(fKey);
  if(flight?.controller.signal.aborted){try{await flight.promise}catch{}flight=null}
  if(!flight){
   const controller=new AbortController(),listeners=new Set();
   flight={controller,listeners,mode,promise:null};pageFlights.set(fKey,flight);
   flight.promise=fetchStreamPage(pack,pageIndex,()=>flight.mode,controller.signal,(loaded,total)=>{for(const fn of listeners)try{fn(loaded,total)}catch{}}).finally(()=>{if(pageFlights.get(fKey)===flight)pageFlights.delete(fKey)});
  }else if(mode==='demand'){
   flight.mode='demand';
  }
  flight.listeners.add(listener);
  try{return await flight.promise}finally{flight.listeners.delete(listener)}
 }
 async function fetchBootPack(pack,signal,notify){
  check();await initial;
  notify({loaded:0,total:pack.bytes,source:'network'});
  const response=await transfer(pack.url,{method:'GET',credentials:'omit',redirect:'error',cache:'force-cache',signal});
  check();
  if(response.status!==200||response.headers.has('content-range')){void response.body?.cancel?.().catch(()=>{});throw Error('Boot Pack 响应无效 '+response.status)}
  const responseLength=decodedLength(response);
  if(responseLength!==null&&responseLength!==pack.bytes){void response.body?.cancel?.().catch(()=>{});throw Error('Boot Pack 声明长度不符')}
  const reader=response.body?.getReader(),chunks=[];let received=0;
  if(reader){
   try{for(;;){const part=await reader.read();check();if(part.done)break;received+=part.value.byteLength;if(received>pack.bytes){await reader.cancel().catch(()=>{});throw Error('Boot Pack 超出声明大小')}chunks.push(part.value);notify({loaded:received,total:pack.bytes,source:'network'})}}finally{reader.releaseLock()}
  }else{
   const raw=new Uint8Array(await response.arrayBuffer());received=raw.byteLength;chunks.push(raw);notify({loaded:received,total:pack.bytes,source:'network'});
  }
  check();if(received!==pack.bytes)throw Error('Boot Pack 响应长度残缺');
  const whole=new Uint8Array(pack.bytes);let at=0;for(const chunk of chunks){whole.set(chunk,at);at+=chunk.byteLength}
  if(await digest(whole)!==pack.sha256)throw Error('Boot Pack 摘要校验失败');
  const pages=[],batch=[],timestamp=now();
  for(let pageIndex=0;pageIndex<pack.pageHashes.length;pageIndex++){
   const start=pageIndex*pack.pageBytes,end=Math.min(pack.bytes,start+pack.pageBytes),slice=whole.slice(start,end);
   if(await digest(slice)!==pack.pageHashes[pageIndex])throw Error('Boot Pack 分页摘要不一致');
   pages.push(slice);
   const pKey=pageKey(pack,pageIndex);
   rememberHotPage(pKey,{data:slice,sha256:pack.pageHashes[pageIndex],expiresAt:timestamp+ttl});
   lastTouched.set(pKey,timestamp);
   batch.push({key:pKey,namespace:plan.namespace,size:slice.byteLength,sha256:pack.pageHashes[pageIndex],data:slice,accessedAt:timestamp,expiresAt:timestamp+ttl});
  }
  if(store?.putBoundedBatch)persistBatch(batch);else await writeBatch(batch);
  stats.pageDownloads+=pages.length;publish();
  return pages;
 }
 async function obtainBootPack(pack,listener=()=>{}){
  check();
  let flight=packFlights.get(pack.sha256);
  if(flight?.controller.signal.aborted){try{await flight.promise}catch{}flight=null}
  if(!flight){
   const controller=new AbortController(),listeners=new Set();
   flight={controller,listeners,promise:null};packFlights.set(pack.sha256,flight);
   flight.promise=fetchBootPack(pack,controller.signal,value=>{for(const fn of listeners)try{fn(value)}catch{}}).finally(()=>{if(packFlights.get(pack.sha256)===flight)packFlights.delete(pack.sha256)});
  }
  flight.listeners.add(listener);
  try{return await flight.promise}finally{flight.listeners.delete(listener)}
 }
 async function readPacked(resource,mode,signal,notify){
  const pack=plan.packs.get(resource.pack.id);if(!pack)throw Error('Pack 未登记');
  if(resource.bytes===0){
   if(resource.sha256!==EMPTY_SHA256)throw Error('空资源摘要无效');
   stats.hits++;publish();return {data:new Uint8Array(0),contentType:resource.contentType,source:'cache'};
  }
  const spans=computePageSpans(resource.pack.offset,resource.bytes,pack.pageBytes,pack.bytes);
  const pageData=new Map(),missing=[];
  for(const span of spans){
   const cached=await readCachedPage(pack,span.pageIndex);
   if(cached)pageData.set(span.pageIndex,cached);else missing.push(span);
  }
  let fromNetwork=false;
  if(!missing.length){
   stats.hits++;stats.pageHits+=spans.length;publish();
  }else if(pack.kind==='boot'&&pack.bytes<=maxFileBytes){
   if(mode==='demand')preemptBackground(null,null);
   fromNetwork=true;
   const pages=await obtainBootPack(pack,notify);
   for(const span of missing)pageData.set(span.pageIndex,pages[span.pageIndex]);
   stats.downloads++;publish();
  }else{
   if(mode==='demand'){
    preemptBackground(null,new Set(missing.map(span=>pageFlightKey(pack,span.pageIndex))));
   }
   const totalMissingBytes=missing.reduce((sum,span)=>sum+span.pageLength,0);
   const loadedByPage=new Map(missing.map(span=>[span.pageIndex,0]));
   const emitNetwork=()=>{const loaded=[...loadedByPage.values()].reduce((a,b)=>a+b,0);notify({loaded,total:totalMissingBytes,source:'network'})};
   const fetched=await Promise.all(missing.map(async span=>{
    const res=await obtainPage(pack,span.pageIndex,mode,loaded=>{loadedByPage.set(span.pageIndex,loaded);emitNetwork()});
    return {span,res};
   }));
   for(const {span,res} of fetched){
    if(res.source==='network')fromNetwork=true;
    pageData.set(span.pageIndex,res.data);
   }
   if(fromNetwork)stats.downloads++;else stats.hits++;
   publish();
  }
  check();
  const output=new Uint8Array(resource.bytes);
  for(const span of spans){
   const page=pageData.get(span.pageIndex);
   output.set(page.subarray(span.sliceStart,span.sliceEnd),span.destOffset);
  }
  if(await digest(output)!==resource.sha256)throw Error('Pack 切片资源校验失败');
  return {data:output,contentType:resource.contentType,source:fromNetwork?'network':'cache'};
 }
 async function read(key,mode,signal,notify){
  check();await initial;const resource=plan.resources.get(key);if(!resource)throw Error('资源未登记');
  if(resource.pack&&plan.packs)return readPacked(resource,mode,signal,notify);
  if(resource.bytes===0&&resource.sha256===EMPTY_SHA256){stats.hits++;publish();return {data:new Uint8Array(0),...(resource.contentType?{contentType:resource.contentType}:{}),source:'cache'}}
  let row=writes.get(resource.key);if(!row)try{row=await store?.get(resource.key)}catch{stats.available=false}
  check();
  if(row){
   if(row.expiresAt>now()&&row.data instanceof Uint8Array&&row.data.byteLength===row.size&&await digest(row.data)===row.sha256&&(!resource.sha256||row.sha256===resource.sha256)){
    stats.hits++;void store?.touch(row.key,now()).catch(()=>{stats.available=false});publish();return {data:new Uint8Array(row.data),...(resource.contentType?{contentType:resource.contentType}:{}),source:'cache'};
   }
   await remove([resource.key]);
  }
  if(mode==='demand')preemptBackground(key,null);
  const pinned=!!resource.sha256&&Number.isSafeInteger(resource.bytes)&&resource.bytes>=0;
  const options={credentials:'omit',redirect:'error',cache:pinned?'force-cache':'no-store',signal};
  let length=pinned?resource.bytes:null;
  if(!pinned){const head=await transfer(resource.url,{...options,method:'HEAD'});check();if(!head.ok)throw Error('资源读取失败 '+head.status);length=decodedLength(head)}
  const limit=mode==='prefetch'?Math.min(maxFileBytes,MiB,preloadBudget):maxFileBytes;
  if(length!==null&&length>limit||mode==='prefetch'&&(length===null||length===0))return {direct:true};
  if(mode==='prefetch'&&length!==null&&length>preloadBudget)return {direct:true};
  notify({loaded:0,total:length??0,source:'network'});
  const response=await transfer(resource.url,{...options,method:'GET'});check();if(response.status!==200||response.headers.has('content-range'))throw Error('资源响应无效');
  const responseLength=decodedLength(response),expected=pinned?length:responseLength??length;
  if(!pinned&&length!==null&&responseLength!==null&&length!==responseLength)throw Error('资源读取期间大小发生变化');
  const reader=response.body?.getReader(),chunks=[];let received=0;
  if(reader){try{for(;;){const part=await reader.read();check();if(part.done)break;received+=part.value.byteLength;if(received>limit){await reader.cancel();return {direct:true}}chunks.push(part.value);notify({loaded:received,total:expected??0,source:'network'})}}finally{reader.releaseLock()}}
  else {const data=new Uint8Array(await response.arrayBuffer());received=data.byteLength;if(received>limit)return {direct:true};chunks.push(data)}
  check();if(expected!==null&&received!==expected)throw Error('资源大小与响应头不符');
  const data=new Uint8Array(received);let offset=0;for(const chunk of chunks){data.set(chunk,offset);offset+=chunk.byteLength}
  const sha256=await digest(data);if(resource.sha256&&sha256!==resource.sha256)throw Error('共享引擎校验失败');
  const saved={key:resource.key,namespace:resource.namespace,size:received,sha256,data,accessedAt:now(),expiresAt:now()+ttl};
  if(store?.putBounded)persist(saved);else await write(saved);
  check();stats.downloads++;if(mode==='prefetch'){stats.preloaded++;preloadBudget-=received}publish();return {data,...(resource.contentType?{contentType:resource.contentType}:{}),source:'network'};
 }
 async function obtain(key,mode,listener=()=>{}){
  check();if(!plan.resources.has(key))throw Error('资源未登记');
  let flight=flights.get(key);
  if(flight?.controller.signal.aborted){try{await flight.promise}catch{}flight=null}
  if(!flight){
   const controller=new AbortController(),listeners=new Set();flight={controller,listeners,mode,promise:null};flights.set(key,flight);
   flight.promise=read(key,mode,controller.signal,value=>{for(const fn of listeners)try{fn(value)}catch{}}).finally(()=>{if(flights.get(key)===flight)flights.delete(key)});
  }else if(mode==='demand'){
   flight.mode='demand';
  }
  flight.listeners.add(listener);try{const value=await flight.promise;return value.data?{...value,data:new Uint8Array(value.data)}:value}finally{flight.listeners.delete(listener)}
 }
 function settle(){if(!timer&&idleHandle===null&&!background&&!queue.length&&!writes.size)for(const resolve of waiters.splice(0))resolve()}
 async function runPrefetchItem(item){
  if(item.startsWith('pack-page:')){
   const rest=item.slice('pack-page:'.length),colon=rest.lastIndexOf(':');
   const packId=rest.slice(0,colon),pageIndex=Number(rest.slice(colon+1));
   const pack=plan.packs?.get(packId);
   if(!pack||!Number.isSafeInteger(pageIndex)||pageIndex<0||pageIndex>=pack.pageHashes.length)return;
   const token={kind:'page',key:item,flightKey:pageFlightKey(pack,pageIndex)};background=token;stats.prefetching=true;publish();
   try{await obtainPage(pack,pageIndex,'prefetch')}catch{/* 空闲预读失败或被前台打断不干扰阅读。 */}
   finally{if(background===token)background=null;stats.prefetching=false;publish();schedule();settle()}
   return;
  }
  const token={kind:'file',key:item};background=token;stats.prefetching=true;publish();
  try{await obtain(item,'prefetch')}catch{/* 预加载失败不干扰阅读。 */}
  finally{if(background===token)background=null;stats.prefetching=false;publish();schedule();settle()}
 }
 function schedule(){
  if(!store||!stats.available||maxFileBytes<=0){queue.length=0;settle();return}
  if(closed||!started||foreground||background||timer||idleHandle!==null||!queue.length||stats.preloaded>=maxPrefetchCount||preloadBudget<=0||attempts>=24){
   if(stats.preloaded>=maxPrefetchCount||preloadBudget<=0||attempts>=24)queue.length=0;
   settle();return;
  }
  const launch=()=>{if(closed||foreground||background||!queue.length){settle();return}const item=queue.shift();attempts++;void runPrefetchItem(item)};
  timer=setTimeout(()=>{
   timer=null;
   if(closed||foreground){settle();return}
   if(idleMs>0&&typeof globalThis.requestIdleCallback==='function'){
    idleHandle=globalThis.requestIdleCallback(()=>{idleHandle=null;launch()},{timeout:Math.max(idleMs,100)});
   }else launch();
  },idleMs);
 }
 function enqueue(keys,priority=false){
  const next=[];for(const key of keys){const at=queue.indexOf(key);if(priority&&at>=0)queue.splice(at,1);else if(queued.has(key))continue;queued.add(key);next.push(key)}
  if(priority)queue.unshift(...next);else queue.push(...next);for(const dropped of queue.splice(24))queued.delete(dropped);schedule();
 }
 return {
  async load(key,onProgress=()=>{}){
   check();if(!plan.resources.has(key))throw Error('资源未登记');foreground++;cancelIdle();
   const waiting=queue.indexOf(key);if(waiting>=0)queue.splice(waiting,1);queued.add(key);
   try{return await obtain(key,'demand',onProgress)}finally{
    foreground--;
    const resource=plan.resources.get(key);
    if(key.startsWith('game:')&&started){
     if(resource?.pack&&plan.packs){
      const pack=plan.packs.get(resource.pack.id);
      if(pack&&pack.kind==='stream'&&resource.bytes>0){
       const spans=computePageSpans(resource.pack.offset,resource.bytes,pack.pageBytes,pack.bytes);
       const nextPage=spans.at(-1).pageIndex+1;
       if(nextPage<pack.pageHashes.length)enqueue([pageQueueKey(pack.id,nextPage)],true);
      }
     }else{
      const index=plan.candidates.indexOf(key);if(index>=0)enqueue(plan.candidates.slice(index+1,index+4),true);
     }
    }
    schedule();settle();
   }
  },
  startPrefetch(){
   started=true;
   if(plan.packs){
    const streamPack=[...plan.packs.values()].find(p=>p.kind==='stream');
    if(streamPack&&streamPack.pageHashes.length>0)enqueue([pageQueueKey(streamPack.id,0)]);
   }else enqueue(plan.candidates.slice(0,12));
  },
  whenIdle(){return !timer&&idleHandle===null&&!background&&!queue.length&&!writes.size?Promise.resolve():new Promise(resolve=>waiters.push(resolve))},
  stats(){return {...stats}},
  close(){
   closed=true;cancelIdle();queue.length=0;hotPages.clear();lastTouched.clear();
   for(const value of flights.values())value.controller.abort();
   for(const value of pageFlights.values())value.controller.abort();
   for(const value of packFlights.values())value.controller.abort();
   for(const resolve of waiters.splice(0))resolve();
  },
 };
}
export async function clearOnsResourceCache(pilot){
 if(!/^[a-z0-9-]{1,100}$/.test(pilot))throw Error('未知资源版本');const store=await openResourceCacheStore();try{const rows=await store.list();await store.remove(rows.filter(row=>row.namespace.startsWith('game/'+pilot+'/')).map(row=>row.key))}finally{store.close()}
}
