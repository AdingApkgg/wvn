// 仅复制可公开的文件。部署时把 dist 当成独立的网站目录。
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

export const root = fileURLToPath(new URL('./dist/', import.meta.url));
const sdk = new URL('./node_modules/@web-visual-novel/player/', import.meta.url);
const metadata = JSON.parse(await readFile(new URL('package.json', sdk), 'utf8'));
const site = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
if (metadata.version !== site.dependencies[metadata.name]) throw Error('SDK 版本不匹配，请重新安装依赖');
await mkdir(root + 'player', {recursive: true});
for (const file of ['src', 'runtime', 'shell', 'LICENSE', 'NOTICE.md']) {
  await cp(new URL(file, sdk), root + 'player/' + file, {recursive: true});
}
for (const file of ['index.html', 'style.css', 'host.mjs', 'config.mjs']) {
  await cp(new URL(file, import.meta.url), root + file);
}
export const port = Number(process.env.PORT || 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('无效端口');
export const local = 'http://127.0.0.1:' + port;
const origin = process.env.SITE_ORIGIN || local;
const target = new URL(origin);
if (origin !== local && (target.protocol !== 'https:' || target.origin !== origin)) {
  throw Error('SITE_ORIGIN 请填独立站点的 HTTPS 源，不含路径或结尾斜杠');
}
export const headerText = (await readFile(new URL('./headers.txt', import.meta.url), 'utf8'))
  .replace('__RUNTIME__', origin + '/player/runtime/').replace('__ORIGIN__', origin);
await writeFile(root + '_headers', headerText);
console.log('静态目录 dist/，响应头适用于 ' + origin);
