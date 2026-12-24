import {
  ArrowClockwiseIcon,
  CheckIcon,
  CopyIcon,
  KeyIcon,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import type {
  GrantInput,
  GrantReceipt,
  PublishingState,
  RegisteredSources,
} from "../api/contracts/publishing";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "../components/ui/native-select";
import { Textarea } from "../components/ui/textarea";
import type { ReaderAccount } from "./account-consumer";
import {
  buildPublishingPrompt,
  type PublishingPromptInput,
} from "./publishing-prompt";
import { planPublishingTask } from "./publishing-task";

type Mode = GrantInput["mode"];
type Source = RegisteredSources["items"][number];
const modes = {
  validate: "仅转换和验收",
  publish: "验收后发布",
  rollback: "回退当前版本",
};
const statuses: Record<string, string> = {
  draft: "草稿",
  validating: "验收中",
  ready: "验收通过",
  publishing: "发布中",
  published: "已发布",
  failed: "失败",
  stopped: "已停止",
  "rolled-back": "已回退",
  "rolling-back": "回退中",
  superseded: "已有新版本",
};

function issueText(error: unknown) {
  switch ((error as { code?: string })?.code) {
    case "REAUTH_REQUIRED":
      return "需要重新验证通行密钥，再签发令牌。";
    case "SOURCE_CHANGED":
      return "源文件或目录修订已变化，请刷新后重新核对。";
    case "ADMIN_REQUIRED":
      return "管理员权限已失效。";
    case "TASK_UNAVAILABLE":
      return "所选操作已不可用，请刷新查看当前发行状态。";
    default:
      return "请求未确认，请先刷新核对状态，避免重复签发。";
  }
}

export default function PublishingPanel({
  account,
}: {
  account: ReaderAccount;
}) {
  const [params] = useSearchParams();
  const [selected, setSelected] = useState(params.get("work") ?? "");
  const [state, setState] = useState<PublishingState>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(true);
  const [mode, setMode] = useState<Mode>("validate");
  const [seconds, setSeconds] = useState<GrantInput["seconds"]>(3600);
  const [issued, setIssued] = useState<GrantReceipt>();
  const [reauth, setReauth] = useState(false);
  const refresh = useCallback(async () => {
    setBusy(true);
    setNotice("");
    try {
      setState(await account.api.dashPublishing({}));
    } catch (error) {
      setState(undefined);
      setNotice(issueText(error));
    } finally {
      setBusy(false);
    }
  }, [account.api]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (!issued) return;
    const timer = setTimeout(() => setIssued(undefined), 60_000);
    const clear = () => setIssued(undefined);
    window.addEventListener("pagehide", clear);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", clear);
    };
  }, [issued]);

  const catalog = state?.enabled ? state : undefined;
  const source = selected
    ? catalog?.items.find((s) => s.workId === selected)
    : catalog?.items[0];
  const current =
    source?.headRelease?.status === "published" ? source.headRelease : null;
  const ready =
    source?.release?.status === "ready" &&
    source.release.baseRevision === catalog?.revision
      ? source.release
      : null;
  const { receipt, blocked, resume } =
    source && catalog
      ? planPublishingTask(catalog, source, mode)
      : { blocked: "" };

  async function changeToken(id?: string) {
    if (busy || !catalog) return;
    setBusy(true);
    setNotice("");
    setIssued(undefined);
    setReauth(false);
    try {
      if (id) {
        await account.api.dashRevokePublishingToken(
          { params: { id }, body: {} },
          { context: { owner: account.me?.user.id } },
        );
      } else if (source && !blocked) {
        const { workId, versionId, recipe } = source;
        const result = await account.api.dashIssuePublishingToken(
          {
            body: {
              workId,
              versionId,
              recipe,
              mode,
              seconds,
              revision: catalog.revision,
            },
          },
          { context: { owner: account.me?.user.id } },
        );
        setIssued(result);
      }
      await refresh();
    } catch (error) {
      setNotice(issueText(error));
      setReauth((error as { code?: string })?.code === "REAUTH_REQUIRED");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="container publishing">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1>作品发布</h1>
          <Badge variant="secondary">隔离目录</Badge>
        </div>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void refresh()}
        >
          <ArrowClockwiseIcon size={16} aria-hidden="true" />
          刷新状态
        </Button>
      </header>
      <p className="mt-2 text-kumo-subtle">
        选择作品和操作，复制提示词给已连接 wvn-admin 的
        AI。任务只对隔离目录生效。
      </p>
      <div
        role="status"
        className="my-4 flex flex-wrap items-center gap-2 text-sm"
      >
        {busy ? "正在核对发布状态…" : notice}
        {reauth && (
          <Button
            variant="outline"
            onClick={async () => {
              try {
                await account.passkey("login");
                setReauth(false);
                await refresh();
              } catch {
                setNotice("验证未完成，请重新验证。");
              }
            }}
          >
            验证通行密钥
          </Button>
        )}
      </div>
      {state?.enabled === false && (
        <Card>
          <CardHeader>
            <CardTitle>发布服务尚未连接</CardTitle>
          </CardHeader>
          <CardContent>
            请先配置独立发布库和验收执行器。连接后，这里会列出已登记的作品源。
          </CardContent>
        </Card>
      )}
      {catalog && (
        <>
          <div className="publishing-grid">
            <Card>
              <CardHeader>
                <CardTitle>选择任务</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-4">
                <div className="grid min-w-0 gap-2">
                  <Label htmlFor="pub-source">
                    已登记作品 · {catalog.items.length} 部
                  </Label>
                  <NativeSelect
                    id="pub-source"
                    value={source?.workId ?? ""}
                    disabled={busy || !catalog.items.length}
                    onChange={(e) => {
                      setSelected(e.target.value);
                      setMode("validate");
                      setIssued(undefined);
                      setNotice("");
                    }}
                  >
                    {!source && (
                      <NativeSelectOption value="" disabled>
                        {selected ? "该作品还未登记转换源" : "暂无已登记作品"}
                      </NativeSelectOption>
                    )}
                    {catalog.items.map((s) => (
                      <NativeSelectOption key={s.workId} value={s.workId}>
                        {s.title} · {s.workId}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>
                {source && (
                  <>
                    <div className="grid gap-1 text-sm">
                      <p>目录修订 {catalog.revision}</p>
                      <code className="break-all text-xs text-kumo-subtle">
                        {source.versionId}
                      </code>
                    </div>
                    {source.release && (
                      <details className="text-sm">
                        <summary className="cursor-pointer text-kumo-link">
                          我的发行 ·{" "}
                          {statuses[source.release.status] ??
                            source.release.status}
                        </summary>
                        <p className="break-all text-xs mt-2">
                          发行 ID {source.release.releaseId}
                        </p>
                        <p className="break-all text-xs mt-2">
                          SHA-256 {source.release.artifactDigest}
                        </p>
                      </details>
                    )}
                    <fieldset className="grid gap-2" disabled={busy}>
                      <legend className="mb-2 text-sm font-medium">
                        允许 AI 执行的操作
                      </legend>
                      {(["validate", "publish", "rollback"] as const).map(
                        (value) => (
                          <label key={value} className="publishing-choice">
                            <input
                              type="radio"
                              name="pub-mode"
                              value={value}
                              checked={mode === value}
                              disabled={value === "rollback" && !current}
                              onChange={() => {
                                setMode(value);
                                setIssued(undefined);
                                setNotice("");
                              }}
                            />
                            {value === "validate" &&
                            source.release &&
                            !ready &&
                            ["draft", "ready", "failed", "stopped"].includes(
                              source.release.status,
                            )
                              ? "继续验收已有发行"
                              : value === "publish" && ready
                                ? "发布已验收的版本"
                                : modes[value]}
                          </label>
                        ),
                      )}
                    </fieldset>
                  </>
                )}
              </CardContent>
            </Card>
            {source && !blocked ? (
              <PromptCard
                key={[
                  source.workId,
                  source.recipe,
                  mode,
                  catalog.revision,
                  receipt?.releaseId,
                  resume,
                ].join("/")}
                source={source}
                revision={catalog.revision}
                mode={mode}
                receipt={receipt}
                resume={resume}
                busy={busy}
              />
            ) : (
              <Card>
                <CardHeader>
                  <CardTitle>AI 任务</CardTitle>
                </CardHeader>
                <CardContent>
                  {blocked ||
                    "请先由操作员登记已核验的转换源，再选择对应作品。这里不会自动下载或上传文件。"}
                </CardContent>
              </Card>
            )}
          </div>
          <Card className="mt-5">
            <CardHeader>
              <CardTitle>
                <span className="inline-flex items-center gap-2">
                  <KeyIcon size={18} aria-hidden="true" />
                  我的 MCP 授权
                </span>
              </CardTitle>
              <CardDescription>
                已配置相应权限可直接复制提示词。首次接入时，将令牌单独存入客户端的凭据设置，不要粘贴到聊天里。
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
                <span>Streamable HTTP · Bearer</span>
                <code className="break-all">
                  {window.location.origin}/mcp/admin
                </code>
              </div>
              {source && !blocked && (
                <div className="flex flex-wrap items-center gap-3">
                  <Label htmlFor="pub-ttl">有效期</Label>
                  <NativeSelect
                    id="pub-ttl"
                    value={seconds}
                    disabled={busy}
                    onChange={(e) =>
                      setSeconds(
                        Number(e.target.value) as GrantInput["seconds"],
                      )
                    }
                  >
                    <NativeSelectOption value={3600}>1 小时</NativeSelectOption>
                    <NativeSelectOption value={86400}>
                      24 小时
                    </NativeSelectOption>
                    <NativeSelectOption value={604800}>7 天</NativeSelectOption>
                  </NativeSelect>
                  <Button
                    variant="outline"
                    disabled={busy || !!issued}
                    onClick={() => void changeToken()}
                  >
                    签发
                    {mode === "validate"
                      ? "验收"
                      : mode === "publish"
                        ? "发布"
                        : "回退"}
                    令牌
                  </Button>
                </div>
              )}
              {issued && (
                <div className="grid gap-2">
                  <Label htmlFor="pub-key">
                    仅显示这一次，60 秒后隐藏。选中复制到 MCP 凭据设置。
                  </Label>
                  <Input
                    id="pub-key"
                    autoComplete="off"
                    spellCheck={false}
                    readOnly
                    value={issued.token}
                    onFocus={(e) => e.target.select()}
                  />
                  <Button
                    variant="outline"
                    className="w-fit"
                    onClick={() => setIssued(undefined)}
                  >
                    已保存，隐藏令牌
                  </Button>
                </div>
              )}
              {catalog.grants
                .filter((g) => !g.revoked && Date.parse(g.expires) > Date.now())
                .map((g) => (
                  <div
                    key={g.id}
                    className="flex flex-wrap items-center justify-between gap-2 border-t border-kumo-line pt-3 text-sm"
                  >
                    <div className="min-w-0">
                      <p>
                        {g.workId} · {g.versionId} ·{" "}
                        {g.scopes.includes("release:rollback")
                          ? "回退"
                          : g.scopes.includes("release:publish")
                            ? "发布"
                            : "验收"}
                      </p>
                      <p className="text-kumo-subtle">
                        编号 {g.id.slice(0, 8)} ·{" "}
                        {new Date(g.expires).toLocaleString("zh-CN")} 到期
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      disabled={busy}
                      aria-label={`撤销令牌 ${g.id.slice(0, 8)}`}
                      onClick={() => void changeToken(g.id)}
                    >
                      撤销
                    </Button>
                  </div>
                ))}
            </CardContent>
          </Card>
        </>
      )}
    </main>
  );
}

function PromptCard({
  source,
  revision,
  mode,
  receipt,
  resume,
  busy,
}: {
  source: Source;
  revision: number;
  mode: Mode;
  receipt?: Source["release"];
  resume?: PublishingPromptInput["resume"];
  busy: boolean;
}) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [copy, setCopy] = useState<"idle" | "ok" | "manual">("idle");
  const field = useRef<HTMLDivElement>(null);
  let text: string;
  try {
    text = buildPublishingPrompt({
      workId: source.workId,
      versionId: source.versionId,
      revision,
      mode,
      requestId,
      resume,
      releaseId: receipt?.releaseId,
      artifactDigest: receipt?.artifactDigest,
    });
  } catch {
    return <p role="alert">登记信息有误，请先核对作品标识与发行回执。</p>;
  }
  async function write() {
    try {
      await navigator.clipboard.writeText(text);
      setCopy("ok");
    } catch {
      const textarea = field.current?.querySelector("textarea");
      textarea?.focus();
      textarea?.select();
      setCopy("manual");
    }
  }
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle>AI 提示词</CardTitle>
          <Button disabled={busy} onClick={() => void write()}>
            {copy === "ok" ? (
              <CheckIcon size={16} aria-hidden="true" />
            ) : (
              <CopyIcon size={16} aria-hidden="true" />
            )}
            复制提示词给 AI
          </Button>
        </div>
        <CardDescription>
          {mode === "validate"
            ? "完成验收后停止，等待管理员决定是否发布。"
            : mode === "publish"
              ? "核对发行摘要和验收回执后，切换隔离目录并复测。"
              : "仅回退当前发行，保留资源与存档。"}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3" ref={field}>
        <Textarea
          aria-label="AI 提示词"
          value={text}
          readOnly
          spellCheck={false}
          className="publishing-prompt font-mono"
        />
        <span
          role="status"
          className={
            copy === "ok"
              ? "text-sm text-kumo-success"
              : "text-sm text-kumo-subtle"
          }
        >
          {copy === "ok"
            ? "已复制，不含令牌。"
            : copy === "manual"
              ? "已选中全文，请手动复制。"
              : "只复制指令，不会立即执行。"}
        </span>
      </CardContent>
    </Card>
  );
}
