import { createReadStream } from "node:fs";
import { stat, realpath } from "node:fs/promises";
import { resolve, relative, sep, extname, isAbsolute } from "node:path";
import { Readable } from "node:stream";
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg; codecs=opus",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".weba": "audio/webm",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".ogv": "video/ogg",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};
export function mediaMimeType(filePath: string): string {
  return mime[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}
export function insideRoot(
  base: string,
  target: string,
  paths = { relative, isAbsolute, sep },
) {
  const rel = paths.relative(base, target);
  return (
    !paths.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + paths.sep)
  );
}
export async function fileResponse(
  req: Request,
  root: string,
  path: string,
  namespace?: string,
  allowListedHiddenOgg = false,
): Promise<Response> {
  try {
    const decoded = decodeURIComponent(path);
    if (
      /[\\%\u0000-\u001f]/.test(decoded) ||
      decoded
        .split("/")
        .some((x, i, parts) => x === "." || x === ".." || (x.startsWith(".") && !(allowListedHiddenOgg && i === parts.length - 1 && /^\.[^.]+\.(?:ogg|opus)$/i.test(x)))) ||
      /\.(?:ps1|py|exe|sqlite|db|env)$/i.test(decoded)
    )
      return new Response(null, { status: 404 });
    const base = await realpath(root);
    const candidate = resolve(
      base,
      "." + (decoded.startsWith("/") ? decoded : "/" + decoded),
    );
    const real = await realpath(candidate);
    if (!insideRoot(base, real) || resolve(real) === base)
      return new Response(null, { status: 404 });
    if (namespace) {
      const bound = await realpath(resolve(base, "." + namespace));
      if (!insideRoot(base, bound) || !insideRoot(bound, real))
        return new Response(null, { status: 404 });
    }
    const info = await stat(real);
    if (!info.isFile()) return new Response(null, { status: 404 });
    const ext = extname(real).toLowerCase();
    const headers = new Headers({
      "content-type": mime[ext] ?? "application/octet-stream",
      "accept-ranges": "bytes",
      "content-length": String(info.size),
      "cache-control":
        ext === ".html" ? "no-cache" : "private, max-age=3600, no-transform",
      "x-content-type-options": "nosniff",
    });
    // 静态目录只允许公开目录、验签公钥和按摘要寻址的清单。账号与游戏授权路由不经过这里。
    const catalog = /^\/assets\/wvn-player\/catalog\/v1\/(catalog\.json|public-key\.json|([a-f0-9]{64})\.bin)$/.exec(decoded);
    if (catalog && !namespace && (req.method === "GET" || req.method === "HEAD")) {
      const tag = catalog[2] ? `"${catalog[2]}"` : `W/"${info.ino}-${info.size}-${info.mtimeMs}"`;
      headers.set("access-control-allow-origin", "*");
      headers.set("access-control-expose-headers", "ETag, Content-Length, Content-Range, Accept-Ranges");
      headers.set("cross-origin-resource-policy", "cross-origin");
      headers.set("etag", tag);
      headers.set("cache-control", catalog[2]
        ? "public, max-age=31536000, immutable, no-transform"
        : "public, max-age=60, must-revalidate, no-transform");
      if (req.headers.get("if-none-match")?.split(",").some(t => t.trim() === tag || t.trim() === "*")) {
        headers.delete("content-length");
        return new Response(null, { status: 304, headers });
      }
    }
    let start = 0,
      end = info.size - 1,
      status = 200;
    const range = req.headers.get("range");
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!m || (!m[1] && !m[2]))
        return new Response(null, {
          status: 416,
          headers: { "content-range": `bytes */${info.size}` },
        });
      if (!m[1]) {
        const tail = Number(m[2]);
        start = Math.max(0, info.size - tail);
        if (!tail) start = info.size;
      } else {
        start = Number(m[1]);
        if (m[2]) end = Math.min(end, Number(m[2]));
      }
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start > end ||
        start >= info.size
      )
        return new Response(null, {
          status: 416,
          headers: { "content-range": `bytes */${info.size}` },
        });
      status = 206;
      headers.set("content-range", `bytes ${start}-${end}/${info.size}`);
      headers.set("content-length", String(end - start + 1));
    }
    if (req.method === "HEAD" || info.size === 0)
      return new Response(null, { status, headers });
    const stream = createReadStream(real, { start, end });
    req.signal.addEventListener("abort", () => stream.destroy(), {
      once: true,
    });
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status,
      headers,
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}
