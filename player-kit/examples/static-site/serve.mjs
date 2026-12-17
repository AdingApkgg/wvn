import {root, port, local as origin, headerText} from './build.mjs';
import {catalogOptions} from './config.mjs';
const services = [catalogOptions.catalogUrl, ...catalogOptions.assetOrigins]
  .map(value => new URL(value).origin).join(' ');
const hostname = '127.0.0.1';
if (process.env.SITE_ORIGIN && process.env.SITE_ORIGIN !== origin) throw Error('本地启动请移除 SITE_ORIGIN');
const csp = headerText.match(/Content-Security-Policy: (.+)/)[1];

Bun.serve({
  hostname, port, development: false,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.origin !== origin) return new Response(null, {status: 403});
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, {status: 405});
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    const runtime = /^\/player\/runtime\/(ons|player|hash)\/[\w-]+\.m?js$/.test(path);
    const shell = /^\/player\/shell\/(game|ons)\.html$/.test(path);
    const page = /^\/(index\.html|style\.css|host\.mjs|config\.mjs|player\/src\/[\w-]+\.mjs)$/.test(path);
    if (!page && !runtime && !shell) return new Response(null, {status: 404});
    const file = Bun.file(root + path.slice(1));
    if (!await file.exists()) return new Response(null, {status: 404});
    const mime = path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css' : 'text/javascript';
    const headers = {
      'Content-Type': mime + '; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    };
    if (runtime) {
      headers['Access-Control-Allow-Origin'] = '*';
      headers['Cross-Origin-Resource-Policy'] = 'cross-origin';
    }
    if (shell) headers['Content-Security-Policy'] = csp;
    if (path === '/index.html') {
      headers['Content-Security-Policy'] = `default-src 'self'; connect-src 'self' ${services}; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`;
    }
    return new Response(request.method === 'HEAD' ? null : file, {headers});
  },
});
console.log('示例已启动 ' + origin + '/');
