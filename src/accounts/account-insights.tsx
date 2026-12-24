import {useEffect,useState} from 'react';
import {useSearchParams} from 'react-router';
import type {z} from 'zod';
import type {accountInsightsSchema} from '../api/contracts/account-insights.ts';
import type {ReaderAccount} from './account-consumer';
import {draftsFor,currentBackupUploads,type SaveDraft} from './outbox';
import {useContentAccess} from '../content/client';
import {Card,CardHeader,CardTitle,CardDescription,CardContent} from '../components/ui/card';
import {Button} from '../components/ui/button';
import {NativeSelect,NativeSelectOption} from '../components/ui/native-select';
import type {CatalogItem} from './library.server';
type Insights=z.infer<typeof accountInsightsSchema>;
const date=(value:number|null)=>value?new Date(value).toLocaleString('zh-CN'):'尚无记录';
export function AccountInsights({account,mode,run,busy=false}:{account:ReaderAccount;mode:'security'|'saves'|'overview';run:(fn:()=>Promise<void>)=>Promise<void>;busy?:boolean}) {
 const owner=account.me!.user.id,binding=account.me!.binding,content=useContentAccess(),scope=content.access;
 const [snapshot,setSnapshot]=useState<{binding:string;scope:typeof scope;data:Insights;catalog:CatalogItem[];drafts:SaveDraft[]|null;unread:number|null}|null>(null);
 const [notice,setNotice]=useState(''),[filter,setFilter]=useState('all'),[reload,setReload]=useState(0),[,setSearch]=useSearchParams();
 const [confirmOthers,setConfirmOthers]=useState(false);
 const [uploading,setUploading]=useState<Set<string>>(()=>currentBackupUploads(owner));
 const ready=!content.enabled||(!content.loading&&!content.pendingPublic);
 useEffect(()=>{
  if(!ready)return;
  let active=true;setNotice('');setSnapshot(null);
  const check=account.guard();
  void Promise.all([account.api.accountInsights({}),account.api.catalogList({}),draftsFor(owner).catch(()=>null),mode==='overview'?account.api.notificationList({query:{limit:1}}).then(value=>value.unread).catch(()=>null):Promise.resolve(null)]).then(([data,catalog,drafts,unread])=>{
   check();if(active)setSnapshot({binding,scope,data,catalog,drafts,unread});
  }).catch(()=>{if(active)setNotice('账号概览暂时无法读取，请重试；已有备份保留。')});
  return()=>{active=false};
 },[account.api,owner,binding,scope,ready,reload,mode]);
 useEffect(()=>{const refresh=()=>setReload(n=>n+1);for(const event of ['focus','online','wg-cloud-backups-updated'])window.addEventListener(event,refresh);return()=>{for(const event of ['focus','online','wg-cloud-backups-updated'])window.removeEventListener(event,refresh)}},[]);
 useEffect(()=>{const refresh=(event:StorageEvent)=>{if(event.key==='wg-cloud-backups-updated')setReload(n=>n+1)};window.addEventListener('storage',refresh);return()=>window.removeEventListener('storage',refresh)},[]);
 useEffect(()=>{setUploading(currentBackupUploads(owner));const change=(event:Event)=>{const detail=(event as CustomEvent<{owner:string;key:string;active:boolean}>).detail;if(detail.owner===owner)setUploading(currentBackupUploads(owner))};window.addEventListener('wg-cloud-upload-status',change);return()=>window.removeEventListener('wg-cloud-upload-status',change)},[owner,binding]);
 const visible=ready&&snapshot?.binding===binding&&snapshot.scope===scope?snapshot:null;
 if(!visible)return <section aria-label="账号概览状态"><p role="status">{notice||'正在读取账号概览…'}</p>{notice&&<Button variant="outline" onClick={()=>setReload(n=>n+1)}>重试</Button>}</section>;
 const {data,catalog,drafts}=visible;
 const selectBackup=(versionId:string,engineReleaseId?:string)=>setSearch(params=>{params.set('tab','saves');params.set('backupVersion',versionId);if(engineReleaseId)params.set('backupEngine',engineReleaseId);else params.delete('backupEngine');return params},{preventScrollReset:true});
 const titles=new Map(catalog.flatMap(work=>work.versions.map(v=>[v.id,{work,version:v}] as const)));
 return <section className="space-y-6" aria-label={mode==='security'?'安全概览':'存档状态中心'}>
 {mode==='overview'&&<Card><CardHeader><CardTitle><h2>通知概览</h2></CardTitle></CardHeader><CardContent><p>{visible.unread===null?'通知暂时无法读取，请进入通知页重试。':`你有 ${visible.unread} 条未读站内通知。`}</p><Button variant="outline" onClick={()=>setSearch({tab:'notifications'})}>查看站内通知</Button></CardContent></Card>}
 {mode!=='saves'&&<Card><CardHeader><CardTitle><h2>安全概览</h2></CardTitle><CardDescription>备用凭据建议保存在不同的可信存储中；凭据数量不能证明它们相互独立。</CardDescription></CardHeader><CardContent className="space-y-4">
 <p>已添加 {account.me!.passkeys.length} 把通行密钥 · 剩余 {data.recovery.remaining} 枚恢复码</p>
 <p>{data.recovery.saved?'你已确认妥善保存当前恢复码。':data.recovery.remaining?'恢复码已生成，尚未确认妥善保存。':'尚未生成恢复码，请在账号恢复中生成并保存。'}</p>
 {data.recovery.remaining>0&&!data.recovery.saved&&<Button variant="outline" onClick={()=>run(async()=>{await account.api.recoveryConfirm({body:{group:data.recovery.group}},{context:{owner}});setReload(n=>n+1)})}>我已妥善保存当前恢复码</Button>}
 {mode==='security'?<><div className="space-y-3">{data.devices.map(d=><div key={d.id}><strong>{d.current?'当前设备':'其他设备'} · {d.name}</strong><p className="text-sm text-kumo-subtle">登录：{date(d.createdAt)} · 最近活跃：{date(d.lastActiveAt)}</p></div>)}</div>
 <Button variant="outline" onClick={()=>setConfirmOthers(true)}>退出其他设备</Button>{confirmOthers&&<div role="alert" className="space-y-2"><p>确认退出当前账号的其他设备？当前设备会保持登录；需要最近十分钟内完成验证。</p><div className="flex gap-2"><Button onClick={()=>run(async()=>{await account.api.revokeOtherDevices({body:{}},{context:{owner}});setConfirmOthers(false);await account.refresh();account.announce();setReload(n=>n+1)})}>确认退出其他设备</Button><Button variant="ghost" onClick={()=>setConfirmOthers(false)}>取消</Button></div></div>}</>:<Button variant="outline" onClick={()=>setSearch({tab:'security'})}>管理账号安全</Button>}
 </CardContent></Card>}
 {mode!=='security'&&<Card><CardHeader><CardTitle><h2>存档状态中心</h2></CardTitle><CardDescription>本机副本仅代表当前设备。云端备份成功不代表游戏已导入或验证可读。</CardDescription></CardHeader><CardContent className="space-y-4">
 <p>{data.saves.enabled?`云端已使用 ${(data.saves.usedBytes/1024**2).toFixed(2)} MiB / ${data.saves.quotaBytes/1024**2} MiB；上传预留 ${(data.saves.reservedBytes/1024**2).toFixed(2)} MiB。`:'此环境未开启云端备份。'}</p>
 {data.saves.usedBytes+data.saves.reservedBytes>=data.saves.quotaBytes*.8&&<p role="status">云端容量接近上限，请先导出并整理不再需要的历史备份。</p>}
 {drafts===null?<p role="status">本机待上传列表无法读取；不能确认是否还有未上传副本。</p>:<p>本机已保留 {drafts.length} 份待处理副本，其中 {drafts.filter(d=>d.status==='conflict').length} 份存在冲突。</p>}
 <NativeSelect aria-label="筛选存档状态" value={filter} onChange={e=>setFilter(e.target.value)}><NativeSelectOption value="all">全部状态</NativeSelectOption><NativeSelectOption value="pending">待上传</NativeSelectOption><NativeSelectOption value="conflict">保留的冲突副本</NativeSelectOption><NativeSelectOption value="backed-up">云端已备份</NativeSelectOption></NativeSelect>
 {drafts?.filter(d=>filter==='all'||filter==='pending'&&d.status==='pending'||filter==='conflict'&&d.status==='conflict').map(d=><div className="flex flex-wrap justify-between gap-2" key={d.key}><div><strong>{titles.get(d.version)?.work.title??'受限或已下架作品'}</strong><p className="text-sm">本机已保留 · {uploading.has(d.key)?'正在上传':d.status==='conflict'?'冲突待选择':'等待上传'}</p></div><Button variant="outline" disabled={busy||uploading.size>0} onClick={()=>selectBackup(d.version,d.engineReleaseId)}>查看副本并重试</Button></div>)}
 {data.saves.profiles.filter(p=>filter==='all'||filter==='backed-up'&&p.backedUpAt!==null||filter==='conflict'&&p.conflictCopies>0).map(p=><div className="flex flex-wrap justify-between gap-2" key={p.id}><div><strong>{titles.get(p.versionId)?.work.title??'受限或已下架作品'}</strong><p className="text-sm">{p.backedUpAt?'云端已备份：'+date(p.backedUpAt):'等待首次上传'}{p.conflictCopies?` · 保留 ${p.conflictCopies} 份冲突副本`:''}</p></div><Button variant="outline" disabled={busy||uploading.size>0} onClick={()=>selectBackup(p.versionId,p.engineReleaseId)}>查看备份历史</Button></div>)}
 {!data.saves.profiles.length&&drafts?.length===0&&<p>暂无云端备份或本机待上传副本，可从阅读器或下方导入。</p>}
 <Button variant="ghost" onClick={()=>setReload(n=>n+1)}>刷新状态</Button>
 </CardContent></Card>}
 {notice&&<p role="status">{notice}</p>}
 </section>;
}
