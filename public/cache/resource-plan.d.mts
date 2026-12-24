import type {CasManifest} from '../player/cas-resources.mjs';
import type {ResourcePlan} from './resource-session.mjs';
export function createResourcePlan(manifest:CasManifest,entry:{id:string;versionId:string},options?:{sharedEngine?:boolean}):Promise<ResourcePlan>;
