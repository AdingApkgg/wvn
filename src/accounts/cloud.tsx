import {SaveStorageNotice,saveWarning,saveRetention} from "../accounts/save-storage";
import { useEffect, useRef, useState } from "react";
import type { useAccount } from "./client";
import { AccountClientError } from "./client";
import type { CatalogItem } from "./library.server";
import type { SaveProfile, SaveRevision, SaveHistory } from "./saves.server";
import { draftsFor, saveDraft, removeDraft, notifyBackupUpdate,notifyBackupUpload,type SaveDraft } from "./outbox";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "../components/ui/card";
import {
  NativeSelect,
  NativeSelectOption,
} from "../components/ui/native-select";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "../components/ui/alert-dialog";
import { SharePublish } from "./share-publish";
import { useContentAccess } from "../content/client";
import {useSearchParams} from 'react-router';
export function CloudBackups({
  account,
  catalog,
  run,
}: {
  account: ReturnType<typeof useAccount>;
  catalog: CatalogItem[];
  run: (fn: () => Promise<void>) => Promise<void>;
}) {
  const owner = account.me!.user.id;
  const [searchParams]=useSearchParams();
  const content = useContentAccess();
  const showNames = !content.enabled || (!content.loading && !content.pendingPublic && content.access.canViewRestricted);
  const fileInput = useRef<HTMLInputElement>(null);
  const displayScope=useRef(content.access);displayScope.current=content.access;
  const [enabled, setEnabled] = useState<boolean|null>(null),
    [sharing, setSharing] = useState(false),
    [shareRevision, setShareRevision] = useState<SaveRevision | null>(null),
    [version, setVersion] = useState(""),
    [release,setRelease]=useState(""),[runtimeProfiles,setRuntimeProfiles]=useState<SaveProfile[]>([]),
    [savedProfiles,setSavedProfiles]=useState<SaveProfile[]>([]),
    [profilesLoaded,setProfilesLoaded]=useState(false),
    [profile, setProfile] = useState<SaveProfile | null>(null),
    [history, setHistory] = useState<SaveRevision[]>([]),
    [nextCursor, setNextCursor] = useState<string | null>(null),
    [drafts, setDrafts] = useState<SaveDraft[]>([]),
    [files, setFiles] = useState<File[]>([]),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [confirm, setConfirm] = useState<{
      kind: "restore" | "delete" | "discard" | "upload" | "retry";
      id: string;
    } | null>(null);
  const callOptions = { context: { owner } };
  const requestedVersion=searchParams.get('backupVersion'),requestedEngine=searchParams.get('backupEngine')??'';
  useEffect(()=>{if(requestedVersion&&catalog.some(w=>w.versions.some(v=>v.id===requestedVersion))){setVersion(requestedVersion);setRelease(requestedEngine)}},[requestedVersion,requestedEngine,catalog]);
  useEffect(() => { setShareRevision(null); }, [content.access, content.loading, content.pendingPublic]);
  useEffect(()=>{setFiles([]);if(fileInput.current)fileInput.current.value=""},[version,release,content.access.canViewRestricted,content.pendingPublic]);
  async function downloadFile(revision:SaveRevision,file:SaveRevision["files"][number],index:number) {
    if(!profile)return;
    const check=account.guard(),scope=displayScope.current;
    const blob=await account.readFile(`/api/me/save-profiles/${profile.id}/revisions/${revision.id}/files?name=${encodeURIComponent(file.name)}`,owner,file.bytes,revision.delivery==='public-cas'?file.sha256:undefined);
    check();if(scope!==displayScope.current)throw new AccountClientError("IDENTITY_CHANGED");
    const url=URL.createObjectURL(blob),anchor=document.createElement("a");anchor.href=url;anchor.download=showNames?file.name:`backup-file-${index+1}`;anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  const reloadDrafts = async () => setDrafts(await draftsFor(owner));
  function historyItems(page: SaveHistory | null): SaveRevision[] {
    if (!page) return [];
    return page.current && !page.items.some((r) => r.id === page.current!.id)
      ? [page.current, ...page.items]
      : page.items;
  }
  async function load(versionId = version) {
    const all=await account.api.saveProfilesList({}, callOptions);setSavedProfiles(all);setRuntimeProfiles(all.filter(p=>p.engineReleaseId));
    const profiles = await account.api.saveProfilesList({ query: { versionId, ...(release ? { engineReleaseId: release } : {}) } }, callOptions);
    const next = profiles[0] ?? null;
    setProfile(next);
    const page = next
      ? await account.api.saveHistory({ params: { id: next.id } }, callOptions)
      : null;
    setHistory(historyItems(page));
    setNextCursor(page?.next ?? null);
    await reloadDrafts();
    notifyBackupUpdate();
  }
  useEffect(() => {
    let live = true;
    void account
      .api.cloudOptions({})
      .then((options) => {
        if (live) {
          setEnabled(options.manual);
          setSharing(options.sharing);
        }
      })
      .catch(() => {if(live)setMessage("云端备份暂时无法连接，请刷新重试。本机副本仍保留。");});
    return () => {
      live = false;
    };
  }, [account.api]);
  useEffect(() => {
    if (!enabled || !version) return;
    let live = true;
    setProfile(null);
    setHistory([]);
    void account.api.saveProfilesList({ query: { versionId: version, ...(release ? { engineReleaseId: release } : {}) } }, callOptions)
      .then(async (profiles) => {
        const next = profiles[0] ?? null;
        const revisions = next
          ? await account.api.saveHistory({ params: { id: next.id } }, callOptions)
          : null;
        const pending = await draftsFor(owner);
        if (live) {
          setProfile(next);
          setHistory(historyItems(revisions));
          setNextCursor(revisions?.next ?? null);
          setDrafts(pending);
        }
      })
      .catch(() => {
        if (live) setMessage("备份暂时无法读取，请重试。");
      });
    return () => {
      live = false;
    };
  }, [version, release, enabled, owner]);
  useEffect(()=>{if(!enabled)return;let live=true;setProfilesLoaded(false);void account.api.saveProfilesList({}, callOptions).then(rows=>{if(live){setSavedProfiles(rows);setRuntimeProfiles(rows.filter(p=>p.engineReleaseId));setProfilesLoaded(true)}}).catch(()=>{if(live)setMessage("备份目录暂不可用，请刷新重试。")});return()=>{live=false}},[enabled,owner]);
  async function upload(draft: SaveDraft) {
    if (!account.isOwner(owner))
      throw new AccountClientError("IDENTITY_CHANGED");
    notifyBackupUpload(owner,draft.key,true);
    try {
      const upload = await account.api.saveUploadReserve({ params: { id: draft.profile }, body: {
        captureId: draft.captureId,
        expectedHead: draft.expectedHead,
        generation: draft.generation,
        files: draft.files.map(({ blob, ...file }) => file),
      } }, callOptions);
      if (!upload.complete)
        for (const file of upload.files) {
          const local = draft.files.find((f) => f.name === file.name)!;
          await account.upload(
            `/api/me/uploads/${upload.id}/files/${file.id}`,
            local.blob,
            owner,
          );
        }
      await account.api.saveUploadCommit({ params: { id: upload.id } }, callOptions);
      await removeDraft(draft.key);
      setMessage("文件备份已保存到云端。游戏内是否可读仍需你导入后确认。");
      await load(draft.version);
    } catch (error) {
      if (
        error instanceof AccountClientError &&
        error.code === "CONTENT_CONFLICT"
      ) {
        await saveDraft({ ...draft, status: "conflict" });
        setMessage(
          "云端已有另一份新备份。两份都已保留，请在历史中选择；不会自动覆盖。",
        );
        await load(draft.version);
        return;
      }
      setMessage(
        "上传未完成，副本仍保留在此账号的本机待上传列表。重新登录原账号后可继续。",
      );
      await reloadDrafts();
      throw error;
    } finally {
      notifyBackupUpload(owner,draft.key,false);
    }
  }
  async function capture() {
    if (!files.length) throw new AccountClientError("MANIFEST_INVALID");
    if (
      files.length > 512 ||
      files.some((f) => f.size > 32 * 1024 ** 2) ||
      files.reduce((n, f) => n + f.size, 0) > 64 * 1024 ** 2
    )
      throw new AccountClientError("SNAPSHOT_LIMIT");
    const target =
      profile?.versionId === version && (profile.engineReleaseId??"")===release
        ? profile
        : await account.api.saveProfileCreate({ body: {
            versionId: version,...(release?{engineReleaseId:release}:{}),
          } }, callOptions);
    const sealed = [];
    for (const file of files) {
      const bytes = await file.arrayBuffer();
      const sha256 = [
        ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      ]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      sealed.push({
        name: file.name.normalize("NFC"),
        bytes: bytes.byteLength,
        sha256,
        blob: new Blob([bytes]),
      });
    }
    const captureId = crypto.randomUUID();
    const draft: SaveDraft = {
      key: captureId,
      owner,
      ...(release?{engineReleaseId:release}:{}),
      profile: target.id,
      version,
      generation: target.generation,
      expectedHead: target.head,
      captureId,
      files: sealed,
      status: "pending",
    };
    try {
      await saveDraft(draft);
    } catch {
      throw new AccountClientError("LOCAL_STORAGE");
    }
    if (!account.isOwner(owner))
      throw new AccountClientError("IDENTITY_CHANGED");
    setProfile(target);
    setFiles([]);
    if (fileInput.current) fileInput.current.value = "";
    await reloadDrafts();
    setMessage("已备份到此设备，正在上传…");
    await upload(draft);
  }
  async function action(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await run(fn);
    } finally {
      setBusy(false);
    }
  }
  if (enabled===null) return <p role={message?"alert":"status"}>{message||"正在确认云端备份…"}</p>;
  if (!enabled) return <p className="text-kumo-subtle">当前环境未启用云端备份。本机副本可在各作品的阅读器中下载。</p>;
  const pending = drafts.filter((d) => d.version === version && (d.engineReleaseId??"")===release);
  const profileGroups = new Map<string, { title: string; profiles: SaveProfile[] }>();
  for (const saved of savedProfiles) {
    const work=catalog.find(work=>work.versions.some(version=>version.id===saved.versionId));
    const key=work?.id??saved.versionId;
    const group=profileGroups.get(key)??{title:work?.title??"已保存作品",profiles:[]};
    group.profiles.push(saved);profileGroups.set(key,group);
  }
  return (
    <Card className="account-cloud">
      <CardHeader>
        <CardTitle>
          <h2>我的云端备份</h2>
        </CardTitle>
        <CardDescription>
          选择已有备份查看历史、下载或分享。上传文件会新建备份，已有历史保留。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {!profilesLoaded?<p role="status">正在读取备份目录…</p>:savedProfiles.length>0?<section className="backup-directory" aria-label="已有备份档案">{[...profileGroups].map(([key,group])=><div className="backup-group" key={key}><h3>{group.title}</h3><div className="backup-profile-list">{group.profiles.map(saved=>{
          const work=catalog.find(work=>work.versions.some(version=>version.id===saved.versionId)),item=work?.versions.find(version=>version.id===saved.versionId);
          return <Button key={saved.id} variant="outline" disabled={busy} aria-pressed={version===saved.versionId&&release===(saved.engineReleaseId??"")} onClick={()=>{setVersion(saved.versionId);setRelease(saved.engineReleaseId??"");setFiles([]);setMessage("")}}><span>{work?.title??"已保存作品"}{item?` · 版本 ${item.number}`:""}</span><small>{saved.head?"已有云端备份":"等待首次上传"} · {saved.engineReleaseId?"独立引擎档案":"原引擎档案"}</small></Button>;
        })}</div></div>)}</section>:<p className="text-sm text-kumo-subtle">还没有云端备份。可以在阅读器中备份到云端，或在这里上传游戏导出的文件。</p>}
        <SaveStorageNotice/>
        <Label htmlFor="backup-version">选择其他作品或上传文件</Label>
        <NativeSelect
          id="backup-version"
          aria-label="存档所属版本"
          disabled={busy}
          value={version}
          onChange={(e) => {
            setVersion(e.target.value);setRelease("");
            setMessage("");
            setFiles([]);
          }}
        >
          <NativeSelectOption value="">
            选择存档所属的游戏版本…
          </NativeSelectOption>
          {catalog.flatMap((w) =>
            w.versions.map((v) => (
              <NativeSelectOption key={v.id} value={v.id}>
                {w.title} · 版本 {v.number}
              </NativeSelectOption>
            )),
          )}
        </NativeSelect>
        {version && runtimeProfiles.some(p=>p.versionId===version) && <div className="space-y-2"><Label htmlFor="account-engine-profile">引擎存档档案</Label><NativeSelect id="account-engine-profile" value={release} disabled={busy} onChange={e=>{setRelease(e.target.value);setFiles([]);setMessage('')}}><NativeSelectOption value="">原引擎档案</NativeSelectOption>{runtimeProfiles.filter(p=>p.versionId===version).map(p=><NativeSelectOption key={p.id} value={p.engineReleaseId}>新版独立档案 · {p.engineReleaseId?.slice(0,20)}</NativeSelectOption>)}</NativeSelect>{release&&<p className="text-sm text-kumo-subtle">此档案属于新引擎 {release}。原引擎档案与历史保留。</p>}</div>}
        {version && (
          <>
            <details className="backup-upload space-y-3">
              <summary>上传游戏导出的文件</summary>
              <Label htmlFor="save-files">游戏导出的存档文件</Label>
              <Input
                id="save-files"
                ref={fileInput}
                type="file"
                multiple
                disabled={busy || pending.length > 0}
                onChange={(e) => setFiles([...(e.target.files ?? [])])}
              />
              <p className="text-xs text-kumo-subtle">
                每文件最多 32 MiB，一次最多 64 MiB / 512 个文件。云端总额度 512
                MiB。
              </p>
              <Button
                disabled={busy || !files.length || pending.length > 0}
                onClick={() => setConfirm({kind:"upload", id:version})}
              >
                上传为新的云端备份
              </Button>
            </details>
            {pending.map((draft) => (
              <div className="account-pending space-y-2" key={draft.key}>
                <p>
                  {draft.status === "conflict"
                    ? "需要选择的冲突副本"
                    : "待上传副本"}{" "}
                  · {draft.files.length} 个文件
                </p>
                <div className="flex flex-wrap gap-2">
                  {draft.files.map((file, index) => (
                    <Button
                      key={file.name}
                      variant="ghost" data-link=""
                      onClick={() => {
                        if (!account.isOwner(owner)) return;
                        const url = URL.createObjectURL(file.blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = showNames ? file.name : `backup-file-${index + 1}`;
                        a.click();
                        setTimeout(() => URL.revokeObjectURL(url), 1000);
                      }}
                    >
                      导出本机 {showNames ? file.name : `文件 ${index + 1}`}
                    </Button>
                  ))}
                  {draft.status === "pending" && (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => setConfirm({kind:"retry", id:draft.key})}
                    >
                      继续上传
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      setConfirm({ kind: "discard", id: draft.key })
                    }
                  >
                    移除此设备的待上传副本
                  </Button>
                </div>
              </div>
            ))}
            {history.length > 0 && (
              <div className="space-y-4">
                <h3>备份历史</h3>
                {history.map((revision) => (
                  <div className="account-pending space-y-2" key={revision.id}>
                    <p>
                      {new Date(revision.createdAt).toLocaleString("zh-CN")} ·{" "}
                      {revision.originKind === "share"
                        ? "收到的存档副本"
                        : revision.conflict
                          ? "保留的冲突分支"
                          : revision.id === profile?.head
                            ? "当前云端备份"
                            : "历史备份"}
                    </p>
                    <div className="flex flex-wrap gap-3">
                      {sharing && showNames && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setShareRevision(revision)}
                        >
                          分享这份存档
                        </Button>
                      )}
                      {revision.files.map((file, index) => (
                        <a
                          className="underline text-sm break-all max-w-full"
                          key={file.name}
                          href="#"
                          download={showNames ? file.name : `backup-file-${index + 1}`}
                          onClick={event=>{event.preventDefault();void action(()=>downloadFile(revision,file,index))}}
                        >
                          下载 {showNames ? file.name : `文件 ${index + 1}`}
                        </a>
                      ))}
                      {revision.id !== profile?.head && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            setConfirm({ kind: "restore", id: revision.id })
                          }
                        >
                          设为最新云端备份
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {nextCursor && profile && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  action(async () => {
                    const page = await account.api.saveHistory({ params: { id: profile.id }, query: { cursor: nextCursor } }, callOptions);
                    setHistory((current) => [
                      ...new Map(
                        [...current, ...page.items].map((r) => [r.id, r]),
                      ).values(),
                    ]);
                    setNextCursor(page.next);
                  })
                }
              >
                加载更早的备份
              </Button>
            )}
            {profile && (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => setConfirm({ kind: "delete", id: profile.id })}
              >
                删除这个版本的云端备份
              </Button>
            )}
          </>
        )}
        {message && (
          <p role="status" className="text-sm text-kumo-subtle">
            {message}
          </p>
        )}
        {shareRevision && profile && showNames && (
          <SharePublish
            account={account}
            profile={profile}
            revision={shareRevision}
            versionTitle={
              catalog
                .flatMap((w) => w.versions)
                .find((v) => v.id === profile.versionId)?.title ??
              "所选游戏版本"
            }
            close={() => setShareRevision(null)}
          />
        )}
        <AlertDialog
          open={!!confirm}
          onOpenChange={(open) => {
            if (!open) setConfirm(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {confirm?.kind === "upload" || confirm?.kind === "retry"
                  ? "上传到公开存储？"
                  : confirm?.kind === "restore"
                  ? "选择这份云端备份？"
                  : confirm?.kind === "delete"
                    ? "删除这个版本的云端备份？"
                    : "移除此设备的待上传副本？"}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {confirm?.kind === "upload" || confirm?.kind === "retry"
                  ? saveWarning + saveRetention
                  : confirm?.kind === "restore"
                  ? "会保留原有历史并创建新的当前备份。浏览器游戏里的存档不会改变；请下载后自行导入。"
                  : confirm?.kind === "delete"
                    ? "此版本会从你的云端列表移除，站内分享将撤回。本机存档不受影响。文件直链仍可能有效。"
                    : "尚未上传的文件将从此设备移除。请先确认另有备份；云端已保存的历史不会改变。"}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  const choice = confirm;
                  setConfirm(null);
                  if (choice)
                    void action(async () => {
                      if (choice.kind === "upload") {
                        if (version === choice.id && files.length && !pending.length) await capture();
                      } else if (choice.kind === "retry") {
                        const item = pending.find(d => d.key === choice.id && d.status === "pending");
                        if (item) await upload(item);
                      } else if (choice.kind === "discard") {
                        await removeDraft(choice.id);
                        await reloadDrafts();
                      } else if (choice.kind === "restore" && profile) {
                        await account.api.saveRestore({ params: { id: profile.id }, body: {
                            sourceId: choice.id,
                            expectedHead: profile.head,
                            generation: profile.generation,
                          } }, callOptions);
                        await load();
                      } else if (profile) {
                        await account.api.saveProfileDelete({ params: { id: profile.id }, body: {
                            expectedHead: profile.head,
                            generation: profile.generation,
                          } }, callOptions);
                        await load();
                      }
                    });
                }}
              >
                {confirm?.kind === "upload" || confirm?.kind === "retry" ? "确认上传" : "确认"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  );
}
