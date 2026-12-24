import { useEffect,useRef,useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../components/ui/button';
import { Label } from '../components/ui/label';
import { NativeSelect,NativeSelectOption } from '../components/ui/native-select';
import { useContentAccess } from '../content/client';
import type { ReaderStatisticsData } from '../api/contracts/reader-enhancements';
import { readerDate,type ReaderPageProps } from './reader-overview';

const statusNames:Record<string,string>={wanted:'想读',playing:'在读',completed:'已读',paused:'搁置',dropped:'放弃'};
export function ReaderStatistics({account}:ReaderPageProps){
 const content=useContentAccess(),binding=account.me?.binding??'',currentYear=Number(new Intl.DateTimeFormat('en-CA',{year:'numeric',timeZone:'Asia/Shanghai'}).format(Date.now()));
 const [year,setYear]=useState(currentYear),[refresh,setRefresh]=useState(0);
 const scope=content.enabled?content.access:null,ready=!content.enabled||(!content.loading&&!content.pendingPublic);
 const current=useRef({scope,binding,ready,year});current.current={scope,binding,ready,year};
 const [loaded,setLoaded]=useState<{scope:typeof scope;binding:string;year:number;data:ReaderStatisticsData}|null>(null),[error,setError]=useState('');
 const data=ready&&loaded?.scope===scope&&loaded.binding===binding&&loaded.year===year?loaded.data:null;
 useEffect(()=>{if(!ready)return;let live=true;setLoaded(null);setError('');void account.api.readerStatistics({query:{year:String(year)}}).then(data=>{if(live&&current.current.scope===scope&&current.current.binding===binding&&current.current.ready&&current.current.year===year)setLoaded({scope,binding,year,data})}).catch(()=>{if(live)setError('阅读统计暂时无法读取，请重试。')});return()=>{live=false}},[account.api,scope,binding,ready,year,refresh]);
 return <section className="space-y-6" aria-labelledby="reader-statistics-title"><div><h2 id="reader-statistics-title">个人阅读统计</h2><p className="text-kumo-subtle">默认仅自己可见。统计遵守当前内容浏览范围；时长是前台活动估算。</p></div>
 <div className="field"><Label htmlFor="reader-statistics-year">年度回顾</Label><NativeSelect id="reader-statistics-year" value={year} onChange={e=>setYear(Number(e.target.value))}>{Array.from({length:10},(_,i)=>currentYear-i).map(value=><NativeSelectOption key={value} value={value}>{value} 年</NativeSelectOption>)}</NativeSelect></div>
 {!data?<div><p role={error?'alert':'status'}>{error||'正在读取统计…'}</p>{error&&<Button variant="outline" onClick={()=>setRefresh(n=>n+1)}>重试</Button>}</div>:<>
 <dl className="grid gap-4 sm:grid-cols-3">{[['累计估算时长',`${Math.floor(data.totalSeconds/60)} 分钟`],['本月时长',`${Math.floor(data.monthSeconds/60)} 分钟`],['当前已读',`${data.completedCount} 部`]].map(([label,value])=><div className="rounded-xl border p-4" key={label}><dt>{label}</dt><dd className="text-2xl">{value}</dd></div>)}</dl>
 <p className="text-sm text-kumo-subtle">逐日记录始于 {readerDate(data.coverageStart)}，按 Asia/Shanghai 自然日统计。历史累计约 {Math.floor(data.historicalSeconds/60)} 分钟，无法还原历史日／月分布；已读数量取当前手动标记，不代表历史通关日期。</p>
 <div><h3>阅读状态分布</h3>{data.statuses.length?<ul className="flex flex-wrap gap-4">{data.statuses.map(item=><li key={item.status}>{statusNames[item.status]??'其他'}：{item.count} 部</li>)}</ul>:<p>还没有阅读记录。</p>}</div>
 <div><h3>{year} 年阅读回顾</h3><p>已记录约 {Math.floor(data.yearSeconds/60)} 分钟，{data.days.length} 个阅读日。</p>{data.days.length>0&&<div className="max-h-64 overflow-auto"><table className="w-full text-left"><caption className="sr-only">按上海自然日汇总的阅读时长</caption><thead><tr><th scope="col">日期</th><th scope="col">估算分钟</th></tr></thead><tbody>{data.days.map(day=><tr key={day.day}><th scope="row">{day.day}</th><td>{(day.seconds/60).toFixed(1)}</td></tr>)}</tbody></table></div>}</div>
 <div><h3>作品时长排行</h3>{data.works.length?<ol className="space-y-3">{data.works.map((work,index)=><li className="flex justify-between gap-4" key={work.workId}><span>{index+1}. <Link to={work.url}>{work.title}</Link></span><span>约 {Math.floor(work.seconds/60)} 分钟</span></li>)}</ol>:<p>当前范围内没有作品。<Link to="/account?tab=library">添加到书架</Link></p>}</div>
 </>}
 </section>;
}
