import { createHash } from 'node:crypto';
import type { BlobStore } from './blob-store.server.ts';
import { AccountError } from './errors.server.ts';
import { VerifiedCasBodies, versionKey, type CasVersion } from './cas-body-cache.server.ts';

const LIMIT = 32 * 1024 ** 2;
// 固定线上桶身份，仅从受保护的凭据文件读取原始 ID。
const BUCKET_ID_SHA256 = '7195f7be03ee8648350e2b022c3ec4110691107470390f5e2451b97e12701043';
const sha = (bytes: Uint8Array, algorithm = 'sha256') => createHash(algorithm).update(bytes).digest('hex');
type Options = { bucketId: string; bucketName: string; applicationKeyId: string; applicationKey: string; operationTimeoutMs?: number };
// 测试绑定单独传入，必须同时提供合成桶摘要与隔离请求函数。
type TestBinding = { bucketIdSha256: string; fetcher: typeof fetch };
type Authorization = { token: string; api: string; download: string; at: number };

/** Shared immutable save bytes. Ownership and snapshot references stay in the account database. */
export class B2CasBlobStore implements BlobStore {
  private authorization?: Promise<Authorization>;
  private authorizedAt = 0;
  private readonly writes = new Map<string, Promise<void>>();
  private readonly metadataFlights = new Map<string, Promise<CasVersion | null>>();
  private readonly bodyFlights = new Map<string, Promise<Buffer>>();
  private readonly bodies = new VerifiedCasBodies();
  private readonly fetcher: typeof fetch;
  private readonly options: Readonly<Options>;
  constructor(input: Options, fixture?: TestBinding) {
    const options = Object.freeze({ ...input });
    const { bucketId, bucketName, applicationKeyId, applicationKey, operationTimeoutMs } = options;
    const pin = fixture === undefined ? BUCKET_ID_SHA256 : fixture.bucketIdSha256;
    const fetcher = fixture === undefined ? fetch : fixture.fetcher;
    if ((fixture !== undefined && (typeof fetcher !== 'function' || fetcher === fetch)) ||
        (operationTimeoutMs !== undefined && (!Number.isSafeInteger(operationTimeoutMs) || operationTimeoutMs < 20_000 || operationTimeoutMs > 120_000)) ||
        typeof bucketId !== 'string' || !/^[a-f0-9]{24}$/.test(bucketId) || sha(Buffer.from(bucketId)) !== pin ||
        bucketName !== 'wvn-cas' || typeof applicationKeyId !== 'string' || !applicationKeyId ||
        typeof applicationKey !== 'string' || !applicationKey)
      throw new Error('Invalid B2 CAS storage configuration');
    this.options = options;
    this.fetcher = fetcher;
  }
  private key(owner: string, hash: string) {
    if (!/^[a-f0-9]{64}$/.test(owner) || !/^[a-f0-9]{64}$/.test(hash)) throw new AccountError();
    return hash + '.bin';
  }
  private providerURL(value: unknown, upload = false) {
    if (typeof value !== 'string') throw new AccountError(503, 'STORAGE_UNAVAILABLE');
    const u = new URL(value);
    const providerHost = /^[a-z0-9.-]+\.backblazeb2\.com$/.test(u.hostname) || (upload && /^pod-[a-z0-9-]+\.backblaze\.com$/.test(u.hostname));
    if (u.protocol !== 'https:' || !providerHost || u.username || u.password || (u.port && u.port !== '443') || u.hash)
      throw new AccountError(503, 'STORAGE_UNAVAILABLE');
    return u;
  }
  private async request(url: string | URL, init: RequestInit, signal: AbortSignal) {
    try {
      return await this.fetcher(url, { ...init, redirect: 'error', signal });
    } catch { throw new AccountError(503, 'STORAGE_UNAVAILABLE'); }
  }
  private async json(response: Response): Promise<any> {
    if (!response.ok) {
      if (response.status === 401) this.authorization = undefined;
      await response.body?.cancel().catch(() => {});
      throw new AccountError(503, 'STORAGE_UNAVAILABLE');
    }
    try { return await response.json(); }
    catch { throw new AccountError(503, 'STORAGE_UNAVAILABLE'); }
  }
  private auth(signal: AbortSignal) {
    if (Date.now() - this.authorizedAt > 20 * 60 * 60 * 1000) this.authorization = undefined;
    if (!this.authorization) {
      this.authorizedAt = Date.now();
      this.authorization = (async () => {
        const basic = Buffer.from(this.options.applicationKeyId + ':' + this.options.applicationKey).toString('base64');
        const d = await this.json(await this.request('https://api.backblazeb2.com/b2api/v4/b2_authorize_account',
          { headers: { Authorization: 'Basic ' + basic } }, signal));
        const api = d.apiInfo?.storageApi, allowed = api?.allowed;
        const ids = allowed?.buckets?.map((b: { id: string }) => b.id) ?? (allowed?.bucketId ? [allowed.bucketId] : []);
        if (typeof d.authorizationToken !== 'string' || !['readFiles', 'listFiles', 'writeFiles'].every(c => allowed?.capabilities?.includes(c)) ||
          api.s3ApiUrl !== 'https://s3.us-west-004.backblazeb2.com' || (allowed.namePrefix != null && allowed.namePrefix !== ''))
          throw new AccountError(503, 'STORAGE_UNAVAILABLE');
        if (!ids.includes(this.options.bucketId)) {
          // Account keys have no bucket list. Resolve only this site’s pinned bucket.
          if (ids.length || allowed.bucketId || !allowed.capabilities.includes('listBuckets') || !d.accountId)
            throw new AccountError(503, 'STORAGE_UNAVAILABLE');
          const result = await this.json(await this.request(new URL('/b2api/v4/b2_list_buckets', this.providerURL(api.apiUrl)), {
            method: 'POST', headers: { Authorization: d.authorizationToken, 'Content-Type': 'application/json' },
            body: JSON.stringify({accountId:d.accountId, bucketName:this.options.bucketName}),
          }, signal));
          if (!Array.isArray(result.buckets) || result.buckets.length !== 1 ||
              result.buckets[0]?.bucketId !== this.options.bucketId || result.buckets[0]?.bucketName !== this.options.bucketName)
            throw new AccountError(503, 'STORAGE_UNAVAILABLE');
        }
        return { token: d.authorizationToken, api: this.providerURL(api.apiUrl).origin,
          download: this.providerURL(api.downloadUrl).origin, at: this.authorizedAt };
      })().catch(error => { this.authorization = undefined; throw error; });
    }
    return this.authorization;
  }
  // Object storage has no local-disk reserve. Account quotas still apply in SaveStore.
  async free(): Promise<null> { await this.auth(AbortSignal.timeout(this.options.operationTimeoutMs ?? 20_000)); return null; }
  private async current(name: string, auth: Authorization, signal: AbortSignal): Promise<CasVersion | null> {
    const pending = this.metadataFlights.get(name); if (pending) return pending;
    const task = (async () => {
      const result = await this.json(await this.request(new URL('/b2api/v4/b2_list_file_names', auth.api), {
        method: 'POST', headers: { Authorization: auth.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ bucketId: this.options.bucketId, prefix: name, startFileName: name, maxFileCount: 1 }),
      }, signal));
      if (!Array.isArray(result.files) || result.files.length > 1) throw new AccountError(503, 'STORAGE_UNAVAILABLE');
      if (result.files.length === 0) return null;
      const file = result.files[0];
      if (!file || file.fileName !== name || file.bucketId !== this.options.bucketId || file.action !== 'upload' || typeof file.fileId !== 'string' || !file.fileId || file.fileId.length > 1024 ||
        !Number.isSafeInteger(file.contentLength) || file.contentLength < 0) throw new AccountError(503, 'STORAGE_UNAVAILABLE');
      if (file.contentLength > LIMIT) throw new AccountError(503, 'FILE_CORRUPT');
      const sha1 = typeof file.contentSha1 === 'string' && /^[a-f0-9]{40}$/i.test(file.contentSha1) ? file.contentSha1.toLowerCase() : null;
      if (sha1 === null && file.contentSha1 !== 'none' && file.contentSha1 != null) throw new AccountError(503, 'STORAGE_UNAVAILABLE');
      return { name, fileId: file.fileId, bytes: file.contentLength, sha1 };
    })();
    this.metadataFlights.set(name, task);
    try { return await task; } finally { if (this.metadataFlights.get(name) === task) this.metadataFlights.delete(name); }
  }
  private validate(bytes: Buffer, version: CasVersion) {
    if (bytes.length !== version.bytes || sha(bytes) !== version.name.slice(0, -4) || (version.sha1 !== null && sha(bytes, 'sha1') !== version.sha1))
      throw new AccountError(503, 'FILE_CORRUPT');
  }
  private exactURL(version: CasVersion, auth: Authorization) {
    const url = new URL('/b2api/v4/b2_download_file_by_id', auth.download); url.searchParams.set('fileId', version.fileId); return url;
  }
  private async body(url: URL, version: CasVersion, signal: AbortSignal, auth: Authorization) {
    const response = await this.request(url, { headers: { Authorization: auth.token } }, signal);
    if (!response.ok) {
      if (response.status === 401) this.authorization = undefined;
      await response.body?.cancel().catch(() => {}); throw new AccountError(503, 'STORAGE_UNAVAILABLE');
    }
    const declared = response.headers.get('Content-Length');
    if (declared !== null && (!Number.isSafeInteger(Number(declared)) || Number(declared) !== version.bytes)) {
      await response.body?.cancel().catch(() => {}); throw new AccountError(503, 'FILE_CORRUPT');
    }
    const reader = response.body?.getReader();
    if (!reader) throw new AccountError(503, 'FILE_CORRUPT');
    const parts: Uint8Array[] = []; let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        size += value.byteLength; if (size > LIMIT) throw new AccountError(503, 'FILE_CORRUPT'); parts.push(value);
      }
    } catch (error) { if (error instanceof AccountError) throw error; throw new AccountError(503, 'STORAGE_UNAVAILABLE'); }
    finally { await reader.cancel().catch(() => {}); }
    const bytes = Buffer.concat(parts);
    this.validate(bytes, version);
    return bytes;
  }
  private async verified(version: CasVersion, auth: Authorization, signal: AbortSignal) {
    const cached = this.bodies.get(version);
    if (cached) { this.validate(cached, version); return cached; }
    const key = versionKey(version);
    let task = this.bodyFlights.get(key);
    if (!task) {
      task = (async () => {
        // The game CDN can challenge non-browser clients. Read the exact B2 version
        // once per cache miss, without leaking save keys to an external CDN.
        const bytes = await this.body(this.exactURL(version, auth), version, signal, auth);
        this.bodies.put(version, bytes); return bytes;
      })();
      this.bodyFlights.set(key, task);
    }
    try { return Buffer.from(await task); }
    finally { if (this.bodyFlights.get(key) === task) this.bodyFlights.delete(key); }
  }
  async read(owner: string, hash: string) {
    const name = this.key(owner, hash), signal = AbortSignal.timeout(this.options.operationTimeoutMs ?? 20_000), auth = await this.auth(signal);
    const version = await this.current(name, auth, signal);
    if (!version) throw new AccountError(503, 'STORAGE_UNAVAILABLE');
    return this.verified(version, auth, signal);
  }
  async write(owner: string, hash: string, input: Uint8Array) {
    const name = this.key(owner, hash);
    if (input.byteLength > LIMIT || sha(input) !== hash) throw new AccountError(400, 'FILE_HASH_MISMATCH');
    const pending = this.writes.get(name); if (pending) return pending;
    const bytes = Buffer.from(input), task = this.writeObject(name, bytes);
    this.writes.set(name, task);
    try { await task; } finally { if (this.writes.get(name) === task) this.writes.delete(name); }
  }
  private async writeObject(name: string, bytes: Buffer) {
    // Account HTTP writes use the shared PostgreSQL account-API session lock.
    // Direct same-process adapter callers are also serialized by content key.
    const signal = AbortSignal.timeout(this.options.operationTimeoutMs ?? 20_000), auth = await this.auth(signal);
    const existing = await this.current(name, auth, signal);
    if (existing) {
      if (existing.bytes !== bytes.length || (existing.sha1 !== null && existing.sha1 !== sha(bytes, 'sha1'))) throw new AccountError(503, 'FILE_CORRUPT');
      if (!(await this.verified(existing, auth, signal)).equals(bytes)) throw new AccountError(503, 'FILE_CORRUPT');
      return;
    }
    const upload = await this.json(await this.request(new URL('/b2api/v4/b2_get_upload_url', auth.api), {
      method: 'POST', headers: { Authorization: auth.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ bucketId: this.options.bucketId }),
    }, signal));
    if (upload.bucketId !== this.options.bucketId || typeof upload.authorizationToken !== 'string') throw new AccountError(503, 'STORAGE_UNAVAILABLE');
    const digest = sha(bytes, 'sha1');
    const result = await this.json(await this.request(this.providerURL(upload.uploadUrl, true), {
      method: 'POST', headers: { Authorization: upload.authorizationToken, 'X-Bz-File-Name': encodeURIComponent(name),
        'X-Bz-Content-Sha1': digest, 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length) }, body: new Uint8Array(bytes),
    }, signal));
    if (result.bucketId !== this.options.bucketId || result.fileName !== name || result.contentLength !== bytes.length || result.contentSha1 !== digest ||
      typeof result.fileId !== 'string' || !result.fileId || result.fileId.length > 1024) throw new AccountError(503, 'FILE_CORRUPT');
    const version: CasVersion = { name, fileId: result.fileId, bytes: bytes.length, sha1: digest };
    const confirmed = await this.body(this.exactURL(version, auth), version, signal, auth);
    if (!confirmed.equals(bytes)) throw new AccountError(503, 'FILE_CORRUPT');
    this.bodies.put(version, confirmed);
  }
  async remove(owner: string, key: string) {
    if (!/^[a-f0-9]{64}$/.test(owner) || !/^(?:[a-f0-9]{64}\.bin|[a-f0-9-]{36}\.upload)$/.test(key)) throw new AccountError();
    // Removing one private reference cannot erase a shared save or public game file.
    // Physical CAS garbage collection is deliberately outside this migration.
  }
}
