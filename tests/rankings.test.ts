import assert from "node:assert/strict";
import test from "node:test";
import { rankingMetric, rankingUrl, rankWorks } from "../src/lib/rankings.ts";
import { loadRankings } from "../src/analytics/rankings.server.ts";
import { configurePublicProjection } from "../src/accounts/public-projection.server.ts";
import { cacheContentAccess } from "../src/content/access.server.ts";
import { PUBLIC_CONTENT_ACCESS } from "../src/content/policy.ts";
import type { Store } from "../src/server/store.ts";

const row = (id: string, reads: number, likes = 0, favorites = 0, restricted = false) =>
  ({ id, restricted, counts: { reads, likes, favorites } });

test("三个榜按对应指标排序，同分不乱序，零分不入榜", () => {
  const list = [row("b4", 4, 1, 7), row("v4", 9, 2), row("v6", 4, 6, 3), row("v7", 0)];
  assert.deepEqual(rankWorks(list, "reads", null, true).items.map(w => w.id), ["v4", "b4", "v6"]);
  assert.deepEqual(rankWorks(list, "likes", null, true).items.map(w => w.id), ["v6", "v4", "b4"]);
  assert.deepEqual(rankWorks(list, "favorites", null, true).items.map(w => w.id), ["b4", "v6"]);
  assert.equal(list[0].id, "b4");
});

test("收回资格先重算排名再分页，非法页码和空列表均有有效页面", () => {
  const list = Array.from({ length: 20 }, (_, i) => row("v" + (i + 1), i + 1));
  list.push(row("v21", 100, 0, 0, true));
  const next = rankWorks(list, "reads", "2", true);
  assert.deepEqual([next.offset, next.total, next.items[0].id], [20, 21, "v1"]);
  const safe = rankWorks(list, "reads", "2", false);
  assert.deepEqual([safe.page, safe.pages, safe.total, safe.items[0].id], [1, 1, 20, "v20"]);
  assert.equal(rankWorks(list, "reads", "2.1", true).page, 1);
  assert.equal(rankWorks(list, "favorites", "999", true).total, 0);
  assert.equal(rankingMetric("__proto__"), "reads");
  assert.equal(rankingUrl("reads"), "/rankings");
  assert.equal(rankingUrl("likes", 2), "/rankings?by=likes&page=2");
});

test("只查询当前可见的已发布作品，区分统计失败与空榜", async () => {
  const original = process.env.WG_SHARE_ACCOUNT_ORIGIN;
  const gate = process.env.WG_CONTENT_GATE;
  const origin = "https://ranking.test";
  const works = ["sfw", "nsfw", "unknown", "sfw"].map((pageSuitability, i) => ({
    id: "v" + (i + 1), classification: { pageSuitability }, title: "Story " + i,
    versions: i === 3 ? [] : [{ engine: "ONS", language: "中文", classification: { sexualContent: "none", source: "manual:qa" } }],
    metadata: { cover: { url: "/media/unsafe.jpg" }, screenshots: [], warnings: [] },
  }));
  const store = { list: async () => works } as unknown as Pick<Store, "list">;
  const batches: string[][] = [];
  try {
    process.env.WG_CONTENT_GATE = "1";
    process.env.WG_SHARE_ACCOUNT_ORIGIN = origin;
    configurePublicProjection(origin, request => {
      const ids = new URL(request.url).searchParams.get("ids")!.split(",");
      batches.push(ids);
      return Response.json(Object.fromEntries(ids.map(id => [id, { reads: 1, favorites: 0, likes: 0 }])));
    });
    const guest = await loadRankings(new Request(origin), store);
    assert.deepEqual(guest?.map(w => w.id), ["v1"]);
    assert.equal(guest?.[0].cover, null);
    const viewer = new Request(origin);
    cacheContentAccess(viewer, Promise.resolve({ ...PUBLIC_CONTENT_ACCESS, authenticated: true,
      eligibility: "qualified" as const, displayMode: "restricted" as const, canViewRestricted: true }));
    const full = await loadRankings(viewer, store);
    assert.deepEqual(full?.map(w => w.id), ["v1", "v2"]);
    assert.deepEqual(batches, [["v1"], ["v1", "v2"]]);
    configurePublicProjection(origin, () => new Response(null, { status: 500 }));
    assert.equal(await loadRankings(viewer, store), null);
    assert.deepEqual(await loadRankings(viewer, { list: async () => [] }), []);
  } finally {
    if (original === undefined) delete process.env.WG_SHARE_ACCOUNT_ORIGIN;
    else process.env.WG_SHARE_ACCOUNT_ORIGIN = original;
    if (gate === undefined) delete process.env.WG_CONTENT_GATE;
    else process.env.WG_CONTENT_GATE = gate;
  }
});
