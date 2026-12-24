import { contentGateEnabled, getContentAccess } from "../content/access.server.ts";
import { projectWork } from "../content/policy.ts";
import { workContentLabels } from "../content/version-label.ts";
import type { Store } from "../server/store.ts";
import { projectWorkCounts } from "./projection.server.ts";

export async function loadRankings(request: Request, store: Pick<Store, "list">) {
  const access = contentGateEnabled() ? await getContentAccess(request) : null;
  const items = (await store.list()).flatMap(work => {
    if (!work.versions.length) return [];
    const visible = access ? projectWork(work, access) : work;
    if (!visible) return [];
    return [{
      id: visible.id, title: visible.title, url: visible.url,
      labels: workContentLabels(visible.versions),
      engines: [...new Set(visible.versions.map(version => version.engine))],
      languages: [...new Set(visible.versions.map(version => version.language?.trim())
        .filter(language => language && language !== "未标注"))],
      restricted: visible.classification?.pageSuitability === "nsfw",
      cover: visible.metadata?.cover ?? null, coverStatus: visible.coverStatus,
    }];
  });
  const counts = await projectWorkCounts(items.map(work => work.id), request);
  if (!counts) return null;
  return items.map(work => ({ ...work, counts: counts[work.id] }));
}
