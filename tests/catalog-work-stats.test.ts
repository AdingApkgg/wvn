import assert from 'node:assert/strict';
import test from 'node:test';
import { configurePublicProjection } from '../src/accounts/public-projection.server.ts';
import { projectWorkCounts } from '../src/analytics/projection.server.ts';
import { cacheContentAccess } from '../src/content/access.server.ts';
import { createContentFetch } from '../src/content/http.server.ts';
import { PUBLIC_CONTENT_ACCESS } from '../src/content/policy.ts';
import { loadCatalog } from '../src/search/runtime.server.ts';
import type { Store } from '../src/server/store.ts';
import { shareHttpFixture } from './helpers/share-http.ts';

test('首页统计在第 101 部起分批，保留权限过滤和接口上限', async () => {
  const f = await shareHttpFixture();
  const origin = 'https://accounts.wg.test';
  const previous = process.env.WG_SHARE_ACCOUNT_ORIGIN;
  process.env.WG_SHARE_ACCOUNT_ORIGIN = origin;
  try {
    const works = Array.from({ length: 201 }, (_, index) => {
      const n = index + 1;
      return {
        id: 'v' + n, title: 'Story ' + n, url: '/' + n + '/',
        classification: { pageSuitability: n <= 84 ? 'sfw' : 'nsfw' },
        versions: [{ ...f.catalog[0].versions[0], id: 'build-' + n, url: '/' + n + '/1/' }],
      };
    });
    f.catalog.splice(0, f.catalog.length, ...works);
    await f.service.db.prepare('INSERT INTO wg_work_counts(work_id,reads) VALUES ($1,$2)').run('v101', 123);
    const ids = works.map(work => work.id);
    const oversize = await f.api('/api/public/work-stats?ids=' + ids.slice(0, 101).join(','));
    assert.equal(oversize.status, 400);
    assert.equal((await oversize.json()).code, 'STATS_INVALID');

    let visible = works.slice(0, 101);
    const store = { list: async () => visible } as unknown as Store;
    const batches: number[] = [];
    const fetchStats = createContentFetch(async request => {
      batches.push(new URL(request.url).searchParams.get('ids')!.split(',').length);
      return f.service.app.fetch(request);
    }, store, { enabled: true });
    configurePublicProjection(origin, fetchStats);
    const env = { WG_CONTENT_GATE: '1' };
    const guest = await loadCatalog(new Request(origin), store, env);
    assert.equal(guest.total, 84);
    assert.deepEqual(Object.keys((await guest.deferredCounts)!), ids.slice(0, 84));
    assert.deepEqual(batches.splice(0), [84]);

    const viewer = new Request(origin);
    cacheContentAccess(viewer, Promise.resolve({
      ...PUBLIC_CONTENT_ACCESS, authenticated: true, eligibility: 'qualified' as const,
      displayMode: 'restricted' as const, canViewRestricted: true,
    }));
    const page = await loadCatalog(viewer, store, env);
    assert.equal(page.total, 101);
    const counts = await page.deferredCounts;
    assert.ok(counts, '首页应返回全部 101 部作品的统计');
    assert.deepEqual(Object.keys(counts), ids.slice(0, 101));
    assert.deepEqual(counts.v101, { reads: 123, likes: 0, favorites: 0 });
    assert.deepEqual(batches.splice(0), [100, 1]);

    // 第二批仅有一部受限作品。缺失时不能填 0 或复用上次请求的结果。
    visible = visible.map((work, index) => index < 100
      ? { ...work, classification: { pageSuitability: 'sfw' } } : work);
    assert.equal(await projectWorkCounts(ids.slice(0, 101)), null);
    assert.deepEqual(batches.splice(0), [100, 1]);
    visible = works;
    for (const [size, expected] of [[0, []], [100, [100]], [200, [100, 100]], [201, [100, 100, 1]]] as const) {
      assert.deepEqual(Object.keys((await projectWorkCounts(ids.slice(0, size), viewer))!), ids.slice(0, size));
      assert.deepEqual(batches.splice(0), expected);
    }
    assert.equal(await projectWorkCounts([...ids.slice(0, 100), ids[0]], viewer), null);
    assert.deepEqual(batches, []);
  } finally {
    if (previous === undefined) delete process.env.WG_SHARE_ACCOUNT_ORIGIN;
    else process.env.WG_SHARE_ACCOUNT_ORIGIN = previous;
    await f.close();
  }
});
