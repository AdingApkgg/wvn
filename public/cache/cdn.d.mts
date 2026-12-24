export interface CdnLine {id:string; name:string; template:string; match:string; enabled:boolean; signed?:'oss-hk'}
export interface CdnConfig {revision:number; defaultId:string; lines:CdnLine[]}
export const initialCdnConfig:CdnConfig;
export function normalizeCdnConfig(value:unknown):CdnConfig;
export function enabledCdnConfig(value:unknown):CdnConfig;
export function createCdnRouter(config:CdnConfig,preferred?:string,fetcher?:typeof fetch):{
  readonly id:string; readonly isPrimary:boolean;
  select(id:string):void; resolve(input:string):string; fetch:(url:string,init?:RequestInit)=>Promise<Response>
};
