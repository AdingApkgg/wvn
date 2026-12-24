import type {ResourcePlan} from '../cache/resource-session.mjs';
export type * from '../cache/resource-session.mjs';
export function createOnsResourcePlan(pilot:{id:string;versionId:string;engine:string},manifest:unknown,origin:string,release?:unknown,casManifest?:unknown):Promise<ResourcePlan>;
export {createResourceSession as createOnsResourceSession,openResourceCacheStore,clearResourceCache as clearOnsResourceCache} from '../cache/resource-session.mjs';
