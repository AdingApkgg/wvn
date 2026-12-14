import { createStaticCatalog } from "../../player-kit/packages/player/src/static-catalog.mjs"
import { catalogOptions, versionId } from "../../player-kit/connect/starter/config.mjs"

export async function loadCatalog(signal) {
  const catalog = await createStaticCatalog({ ...catalogOptions, signal })
  if (!catalog.items.length) throw Error("EMPTY_CATALOG")
  const selected = catalog.find({ versionId })?.versionId ?? catalog.items[0].versionId
  return { items: catalog.items, selected }
}
