import { Link, useNavigate, useBlocker } from "react-router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useContentAccess } from "../content/client";
import { CloudBackups } from "./cloud";
import { AccountClientError, errorCopy, type useAccount } from "./client";
import type { CatalogItem, LibraryEntry } from "./library.server";
import type { ReaderLibraryEntry } from "../api/contracts/reader-enhancements";
import { readerDate } from "./reader-overview";
import { shelfWorkIds } from "../lib/reader-experience";
import { Button } from "../components/ui/button";
import { Label } from "../components/ui/label";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { NativeSelect, NativeSelectOption } from "../components/ui/native-select";
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from "../components/ui/alert-dialog";

const statuses = { wanted: "想读", playing: "在读", completed: "已读", paused: "搁置", dropped: "放弃" };
type Account = ReturnType<typeof useAccount>;
type BookDraft = { editing: boolean; status: string; note: string; revision: number; base: {status: string; note: string}; version: string };

export function Library({ account, run, view = "library" }: { account: Account; view?: string; run: (fn: () => Promise<void>) => Promise<void> }) {
  const [storedCatalog, setCatalog] = useState<CatalogItem[]>([]), [storedEntries, setEntries] = useState<ReaderLibraryEntry[]>([]), [storedFavorites, setFavorites] = useState<string[]>([]);
  const [query, setQuery] = useState(""), [filter, setFilter] = useState("all"), [addQuery, setAddQuery] = useState(""), [selected, setSelected] = useState("");
  const [collections,setCollections]=useState<{tags:{id:string;name:string}[];groups:{id:string;name:string}[]}>({tags:[],groups:[]});
  const [selectedWorks,setSelectedWorks]=useState<string[]>([]),[sort,setSort]=useState('recent'),[tagFilter,setTagFilter]=useState(''),[groupFilter,setGroupFilter]=useState('');
  const [batchStatus,setBatchStatus]=useState(''),[batchPin,setBatchPin]=useState('keep'),[batchTags,setBatchTags]=useState<string[]>([]),[batchGroups,setBatchGroups]=useState<string[]>([]),[replaceTags,setReplaceTags]=useState(false),[replaceGroups,setReplaceGroups]=useState(false);
  const [collectionKind,setCollectionKind]=useState<'tag'|'group'>('tag'),[collectionName,setCollectionName]=useState(''),[organizationMessage,setOrganizationMessage]=useState('');
  const [deleteCollection,setDeleteCollection]=useState<{id:string;name:string;kind:'tag'|'group'}|null>(null);
  const navigate = useNavigate(), { api } = account, content = useContentAccess();
  const scope = content.enabled ? content.access : null, scopeReady = !content.enabled || (!content.loading && !content.pendingPublic), binding = account.me?.binding ?? "";
  const latest = useRef({ scope, binding, ready: scopeReady }); latest.current = { scope, binding, ready: scopeReady };
  const [loaded, setLoaded] = useState<{ scope: typeof scope; binding: string } | null>(null), [loadError, setLoadError] = useState("");
  const visible = !!loaded && scopeReady && loaded.scope === scope && loaded.binding === binding;
  const catalog = visible ? storedCatalog : [], entries = visible ? storedEntries : [], favorites = visible ? storedFavorites : [];
  const notesReadOnly = content.enabled && !content.access.canViewRestricted;
  const dirtyWorks = useRef(new Set<string>()), [dirty, setDirty] = useState(false);
  const drafts=useRef(new Map<string,BookDraft>());
  const [pendingReading,setPendingReading]=useState<{versionId:string;url:string}|null>(null);
  const [draftGeneration,setDraftGeneration]=useState(0);
  const blocker = useBlocker(dirty && view === "library");
  function markDirty(id: string, value: boolean) { value ? dirtyWorks.current.add(id) : dirtyWorks.current.delete(id); setDirty(dirtyWorks.current.size > 0); }
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);
  useEffect(() => {
    if (!scopeReady) return;
    let live = true; setSelected(""); setSelectedWorks([]); setBatchTags([]); setBatchGroups([]); setReplaceTags(false); setReplaceGroups(false); setCollectionName(''); setDeleteCollection(null); setOrganizationMessage(''); setTagFilter(''); setGroupFilter(''); setLoadError("");
    void Promise.all([api.catalogList({}), api.readerLibrary({}), api.favoritesList({})])
      .then(([works, items, ids]) => {
        if (live && latest.current.scope === scope && latest.current.binding === binding && latest.current.ready) {
          setCatalog(works); setEntries(items.entries); setCollections({tags:items.tags,groups:items.groups}); setFavorites(ids); setLoaded({ scope, binding });
        }
      }).catch(() => { if (live) setLoadError("书架暂时无法读取，请刷新重试。"); });
    return () => { live = false; };
  }, [api, scope, binding, scopeReady]);

  async function save(workId: string, revision: number, status: string, note?: string) {
    const check = account.guard(), captured = latest.current;
    const result = await api.libraryEdit({ params: { id: workId }, body: { revision, status, ...(note === undefined ? {} : { note }) } });
    check();
    if (latest.current.scope !== captured.scope || latest.current.binding !== captured.binding || !latest.current.ready) throw new AccountClientError("IDENTITY_CHANGED");
    const refreshed=await api.readerLibrary({});check();
    if(latest.current.scope!==captured.scope||latest.current.binding!==captured.binding||!latest.current.ready)throw new AccountClientError('IDENTITY_CHANGED');
    setEntries(refreshed.entries);setCollections({tags:refreshed.tags,groups:refreshed.groups});return result;
  }
  async function updateOrganization(action:()=>Promise<unknown>) {
    const check=account.guard(),captured=latest.current;if(!captured.ready)throw new AccountClientError('IDENTITY_CHANGED');
    await action();check();
    if(latest.current.scope!==captured.scope||latest.current.binding!==captured.binding||!latest.current.ready)throw new AccountClientError('IDENTITY_CHANGED');
    const result=await api.readerLibrary({});check();
    if(latest.current.scope!==captured.scope||latest.current.binding!==captured.binding||!latest.current.ready)throw new AccountClientError('IDENTITY_CHANGED');
    setEntries(result.entries);setCollections({tags:result.tags,groups:result.groups});
    setBatchTags(ids=>ids.filter(id=>result.tags.some(tag=>tag.id===id)));setBatchGroups(ids=>ids.filter(id=>result.groups.some(group=>group.id===id)));
    setTagFilter(id=>result.tags.some(tag=>tag.id===id)?id:'');setGroupFilter(id=>result.groups.some(group=>group.id===id)?id:'');
  }
  async function organizeSelection() {
    setOrganizationMessage('');
    try { await updateOrganization(()=>api.readerOrganize({body:{items:selectedWorks.map(workId=>({workId,revision:entries.find(e=>e.workId===workId)!.revision})),...(batchStatus?{status:batchStatus as 'wanted'|'playing'|'completed'|'paused'|'dropped'}:{}),...(batchPin==='keep'?{}:{pinned:batchPin==='yes'}),...(replaceTags?{tagIds:batchTags}:{}),...(replaceGroups?{groupIds:batchGroups}:{})}}));setSelectedWorks([]);setOrganizationMessage('已更新选中的作品。'); }
    catch(error){setOrganizationMessage(error instanceof AccountClientError&&error.code==='CONTENT_CONFLICT'?'部分记录已更新，本次整批未修改。选择仍保留，请刷新后核对。':errorCopy(error instanceof AccountClientError?error.code:'NETWORK'));}
  }
  function toggle(ids:string[],id:string){return ids.includes(id)?ids.filter(value=>value!==id):[...ids,id]}
  async function beginReading(target:{versionId:string;url:string}) {
    await run(async()=>{
      const check=account.guard(),captured=latest.current;
      if(!captured.ready)throw new AccountClientError("IDENTITY_CHANGED");
      const session=await api.playStart({ body: {versionId:target.versionId,eventId:crypto.randomUUID()} });check();
      if(latest.current.scope!==captured.scope||latest.current.binding!==captured.binding||!latest.current.ready)throw new AccountClientError("IDENTITY_CHANGED");
      navigate(`${target.url}?session=${encodeURIComponent(session.id)}`,{state:{startReading:target.versionId}});
    });
  }
  const ids = shelfWorkIds(entries, favorites), matches = catalog.filter(work => work.title.toLowerCase().includes(addQuery.toLowerCase()));
  const allItems = ids.flatMap(id => {
    const work = catalog.find(work => work.id === id), entry = entries.find(entry => entry.workId === id);
    return work ? [{ work, entry }] : [];
  });
  allItems.sort((a,b)=>Number(b.entry?.pinned??false)-Number(a.entry?.pinned??false)||(sort==='duration'?(b.entry?.seconds??0)-(a.entry?.seconds??0):sort==='added'?(b.entry?.addedAt??-1)-(a.entry?.addedAt??-1):(b.entry?.lastPlayedAt??-1)-(a.entry?.lastPlayedAt??-1)));
  const shown=allItems.filter(({work,entry})=>work.title.toLowerCase().includes(query.toLowerCase())&&(filter==="all"||filter==="favorites"&&favorites.includes(work.id)||entry?.status===filter)&&(!tagFilter||entry?.tagIds.includes(tagFilter))&&(!groupFilter||entry?.groupIds.includes(groupFilter)));
  return <section className="account-library" hidden={!["library", "saves"].includes(view)}>
    <div hidden={view !== "library"} className="space-y-6">
      <div className="shelf-controls">
        <div className="field"><Label htmlFor="library-search">搜索我的书架</Label><Input id="library-search" type="search" value={visible ? query : ""} disabled={!visible} onChange={event => setQuery(event.target.value)} placeholder="作品标题" /></div>
        <div className="field"><Label htmlFor="library-status">阅读状态</Label><NativeSelect id="library-status" value={filter} onChange={event => setFilter(event.target.value)}><NativeSelectOption value="all">全部作品</NativeSelectOption><NativeSelectOption value="favorites">已收藏</NativeSelectOption>{Object.entries(statuses).map(([value,label])=><NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}</NativeSelect></div>
      </div>
      <div className="shelf-controls">
        <div className="field"><Label htmlFor="library-sort">书架排序（置顶优先）</Label><NativeSelect id="library-sort" value={sort} onChange={e=>setSort(e.target.value)}><NativeSelectOption value="recent">最近游玩</NativeSelectOption><NativeSelectOption value="added">加入时间</NativeSelectOption><NativeSelectOption value="duration">阅读时长</NativeSelectOption></NativeSelect></div>
        <div className="field"><Label htmlFor="library-tag">标签筛选</Label><NativeSelect id="library-tag" value={tagFilter} disabled={!visible} onChange={e=>setTagFilter(e.target.value)}><NativeSelectOption value="">全部标签</NativeSelectOption>{visible&&collections.tags.map(item=><NativeSelectOption key={item.id} value={item.id}>{item.name}</NativeSelectOption>)}</NativeSelect></div>
        <div className="field"><Label htmlFor="library-group">分组筛选</Label><NativeSelect id="library-group" value={groupFilter} disabled={!visible} onChange={e=>setGroupFilter(e.target.value)}><NativeSelectOption value="">全部分组</NativeSelectOption>{visible&&collections.groups.map(item=><NativeSelectOption key={item.id} value={item.id}>{item.name}</NativeSelectOption>)}</NativeSelect></div>
      </div>
      {visible&&<details className="rounded-xl border p-4"><summary>管理标签与分组</summary><form className="flex flex-wrap gap-3 my-4" onSubmit={e=>{e.preventDefault();void run(async()=>{await updateOrganization(()=>api.readerCollectionCreate({body:{kind:collectionKind,name:collectionName}}));setCollectionName('')})}}><NativeSelect aria-label="整理类型" value={collectionKind} onChange={e=>setCollectionKind(e.target.value as 'tag'|'group')}><NativeSelectOption value="tag">标签（最多 100 个）</NativeSelectOption><NativeSelectOption value="group">分组（最多 50 个）</NativeSelectOption></NativeSelect><Input aria-label="新标签或分组名称" value={collectionName} onChange={e=>setCollectionName(e.target.value)} placeholder="名称，不超过 30 个字符"/><Button type="submit" disabled={!collectionName.trim()}>创建</Button></form>{(['tag','group'] as const).map(kind=><div className="space-y-2" key={kind}><h3>{kind==='tag'?'标签':'分组'}</h3>{collections[kind==='tag'?'tags':'groups'].map(item=><form className="flex gap-2" key={item.id+item.name} onSubmit={e=>{e.preventDefault();const name=String(new FormData(e.currentTarget).get('name'));void run(()=>updateOrganization(()=>api.readerCollectionRename({params:{id:item.id},body:{kind,name}})))}}><Input aria-label={`重命名${item.name}`} name="name" defaultValue={item.name}/><Button type="submit" variant="outline">重命名</Button><Button type="button" variant="ghost" onClick={()=>setDeleteCollection({...item,kind})}>删除</Button></form>)}</div>)}</details>}
      {visible&&<details className="rounded-xl border p-4" open={selectedWorks.length>0}><summary>批量整理（已选 {selectedWorks.length} 部）</summary><p>先勾选作品。每部可同时属于多个标签和分组；批量操作不修改私人笔记。</p><div className="flex flex-wrap gap-3 my-3"><NativeSelect aria-label="批量阅读状态" value={batchStatus} onChange={e=>setBatchStatus(e.target.value)}><NativeSelectOption value="">保持阅读状态</NativeSelectOption>{Object.entries(statuses).map(([value,label])=><NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}</NativeSelect><NativeSelect aria-label="批量置顶" value={batchPin} onChange={e=>setBatchPin(e.target.value)}><NativeSelectOption value="keep">保持置顶状态</NativeSelectOption><NativeSelectOption value="yes">置顶</NativeSelectOption><NativeSelectOption value="no">取消置顶</NativeSelectOption></NativeSelect></div><fieldset><legend><label><input type="checkbox" checked={replaceTags} onChange={e=>setReplaceTags(e.target.checked)}/> 替换标签</label></legend><div className="flex flex-wrap gap-3">{collections.tags.map(item=><label key={item.id}><input type="checkbox" disabled={!replaceTags} checked={batchTags.includes(item.id)} onChange={()=>setBatchTags(toggle(batchTags,item.id))}/> {item.name}</label>)}</div></fieldset><fieldset><legend><label><input type="checkbox" checked={replaceGroups} onChange={e=>setReplaceGroups(e.target.checked)}/> 替换分组</label></legend><div className="flex flex-wrap gap-3">{collections.groups.map(item=><label key={item.id}><input type="checkbox" disabled={!replaceGroups} checked={batchGroups.includes(item.id)} onChange={()=>setBatchGroups(toggle(batchGroups,item.id))}/> {item.name}</label>)}</div></fieldset><div className="flex gap-3 my-3"><Button disabled={!selectedWorks.length||dirty||(!batchStatus&&batchPin==='keep'&&!replaceTags&&!replaceGroups)} onClick={()=>void run(organizeSelection)}>应用到选中作品</Button><Button variant="ghost" onClick={()=>setSelectedWorks([])}>清除选择</Button></div><p>{dirty?'请先保存或放弃私人笔记草稿，再批量整理。':''}</p></details>}{visible&&organizationMessage&&<p role="status">{organizationMessage}</p>}
      <details className="shelf-add"><summary>添加作品到书架</summary>
        <div className="field"><Label htmlFor="shelf-add-search">寻找作品</Label><Input id="shelf-add-search" type="search" value={addQuery} onChange={event=>setAddQuery(event.target.value)} placeholder="搜索整个目录" /></div>
        <div className="flex flex-wrap gap-3 mt-4"><NativeSelect aria-label="选择故事" value={visible?selected:""} disabled={!visible} onChange={event=>setSelected(event.target.value)}><NativeSelectOption value="">选择一部作品…</NativeSelectOption>{matches.map(work=><NativeSelectOption key={work.id} value={work.id}>{work.title}</NativeSelectOption>)}</NativeSelect>
          <Button disabled={!visible||!selected||entries.some(entry=>entry.workId===selected)} onClick={()=>void run(async()=>{if(entries.some(entry=>entry.workId===selected))return;await save(selected,0,"wanted");})}>加入书架</Button></div>
      </details>
      {!visible ? <p role={loadError?"alert":"status"}>{loadError||"正在更新书架显示…"}</p> : <>
        {!shown.length&&<div className="empty-state"><h2>{ids.length?"没有匹配的作品":"书架还空着"}</h2><p>{ids.length?"试试其他标题或阅读状态。":"在作品页加入书架，或收藏一部想读的故事。"}</p><Button asChild variant="outline"><Link to="/">发现故事</Link></Button></div>}
        <div className="shelf-list">{allItems.map(({work,entry})=><Book selected={selectedWorks.includes(work.id)} select={()=>setSelectedWorks(toggle(selectedWorks,work.id))} tags={collections.tags.filter(c=>entry?.tagIds.includes(c.id)).map(c=>c.name)} groups={collections.groups.filter(c=>entry?.groupIds.includes(c.id)).map(c=>c.name)} key={binding+":"+work.id+":"+draftGeneration} draft={drafts.current.get(binding+":"+work.id)} remember={draft=>drafts.current.set(binding+":"+work.id,draft)} hidden={!shown.some(item=>item.work.id===work.id)} work={work} entry={entry} favorite={favorites.includes(work.id)} notesReadOnly={notesReadOnly||!!entry?.noteHidden} dirty={value=>markDirty(work.id,value)} save={(revision,status,note)=>save(work.id,revision,status,note)} start={versionId=>{
          const version=work.versions.find(version=>version.id===versionId);if(!version)return;
          const target={versionId,url:version.url};if(dirty)setPendingReading(target);else void beginReading(target);
        }}/>)}</div></>}
      <p className="text-sm text-kumo-subtle">收藏与阅读状态分别保存。阅读时长是前台停留估算，游戏进度仍需在游戏内存档。</p>
    </div>
    <div hidden={view !== "saves"} className="space-y-4"><p className="text-kumo-subtle">管理云端备份与分享。本机副本在对应作品的阅读器中管理。</p><CloudBackups account={account} catalog={catalog} run={run}/></div>
    <AlertDialog open={visible&&!!deleteCollection} onOpenChange={open=>{if(!open)setDeleteCollection(null)}}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>删除{deleteCollection?.kind==='tag'?'标签':'分组'}？</AlertDialogTitle><AlertDialogDescription>删除“{deleteCollection?.name}”会解除作品关联，作品和私人笔记会保留。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction onClick={()=>{const item=deleteCollection;setDeleteCollection(null);if(item)void run(()=>updateOrganization(()=>api.readerCollectionDelete({params:{id:item.id},body:{kind:item.kind}})))}}>确认删除</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
    <AlertDialog open={blocker.state === "blocked"||!!pendingReading} onOpenChange={open=>{if(!open){setPendingReading(null);if(blocker.state==="blocked")blocker.reset();}}}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>有尚未保存的阅读记录</AlertDialogTitle><AlertDialogDescription>返回编辑可以继续保存；离开只会放弃这次修改，已保存的记录仍保留。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>返回编辑</AlertDialogCancel><AlertDialogAction onClick={()=>{const target=pendingReading;setPendingReading(null);drafts.current.clear();dirtyWorks.current.clear();setDirty(false);setDraftGeneration(value=>value+1);if(blocker.state==="blocked")blocker.proceed();else if(target)void beginReading(target);}}>放弃修改并离开</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </section>;
}

function Book({work,entry,selected,select,tags,groups,favorite,notesReadOnly,save,start,dirty:notifyDirty,hidden,draft,remember}:{work:CatalogItem;entry?:ReaderLibraryEntry;selected:boolean;select:()=>void;tags:string[];groups:string[];favorite:boolean;notesReadOnly:boolean;save:(revision:number,status:string,note?:string)=>Promise<LibraryEntry>;start:(version:string)=>void;dirty:(value:boolean)=>void;hidden:boolean;draft?:BookDraft;remember:(draft:BookDraft)=>void}) {
  const [editing,setEditing]=useState(draft?.editing??false),[status,setStatus]=useState(draft?.status??entry?.status??"wanted"),[note,setNote]=useState(draft?.note??entry?.note??""),[revision,setRevision]=useState(draft?.revision??entry?.revision??0);
  const [base,setBase]=useState(draft?.base??{status:entry?.status??"wanted",note:entry?.note??""}),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
  const [version,setVersion]=useState(draft?.version??(entry?.lastVersionId&&work.versions.some(v=>v.id===entry.lastVersionId)?entry.lastVersionId:work.versions[0]?.id??""));
  const dirty=status!==base.status||!notesReadOnly&&note!==base.note;
  const dirtyCallback=useRef(notifyDirty);dirtyCallback.current=notifyDirty;
  const rememberRef=useRef(remember);rememberRef.current=remember;
  useEffect(()=>{rememberRef.current({editing,status,note,revision,base,version})},[editing,status,note,revision,base,version]);
  useEffect(()=>{dirtyCallback.current(dirty)},[dirty]);
  useEffect(()=>{if(!dirty&&note===base.note){setStatus(entry?.status??"wanted");setNote(entry?.note??"");setRevision(entry?.revision??0);setBase({status:entry?.status??"wanted",note:entry?.note??""})}},[entry?.revision]);
  async function saveRecord(event: FormEvent) {
    event.preventDefault(); setBusy(true); setMessage("");
    try {
      const result=await save(revision,status,notesReadOnly||note===base.note?undefined:note);
      setRevision(result.revision); setBase({status,note:notesReadOnly?base.note:note}); setMessage("阅读记录已保存。");
    } catch(error) {
      setMessage(error instanceof AccountClientError&&["LIBRARY_CONFLICT","REVISION_CONFLICT","CONTENT_CONFLICT"].includes(error.code)
        ? "记录已在其他页面更新。你的草稿仍保留，请刷新后核对。"
        : errorCopy(error instanceof AccountClientError?error.code:"NETWORK"));
    } finally { setBusy(false); }
  }
  return <article className="shelf-row" data-shelf-work={work.id} hidden={hidden}>
    <div className="shelf-row-heading"><div>{entry&&<label><input type="checkbox" aria-label={`选择 ${work.title}`} checked={selected} onChange={select}/> 选择整理</label>}<h3><Link to={work.url}>{work.title}</Link></h3>{entry&&<p className="text-sm text-kumo-subtle">{entry.pinned?'已置顶 · ':''}{entry.addedAt===null?'历史记录，加入时间未知':`加入：${readerDate(entry.addedAt)}`} · 最近游玩：{readerDate(entry.lastPlayedAt)}</p>}{(tags.length>0||groups.length>0)&&<p>标签：{tags.join('、')||'无'} · 分组：{groups.join('、')||'无'}</p>}<p>{entry?statuses[entry.status as keyof typeof statuses]:"未记录阅读状态"}{favorite?" · 已收藏":""}{entry?` · 约 ${Math.floor(entry.seconds/60)} 分钟`:""}</p></div>
      <div className="shelf-actions"><Button disabled={!version||busy} onClick={()=>start(version)}>{entry?.lastVersionId?(work.versions.some(v=>v.id===entry.lastVersionId)?"打开上次版本":"打开所选版本"):"开始阅读"}</Button><Button variant="ghost" aria-expanded={editing} aria-controls={`shelf-editor-${work.id}`} onClick={()=>setEditing(!editing)}>{editing?"收起编辑":"编辑阅读记录"}</Button></div></div>
    <div id={`shelf-editor-${work.id}`} className="shelf-editor" hidden={!editing}>
      <form onSubmit={saveRecord}>
        <Label htmlFor={`status-${work.id}`}>阅读状态</Label><NativeSelect id={`status-${work.id}`} value={status} onChange={event=>setStatus(event.target.value)}>{Object.entries(statuses).map(([value,label])=><NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}</NativeSelect>
        <Label htmlFor={`note-${work.id}`}>私人笔记</Label><Textarea id={`note-${work.id}`} value={notesReadOnly?"":note} disabled={notesReadOnly} onChange={event=>setNote(event.target.value)} maxLength={5000} placeholder="记下上次停在哪一章…"/>
        {notesReadOnly&&<p>公共浏览中私人笔记已收起；原记录仍保留，可在浏览设置中开启后编辑。</p>}
        <div className="flex flex-wrap gap-3 items-center"><Button type="submit" disabled={busy||!dirty&&!!entry}>{busy?"正在保存…":"保存阅读记录"}</Button><span className="text-sm text-kumo-subtle" role="status">{message||(dirty?"有未保存的修改":"")}</span></div>
      </form>
      <div className="field mt-6"><Label htmlFor={`version-${work.id}`}>下次阅读的版本</Label><NativeSelect id={`version-${work.id}`} value={version} onChange={event=>setVersion(event.target.value)}>{work.versions.map(version=><NativeSelectOption key={version.id} value={version.id}>版本 {version.number} · {version.title}</NativeSelectOption>)}</NativeSelect><p>各版本存档分别保留；切换不会复制存档。</p></div>
    </div>
  </article>;
}
