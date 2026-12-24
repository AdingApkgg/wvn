import { ProfileSettings } from "../accounts/profile-settings";
import {ReaderOverview} from '../accounts/reader-overview';
import {ReaderStatistics} from '../accounts/reader-statistics';
import {Notifications} from '../accounts/notifications';
import {AccountInsights} from '../accounts/account-insights';
import {passkeyFeedback,validNickname} from '../accounts/auth-feedback';
import { brand } from "../brand";
import { useEffect, useRef, useState } from "react";
import {Link, useLoaderData, useNavigate, useSearchParams} from "react-router";
import { safeReturnPath } from "../content/policy";
import {AccountConsumer,type ReaderAccount} from '../accounts/account-consumer';
import { startRegistration } from "@simplewebauthn/browser";
import { FingerprintIcon, KeyIcon, ShieldCheckIcon, MonitorIcon } from "@phosphor-icons/react";
import { ShareManagement } from "../accounts/share-management";
import { Library } from "../accounts/library";
import { AccountClientError, errorCopy } from "../accounts/client";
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
import { Alert, AlertDescription } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import {
  Tabs,
  TabsContent,
} from "../components/ui/tabs";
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
export function meta() {
  return [
    { title: `账号与存档 · ${brand.shortName}` },
    { name: "robots", content: "noindex,nofollow" },
  ];
}
export function loader(){return {release:process.env.WG_DEPLOYMENT_MODE === "production"}}
type RecoveryKit = {
  accountId: string;
  codes: string[];
  signInRequired?: boolean;
};
export default function Account() {
  return <AccountConsumer>{account=><AccountPage account={account}/>}</AccountConsumer>;
}
function AccountPage({account}:{account:ReaderAccount}) {
  const {release}=useLoaderData<typeof loader>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate(), awaitingReturn = useRef(false);
  const candidate = searchParams.get("tab") ?? "overview";
  const tab = ["overview","library", "saves", "shares", "statistics","notifications","security"].includes(candidate) ? candidate : "overview";
  const title = ({overview:'账号概览',library:'书架',saves:'存档',shares:'分享',statistics:'阅读统计',notifications:'站内通知',security:'设置'} as Record<string,string>)[tab];
  useEffect(()=>{
    if(!account.loading&&!account.me)awaitingReturn.current=true;
    if(account.me&&awaitingReturn.current&&searchParams.has("returnTo")){
      awaitingReturn.current=false;navigate(safeReturnPath(searchParams.get("returnTo")),{replace:true});
    }
  },[account.me,account.loading,searchParams,navigate]);
  const [authMode, setAuthMode] = useState("login");
  useEffect(() => { if (!account.me) setAuthMode("login"); }, [account.me?.user.id]);
  const {
    me,
    options,
    loading,
    error,
    setError,
    request,
    api,
    passkey,
    refresh,
    announce,
  } = account;
  const actionPending=useRef(false),[notice,setNotice]=useState('');
  const [busy, setBusy] = useState(false),
    [supported, setSupported] = useState(false),
    [nickname, setNickname] = useState("");
  const [recoveryId, setRecoveryId] = useState(""),
    [recoveryCode, setRecoveryCode] = useState(""),
    [kit, setKit] = useState<RecoveryKit | null>(null),
    [remove, setRemove] = useState<string | null>(null),
    [deleteAccount, setDeleteAccount] = useState(false);
  useEffect(() => {
    setSupported(
      typeof PublicKeyCredential === "function" &&
        typeof navigator.credentials?.create === "function" &&
        typeof navigator.credentials?.get === "function",
    );
    const clear = () => {
      setKit(null);
      setRecoveryCode("");
    };
    window.addEventListener("wg-account-invalidated", clear);
    return () => window.removeEventListener("wg-account-invalidated", clear);
  }, []);
  async function run(action: () => Promise<void>) {
    if(actionPending.current)return;
    actionPending.current=true;
    setBusy(true);
    setError("");setNotice('');
    try {
      await action();
    } catch (e) {
      const feedback=passkeyFeedback({code:e instanceof AccountClientError?e.code:undefined,name:e instanceof Error?e.name:undefined});
      if(feedback.kind==='notice')setNotice(authMode==='recover'?'恢复未完成；若恢复码已验证，请换一枚恢复码重试。':feedback.message??'验证未完成，可以重试。');
      else setError(feedback.message??errorCopy(e instanceof AccountClientError?e.code:'NETWORK'));
    } finally {
      actionPending.current=false;setBusy(false);
    }
  }
  async function recover() {
    const check = account.guard();
    const target = recoveryId.trim();
    await account.withCeremony(async () => {
      await request("/api/recovery/start", {
        accountId: target,
        code: recoveryCode.trim(),
      });
      check();
      setRecoveryCode("");
      const options = await request<
        Parameters<typeof startRegistration>[0]["optionsJSON"]
      >("/api/recovery/options", {});
      const response = await startRegistration({ optionsJSON: options });
      check();
      const result = await request<RecoveryKit>("/api/recovery/complete", {
        response,
      });
      check();
      if (result.accountId !== target)
        throw new AccountClientError("IDENTITY_CHANGED");
      // Recovery remains anonymous. Save A's kit before a separate discoverable login can select B.
      setKit(result);
    });
  }
  function downloadKit() {
    if (!kit) return;
    const blob = new Blob(
      [
        `${brand.shortName} 恢复码\n账号标识：${kit.accountId}\n每枚码只能使用一次，请保存在可信的离线位置。\n\n${kit.codes.join("\n")}\n`,
      ],
      { type: "text/plain;charset=utf-8" },
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${brand.shortName}-恢复码.txt`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <>
      <main
        className={
          "container account-shell" + (!me ? " account-anonymous" : "")
        }
      >
        {!me ? (
          <>
            <section className="account-intro">
              <p className="eyebrow">{brand.fullName}</p>
              <h1>{searchParams.has("returnTo")?(safeReturnPath(searchParams.get("returnTo")).split("?")[0]==="/messages"?"登录后返回消息":safeReturnPath(searchParams.get("returnTo")).split("?")[0]==="/community"?"登录后返回社区":"登录后回到刚才的作品"):`登录后管理你的${title}`}</h1>
              <p>
                使用通行密钥登录 {brand.shortName}。
                <br />
                管理作品收藏、阅读进度和云存档。
              </p>
              <div className="account-promises">
                <span>
                  <FingerprintIcon size={18} />
                  指纹、面容或设备 PIN
                </span>
                <span>
                  <ShieldCheckIcon size={18} />
                  不必设置账号密码
                </span>
              </div>
            </section>
            <Card className="account-login">
              <CardHeader>
                <CardTitle>
                  <h2>{authMode==='signup'?'创建账号':authMode==='recover'?'恢复账号':`登录 ${brand.shortName}`}</h2>
                </CardTitle>
                <CardDescription>
                  {authMode==='signup'?'输入昵称，再由设备创建通行密钥。无需设置密码。':authMode==='recover'?'使用离线保存的账号标识和恢复码。':'使用指纹、面容或设备 PIN 登录；也可在系统弹窗中选择其他设备。'}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-6" aria-busy={busy}>
                {loading ? (
                  <p role="status">正在确认账号状态…</p>
                ) : (
                  <>
                    <Tabs label="账号入口" disabled={busy} items={[
                      {value:"login", label:"登录"}, {value:"signup", label:"创建账号"},
                      {value:"recover", label:"恢复账号"},
                    ]} value={authMode} onValueChange={value=>{if(!actionPending.current){setAuthMode(value);setError('');setNotice('')}}}>
                      <TabsContent value="login" className="space-y-4 pt-4">
                        <p className="text-sm text-kumo-subtle">登录后继续管理书架、云存档和分享。</p>
                        <Button className="w-full" disabled={busy || !supported || !options?.passkey} onClick={() => run(() => passkey("login"))}><FingerprintIcon />{busy?'等待设备验证…':'使用通行密钥登录'}</Button>
                      </TabsContent>
                      <TabsContent value="signup">
                        <form
                          className="space-y-4 pt-4"
                          onSubmit={(e) => {
                            e.preventDefault();
                            if(!validNickname(nickname)){setError(errorCopy('NICKNAME_INVALID'));return}void run(() => passkey("signup", nickname.trim()));
                          }}
                        >
                          <div className="space-y-2">
                            <Label htmlFor="account-nickname">昵称</Label>
                            <Input
                              id="account-nickname"
                              disabled={busy}
                              placeholder="怎么称呼你"
                              aria-invalid={!!error&&!validNickname(nickname)}
                              aria-describedby={error?"nickname-hint account-auth-error":"nickname-hint"}
                              autoComplete="nickname"
                              maxLength={40}
                              required
                              value={nickname}
                              onChange={(e) => {setNickname(e.target.value);if(error===errorCopy('NICKNAME_INVALID'))setError('')}}
                            />
                            <p id="nickname-hint" className="text-sm text-kumo-subtle">昵称用于显示，不是登录账号。</p>
                          </div>
                          <Button
                            variant="outline"
                            type="submit"
                            className="w-full"
                            disabled={busy || !supported || !options?.passkey}
                          >
                            {busy?'等待设备创建通行密钥…':'创建通行密钥并注册'}
                          </Button>
                          <p className="text-sm text-kumo-subtle">
                            {release?"每账号有 512 MiB 云存档空间。文件直链可免登录下载，请勿上传敏感信息。请妥善保管通行密钥与恢复码。":"预览账号与正式账号分开。请勿把测试凭据当作正式备份。"}
                          </p>
                        </form>
                      </TabsContent>
                      <TabsContent value="recover">
                        <form
                          className="space-y-4 pt-4"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void run(recover);
                          }}
                        >
                          <div className="space-y-2">
                            <Label htmlFor="recovery-id">恢复账号标识</Label>
                            <Input
                              id="recovery-id"
                              disabled={busy}
                              autoComplete="off"
                              required
                              value={recoveryId}
                              onChange={(e) => setRecoveryId(e.target.value)}
                            />
                          </div>
                          <div className="space-y-2">
                            <Label htmlFor="recovery-code">一次性恢复码</Label>
                            <Input
                              id="recovery-code"
                              disabled={busy}
                              type="password"
                              autoComplete="off"
                              required
                              value={recoveryCode}
                              onChange={(e) => setRecoveryCode(e.target.value)}
                            />
                          </div>
                          <p className="text-sm text-kumo-subtle">
                            恢复会替换旧密钥并退出所有旧设备。取消后，这枚恢复码也不会再次可用。
                          </p>
                          <Button
                            variant="outline"
                            type="submit"
                            disabled={busy || !supported || !options?.passkey}
                          >
                            验证恢复码并创建新密钥
                          </Button>
                        </form>
                      </TabsContent>
                    </Tabs>
                    <Button variant="ghost" data-link="" size="sm" disabled={busy} onClick={() => {setAuthMode(authMode === 'recover' ? 'login' : 'recover');setError('');setNotice('')}}>{authMode === "recover" ? "返回登录" : "丢失通行密钥？恢复账号"}</Button>
                  </>
                )}
                {busy&&<p role="status" aria-live="polite" className="text-sm text-kumo-subtle">请在系统弹窗中完成验证；取消后可以重新尝试。</p>}
                {notice&&<p role="status" aria-live="polite" className="text-sm">{notice}</p>}
                {error&&<Alert id="account-auth-error" variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
                {!loading&&!options&&<Button variant="outline" disabled={busy} onClick={()=>run(async()=>{await refresh()})}>重新连接</Button>}
                {!loading && !supported && (
                  <Alert>
                    <AlertDescription>
                      此浏览器暂不支持通行密钥。你仍可在目录中作为游客游玩。
                    </AlertDescription>
                  </Alert>
                )}
              </CardContent>
            </Card>
          </>
        ) : (
          <>
            <section className="account-heading">
              <div>
                <h1>{title}</h1>
                <p data-account-identity>{me.user.name}，欢迎回来。</p>
                <p>{({overview:'继续上次的故事，检查存档和账号状态。',library:'继续阅读，整理想读的故事。',security:'管理登录设备、账号恢复和浏览偏好。',statistics:'回顾阅读记录和各作品的投入时间。',notifications:'查看作品更新、分享审核和存档提醒。',shares:'管理你发布的存档分享。',saves:'备份与恢复你的游戏存档。'} as Record<string,string>)[tab]}</p>
              </div>
              <div className="flex flex-wrap gap-2" hidden={tab!=="security"}>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => run(() => passkey("login"))}
                >
                  重新验证
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await request("/api/auth/sign-out", {});
                      announce();
                      await refresh(true);
                    })
                  }
                >
                  退出账号
                </Button>
              </div>
            </section>
            <div className="account-sections">
              <nav className="local-navigation flex flex-wrap gap-2" style={{flexWrap:'wrap'}} aria-label="账号分区">{[['overview','概览'],['library','书架'],['saves','存档'],['shares','分享'],['statistics','统计'],['notifications','通知'],['security','设置']].map(([value,label])=><Link key={value} style={{flex:'0 0 auto',whiteSpace:'nowrap'}} to={'/account?tab='+value} aria-current={tab===value?'page':undefined}>{label}</Link>)}</nav>
              {tab==='overview'&&<div className="space-y-6"><ReaderOverview key={me.user.id} account={account} run={run}/><AccountInsights key={'overview-'+me.user.id} account={account} mode="overview" run={run} busy={busy}/></div>}
              {tab==='statistics'&&<ReaderStatistics key={'statistics-'+me.user.id} account={account} run={run}/>}
              {tab==='notifications'&&<Notifications key={'notifications-'+me.user.id} account={account} run={run}/>}
              {tab==='saves'&&<AccountInsights key={'saves-'+me.user.id} account={account} mode="saves" run={run} busy={busy}/>}
              {(tab==="saves"||tab==="shares")&&<nav className="local-navigation" aria-label="存档分区"><Link to="/account?tab=saves" aria-current={tab==="saves"?"page":undefined}>我的备份</Link><Link to="/account?tab=shares" aria-current={tab==="shares"?"page":undefined}>我的分享</Link></nav>}
              {tab==="security"&&<nav className="local-navigation" aria-label="设置分区"><Link to="/account?tab=security" aria-current="page">账号与安全</Link><Link to="/content">浏览偏好</Link></nav>}
              {tab==="library"&&<Link className="community-shortcut" to="/community?tab=lists&edit=new">从书架创建书单</Link>}
              <Library key={'library-'+me.user.id} account={account} run={run} view={tab} />
              <div hidden={tab !== "shares"}><ShareManagement key={"shares-" + me.user.id} account={account} run={run} /></div>
              <div hidden={tab !== "security"}>
            {tab==='security'&&<AccountInsights key={'security-'+me.user.id} account={account} mode="security" run={run} busy={busy}/>}
            <div className="account-grid account-settings">
              <ProfileSettings key={me.user.id} account={account}/>
              <Card>
                <CardHeader>
                  <KeyIcon />
                  <CardTitle>
                    <h2>通行密钥</h2>
                  </CardTitle>
                  <CardDescription>
                    建议添加第二把独立的备用密钥。
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {me.passkeys.map((key) => (
                    <div key={key.id} className="account-list-row">
                      <div>
                        <form
                          className="flex flex-wrap gap-2"
                          onSubmit={(e) => {
                            e.preventDefault();
                            const name = String(
                              new FormData(e.currentTarget).get("name") ?? "",
                            );
                            void run(async () => {
                              await api.passkeyRename({ params: { id: key.id }, body: { name } }, { context: { owner: me.user.id } });
                              await refresh();
                            });
                          }}
                        >
                          <Input
                            aria-label="密钥名称"
                            name="name"
                            defaultValue={key.name || "通行密钥"}
                            maxLength={64}
                          />
                          <Button variant="ghost" size="sm" disabled={busy}>
                            保存名称
                          </Button>
                        </form>
                        <p className="text-xs text-kumo-subtle">
                          {new Date(key.createdAt).toLocaleDateString("zh-CN")}
                        </p>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy || me.passkeys.length <= 1}
                        onClick={() => setRemove(key.id)}
                      >
                        删除
                      </Button>
                    </div>
                  ))}
                  <Button
                    variant="outline"
                    disabled={busy || !supported || !options?.passkey}
                    onClick={() => run(() => passkey("add"))}
                  >
                    添加备用密钥
                  </Button>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <ShieldCheckIcon />
                  <CardTitle>
                    <h2>账号恢复</h2>
                  </CardTitle>
                  <CardDescription>
                    密钥全部丢失时，用恢复码创建新密钥。
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <p className="text-sm">
                    {me.recoveryReady
                      ? "恢复码已生成。重新生成会立即作废旧的一组。"
                      : "你还没有恢复码。建议现在生成并妥善保存。"}
                  </p>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const owner = me.user.id;
                        const check = account.guard();
                        const result = await api.recoveryCodes({}, { context: { owner } });
                        check();
                        const refreshed = await refresh();
                        if (
                          !refreshed ||
                          refreshed.view?.user.id !== owner ||
                          result.accountId !== owner
                        )
                          throw new AccountClientError("IDENTITY_CHANGED");
                        refreshed.check();
                        setKit(result);
                      })
                    }
                  >
                    {me.recoveryReady ? "重新生成恢复码" : "生成恢复码"}
                  </Button>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <MonitorIcon />
                  <CardTitle>
                    <h2>登录设备</h2>
                  </CardTitle>
                  <CardDescription>只保留你仍在使用的设备。</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {me.devices.map((device) => (
                    <div key={device.id} className="account-list-row">
                      <div className="min-w-0">
                        <strong>
                          {device.current ? "当前设备" : "其他设备"}
                        </strong>
                        <p className="text-xs text-kumo-subtle line-clamp-2 break-all">
                          {device.userAgent?.slice(0, 120) || "未知浏览器"}
                        </p>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          run(async () => {
                            await api.deviceRevoke({ params: { id: device.id } }, { context: { owner: me.user.id } });
                            announce();
                            await refresh();
                          })
                        }
                      >
                        退出
                      </Button>
                    </div>
                  ))}
                </CardContent>
              </Card>
            </div>
            <div className="account-data-actions">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const data = await api.accountExport({}, { context: { owner: me.user.id } });
                    const blob = new Blob([JSON.stringify(data, null, 2)], {
                      type: "application/json",
                    });
                    const url = URL.createObjectURL(blob);
                    const link = document.createElement("a");
                    link.href = url;
                    link.download = `${brand.shortName}-我的故事.json`;
                    link.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                  })
                }
              >
                导出我的记录
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => setDeleteAccount(true)}
              >
                删除账号
              </Button>
            </div>
              </div>
            </div>
          </>
        )}
        {me&&notice&&<p role="status" className="mt-6">{notice}</p>}
        {me&&error && (
          <Alert variant="destructive" className="mt-6">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <noscript>
          <p>账号登录需要 JavaScript。游客仍可直接访问故事目录。</p>
        </noscript>
      </main>
      <AlertDialog
        open={!!kit}
        onOpenChange={(open) => {
          if (!open) setKit(null);
        }}
      >
        <AlertDialogContent className="account-recovery-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>保存你的恢复码</AlertDialogTitle>
            <AlertDialogDescription>
              {kit?.signInRequired
                ? "恢复已完成。请先保存此账号的新恢复码，关闭后再单独使用新通行密钥登录。"
                : "这些码只显示一次。"}
              请保存到可信的位置；每枚只能用一次，任何持有码的人都能恢复你的账号。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="text-sm break-all">账号标识：{kit?.accountId}</p>
          <div className="account-code-grid">
            {kit?.codes.map((code) => (
              <code className="recovery-code" key={code}>
                {code}
              </code>
            ))}
          </div>
          <AlertDialogFooter>
            <Button variant="outline" onClick={downloadKit}>
              下载恢复码
            </Button>
            <AlertDialogAction onClick={() => setKit(null)}>
              我已保存，关闭
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={!!remove}
        onOpenChange={(open) => {
          if (!open) setRemove(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除这把通行密钥？</AlertDialogTitle>
            <AlertDialogDescription>
              该密钥将无法再登录。请确认你能使用剩下的密钥。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>保留</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const id = remove;
                setRemove(null);
                if (id)
                  void run(async () => {
                    await api.passkeyDelete({ params: { id } }, { context: { owner: me?.user.id } });
                    announce();
                    await refresh();
                  });
              }}
            >
              删除密钥
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={deleteAccount} onOpenChange={setDeleteAccount}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>永久删除这个账号？</AlertDialogTitle>
            <AlertDialogDescription>
              删除后无法恢复。请先下载需要保留的备份与待上传文件。
              <span className="mt-2 block">书架、游玩记录、云存档记录和登录密钥将被移除。公开存储中的存档文件直链仍可能有效。游戏站点原有的本地存档会保留。</span>
              <span className="mt-2 block">你和对方都将失去私聊记录。你创建的群将解散，所有成员都会失去群消息。你在其他群里发过的消息也会删除。</span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>保留账号</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setDeleteAccount(false);
                void run(async () => {
                  await api.accountDelete({ body: { confirmation: "DELETE" } }, { context: { owner: me?.user.id } });
                  setKit(null);
                  announce();
                  await refresh(true);
                });
              }}
            >
              确认删除账号
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
