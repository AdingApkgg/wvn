import type { CasManifest, CasRow } from './cas-resources.mjs';

export const casOrigin: 'https://wvn-s3-zi0.saop.cc';
export const PACK_MANIFEST_FORMAT: 'wvn-pack-manifest-v1';
export const DEFAULT_PAGE_BYTES: number;
export const DEFAULT_SMALL_FILE_MAX_BYTES: number;
export const DEFAULT_BOOT_PACK_MAX_BYTES: number;
export const DEFAULT_STREAM_PACK_MAX_BYTES: number;
export const MAX_PACK_BYTES: number;
export const MIN_PAGE_BYTES: number;
export const MAX_PAGE_BYTES: number;
export const MAX_PACKS: number;
export const MAX_ENTRIES: number;
export const MAX_MANIFEST_BYTES: number;
export const EMPTY_SHA256: string;

export type PackKind = 'boot' | 'stream';
export type PackDescriptor = {
  readonly id: string;
  readonly kind: PackKind;
  readonly sha256: string;
  readonly bytes: number;
  readonly url: string;
  readonly pageBytes: number;
  readonly pageHashes: readonly string[];
};
export type PackEntry = {
  readonly path: string;
  readonly contentType: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly lazyload: boolean;
  readonly packIndex?: number;
  readonly packId?: string;
  readonly offset?: number;
};
export type PackPointer = {
  schema: 1;
  delivery: 'cas-pack';
  pilot: string;
  versionId: string;
  inventorySha256: string;
  resourceOrigin: string;
  packManifest: {
    sha256: string;
    bytes: number;
    url: string;
    pageBytes: number;
    smallFileMaxBytes: number;
    packCount: number;
    entryCount: number;
  };
  engineResources: { id: string; files: CasRow[] };
};
export type ValidatedPackManifest = {
  readonly schema: 1;
  readonly format: 'wvn-pack-manifest-v1';
  readonly pilot: string;
  readonly versionId: string;
  readonly inventorySha256: string;
  readonly resourceOrigin: 'https://wvn-s3-zi0.saop.cc';
  readonly pageBytes: number;
  readonly smallFileMaxBytes: number;
  readonly mimeTable: readonly string[];
  readonly packs: readonly PackDescriptor[];
  readonly entries: readonly PackEntry[];
  readonly engineResources: { readonly id: string; readonly files: readonly CasRow[] };
  readonly ons?: {
    readonly pilot: string;
    readonly title: string;
    readonly versionId: string;
    readonly engine: string;
    readonly gamedir: '/game';
    readonly savedir: '/save';
    readonly args: readonly [];
  };
};
export type PageSpan = {
  pageIndex: number;
  pageStart: number;
  pageEnd: number;
  pageLength: number;
  sliceStart: number;
  sliceEnd: number;
  destOffset: number;
  copyLength: number;
};
export function validatePackPointer(pointer: unknown, entry: { id: string; versionId: string }): PackPointer;
export function validatePackManifest(manifest: unknown, expected?: { pilot: string; versionId: string; inventorySha256: string; pageBytes?: number; smallFileMaxBytes?: number; packCount?: number; entryCount?: number }): ValidatedPackManifest;
export function hydrateCasManifestFromPack(validated: ValidatedPackManifest, manifestSha256?: string): CasManifest;
export function loadPackManifest(pointer: PackPointer, entry: { id: string; versionId: string }, options?: { fetcher?: typeof fetch; signal?: AbortSignal }): Promise<CasManifest>;
export function computePageSpans(offset: number, bytes: number, pageBytes: number, packBytes: number): PageSpan[];
export function parseStrictContentRange(header: string | null | undefined, expectedStart: number, expectedEnd: number, expectedTotal: number): { start: number; end: number; total: number; length: number } | null;
