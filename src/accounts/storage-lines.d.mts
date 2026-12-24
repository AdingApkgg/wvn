import type {CdnLine,CdnConfig} from '../../public/cache/cdn.mjs';
export type StorageSource={id:string;name:string;provider:'b2'|'oss'|'s3'|'custom';bucket:string;region:string;endpoint:string;objectPath:string};
export type DeliveryLine=CdnLine&{storeId:string;kind:'direct'|'cdn'};
export type DeliverySettings={revision:number;defaultId:string;stores:StorageSource[];lines:DeliveryLine[]};
export type CredentialChange={id:string;keyId:string;secret:string}|{id:string;clear:true};
export function lineTemplate(line:DeliveryLine,store:StorageSource|undefined):string;
export function playerLines(settings:DeliverySettings):CdnConfig;
export function normalizeSettings(input:unknown):DeliverySettings;
