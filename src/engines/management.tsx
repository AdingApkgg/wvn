import {createManagementClient} from "../api/admin-client";
import {useEffect,useState}from'react';
import {Button}from'../components/ui/button';import{Card,CardHeader,CardContent}from'../components/ui/card';import{Badge}from'../components/ui/badge';import{Table,TableHeader,TableBody,TableRow,TableHead,TableCell}from'../components/ui/table';
type Summary=Awaited<ReturnType<ReturnType<typeof createManagementClient>['manageEngines']>>;
const labels:Record<string,string>={created:'已创建',fetching:'准备源码与依赖',building:'编译中',artifact_verified:'产物已校验',testing:'验收中',preview_ready:'预览验收通过',failed:'失败'};
export function EngineManagement({apiPrefix="/api/manage"}:{apiPrefix?:string}){
 const [data,setData]=useState<Summary|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 async function refresh(){setBusy(true);setError('');try{setData(await createManagementClient(apiPrefix).manageEngines({}));}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 useEffect(()=>{void refresh();},[]);
 return <section aria-label="引擎与 SDK" className="space-y-5"><div className="flex items-center justify-between gap-3"><div><h2>引擎与 SDK</h2><p className="muted">查看固定版本、游戏绑定与构建回执。安装和编译通过构建机受控命令执行。</p></div><Button variant="outline" disabled={busy} onClick={()=>void refresh()}>刷新状态</Button></div>{error&&<p role="alert">{error}</p>}{!data?<p role="status">{busy?'正在读取登记…':'尚未读取登记'}</p>:<>
 <p>{data.versions} 个游戏版本 · {data.emscriptenVersions} 个使用 Emscripten · {data.releases.length} 组固定引擎产物</p>
 <Card><CardHeader><h3>SDK 登记</h3></CardHeader><CardContent>{data.toolchains.map(s=><div key={s.id} className="space-y-1"><strong>Emscripten {s.version}</strong><p className="break-all text-sm">{s.id} · emsdk {s.emsdkCommit.slice(0,12)}</p><p className="muted">已固定版本；安装与编译核验结果以构建作业回执为准。</p></div>)}</CardContent></Card>
 <Card><CardHeader><h3>构建与升级作业</h3></CardHeader><CardContent>{!data.status.jobs.length?<p className="muted">尚未收到构建机状态快照。</p>:<div className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>作业</TableHead><TableHead>阶段</TableHead><TableHead>SDK</TableHead><TableHead>存档兼容</TableHead></TableRow></TableHeader><TableBody>{data.status.jobs.map(j=><TableRow key={j.id}><TableCell><span title={j.id}>{j.id.slice(0,8)}</span><p className="muted">{j.recipe}</p></TableCell><TableCell><Badge variant={j.state==='failed'?'destructive':'outline'}>{labels[j.state]??j.state}</Badge>{j.errorCode&&<p className="text-xs">{j.errorCode}</p>}</TableCell><TableCell>{j.sdk?.version??'未核验'}</TableCell><TableCell>未声明兼容，不覆盖旧档</TableCell></TableRow>)}</TableBody></Table></div>}</CardContent></Card>
 <EngineReleaseTable releases={data.releases}/>
 <details><summary>查看游戏版本与引擎的固定绑定</summary><div className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>游戏</TableHead><TableHead>原版本 ID</TableHead><TableHead>引擎发布</TableHead></TableRow></TableHeader><TableBody>{data.bindings.map(b=><TableRow key={b.versionId}><TableCell>{b.playerId}</TableCell><TableCell><code>{b.versionId}</code></TableCell><TableCell><code title={b.releaseId}>{b.releaseId.slice(0,22)}…</code></TableCell></TableRow>)}</TableBody></Table></div></details>
 </>}</section>;
}

export function EngineReleaseTable({releases}:{releases:Pick<Summary["releases"][number],"id"|"kind"|"versions"|"sourceCapability">[]}){
 return <Card><CardHeader><h3>已登记引擎</h3></CardHeader><CardContent><div className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>引擎</TableHead><TableHead>发布标识</TableHead><TableHead>引用版本</TableHead><TableHead>来源能力</TableHead></TableRow></TableHeader><TableBody>{releases.map(r=><TableRow key={r.id}><TableCell>{r.kind}</TableCell><TableCell><code title={r.id}>{r.id.slice(0,22)}…</code></TableCell><TableCell>{r.versions}</TableCell><TableCell>{r.sourceCapability==="source-build" ? "源码构建" : "预编译包（源码与原 SDK 未核实）"}</TableCell></TableRow>)}</TableBody></Table></div></CardContent></Card>;
}
