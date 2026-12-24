import { Selection } from "../components/motion-system";
import { BookOpenIcon, BookmarkIcon, HeartIcon } from "@phosphor-icons/react";
import { useLoaderData, useLocation } from "react-router";
import { loadRankings } from "../analytics/rankings.server.ts";
import { getStore } from "../server/runtime.ts";
import { brand } from "../brand";
import { CoverImage, CoverPlaceholder } from "../components/cover-artwork";
import { IntentLink as Link } from "../components/intent-link";
import { Button } from "../components/ui/button";
import { useContentAccess } from "../content/client";
import { restrictedAllowed } from "../content/policy";
import { rankingMetric, rankingUrl, rankWorks, type RankingMetric } from "../lib/rankings";
import "./rankings.css";

const boards = {
  reads: { label: "阅读", icon: BookOpenIcon, note: "按累计阅读次数排序。同一浏览器在 30 分钟内多次启动同一作品只计一次。" },
  likes: { label: "点赞", icon: HeartIcon, note: "按当前点赞人数排序。取消点赞后不再计入。" },
  favorites: { label: "收藏", icon: BookmarkIcon, note: "按当前收藏人数排序。取消收藏后不再计入。" },
};
const metrics = Object.keys(boards) as RankingMetric[];

export function meta() {
  return [{ title: "作品排行榜 · " + brand.title },
    { name: "description", content: "按阅读、点赞和收藏排名，发现受欢迎的视觉小说。" }];
}

export async function loader({ request }: { request: Request }) {
  return { works: await loadRankings(request, getStore()) };
}

type RankedWork = NonNullable<Awaited<ReturnType<typeof loadRankings>>>[number];

function RankingEntry({ work, rank, metric }: { work: RankedWork; rank: number; metric: RankingMetric }) {
  const { label, icon: Icon } = boards[metric];
  return (
    <li className={rank <= 3 ? "rank-item rank-leader" : "rank-item"} data-rank={rank}>
      <Link className="rank-link" to={work.url}>
        <span className="rank-position" aria-label={`第 ${rank} 名`}>{String(rank).padStart(2, "0")}</span>
        <span className="rank-art">
          {work.cover ? <CoverImage key={work.cover.url} cover={work.cover} /> : <CoverPlaceholder status={work.coverStatus} />}
        </span>
        <span className="rank-info">
          <strong title={work.title}>{work.title}</strong>
          <span className="rank-details">
            {work.labels.map(text => <span className="rank-label" key={text}>{text}</span>)}
            <span className="rank-edition">{[work.engines.join(" / "), work.languages.join(" / ")].filter(Boolean).join(" · ")}</span>
          </span>
        </span>
        <span className="rank-score">
          <Icon aria-hidden="true" size={17} /><span className="sr-only">{label} </span>
          {work.counts[metric].toLocaleString("zh-CN")}
        </span>
      </Link>
    </li>
  );
}

export default function Rankings() {
  const { works } = useLoaderData<typeof loader>();
  const viewer = useContentAccess();
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const metric = rankingMetric(params.get("by"));
  const { label, note } = boards[metric];
  // 登录失效或切回公共浏览时立即隐藏受限作品，连同排名和上榜总数一起重算。
  const { items, total, page, pages, offset } = rankWorks(
    works ?? [], metric, params.get("page"), !viewer.enabled || restrictedAllowed(viewer.access),
  );

  return (
    <main className="container rankings-page">
      <header className="rankings-heading">
        <div><h1>作品排行榜</h1><Link className="community-shortcut" to="/community?tab=readers">查看用户贡献榜 →</Link></div>
        <nav aria-label="榜单类型" className="ranking-switch">
          {metrics.map(key => {
            const Icon = boards[key].icon;
            return (
              <Link key={key} to={rankingUrl(key)} aria-current={key === metric ? "page" : undefined}>
                {key === metric && <Selection id="rank-type" />}<Icon size={18} aria-hidden="true" />{boards[key].label}榜
              </Link>
            );
          })}
        </nav>
      </header>
      <div className="rankings-note">
        <p>{note}同分按目录顺序排列。</p>
        {works && <span aria-live="polite">{total} 部上榜</span>}
      </div>

      {!works ? (
        <section className="rank-message" role="status">
          <h2>暂时无法读取排行</h2>
          <Button asChild><a href={"/rankings" + search}>重新加载</a></Button>
        </section>
      ) : !total ? (
        <section className="rank-message">
          <h2>暂无{label}记录</h2>
          <Button asChild variant="outline"><Link to="/">去发现作品</Link></Button>
        </section>
      ) : (
        <>
          <ol className="rank-list" start={offset + 1} aria-label={label + "榜"}>
            {items.map((work, i) => (
              <RankingEntry key={work.id} work={work} rank={offset + i + 1} metric={metric} />
            ))}
          </ol>
          {pages > 1 && (
            <nav aria-label="排行榜分页" className="rank-pagination">
              {page > 1 ? <Link to={rankingUrl(metric, page - 1)}>上一页</Link> : <span aria-disabled="true">上一页</span>}
              <span>第 {page} / {pages} 页</span>
              {page < pages ? <Link to={rankingUrl(metric, page + 1)}>下一页</Link> : <span aria-disabled="true">下一页</span>}
            </nav>
          )}
        </>
      )}
    </main>
  );
}
