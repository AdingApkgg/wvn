import { createHash } from 'node:crypto';
import type { PgDatabase } from '../database/postgres.ts';
import { notificationContract } from '../api/contracts/notifications.ts';
import { registerJsonRoute } from '../api/route.server.ts';
import type { CatalogItem } from './library.server.ts';
import type { AccountService } from './service.server.ts';
import { validateCatalog } from './catalog-policy.server.ts';
import { AccountError } from './errors.server.ts';
import { profileIdentity } from './saves.server.ts';

export const notificationCategories = ['updates', 'moderation', 'saves', 'quota'] as const;
export type NotificationCategory = typeof notificationCategories[number];
export type NotificationPreferences = Record<NotificationCategory, boolean>;
export type NotificationItem = {
  id: string; category: NotificationCategory; eventType: string; createdAt: number; readAt: number | null;
  work: { id: string; title: string; url: string } | null;
  versions: CatalogItem['versions']; href: string | null;
};
export type NotificationPage = { items: NotificationItem[]; unread: number; next: string | null };
const retention = 90 * 86400_000, quotaBytes = 512 * 1024 ** 2;
const category = (value: string): value is NotificationCategory => notificationCategories.includes(value as NotificationCategory);
const ids = (value: unknown): string[] => JSON.parse(String(value)) as string[];

/** 仅接收服务端完整目录；调用方必须在内容投影之前取目录，不能传浏览者可见列表。 */
export class NotificationStore {
  constructor(private db: PgDatabase, private catalog: () => Promise<CatalogItem[]>, private now = Date.now) {}
  private tx<T>(owner: string, fn: () => Promise<T>) {
    return this.db.transaction(fn, { lock: 'wvn:notifications:' + owner });
  }
  private async state(owner: string) {
    await this.db.prepare('INSERT INTO wg_notification_state(owner) VALUES($1) ON CONFLICT DO NOTHING').run(owner);
    return (await this.db.prepare('SELECT * FROM wg_notification_state WHERE owner=$1').get(owner))!;
  }
  private async trusted() {
    try {
      const catalog = validateCatalog(await this.catalog());
      const works = new Set<string>(), versions = new Set<string>();
      if (!catalog.length) throw Error('Empty catalog is not a complete baseline');
      for (const work of catalog) {
        if (works.has(work.id) || work.versions.length > 10000) throw Error('Invalid complete catalog');
        works.add(work.id);
        for (const version of work.versions) {
          if (versions.has(version.id) || versions.size >= 50000) throw Error('Invalid complete catalog');
          versions.add(version.id);
        }
      }
      return catalog;
    } catch { throw new AccountError(503, 'CATALOG_UNAVAILABLE'); }
  }
  async preferences(owner: string): Promise<NotificationPreferences> {
    const state = await this.state(owner);
    return Object.fromEntries(notificationCategories.map(key => [key, !!state[key]])) as NotificationPreferences;
  }
  async setPreference(owner: string, key: string, enabled: boolean): Promise<NotificationPreferences> {
    if (!category(key) || typeof enabled !== 'boolean') throw new AccountError(400, 'NOTIFICATION_INVALID');
    return this.tx(owner, async () => {
      const state = await this.state(owner);
      if (key === 'updates' && enabled && !state.updates) {
        // 失败时偏好与基线均回滚；后续分页始终沿用本次开启时的 ID-only 起点。
        const catalog = await this.trusted();
        const epoch = Number(state.updates_epoch) + 1, since = this.now();
        const rebuild = Object.fromEntries(catalog.map(work => [work.id, work.versions.map(version => version.id)]));
        await this.syncFavorites(owner, catalog, false, '', epoch, rebuild, since);
        await this.db.prepare('UPDATE wg_notification_state SET last_refresh=0,updates_epoch=$2,updates_since=$3,rebuild_versions=$4 WHERE owner=$1')
          .run(owner, epoch, since, JSON.stringify(rebuild));
      }
      // 标识符只来自上方封闭枚举。
      await this.db.prepare(`UPDATE wg_notification_state SET ${key}=$1 WHERE owner=$2`).run(enabled, owner);
      return this.preferences(owner);
    });
  }
  /** 收藏入口把既有变更回调包在同一事务；目录失败时不产生不完整订阅。 */
  async withFavorite<T>(owner: string, workId: string, enabled: boolean, write: () => Promise<T>): Promise<T> {
    return this.tx(owner, async () => {
      const existing = await this.db.prepare("SELECT updated_at FROM wg_work_reactions WHERE user_id=$1 AND work_id=$2 AND kind='favorite'").get(owner, workId);
      const catalog = enabled && !existing ? await this.trusted() : null;
      const work = catalog?.find(work => work.id === workId);
      if (catalog && !work) throw new AccountError(404, 'WORK_NOT_FOUND');
      const result = await write();
      if (work) {
        const reaction = await this.db.prepare("SELECT updated_at FROM wg_work_reactions WHERE user_id=$1 AND work_id=$2 AND kind='favorite'").get(owner, workId);
        if (reaction) await this.baseline(owner, workId, String(reaction.updated_at), work.versions.map(v => v.id), Number((await this.state(owner)).updates_epoch));
      }
      if (!enabled) await this.db.prepare('DELETE FROM wg_notification_baselines WHERE owner=$1 AND work_id=$2').run(owner, workId);
      return result;
    });
  }
  private async baseline(owner: string, work: string, subscription: string, versions: string[], epoch: number) {
    await this.db.prepare(`INSERT INTO wg_notification_baselines(owner,work_id,subscription,versions,epoch) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(owner,work_id) DO UPDATE SET subscription=excluded.subscription,versions=excluded.versions,epoch=excluded.epoch`).run(owner, work, subscription, JSON.stringify(versions), epoch);
  }
  private async insert(owner: string, key: string, kind: NotificationCategory, object: string, event: string, work: string | null, version: string | null, versions: string[] = [], createdAt = this.now()) {
    await this.db.prepare(`INSERT INTO wg_notifications(owner,event_key,category,object_id,event_type,work_id,version_id,versions,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(owner,event_key) DO NOTHING`).run(owner, key, kind, object, event, work, version, JSON.stringify(versions), createdAt);
  }
  private async syncFavorites(owner: string, catalog: CatalogItem[], notify: boolean, cursor: string, epoch: number, rebuild: Record<string, string[]>, since: number) {
    const byId = new Map(catalog.map(work => [work.id, work]));
    const favorites = await this.db.prepare(`SELECT r.work_id,r.updated_at,b.subscription,b.versions,b.epoch FROM wg_work_reactions r
      LEFT JOIN wg_notification_baselines b ON b.owner=r.user_id AND b.work_id=r.work_id
      WHERE r.user_id=$1 AND r.kind='favorite' AND r.work_id>$2 ORDER BY r.work_id LIMIT 100`).all(owner, cursor);
    for (const row of favorites) {
      const work = byId.get(String(row.work_id));
      // 暂时下架仍保存已见 ID，恢复同一版本不会成为新增事件。
      if (!work) continue;
      const current = work.versions.map(v => v.id), subscription = String(row.updated_at);
      const anchor = Object.hasOwn(rebuild, work.id) ? rebuild[work.id] : undefined;
      if (row.subscription && row.subscription !== subscription || !row.subscription && !(anchor && Number(row.updated_at) <= since)) {
        await this.baseline(owner, work.id, subscription, current, epoch); continue;
      }
      // 尚未扫到的收藏用开启时快照补足起点；同时保留曾见过的撤回版本，不能把恢复当新增。
      const previous = row.subscription ? ids(row.versions) : [];
      const known = new Set([...previous, ...(Number(row.epoch ?? -1) !== epoch ? anchor ?? [] : [])]);
      const added = current.filter(id => !known.has(id));
      if (known.size + added.length > 10000) throw new AccountError(503, 'CATALOG_UNAVAILABLE');
      if (notify && added.length) {
        const key = 'versions:' + work.id + ':' + createHash('sha256').update(added.slice().sort().join('\n')).digest('hex');
        const existing = await this.db.prepare("SELECT id,versions FROM wg_notifications WHERE owner=$1 AND category='updates' AND object_id=$2 AND read_at IS NULL AND created_at>=$3 ORDER BY id DESC LIMIT 1").get(owner, work.id, this.now() - retention);
        if (existing) await this.db.prepare('UPDATE wg_notifications SET versions=$1,created_at=$2 WHERE id=$3 AND owner=$4').run(JSON.stringify([...new Set([...ids(existing.versions), ...added])]), this.now(), existing.id, owner);
        else await this.insert(owner, key, 'updates', work.id, 'new_versions', work.id, null, added);
      }
      if (added.length || Number(row.epoch ?? -1) !== epoch) await this.baseline(owner, work.id, subscription, [...known, ...added], epoch);
    }
    await this.db.prepare('UPDATE wg_notification_state SET favorite_cursor=$1 WHERE owner=$2').run(favorites.length === 100 ? String(favorites.at(-1)!.work_id) : '', owner);
  }
  /** 每账号每 30 秒至多扫描 100 个收藏、100 个审核事件及 100 个服务器冲突。 */
  async refresh(owner: string): Promise<{ catalogAvailable: boolean }> {
    return this.tx(owner, async () => {
      const state = await this.state(owner), now = this.now();
      if (Number(state.last_refresh) && now - Number(state.last_refresh) < 30_000) return { catalogAvailable: !!state.catalog_ok };
      let catalogAvailable = true;
      try {
        const catalog = await this.trusted();
        // savepoint 防止半批目录基线落库，也不阻止独立审核/存档来源。
        await this.db.transaction(async () => {
          const initial = Number(state.updates_since) === 0;
          const since = initial ? now : Number(state.updates_since);
          const rebuild = initial ? Object.fromEntries(catalog.map(work => [work.id, work.versions.map(version => version.id)])) : JSON.parse(String(state.rebuild_versions)) as Record<string, string[]>;
          // 第一次成功目录同样固定全量 ID 起点，避免第 101 项在之后分页时吞掉新版本。
          // 保持 epoch 不变：通过收藏事务已建立的起点仍须检测首次刷新前发布的新版本。
          await this.syncFavorites(owner, catalog, !!state.updates, String(state.favorite_cursor), Number(state.updates_epoch), rebuild, since);
          if (initial) await this.db.prepare('UPDATE wg_notification_state SET updates_since=$2,rebuild_versions=$3 WHERE owner=$1').run(owner, since, JSON.stringify(rebuild));
        });
      } catch (error) {
        if (!(error instanceof AccountError) || error.code !== 'CATALOG_UNAVAILABLE') throw error;
        catalogAvailable = false;
      }
      const reviews = await this.db.prepare(`SELECT a.id,a.action,a.created,s.id AS share,s.work,s.version FROM wg_share_audit a
        JOIN wg_save_shares s ON s.id=a.share WHERE s.owner=$1 AND a.id>$2 ORDER BY a.id LIMIT 100`).all(owner, state.review_cursor);
      for (const row of reviews) if (state.moderation && Number(row.created) >= now - retention && ['approve', 'block', 'reject', 'resolve'].includes(String(row.action)))
        await this.insert(owner, 'review:' + row.id, 'moderation', String(row.share), String(row.action), String(row.work), String(row.version), [], Number(row.created));
      const conflicts = await this.db.prepare(`SELECT r.id,r.revision_order,r.created,p.version_id FROM wg_save_revisions r
        JOIN wg_save_profiles p ON p.id=r.profile AND p.owner=r.owner WHERE r.owner=$1 AND r.conflict=1 AND r.revision_order>$2
        ORDER BY r.revision_order LIMIT 100`).all(owner, state.conflict_cursor);
      for (const row of conflicts) if (state.saves && Number(row.created) >= now - retention)
        await this.insert(owner, 'conflict:' + row.id, 'saves', String(row.id), 'conflict', null, profileIdentity(String(row.version_id)).versionId, [], Number(row.created));
      const usage = await this.db.prepare(`SELECT
        (SELECT COALESCE(sum(bytes),0) FROM wg_save_blobs b WHERE b.owner=$1 AND EXISTS(SELECT 1 FROM wg_save_refs r WHERE r.owner=b.owner AND r.hash=b.hash)) +
        (SELECT COALESCE(sum(total),0) FROM wg_save_uploads WHERE owner=$1 AND result IS NULL AND expires>$2) AS bytes`).get(owner, now);
      const ratio = Number(usage!.bytes) / quotaBytes;
      let level = Number(state.quota_level), cycle = Number(state.quota_cycle);
      if (ratio < .7 && level) { level = 0; cycle++; }
      for (const threshold of [80, 95]) if (ratio >= threshold / 100 && level < threshold) {
        if (state.quota) await this.insert(owner, `quota:${cycle}:${threshold}`, 'quota', 'account', 'quota' + threshold, null, null);
        level = threshold;
      }
      await this.db.prepare(`UPDATE wg_notification_state SET review_cursor=$1,conflict_cursor=$2,last_refresh=$3,catalog_ok=$4,quota_level=$5,quota_cycle=$6 WHERE owner=$7`)
        .run(reviews.at(-1)?.id ?? state.review_cursor, conflicts.at(-1)?.revision_order ?? state.conflict_cursor, now, catalogAvailable, level, cycle, owner);
      await this.prune(owner);
      return { catalogAvailable };
    });
  }
  private async prune(owner: string) {
    await this.db.prepare('DELETE FROM wg_notifications WHERE owner=$1 AND created_at<$2').run(owner, this.now() - retention);
    await this.db.prepare(`DELETE FROM wg_notifications WHERE owner=$1 AND id < COALESCE(
      (SELECT id FROM wg_notifications WHERE owner=$1 ORDER BY id DESC LIMIT 1 OFFSET 999),0)`).run(owner);
  }
  async list(owner: string, catalog: CatalogItem[], cursor?: string, limit = 20): Promise<NotificationPage> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50 || cursor !== undefined && !/^[1-9]\d{0,18}$/.test(cursor)) throw new AccountError(400, 'PAGE_INVALID');
    const rows = await this.db.prepare(`SELECT * FROM wg_notifications WHERE owner=$1 AND created_at>=$2 AND ($3::bigint IS NULL OR id<$3::bigint) ORDER BY id DESC LIMIT $4`)
      .all(owner, this.now() - retention, cursor ?? null, limit + 1);
    const unread = await this.db.prepare('SELECT count(*) n FROM wg_notifications WHERE owner=$1 AND read_at IS NULL AND created_at>=$2').get(owner, this.now() - retention);
    const byId = new Map(catalog.map(work => [work.id, work]));
    const byVersion = new Map(catalog.flatMap(work => work.versions.map(version => [version.id, work] as const)));
    const items = await Promise.all(rows.slice(0, limit).map(async (row): Promise<NotificationItem> => {
      let valid = true, versionId = row.version_id ? String(row.version_id) : undefined, engineReleaseId: string | undefined;
      if (row.category === 'moderation') valid = !!await this.db.prepare('SELECT 1 FROM wg_save_shares WHERE id=$1 AND owner=$2').get(row.object_id, owner);
      if (row.category === 'saves') {
        const profile = await this.db.prepare(`SELECT p.version_id FROM wg_save_revisions r JOIN wg_save_profiles p ON p.id=r.profile AND p.owner=r.owner WHERE r.id=$1 AND r.owner=$2 AND p.deleted=0`).get(row.object_id, owner);
        valid = !!profile;
        // 从当前 owner 档案重读 scope，也兼容修复前已经落库的原始 JSON version_id。
        if (profile) ({ versionId, engineReleaseId } = profileIdentity(String(profile.version_id)));
      }
      const work = valid ? row.work_id ? byId.get(String(row.work_id)) : versionId ? byVersion.get(versionId) : undefined : undefined;
      const versions = work ? work.versions.filter(v => row.category === 'updates' ? ids(row.versions).includes(v.id) : v.id === versionId) : [];
      const backup = new URLSearchParams({ tab: 'saves', backupVersion: versionId ?? '' });
      if (engineReleaseId) backup.set('backupEngine', engineReleaseId);
      // 标题、编号、引擎和 URL 全部从本次 viewer 投影重建；落库不保存标题快照。
      return { id: String(row.id), category: row.category as NotificationCategory, eventType: String(row.event_type), createdAt: Number(row.created_at), readAt: row.read_at === null ? null : Number(row.read_at),
        work: work ? { id: work.id, title: work.title, url: work.url } : null, versions,
        href: row.category === 'updates' ? versions.length ? work!.url : null : row.category === 'quota' ? '/account?tab=saves' : valid && work && versions.length ? row.category === 'saves' ? '/account?' + backup : '/account?tab=shares' : null };
    }));
    return { items, unread: Number(unread!.n), next: rows.length > limit ? String(rows[limit - 1].id) : null };
  }
  async markRead(owner: string, id?: string): Promise<{ ok: true }> {
    if (id !== undefined && !/^[1-9]\d{0,18}$/.test(id)) throw new AccountError(400, 'NOTIFICATION_INVALID');
    return this.tx(owner, async () => {
      const changed = await this.db.prepare(`UPDATE wg_notifications SET read_at=COALESCE(read_at,$1) WHERE owner=$2 AND ($3::bigint IS NULL OR id=$3::bigint)`).run(this.now(), owner, id ?? null);
      if (id && !changed.changes) throw new AccountError(404, 'NOTIFICATION_NOT_FOUND');
      return { ok: true as const };
    });
  }
  async exportData(owner: string) {
    return { preferences: await this.preferences(owner),
      notifications: await this.db.prepare('SELECT id,event_key,category,object_id,event_type,work_id,version_id,versions,created_at,read_at FROM wg_notifications WHERE owner=$1 ORDER BY id').all(owner),
      baselines: await this.db.prepare('SELECT work_id,subscription,versions,epoch FROM wg_notification_baselines WHERE owner=$1 ORDER BY work_id').all(owner),
      state: await this.db.prepare('SELECT review_cursor,conflict_cursor,favorite_cursor,last_refresh,catalog_ok,quota_level,quota_cycle,updates_epoch,updates_since,rebuild_versions FROM wg_notification_state WHERE owner=$1').get(owner) };
  }
}

export function mountNotifications(service: Pick<AccountService, 'app' | 'player'> & { notifications: NotificationStore; visibleCatalog: (request: Request) => Promise<CatalogItem[]> }) {
  const { app, player, notifications } = service;
  registerJsonRoute(app, notificationContract.notificationList, async c => {
    const { session } = await player(c), owner = session.user.id;
    const refreshed = await notifications.refresh(owner);
    const catalog = await service.visibleCatalog(c.req.raw);
    return c.json({ ...await notifications.list(owner, catalog, c.req.query('cursor'), Number(c.req.query('limit') ?? 20)), ...refreshed });
  });
  registerJsonRoute(app, notificationContract.notificationRead, async (c, requestInput) => {
    const { session } = await player(c); return c.json(await notifications.markRead(session.user.id, requestInput.body.id));
  });
  registerJsonRoute(app, notificationContract.notificationPreferences, async c => {
    const { session } = await player(c); return c.json(await notifications.preferences(session.user.id));
  });
  registerJsonRoute(app, notificationContract.notificationPreferenceSet, async (c, requestInput) => {
    const { session } = await player(c), body = requestInput.body;
    return c.json(await notifications.setPreference(session.user.id, body.category, body.enabled));
  });
}
