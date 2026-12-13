// 单账号联调站，只监听本机回环。实际站点应换用宿主账号和授权检查。
import { createServer } from "node:http";
import { randomBytes, timingSafeEqual, createHash } from "node:crypto";
import { readFile, mkdir } from "node:fs/promises";
import { createStaticCatalog } from "@web-visual-novel/player";
import { createCloudHandler, saveKeyFor } from "./vendor/server.mjs";
import { catalogOptions, versionId } from "./config.mjs";
const port = Number(process.env.PORT || 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw Error("INVALID_PORT");
const origin = "http://127.0.0.1:" + port;
const shellPolicy = (await readFile("headers.txt", "utf8"))
  .match(/Content-Security-Policy: (.+)/)[1]
  .replace("__RUNTIME__", origin + "/player/runtime/")
  .replace("__ORIGIN__", origin);
const services = [
  new URL(catalogOptions.catalogUrl).origin,
  ...catalogOptions.assetOrigins,
]
  .map((x) => new URL(x).origin)
  .join(" ");
const password = process.env.WVN_DEMO_LOGIN;
const profileKey = password ? "demo-reader" : "demo-local";
const cookie = "wvn_" + port + "=" + randomBytes(32).toString("hex");
const loggedIn = (req) =>
  Boolean(password) && req.headers.cookie?.split(/;\s*/).includes(cookie);
const hash = (x) => createHash("sha256").update(x).digest();
let cloud;
if (password) {
  if (password.length < 16) throw Error("DEMO_LOGIN_TOO_SHORT");
  const catalog = await createStaticCatalog({
    ...catalogOptions,
    signal: AbortSignal.timeout(15000),
  });
  const key = saveKeyFor(catalog, profileKey, versionId);
  if (!key) throw Error("UNKNOWN_VERSION");
  await mkdir(".data", { mode: 0o700, recursive: true });
  cloud = createCloudHandler({
    filename: ".data/saves.sqlite",
    origin,
    authorize: (req, v) => (loggedIn(req) && v === versionId ? key : null),
  });
}
const server = createServer({ requestTimeout: 30000 }, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  function finish(status) {
    res.writeHead(status);
    res.end();
  }
  try {
    if (req.headers.host !== new URL(origin).host) return finish(403);
    const path = req.url;
    if (cloud && path.startsWith("/_wvn/")) return await cloud.handle(req, res);
    if (path === "/login" && password && req.method === "POST") {
      if (
        req.headers.origin !== origin ||
        req.headers["content-type"] !== "application/json"
      )
        return finish(403);
      let body = "";
      req.setEncoding("utf8");
      for await (const part of req.iterator({ destroyOnReturn: false })) {
        body += part;
        if (body.length > 4096) return finish(413);
      }
      const candidate = JSON.parse(body).password;
      if (
        typeof candidate !== "string" ||
        !timingSafeEqual(hash(candidate), hash(password))
      )
        return finish(401);
      res.setHeader(
        "Set-Cookie",
        cookie + "; HttpOnly; SameSite=Strict; Path=/",
      );
      return finish(204);
    }
    if (!["GET", "HEAD"].includes(req.method)) return finish(405);
    if (path === "/session") {
      res.setHeader("Content-Type", "application/json");
      return res.end(
        JSON.stringify(
          password && !loggedIn(req)
            ? { loginRequired: true }
            : { profileKey, cloud: !!cloud },
        ),
      );
    }
    const runtime = /^\/player\/runtime\/(ons|player|hash)\/[\w-]+\.m?js$/.test(
      path,
    );
    const shell = /^\/player\/shell\/(game|ons)\.html(?:\?pilot=[\w-]+)?$/.test(
      path,
    );
    const page = path === "/" || path === "/index.html";
    if (
      !runtime &&
      !shell &&
      !page &&
      !/^\/assets\/[\w.-]+\.(js|css)$/.test(path)
    )
      return finish(404);
    if (runtime) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    }
    if (shell) res.setHeader("Content-Security-Policy", shellPolicy);
    if (page)
      res.setHeader(
        "Content-Security-Policy",
        `default-src 'self'; connect-src 'self' ${services}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
      );
    res.setHeader(
      "Content-Type",
      (page || shell
        ? "text/html"
        : path.endsWith(".css")
          ? "text/css"
          : "text/javascript") + "; charset=utf-8",
    );
    res.end(
      await readFile("dist" + (page ? "/index.html" : path.split("?")[0])),
    );
  } catch (e) {
    finish(e.code === "ENOENT" ? 404 : 400);
  }
});
server.listen(port, "127.0.0.1", () => console.log("已启动", origin));
process.once("SIGTERM", () => server.close(() => cloud?.close()));
