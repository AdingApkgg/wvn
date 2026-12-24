import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Button } from '../components/ui/button';
import { useContentAccess } from '../content/client';
import { AccountClientError,type useAccount } from './client';
import type { ReaderOverviewData } from '../api/contracts/reader-enhancements';

type Account=ReturnType<typeof useAccount>;
export type ReaderPageProps={account:Account;run:(fn:()=>Promise<void>)=>Promise<void>};
export function readerDate(value:number|null){return value===null?'尚无记录':new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Shanghai'}).format(value)}
export function ReaderOverview({account,run}:ReaderPageProps){
 const content=useContentAccess(),navigate=useNavigate(),binding=account.me?.binding??'';
 const scope=content.enabled?content.access:null,ready=!content.enabled||(!content.loading&&!content.pendingPublic);
 const current=useRef({scope,binding,ready});current.current={scope,binding,ready};
 const [loaded,setLoaded]=useState<{scope:typeof scope;binding:string;data:ReaderOverviewData}|null>(null),[error,setError]=useState(''),[refresh,setRefresh]=useState(0);
 const data=ready&&loaded?.scope===scope&&loaded.binding===binding?loaded.data:null;
 useEffect(()=>{if(!ready)return;let live=true;setLoaded(null);setError('');void account.api.readerOverview({}).then(data=>{if(live&&current.current.scope===scope&&current.current.binding===binding&&current.current.ready)setLoaded({scope,binding,data})}).catch(()=>{if(live)setError('阅读概览暂时无法读取，请重试。')});return()=>{live=false}},[account.api,scope,binding,ready,refresh]);
 function open(version:NonNullable<ReaderOverviewData['recent'][number]['version']>){void run(async()=>{
  const check=account.guard(),captured=current.current;if(!captured.ready)throw new AccountClientError('IDENTITY_CHANGED');
  const session=await account.api.playStart({body:{versionId:version.id,eventId:crypto.randomUUID()}});check();
  if(current.current.scope!==captured.scope||current.current.binding!==captured.binding||!current.current.ready)throw new AccountClientError('IDENTITY_CHANGED');
  navigate(`${version.url}?session=${encodeURIComponent(session.id)}`,{state:{startReading:version.id}});
 })}
 return <section className="space-y-6" aria-labelledby="reader-overview-title"><div><h2 id="reader-overview-title">继续阅读</h2><p className="text-kumo-subtle">接着上次打开的版本阅读。打开作品后，游戏内存档和云端恢复仍需确认；不同引擎的存档不能自动恢复。</p></div>
 {!data?<div><p role={error?'alert':'status'}>{error||'正在读取最近活动…'}</p>{error&&<Button variant="outline" onClick={()=>setRefresh(n=>n+1)}>重试</Button>}</div>:<>
 <div className="rounded-xl border p-4"><h3>本月阅读</h3><p>约 {Math.floor(data.monthSeconds/60)} 分钟</p><p className="text-sm text-kumo-subtle">按 Asia/Shanghai 自然日统计；前台活动估算，不代表游戏进度。</p><Link to="/account?tab=statistics">查看个人统计</Link></div>
 {!data.recent.length?<div className="empty-state"><h3>从一部故事开始</h3><p>开始阅读后，这里会显示账号最近打开和游玩的作品。</p><Button asChild><Link to="/account?tab=library">前往书架</Link></Button></div>:<div className="shelf-list">{data.recent.map(item=><article className="shelf-row" key={item.workId}><div className="shelf-row-heading"><div><h3><Link to={item.url}>{item.title}</Link></h3><p>{item.activity==='opened'?'最近打开':'最近游玩'}：{readerDate(item.activity==='opened'?item.lastOpenedAt:item.lastPlayedAt)}</p><p className="text-sm text-kumo-subtle">最后游玩：{readerDate(item.lastPlayedAt)} · 同版本最近云端备份（含不同引擎）：{readerDate(item.lastBackupAt)}</p></div>{item.version?<Button onClick={()=>open(item.version!)}>打开上次版本</Button>:<Button asChild variant="outline"><Link to={item.url}>选择可访问版本</Link></Button>}</div>{!item.version&&<p>上次版本已下架或当前不可见。</p>}</article>)}</div>}
 <div className="flex flex-wrap gap-4"><Link to="/account?tab=saves">查看本机与云端存档状态</Link><Link to="/account?tab=security">检查账号安全准备</Link></div>
 </>}
 </section>;
}
