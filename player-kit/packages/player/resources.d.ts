export type Engine = 'ONS' | 'Artemis' | 'Tyrano' | 'RenPy';
export type Mode = 'demand' | 'background' | 'complete';
export interface VersionRef { versionId: string }
export interface ObjectRef { sha256: string; bytes: number }
export interface Entry extends VersionRef {
  id: string;
  title: string;
  engine: string;
  runtimeKind?: Exclude<Engine, 'ONS'>;
  engineFiles?: Record<string,string>;
  packageFiles?: Record<string,string>;
  mount?: string | null;
  extraMount?: string;
  legacyDirectory?: string | null;
  sourceImport?: string;
}
export interface Registration {
  entry: Entry;
  manifest: ObjectRef;
  manifestOrigin: string;
  inventorySha256: string;
  engineReleaseId: string;
  saveCompatibilityId: string;
  sharedEngine?: boolean;
  startupPaths?: readonly string[];
  firstFrameHints?: Readonly<VersionRef & {manifestSha256:string;kernels:readonly ('chromium'|'firefox'|'webkit')[];digests:readonly string[]}>;
}
export interface Launch extends VersionRef {
  profileKey: string;
  manifestSha256: string;
  expiresAt: string;
}
export type Resolved = Registration & Pick<Launch,'versionId'|'profileKey'|'expiresAt'>;
export interface Catalog {
  resolve(ref: Readonly<VersionRef>,signal: AbortSignal): Promise<Launch>;
  readManifest(version: Resolved,signal: AbortSignal): Promise<Uint8Array>;
}
export interface ObjectLocator {
  locate(asset: ObjectRef): string | URL;
}
export interface ReaderPolicy {
  assetOrigins: readonly string[];
  versions: readonly Registration[];
  cache?: boolean;
}
export type Notice =
  | {type:'progress';phase:'cache'|'engine';bytes:number;total:number|null}
  | {type:'error';scope:'background'|'foreground'|'save'|'cache';code:string;retryable:boolean};
export interface Source {
  policy: ReaderPolicy;
  catalog: Catalog;
  objects: ObjectLocator;
  mode?: Mode;
}
export interface ReaderOptions extends Source {
  ref: VersionRef;
  signal?: AbortSignal;
  progress?(e: Notice): void;
}
export interface Reader {
  resumePreload(): Promise<void>;
  read(path: string, range: {offset:number;length:number},signal?: AbortSignal): Promise<Uint8Array>;
  close(): void;
}
export function openReader(options: ReaderOptions): Promise<Reader>;
export function parseLaunch(raw: unknown,ref: VersionRef,policy: ReaderPolicy): Resolved;
