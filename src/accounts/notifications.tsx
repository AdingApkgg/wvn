import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useContentAccess } from '../content/client';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import type { ReaderAccount } from './account-consumer';
import type { NotificationCategory, NotificationPreferences } from './notifications.server';
import type { z } from 'zod';
import type { notificationPageSchema } from '../api/contracts/notifications';

type Page = z.infer<typeof notificationPageSchema>;
const categories: Record<NotificationCategory, string> = { updates: '收藏作品新版本', moderation: '分享审核结果', saves: '存档问题', quota: '容量提醒' };
const events: Record<string, string> = { approve: '分享审核已通过', reject: '分享审核未通过', block: '分享已被停用', resolve: '分享举报处理已完成', conflict: '服务器已保留冲突存档，请选择要继续使用的版本', quota80: '账号存档用量已达到 80%', quota95: '账号存档用量已达到 95%', new_versions: '收藏作品有新版本' };

export function Notifications({ account }: { account: ReaderAccount; run?: (fn: () => Promise<void>) => Promise<void> }) {
  const content = useContentAccess(), scope = content.enabled ? content.access : null;
  const ready = !content.enabled || !content.loading && !content.pendingPublic;
  const binding = account.me?.binding ?? '', { api } = account;
  const latest = useRef({ scope, binding, ready }); latest.current = { scope, binding, ready };
  const [loaded, setLoaded] = useState<{ scope: typeof scope; binding: string } | null>(null);
  const [data, setData] = useState<Page | null>(null), [preferences, setPreferences] = useState<NotificationPreferences | null>(null);
  const [error, setError] = useState(''), [reload, setReload] = useState(0), [busy, setBusy] = useState(false);
  const visible = ready && loaded?.scope === scope && loaded?.binding === binding;
  // 每次 scope/binding 改变立即隐藏旧视图；effect cleanup 和 guard 双重拒绝跨账号迟到响应。
  useEffect(() => {
    if (!ready) return;
    let live = true;
    setError(''); setBusy(false); setData(null); setLoaded(null); setPreferences(null);
    void Promise.all([api.notificationList({}), api.notificationPreferences({})]).then(([page, prefs]) => {
      if (live && latest.current.ready && latest.current.scope === scope && latest.current.binding === binding) {
        setData(page); setPreferences(prefs); setLoaded({ scope, binding });
      }
    }).catch(() => { if (live) setError('通知暂时无法读取，请重试。'); });
    return () => { live = false; };
  }, [api, ready, scope, binding, reload]);

  async function perform(operation: (check: () => void) => Promise<void>) {
    if (!visible || busy) return;
    const ownerCheck = account.guard(), captured = latest.current;
    const check = () => {
      ownerCheck();
      if (latest.current.binding !== captured.binding || latest.current.scope !== captured.scope || !latest.current.ready) throw Error('IDENTITY_CHANGED');
    };
    setBusy(true); setError('');
    try { await operation(check); }
    catch {
      if (latest.current.binding === captured.binding && latest.current.scope === captured.scope && latest.current.ready) setError('操作未完成，请重试。开启收藏通知需要成功读取完整目录。');
    } finally { if (latest.current.binding === captured.binding && latest.current.scope === captured.scope) setBusy(false); }
  }
  const read = (id?: string) => perform(async check => {
    await api.notificationRead({ body: id ? { id } : {} }); check();
    const page = await api.notificationList({}); check(); setData(page);
  });
  return <section className="space-y-6" aria-labelledby="notifications-title">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 id="notifications-title">站内通知</h2><p className="text-kumo-subtle">{visible && data ? `${data.unread} 条未读` : '正在读取通知…'}</p></div>
      <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={() => setReload(n => n + 1)}>刷新</Button><Button variant="outline" disabled={!visible || busy || !data?.unread} onClick={() => void read()}>全部标为已读</Button></div>
    </div>
    <p className="text-sm text-kumo-subtle">进入通知页或账号概览时检查更新。通知最多保留 90 天、1000 条；没有邮件或推送。网络上传失败只保留在当前设备的存档提醒中。</p>
    {error && <p role="alert">{error}</p>}
    {visible && preferences && <fieldset disabled={busy} className="flex flex-wrap gap-4"><legend className="font-medium mb-2">通知分类</legend>{(Object.keys(categories) as NotificationCategory[]).map(key => <label className="flex items-center gap-2" key={key}><input type="checkbox" checked={preferences[key]} onChange={event => {
      const enabled = event.target.checked;
      const previous = preferences;
      setPreferences({ ...previous, [key]: enabled });
      void perform(async check => {
        try {
          const result = await api.notificationPreferenceSet({ body: { category: key, enabled } }); check(); setPreferences(result);
        } catch (error) { check(); setPreferences(previous); throw error; }
      });
    }} />{categories[key]}</label>)}<p className="text-sm text-kumo-subtle w-full">关闭后保留旧通知。重新开启收藏更新从当前目录开始，不补发关闭期间的版本。</p></fieldset>}
    {visible && data && <>
      {!data.catalogAvailable && <p role="status">完整目录暂不可用；作品更新的基线尚未推进，请稍后刷新重试。</p>}
      {!data.items.length && <div className="empty-state"><h3>暂无通知</h3><p>收藏作品的后续新版本、分享审核结果和服务器已知的存档问题会显示在这里。</p></div>}
      <div className="space-y-3">{data.items.map(item => <Card key={item.id}><CardHeader><CardTitle>{item.readAt === null && <span className="text-kumo-link">未读 · </span>}{events[item.eventType] ?? categories[item.category]}</CardTitle><p className="text-sm text-kumo-subtle">{new Date(item.createdAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}（北京时间）</p></CardHeader><CardContent className="space-y-3">
        {item.work ? <p>{item.work.title}{item.versions.length > 0 && ` · ${item.versions.map(version => `版本 ${version.number}：${version.title}`).join('、')}`}</p> : item.category !== 'quota' && <p className="text-kumo-subtle">对象已失效或当前浏览范围不可见。</p>}
        <div className="flex flex-wrap gap-2">{item.href && <Button asChild variant="outline"><Link to={item.href}>查看{item.category === 'updates' ? '作品' : item.category === 'moderation' ? '分享' : '存档'}</Link></Button>}{item.readAt === null && <Button variant="ghost" disabled={busy} onClick={() => void read(item.id)}>标为已读</Button>}</div>
      </CardContent></Card>)}</div>
      {data.next && <Button variant="outline" disabled={busy} onClick={() => void perform(async check => {
        const next = await api.notificationList({ query: { cursor: data.next! } }); check();
        setData(current => current ? { ...next, items: [...current.items, ...next.items.filter(item => !current.items.some(old => old.id === item.id))] } : next);
      })}>加载更多</Button>}
    </>}
  </section>;
}
