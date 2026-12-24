import { constants, openSync, fstatSync, readFileSync, closeSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { B2CasBlobStore } from './blob-b2.server.ts';
import { RemoteBlobStore } from './blob-remote.server.ts';
import type { BlobStore } from './blob-store.server.ts';

/** Explicit selection keeps an incomplete object-store config from falling back to local disk. */
export function configuredBlobBackend(env: NodeJS.ProcessEnv = process.env): BlobStore | undefined {
  if (!env.WG_BLOB_STORAGE || env.WG_BLOB_STORAGE === 'legacy') {
    if (!env.WG_BLOB_UPSTREAM) return undefined;
    if (!env.WG_BLOB_TOKEN_FILE) throw new Error('Private blob token file is required');
    return new RemoteBlobStore(env.WG_BLOB_UPSTREAM, readFileSync(env.WG_BLOB_TOKEN_FILE, 'utf8').trim());
  }
  if (env.WG_BLOB_STORAGE !== 'b2-cas') throw new Error('Unknown blob backend');
  const file = env.WG_B2_BLOB_CREDENTIALS_FILE;
  if (!file || !isAbsolute(file)) throw new Error('Protected B2 blob credential file is required');
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 4096 || (stat.mode & 0o077) !== 0) throw new Error('Invalid protected file');
    // 仅凭据与超时可由运维文件配置。桶绑定摘要和测试请求函数不可注入。
    const { bucketId, bucketName, applicationKeyId, applicationKey, operationTimeoutMs } =
      JSON.parse(readFileSync(fd, 'utf8'));
    return new B2CasBlobStore({ bucketId, bucketName, applicationKeyId, applicationKey, operationTimeoutMs });
  } catch { throw new Error('B2 blob credential configuration is unavailable or invalid'); }
  finally { if (fd !== undefined) closeSync(fd); }
}
