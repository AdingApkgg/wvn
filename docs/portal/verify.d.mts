import type { StaticItem } from "../../player-kit/packages/player/index"
export function loadCatalog(signal: AbortSignal): Promise<{ items: readonly StaticItem[]; selected: string }>
