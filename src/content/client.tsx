import { createContractClient, ApiResponseError } from "../api/client-base.ts";
import { accountContract } from "../api/contracts/account.ts";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRevalidator } from "react-router";
import { AccountClientError, errorCopy, useAccount } from "../accounts/client";
import { PUBLIC_CONTENT_ACCESS } from "./policy";
import type { ContentAccess, DisplayMode } from "./types";

// 权限探测由本组件自己的 epoch 管理，不能被首次账号绑定确认的 AbortController 打断。
const contentReadApi = createContractClient({ contentGet: accountContract.contentGet });
type Account = ReturnType<typeof useAccount>;
type ContentApi = Pick<Account["api"], "contentAttemptCreate" | "contentAttemptSubmit">;
type ContentContextValue = {
  access: ContentAccess;
  enabled: boolean;
  loading: boolean;
  settled: boolean;
  error: string;
  pendingPublic: boolean;
  account: Account | null;
  refresh: (silent?: boolean) => Promise<ContentAccess>;
  api: ContentApi;
  setMode: (mode: DisplayMode) => Promise<ContentAccess>;
};

function unavailable(): never { throw new AccountClientError("CONTENT_DISABLED"); }
const ContentContext = createContext<ContentContextValue>({
  access: PUBLIC_CONTENT_ACCESS, enabled: false, loading: false, settled: false, error: "", pendingPublic: false, account: null,
  refresh: async () => PUBLIC_CONTENT_ACCESS, api: { contentAttemptCreate: async () => unavailable(), contentAttemptSubmit: async () => unavailable() }, setMode: async () => unavailable(),
});

export function contentErrorCopy(error: unknown) {
  const code = error instanceof AccountClientError ? error.code : "NETWORK";
  return ({
    CONTENT_DISABLED: "浏览设置暂未开放，可以继续公共浏览。",
    CONTENT_RETRY_LATER: "暂时不能再次提交，请查看下方的可重试时间。",
    CONTENT_POLICY_CHANGED: "规则已更新，请重新领取题目；本次未计入提交次数。",
    CONTENT_ATTEMPT_EXPIRED: "这份题目已过期，请重新领取；本次未计入提交次数。",
    CONTENT_ATTEMPT_NOT_FOUND: "这份题目已失效，请重新领取。",
    CONTENT_ANSWERS_INVALID: "请完成全部题目，再提交答案。",
    CONTENT_SUSPENDED: "当前浏览资格已暂停，暂时无法重新测试或开启。",
    CONTENT_UNQUALIFIED: "请先完成规则测试，再主动开启显示。",
    CONTENT_QUALIFICATION_REQUIRED: "请先完成规则测试，再主动开启显示。",
    CONTENT_RETEST_REQUIRED: "本站规则已更新，请重新完成规则测试。",
    CONTENT_MODE_REQUIRED: "当前会话处于公共浏览，请先主动开启 NSFW 显示。",
  } as Record<string, string>)[code] ?? errorCopy(code);
}

function checkedAccess(value: unknown): ContentAccess {
  if (!value || typeof value !== "object") throw new AccountClientError("NETWORK");
  const access = value as ContentAccess;
  if (typeof access.authenticated !== "boolean" ||
    !["unqualified", "qualified", "suspended", "needs_retest"].includes(access.eligibility) ||
    !["public", "restricted"].includes(access.displayMode) || typeof access.canViewRestricted !== "boolean" ||
    typeof access.requiredPolicyVersion !== "string" || !Number.isSafeInteger(access.attemptsRemaining) ||
    access.attemptsRemaining < 0 || !(access.nextAttemptAt === null || Number.isFinite(access.nextAttemptAt)))
    throw new AccountClientError("NETWORK");
  const canViewRestricted = access.authenticated && access.eligibility === "qualified" &&
    access.displayMode === "restricted" && access.canViewRestricted;
  return { ...access, canViewRestricted, displayMode: canViewRestricted ? "restricted" : "public" };
}

export function ContentProvider({ initial, enabled, children }: { initial: ContentAccess; enabled: boolean; children: ReactNode }) {
  return enabled ? <EnabledContentProvider initial={initial}>{children}</EnabledContentProvider> :
    <ContentContext.Provider value={{
      access: PUBLIC_CONTENT_ACCESS, enabled: false, loading: false, settled: false, error: "", pendingPublic: false, account: null,
      refresh: async () => PUBLIC_CONTENT_ACCESS, api: { contentAttemptCreate: async () => unavailable(), contentAttemptSubmit: async () => unavailable() }, setMode: async () => unavailable(),
    }}>{children}</ContentContext.Provider>;
}

function EnabledContentProvider({ initial, children }: { initial: ContentAccess; children: ReactNode }) {
  const account = useAccount();
  const revalidator = useRevalidator();
  const [access, setAccess] = useState(() => checkedAccess(initial));
  const [loading, setLoading] = useState(true);
  const [verification, setVerification] = useState<{ identity: string | null; binding: unknown; initial: ContentAccess } | null>(null);
  const [error, setError] = useState("");
  const [pendingPublic, setPendingPublic] = useState(false);
  const current = useRef(access), alive = useRef(false), epoch = useRef(0), sequence = useRef(0);
  const forcePublic = useRef(false), channel = useRef<BroadcastChannel | null>(null), syncingAccount = useRef(false);
  const publicRequested = useRef(false), deferredRouteRecheck = useRef(false);
  const departing = useRef(false);
  const seenMessages = useRef(new Set<string>());
  const accountRef = useRef(account), revalidatorRef = useRef(revalidator);
  const initialRef = useRef(initial);
  accountRef.current = account;
  revalidatorRef.current = revalidator;

  const publish = useCallback((next: ContentAccess, revalidate = false, renewSnapshot = false, allowRouteRevalidation = true) => {
    if (!alive.current) return current.current;
    const unchanged = (Object.keys(PUBLIC_CONTENT_ACCESS) as (keyof ContentAccess)[])
      .every(key => current.current[key] === next[key]);
    if (unchanged && !revalidate && !renewSnapshot) return current.current;
    const visibilityChanged = current.current.canViewRestricted !== next.canViewRestricted;
    current.current = next;
    setAccess(next);
    // 同步事件先于网络操作发出，运行中的播放器据此遮挡和静音，保留实例与本机存档。
    window.dispatchEvent(new CustomEvent("wg-content-change", { detail: { access: next } }));
    if (!departing.current && allowRouteRevalidation && (revalidate || visibilityChanged)) void revalidatorRef.current.revalidate();
    return next;
  }, []);

  const lock = useCallback((identity = false, allowRouteRevalidation = true) => {
    epoch.current++;
    sequence.current++;
    setVerification(null);
    publish(identity ? { ...PUBLIC_CONTENT_ACCESS } : { ...current.current, displayMode: "public", canViewRestricted: false }, false, false, allowRouteRevalidation);
  }, [publish]);

  const accept = useCallback((value: unknown, revalidate = false) => {
    const next = checkedAccess(value);
    if (forcePublic.current) {
      next.displayMode = "public";
      next.canViewRestricted = false;
    }
    return publish(next, revalidate);
  }, [publish]);

  const refresh = useCallback(async (silent = false, confirmDowngrade = false) => {
    if (!alive.current || departing.current) return current.current;
    const bound = accountRef.current, snapshot = initialRef.current;
    const identity = bound.me?.sessionIdentity ?? null, binding = bound.me?.binding ?? null;
    const start = epoch.current, seq = ++sequence.current;
    if (!silent) {
      // 显式复查换一份展示快照；即使结果权限相同，也不能短暂重用复查前的独立 API 文案。
      publish({ ...current.current }, false, true);
      setLoading(true);
    }
    try {
      const result = await contentReadApi.contentGet({}, { signal: AbortSignal.timeout(5_000) })
        .catch((error: unknown) => { if (error instanceof ApiResponseError && error.status === 401) return { ...PUBLIC_CONTENT_ACCESS }; throw error; });
      const next = checkedAccess(result);
      if (!alive.current || start !== epoch.current || seq !== sequence.current) return current.current;
      // 路由刚撤下权限，若接口仍声称可见，则保持收起并交给用户重试。
      // 直接接受旧资格会再次刷新路由，在两份快照之间无限往返。
      if (confirmDowngrade && next.canViewRestricted && !forcePublic.current)
        throw new AccountClientError("NETWORK");
      setError("");
      const revalidate = deferredRouteRecheck.current;
      deferredRouteRecheck.current = false;
      const accepted = accept(next, revalidate);
      if (alive.current && start === epoch.current && seq === sequence.current) {
        setError("");
        setVerification(!bound.loading && identity === (accountRef.current.me?.sessionIdentity ?? null) &&
          binding === (accountRef.current.me?.binding ?? null) ? { identity, binding, initial: snapshot } : null);
      }
      return accepted;
    } catch {
      if (alive.current && start === epoch.current && seq === sequence.current) {
        setVerification(null);
        // 网络失败仍立即关闭权限；不在失败链中再发路由请求。成功复查后补齐路由快照。
        deferredRouteRecheck.current = true;
        publish({ ...PUBLIC_CONTENT_ACCESS }, false, false, false);
        setError("暂时无法确认浏览资格，当前使用公共浏览。请稍后重试。");
      }
      return current.current;
    } finally {
      if (!silent && alive.current && start === epoch.current && seq === sequence.current) setLoading(false);
    }
  }, [accept, publish]);

  const announce = useCallback((kind: "public" | "refresh") => {
    const message = { kind, id: crypto.randomUUID() };
    seenMessages.current.add(message.id);
    channel.current?.postMessage(message);
    try { localStorage.setItem("wg-content-change", JSON.stringify(message)); } catch {}
  }, []);

  useEffect(() => {
    alive.current = true;
    departing.current = false;
    let resumeFrame: number | undefined;
    const cancelResume = () => {
      if (resumeFrame !== undefined) window.cancelAnimationFrame(resumeFrame);
      resumeFrame = undefined;
    };
    const check = () => {
      if (document.visibilityState !== "visible") return;
      cancelResume();
      departing.current = false;
      lock();
      void refresh();
    };
    const identityChanged = () => {
      forcePublic.current = true;
      setPendingPublic(publicRequested.current);
      lock(true);
      // 账号页可能拥有另一个 hook；只进行一次同步，避免失败事件导致递归重试。
      if (!syncingAccount.current) {
        syncingAccount.current = true;
        void accountRef.current.refresh().finally(() => {
          syncingAccount.current = false;
          if (!alive.current) return;
          forcePublic.current = publicRequested.current;
          void refresh();
        });
      }
    };
    const changed = (message: unknown) => {
      if (message && typeof message === "object" && "id" in message && typeof message.id === "string") {
        if (seenMessages.current.has(message.id)) return;
        seenMessages.current.add(message.id);
        if (seenMessages.current.size > 100) seenMessages.current.delete(seenMessages.current.values().next().value!);
      }
      publicRequested.current = !!message && typeof message === "object" && (message as { kind?: string }).kind === "public";
      forcePublic.current = publicRequested.current;
      setPendingPublic(forcePublic.current);
      lock();
      void refresh();
    };
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel("wg-content");
      channel.current.onmessage = event => changed(event.data);
    }
    const storage = (event: StorageEvent) => {
      if (event.key === "wg-account-change") { identityChanged(); return; }
      if (event.key !== "wg-content-change") return;
      try { changed(JSON.parse(event.newValue ?? "null")); } catch { changed(null); }
    };
    // WebKit 在 beforeunload 到 pagehide 之间仍可见，但已经拒绝旧文档的 fetch。
    const hiding = () => {
      cancelResume();
      departing.current = true;
      deferredRouteRecheck.current = true;
      lock(false, false);
    };
    // 用户取消离开或导航返回 204 时可能没有 pageshow。回到原页后须重新确认资格。
    // WebKit 等待新文档期间仍会派送按键，等旧页确实恢复绘制后再读取。换页时由 hiding 取消。
    const resume = (event: Event) => {
      if (!departing.current || !event.isTrusted || resumeFrame !== undefined) return;
      resumeFrame = window.requestAnimationFrame(() => {
        resumeFrame = undefined;
        if (departing.current) check();
      });
    };
    const focus = (event: FocusEvent) => { if (departing.current) resume(event); else check(); };
    const visible = () => { if (document.visibilityState === "visible") check(); else hiding(); };
    // 首次加载已有本次SSR权限快照；只有缓存恢复会重新展示旧页面，需要先锁定复查。
    const shown = (event: PageTransitionEvent) => { if (event.persisted) check(); };
    window.addEventListener("wg-account-invalidated", identityChanged);
    window.addEventListener("storage", storage);
    window.addEventListener("focus", focus);
    window.addEventListener("pageshow", shown);
    window.addEventListener("beforeunload", hiding);
    window.addEventListener("pagehide", hiding);
    window.addEventListener("pointerdown", resume, true);
    window.addEventListener("keydown", resume, true);
    document.addEventListener("visibilitychange", visible);
    void refresh();
    return () => {
      cancelResume();
      alive.current = false;
      epoch.current++;
      sequence.current++;
      channel.current?.close();
      window.removeEventListener("wg-account-invalidated", identityChanged);
      window.removeEventListener("storage", storage);
      window.removeEventListener("focus", focus);
      window.removeEventListener("pageshow", shown);
      window.removeEventListener("beforeunload", hiding);
      window.removeEventListener("pagehide", hiding);
      window.removeEventListener("pointerdown", resume, true);
      window.removeEventListener("keydown", resume, true);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [lock, refresh]);

  useEffect(() => {
    if (account.loading) return;
    // 首次账号读取已确认退出或换会话时，不等待另一条资格请求返回才收起SSR旧内容。
    if (current.current.authenticated && (!account.me ||
      account.me.sessionIdentity !== initialRef.current.sessionIdentity)) lock(true);
    void refresh();
  }, [account.loading, account.me?.binding, account.me?.sessionIdentity, lock, refresh]);

  useEffect(() => {
    if (!access.canViewRestricted || loading) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && current.current.canViewRestricted)
        void refresh(true);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [access.canViewRestricted, loading, refresh]);

  useEffect(() => {
    if (initialRef.current === initial) return;
    initialRef.current = initial;
    // 新路由的服务端快照可以立刻收起权限；开启仍以本轮客户端复查为准，避免旧快照复活显示。
    const confirmDowngrade = !initial.canViewRestricted && current.current.canViewRestricted;
    if (confirmDowngrade) lock(!initial.authenticated, false);
    void refresh(false, confirmDowngrade);
  }, [initial, lock, refresh]);

  const api = useMemo<ContentApi>(() => ({
    contentAttemptCreate: async (input, options) => {
      const owner = accountRef.current.me?.user.id;
      if (!owner) throw new AccountClientError("SIGN_IN_REQUIRED");
      const start = epoch.current;
      const result = await accountRef.current.api.contentAttemptCreate(input, { ...options, context: { ...options?.context, owner } });
      if (!alive.current || start !== epoch.current) throw new AccountClientError("IDENTITY_CHANGED");
      return result;
    },
    contentAttemptSubmit: async (input, options) => {
      const owner = accountRef.current.me?.user.id;
      if (!owner) throw new AccountClientError("SIGN_IN_REQUIRED");
      const start = epoch.current;
      const result = await accountRef.current.api.contentAttemptSubmit(input, { ...options, context: { ...options?.context, owner } });
      if (!alive.current || start !== epoch.current) throw new AccountClientError("IDENTITY_CHANGED");
      sequence.current++;
      accept(result.access);
      return result;
    },
  }), [accept]);

  const setMode = useCallback(async (mode: DisplayMode) => {
    const owner = accountRef.current.me?.user.id;
    if (!owner) throw new AccountClientError("SIGN_IN_REQUIRED");
    if (mode === "public") {
      publicRequested.current = true;
      forcePublic.current = true;
      setPendingPublic(true);
      lock();
      announce("public");
    } else lock();
    const start = epoch.current;
    try {
      const result = await accountRef.current.api.contentModeSet({ body: { mode } }, { context: { owner } });
      if (!alive.current || start !== epoch.current) throw new AccountClientError("IDENTITY_CHANGED");
      forcePublic.current = false;
      publicRequested.current = false;
      sequence.current++;
      setPendingPublic(false);
      setError("");
      const next = accept(result, true);
      announce("refresh");
      return next;
    } catch (failure) {
      if (alive.current && start === epoch.current) setError(mode === "public"
        ? "本页已收起敏感内容，公共浏览尚未同步到服务器。请重试同步。" : contentErrorCopy(failure));
      throw failure;
    }
  }, [accept, announce, lock]);

  const settled = !loading && !account.loading && verification !== null && verification.initial === initial &&
    verification.identity === (account.me?.sessionIdentity ?? null) && verification.binding === (account.me?.binding ?? null);
  const value = useMemo<ContentContextValue>(() => ({
    access, enabled: true, loading, settled, error, pendingPublic, account, refresh, api, setMode,
  }), [access, loading, settled, error, pendingPublic, account, refresh, api, setMode]);
  return <ContentContext.Provider value={value}>{children}</ContentContext.Provider>;
}

export function useContentAccess() { return useContext(ContentContext); }
