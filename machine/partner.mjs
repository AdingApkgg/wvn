import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createStaticCatalog } from "../player-kit/packages/player/src/static-catalog.mjs";
import { fail } from "./contract.mjs";

const official = "https://wg.saop.cc/assets/wvn-player/catalog/v1/catalog.json";
export async function partnerReader(env) {
  const config = {
    public: {
      catalogUrl: official,
      assetOrigins: ["https://wvn-s3-zi0.saop.cc"],
      publicKey: JSON.parse(
        await readFile(
          new URL("../player-kit/catalog-public.jwk", import.meta.url),
        ),
      ),
    },
    staging: {
      catalogUrl: `${env.api}/catalog/v1/catalog.json`,
      assetOrigins: [env.assets],
      publicKey: JSON.parse(await readFile(join(env.root, "public.jwk"))),
    },
  };
  let cache,
    until = 0;
  async function load(key) {
    if (key === "public" && cache && until > Date.now()) return cache;
    const current = createStaticCatalog({
      ...config[key],
      signal: AbortSignal.timeout(12000),
    });
    if (key === "public") {
      cache = current;
      until = Date.now() + 60000;
      current.catch(() => {
        if (cache === current) cache = null;
      });
    }
    return current;
  }
  return async (tool, p) => {
    const c = await load(p.catalog).catch((e) => {
      if (e.code === "CATALOG_SIGNATURE") fail("INVALID_SIGNATURE", 502);
      if (e.message === "CATALOG_HTTP_429") fail("UPSTREAM_LIMIT", 429);
      if (e.message === "CATALOG_HTTP_503") fail("UPSTREAM_UNAVAILABLE", 503);
      fail("CATALOG_UNAVAILABLE", 502);
    });
    const info = {
      catalog: p.catalog,
      catalogUrl: config[p.catalog].catalogUrl,
      generatedAt: c.generatedAt,
      assetOrigins: c.origins,
      format: "wvn-static-catalog-v1",
    };
    if (tool === "wg_capabilities")
      return {
        ...info,
        count: c.items.length,
        engines: [...new Set(c.items.map((x) => x.engine))],
      };
    const { catalog, offset, limit, q, ...query } = p;
    const rows =
      tool === "wg_resolve_work"
        ? c.findAll(query)
        : c.items.filter(
            (row) =>
              !q ||
              [
                row.title,
                row.editionLabel,
                row.workId,
                row.versionId,
                row.externalIds?.vndb,
                row.externalIds?.bangumi,
              ].some((s) => s?.toLowerCase().includes(q.toLowerCase())),
          );
    const items = rows
      .slice(offset, offset + limit)
      .map(
        ({ workId, versionId, title, engine, externalIds, editionLabel }) => ({
          workId,
          versionId,
          title,
          engine,
          externalIds,
          editionLabel,
        }),
      );
    return { ...info, total: rows.length, offset, items };
  };
}
