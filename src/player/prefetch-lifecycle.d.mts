import type {ResourceSession} from '../../public/cache/resource-session.mjs';
export function bindPrefetchLifecycle(session:Pick<ResourceSession,'pausePrefetch'|'resumePrefetch'>,options?:{page?:Document;signal?:AbortSignal;isPaused?:()=>boolean}):()=>void;
