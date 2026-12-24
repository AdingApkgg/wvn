import { build } from 'bun';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';

// 旧直连协议只适用于转换版上线前的 94 项。只在该次打包中移除后来增加的登记，
// 不替换路由、CAS 校验或进程内共享的模块。
export function importLegacyB2Module() {
  return importSsrModule(new URL('../../src/player/b2.server.ts', import.meta.url), [{
    name: 'legacy-ons-registry',
    setup(builder) {
      builder.onLoad({ filter: /\/public\/ons\/converted-registry\.mjs$/ }, () => ({
        loader: 'js', contents: 'export const convertedPilots=Object.freeze([]);',
      }));
    },
  }]);
}

// Bun 对本地文件忽略查询串。像 SSR 一样单独打包，强制执行另一份模块，
// 同时让数据库驱动等外部依赖继续由同一个进程提供。
export async function importSsrModule(entry, plugins = []) {
  const result = await build({
    entrypoints: [fileURLToPath(entry)],
    plugins, packages: 'external', target: 'bun', format: 'esm',
  });
  if (!result.success || result.outputs.length !== 1) throw new AggregateError(result.logs, 'SSR fixture build failed');
  const dir = await mkdtemp(join(process.cwd(), '.ssr-test-'));
  try {
    const out = join(dir, 'entry.mjs');
    await writeFile(out, new Uint8Array(await result.outputs[0].arrayBuffer()));
    return await import(pathToFileURL(out).href);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
