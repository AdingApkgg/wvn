export interface SaveKey {
  profileKey:string;
  versionId:string;
  pilotId:string;
  engineReleaseId:string;
  saveCompatibilityId:string;
}
export interface Snapshot {
  schema:1;
  pilot:string;
  files:{path:string;data:Uint8Array;mtime?:number}[];
}
export interface Revision {
  id:string;
  pilot:string;
  revision:number;
  digest:string;
  reason:'engine'|'restore';
  createdAt:string;
  bytes:number;
}
export type StoredSnapshot = Revision & {snapshot:Snapshot;bytesHeld:number};
export interface LocalSaves {
  close():void;
  read():Promise<StoredSnapshot|null>;
  history():Promise<Revision[]>;
  commit(base:number,snapshot:Snapshot,checkCurrent?:()=>void):Promise<StoredSnapshot>;
  importSnapshot(base:number,snapshot:Snapshot,checkCurrent?:()=>void):Promise<StoredSnapshot>;
  restore(base:number,id:string,checkCurrent?:()=>void):Promise<StoredSnapshot>;
}
export function validateSnapshot(input:unknown,key:Pick<SaveKey,'pilotId'>):Snapshot;
export function snapshotDigest(snapshot:Snapshot):Promise<string>;
export function partition(key:SaveKey):string;
export function openLocalSaves(key:SaveKey):Promise<LocalSaves>;

export type CloudCursor = Readonly<{
  partition:string;
  head:string|null;
  generation:number;
  digest:string|null;
}>;
export type CloudCommit = Readonly<{
  expected:CloudCursor;
  captureId:string;
  digest:string;
  snapshot:Snapshot;
}>;
export type CloudAck =
  | {status:'committed';cursor:CloudCursor}
  | {status:'conflict';current:CloudCursor};
export interface CloudPort {
  head(key:Readonly<SaveKey>,signal:AbortSignal):Promise<CloudCursor>;
  read(key:Readonly<SaveKey>,id:string,signal:AbortSignal):Promise<{cursor:CloudCursor;snapshot:Snapshot}>;
  commit(key:Readonly<SaveKey>,input:CloudCommit,signal:AbortSignal):Promise<CloudAck>;
}
export type CloudConflict = Readonly<{
  status:'conflict';
  code:'CLOUD_CONFLICT';
  localId:string|null;
  current:CloudCursor;
}>;
export type SaveOutcome =
  | {status:'unchanged'|'local-only'}
  | {status:'synced'|'restored';revisionId:string}
  | {status:'pending';code:'CLOUD_UNAVAILABLE'}
  | CloudConflict;
