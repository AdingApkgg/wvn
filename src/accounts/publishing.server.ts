import type {
  Grant,
  GrantInput,
  GrantReceipt,
  RegisteredSources,
} from "../api/contracts/publishing.ts";
import { publishingContract } from "../api/contracts/publishing.ts";
import { registerJsonRoute } from "../api/route.server.ts";
import { AccountError } from "./errors.server.ts";
import { planPublishingTask } from "./publishing-task.ts";
import type { AccountService } from "./service.server.ts";

import type { Store } from "../server/store.ts";
import type { ResourceRepository } from "../resources/repository.ts";

export interface SitePublishing {
  target?: "production" | "staging";
  fetch(req: Request): Promise<Response>;
  sources(accountId: string): Promise<RegisteredSources>;
  grants(accountId: string): Promise<Grant[]>;
  issue(
    options: GrantInput & {
      accountId: string;
      scopes: string[];
    },
  ): Promise<GrantReceipt>;
  revoke(accountId: string, id: string): Promise<{ revoked: true }>;
  revokeAccount(accountId: string): Promise<number>;
  close(): Promise<void>;
}

// 独立发布库可选；没有配置时主站不会加载机器接口或访问专库。
export async function createSitePublishing(
  service: AccountService,
  database: string,
): Promise<SitePublishing> {
  const adapter = "../../machine/site-admin.mjs";
  const { siteAdmin } = await import(adapter);
  const active = async (uid: string) =>
    !service.deletions.entries.has(uid) &&
    (await service.admins.isAdmin(uid)) &&
    !!(await service.db
      .prepare("SELECT 1 FROM wg_account WHERE user_id=$1")
      .get(uid));
  const socket = process.env.WVN_PUBLISHING_AUTH_SOCKET;
  if (!socket)
    throw new Error(
      "WVN_PUBLISHING_AUTH_SOCKET is required for administrator publishing",
    );
  const authAdapter = "../../machine/dashboard-auth.mjs";
  const { startDashboardAuth } = await import(authAdapter);
  const api: SitePublishing = siteAdmin({
    database,
    origin: service.config.origin,
    active,
  });
  const stop = await startDashboardAuth(socket, active);
  return {
    ...api,
    async close() {
      await stop();
      await api.close();
    },
  };
}

// 正式发布仅消费当前发行包中的签名登记，不接受客户端传入目录、数据库或执行器地址。
export async function createLivePublishing(
  service: AccountService,
  store: Store,
  resources: ResourceRepository,
): Promise<SitePublishing> {
  const adapter = "../../machine/live.mjs";
  const { livePublishing } = await import(adapter);
  return livePublishing({ service, store, resources });
}

async function run<T>(action: () => Promise<T>) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof AccountError) throw error;
    const code = (error as { publicCode?: string })?.publicCode;
    if (code === "NO_SUCH_KEY") throw new AccountError(404, code);
    if (code === "SOURCE_CHANGED") throw new AccountError(409, code);
    throw new AccountError(503, "PUBLISHING_UNAVAILABLE");
  }
}

export function mountPublishingDashboard(
  service: AccountService,
  publishing?: SitePublishing,
) {
  const { app, db, player, admins } = service;
  registerJsonRoute(app, publishingContract.dashPublishing, async (c) => {
    if (!publishing) return c.json({ enabled: false });
    const uid = (await player(c)).session.user.id;
    const [sources, grants] = await run(() =>
      Promise.all([publishing.sources(uid), publishing.grants(uid)]),
    );
    return c.json({
      enabled: true,
      ...sources,
      target: publishing.target ?? "staging",
      grants,
    });
  });

  registerJsonRoute(
    app,
    publishingContract.dashIssuePublishingToken,
    async (c, input) => {
      if (!publishing) throw new AccountError(503, "PUBLISHING_DISABLED");
      const accountId = (await player(c, true)).session.user.id;
      const { workId, versionId, recipe, revision, mode, seconds }: GrantInput =
        input.body;
      const grant = await run(() =>
        db.transaction(
          async () => {
            if (
              service.deletions.entries.has(accountId) ||
              !(await admins.isAdmin(accountId))
            )
              throw new AccountError(403, "ADMIN_REQUIRED");
            const catalog = await publishing.sources(accountId);
            const source = catalog.items.find(
              (s) =>
                s.workId === workId &&
                s.versionId === versionId &&
                s.recipe === recipe,
            );
            if (!source || catalog.revision !== revision || catalog.busy)
              throw new AccountError(409, "SOURCE_CHANGED");
            if (
              (input.body.target ?? "staging") !==
              (publishing.target ?? "staging")
            )
              throw new AccountError(409, "TARGET_CHANGED");
            if (
              publishing.target === "production" &&
              mode !== "validate" &&
              (!source.live ||
                input.body.confirmation !== `${mode}:${source.live.releaseId}`)
            )
              throw new AccountError(409, "CONFIRMATION_REQUIRED");
            const task = planPublishingTask(catalog, source, mode);
            if (task.blocked) throw new AccountError(409, "TASK_UNAVAILABLE");
            return publishing.issue({
              accountId,
              target: input.body.target,
              confirmation: input.body.confirmation,
              mode,
              revision,
              workId,
              versionId,
              recipe,
              seconds,
              scopes: task.scopes,
            });
          },
          { lock: "wvn:admin-roles" },
        ),
      );
      return c.json(grant);
    },
  );

  registerJsonRoute(
    app,
    publishingContract.dashRevokePublishingToken,
    async (c, input) => {
      if (!publishing) throw new AccountError(503, "PUBLISHING_DISABLED");
      const uid = (await player(c)).session.user.id;
      return c.json(await run(() => publishing.revoke(uid, input.params.id)));
    },
  );
}
