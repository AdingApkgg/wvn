import type { WorkCounts } from "../accounts/work-stats.server.ts";

export type RankingMetric = keyof WorkCounts;
export const RANKING_PAGE_SIZE = 20;

export function rankingMetric(value: string | null): RankingMetric {
  return value === "likes" || value === "favorites" ? value : "reads";
}

export function rankingUrl(metric: RankingMetric, page = 1) {
  const params = new URLSearchParams();
  if (metric !== "reads") params.set("by", metric);
  if (page > 1) params.set("page", String(page));
  return "/rankings" + (params.size ? "?" + params : "");
}

// 先移除不可见作品和零分作品，再计算排名与页数。同分保留目录顺序。
export function rankWorks<T extends { restricted: boolean; counts: WorkCounts }>(
  works: readonly T[], metric: RankingMetric, pageParam: string | null, allowRestricted: boolean,
) {
  const sorted = works
    .filter(work => (allowRestricted || !work.restricted) && work.counts[metric] > 0)
    .sort((a, b) => b.counts[metric] - a.counts[metric]);
  const pages = Math.max(1, Math.ceil(sorted.length / RANKING_PAGE_SIZE));
  const requested = pageParam && /^[1-9]\d*$/.test(pageParam) ? Number(pageParam) : 1;
  const page = Math.min(requested, pages);
  const offset = (page - 1) * RANKING_PAGE_SIZE;
  return {
    total: sorted.length, pages, page, offset,
    items: sorted.slice(offset, offset + RANKING_PAGE_SIZE),
  };
}
