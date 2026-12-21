import type {Engine, ReaderPolicy, Source, VersionRef, Notice} from './resources.js';
import type {Revision,CloudPort,CloudConflict,SaveOutcome} from './saves.js';
export {openReader,parseLaunch} from './resources.js';
export {validateSnapshot,snapshotDigest,openLocalSaves} from './saves.js';
export type * from './resources.js';
export type * from './saves.js';
export type PlayerState = 'idle'|'preparing'|'prepared'|'starting'|'playing'|'ended'|'closing'|'failed'|'closed';
export interface PlayerOptions extends Source {
  policy:ReaderPolicy & {runtimeBase:string};
  cloud?:CloudPort;
  /** false 仅关闭已校准的首帧预取，不影响必需资源或后台下载。 */
  firstFrameHints?:boolean;
  /** background 模式下是否在收到 started 后立即自动启动后台预载，默认 true。设为 false 后由宿主在首帧稳定后调用 resumePreload()。 */
  autoPreload?:boolean;
}
export type PlayerEvent = Notice
  | {type:'state';state:PlayerState}
  /** 未完成的沙箱资源请求数，不含后台预载。 */
  | {type:'resource-activity';active:number}
  | {type:'ended';engine:Exclude<Engine,'Tyrano'>;versionId:string;exitCode?:number}
  | {type:'started';engine:Engine;versionId:string}
  | {type:'conflict';target:'cloud';conflict:CloudConflict}
  | {type:'saved';target:'local'|'cloud';revisionId:string};
export interface Player {
  readonly state: PlayerState;
  prepare(ref:VersionRef,signal?:AbortSignal):Promise<{engine:Engine;needsPlayerName:boolean;cloud?:SaveOutcome}>;
  start(input?:{playerName?:string}):Promise<void>;
  onEvent(callback:(event:PlayerEvent)=>void):()=>void;
  resumePreload():Promise<void>;
  menu():void;
  flushSaves():Promise<SaveOutcome>;
  resolveCloud(conflict:CloudConflict,choice:'local'|'cloud'):Promise<SaveOutcome>;
  history():Promise<Revision[]>;
  restoreLocal(id:string):Promise<void>;
  close(options?:{localOnly?:boolean}):Promise<{closed:true}|{closed:false;reason:'failed'|'conflict'|'pending'}>;
}
export function createPlayer(container: HTMLElement,options:PlayerOptions):Player;

export interface StaticCatalogOptions {
  catalogUrl: string | URL;
  assetOrigins: readonly string[];
  publicKey?: JsonWebKey;
  sha256?: string;
  signal?: AbortSignal;
  profileKey?: string;
  resolveLaunch?: import('./resources.js').Catalog['resolve'];
  runtimeBase?: string;
  mode?: import('./resources.js').Mode;
  cache?: boolean;
}
export interface StaticItem {
  readonly versionId: string;
  readonly title: string;
  readonly engine: Engine;
  readonly workId: string;
  readonly editionLabel?: string;
  readonly externalIds?: Readonly<{vndb?:string;bangumi?:string}>;
}
export type StaticQuery = Partial<Record<'versionId'|'workId'|'vndb'|'bangumi',string>>;
export interface StaticCatalog {
  readonly generatedAt: string;
  readonly items: readonly StaticItem[];
  readonly origins: readonly string[];
  readonly source: PlayerOptions;
  forOrigin(origin:string): PlayerOptions;
  findAll(query: StaticQuery): StaticItem[];
  find(query: StaticQuery): StaticItem | undefined;
}
export function createStaticCatalog(options: StaticCatalogOptions): Promise<StaticCatalog>;

export interface PublicSaveCard {
  id:string; workId:string; versionId:string; title:string; description:string;
  progress:string; spoiler:boolean; bytes:number; url:string;
}
export function createPublicSaves(origin:string): {
  get(shareId:string,options?:{signal?:AbortSignal}):Promise<PublicSaveCard>;
  list(workId:string,options?:{versionId?:string;cursor?:string;signal?:AbortSignal}):Promise<{items:PublicSaveCard[];next:string|null}>;
};
export function readPublicSaveFile(input:{origin:string;sha256:string;bytes:number;signal?:AbortSignal}):Promise<Uint8Array>;
