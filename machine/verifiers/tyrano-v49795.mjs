#!/usr/bin/env node
// 这条路线只覆盖已经校准的《情人节小剧场》。换作品必须重新选取剧情点。
import { story } from "./tyrano-story.mjs";
import assert from "node:assert/strict";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { sha } from "../db.mjs";

const task = JSON.parse(process.argv[2]);
const { step, versionId, manifestSha256, dir, artifactDigest, nonce } = task;
assert(["validate", "published"].includes(step));
assert.equal(task.workId, "v49795");
assert.equal(versionId, "legacy-512eb028c2f298f534d2de34");
assert.match(nonce, /^[a-f0-9-]{36}$/);
assert.match(manifestSha256, /^[a-f0-9]{64}$/);
assert.match(
  task.catalogUrl,
  /^https:\/\/127\.0\.0\.1(:\d+)?\/catalog\/v1\/catalog\.json$/,
);
const root = resolve(dir, "../..");
const output = join(root, "evidence", nonce);
await mkdir(output, { mode: 0o700, recursive: true });
const report = {
  step,
  nonce,
  artifactDigest,
  manifestSha256,
  versionId,
  kernel: "chromium",
  objects: 0,
  ranges: 0,
  errors: [],
  screens: {},
};
const example = new URL(
  "../../player-kit/examples/static-site/",
  import.meta.url,
);
const sdk = new URL("../../player-kit/packages/player/", import.meta.url);
const host = "https://reader.qa.invalid",
  catalog = "https://catalog.qa.invalid/";
const csp = (await readFile(new URL("headers.txt", example), "utf8"))
  .match(/Content-Security-Policy: (.+)/)[1]
  .replace("__RUNTIME__", `${host}/player/runtime/`)
  .replace("__ORIGIN__", host);
const publicKey = JSON.parse(await readFile(join(root, "public.jwk")));
assert(!publicKey.d);
const config =
  "export const catalogOptions=" +
  JSON.stringify({
    catalogUrl: `${catalog}catalog.json`,
    publicKey,
    assetOrigins: [task.assets],
    runtimeBase: "/player/",
    profileKey: "qa-guest",
    mode: "demand",
  }) +
  ";export const editions=" +
  JSON.stringify([{ vndb: task.workId, versionId }]);
async function metadata(file) {
  if (step === "validate") return readFile(join(dir, file));
  const r = await fetch(new URL(file, task.catalogUrl), {
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if ([429, 503].includes(r.status)) {
    report.status = r.status;
    throw Error(`UPSTREAM_${r.status}`);
  }
  assert.equal(r.status, 200);
  return Buffer.from(await r.arrayBuffer());
}
async function serveShell(route, path) {
  const headers = { "x-content-type-options": "nosniff" };
  if (path === "/") path = "/index.html";
  const isSdk = path.startsWith("/player/");
  assert(
    /^\/(?:index\.html|style\.css|config\.mjs|host\.mjs|player\/(?:shell\/(?:ons|game)\.html|(?:src|runtime\/(?:ons|player|hash))\/[\w-]+\.m?js))$/.test(
      path,
    ),
  );
  if (path.startsWith("/player/runtime/"))
    Object.assign(headers, {
      "access-control-allow-origin": "*",
      "cross-origin-resource-policy": "cross-origin",
    });
  if (path.startsWith("/player/shell/"))
    headers["content-security-policy"] = csp;
  if (path === "/index.html")
    headers["content-security-policy"] =
      "default-src 'self'; connect-src 'self' https://catalog.qa.invalid " +
      task.assets +
      "; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
  const body =
    path === "/config.mjs"
      ? config
      : await readFile(
          new URL(isSdk ? path.slice(8) : path.slice(1), isSdk ? sdk : example),
        );
  const contentType = path.endsWith(".html")
    ? "text/html"
    : path.endsWith(".css")
      ? "text/css"
      : "text/javascript";
  return route.fulfill({
    status: 200,
    headers,
    body,
    contentType: `${contentType}; charset=utf-8`,
  });
}
async function stub(context) {
  const bytes = await metadata(`${manifestSha256}.bin`);
  assert.equal(sha(bytes), manifestSha256);
  const manifest = JSON.parse(bytes);
  assert.equal(manifest.versionId, versionId);
  const doc = await metadata("catalog.json");
  if (step === "validate") assert.equal(sha(doc), artifactDigest);
  const entry = JSON.parse(doc).items.find(
    (x) => x.registration.entry.versionId === versionId,
  );
  assert.equal(entry.registration.manifest.sha256, manifestSha256);
  const allowed = new Map(
    [
      ...manifest.packs,
      ...manifest.engineResources.files,
      ...manifest.entries
        .filter((x) => x.length === 5)
        .map((x) => ({ sha256: x[3], bytes: x[2] })),
    ].map((f) => [f.sha256, f.bytes]),
  );
  // 所有浏览器请求均在本地应答。公开节点不通也不能退回源站。
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-expose-headers": "Content-Length, Content-Range",
    };
    try {
      assert.equal(request.method(), "GET");
      if (url.origin === host) return await serveShell(route, url.pathname);
      if (
        url.href === `${catalog}catalog.json` ||
        url.href === `${catalog + manifestSha256}.bin`
      )
        return await route.fulfill({
          status: 200,
          headers,
          body: url.pathname.endsWith(".bin") ? bytes : doc,
        });
      assert.equal(url.origin, task.assets);
      const key = /^\/([a-f0-9]{64})\.bin$/.exec(url.pathname)?.[1];
      assert(allowed.has(key));
      const file = join(root, "objects", `${key}.bin`);
      const range = request.headers().range;
      if (!range) {
        const content = await readFile(file);
        assert.equal(sha(content), key);
        report.objects++;
        return await route.fulfill({ status: 200, headers, body: content });
      }
      const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range);
      const start = Number(from),
        end = Number(to);
      assert(start <= end && end < allowed.get(key) && end - start < 2097152);
      const fh = await open(file, "r");
      try {
        const body = Buffer.alloc(end - start + 1);
        assert.equal(
          (await fh.read(body, 0, body.length, start)).bytesRead,
          body.length,
        );
        headers["content-range"] = `bytes ${start}-${end}/${allowed.get(key)}`;
        report.ranges++;
        await route.fulfill({ status: 206, headers, body });
      } finally {
        await fh.close();
      }
    } catch {
      report.errors.push("UNEXPECTED_OR_FAILED_REQUEST");
      await route.abort().catch(() => {});
    }
  });
  await context.routeWebSocket(/.*/, (socket) => {
    report.errors.push("UNEXPECTED_SOCKET");
    socket.close();
  });
}
const screenshot = async (page, name) => {
  const png = await page.screenshot({
    path: join(output, `${name}.png`),
    timeout: 10000,
  });
  report.screens[name] = sha(png);
};
async function enter(page) {
  await page.goto(`${host}/`);
  const ready = async (selector) => {
    await page.waitForFunction(
      (s) => {
        const e = document.querySelector(s);
        return (
          (e && !e.disabled && e.offsetWidth > 0) ||
          !document.querySelector("#error").hidden
        );
      },
      selector,
      { timeout: 65000 },
    );
    assert(await page.locator("#error").isHidden());
  };
  await ready("#prepare");
  await page.locator(`#edition input[value="${versionId}"]`).check();
  await page.click("#prepare");
  await ready("#start");
  await page.click("#start");
  await page.mouse.move(1234, 699);
  await ready("#menu");
  assert.equal(
    await page.locator("iframe").getAttribute("sandbox"),
    "allow-scripts",
  );
  const frame = page.frames().find((f) => f !== page.mainFrame());
  await frame.waitForFunction(
    () => globalThis.TYRANO?.kag?.ftag?.array_tag?.length,
  );
  return frame;
}
async function leave(page) {
  await page.click("#exit");
  await page.waitForFunction(
    () =>
      !document.querySelector("iframe") &&
      document.querySelector("#status").textContent.includes("已退出"),
  );
  await page.goto("about:blank");
}
async function run() {
  const ctx = await chromium.launchPersistentContext("", {
    chromiumSandbox: true,
    ignoreDefaultArgs: ["--mute-audio"],
    executablePath: process.argv[3] || undefined,
    headless: true,
    serviceWorkers: "block",
    viewport: { width: 1280, height: 960 },
    args: [
      "--disable-dev-shm-usage",
      "--enable-unsafe-swiftshader",
      "--enable-automation",
    ],
  });
  try {
    ctx.on("page", (page) =>
      page.on("pageerror", () => report.errors.push("PAGE_ERROR")),
    );
    ctx.on("console", (msg) => {
      if (msg.type() === "error") report.errors.push("CONSOLE_ERROR");
    });
    await stub(ctx);
    const page = await ctx.newPage();
    for (const old of [false, true]) {
      report.stage = old ? "reentry" : "start";
      const frame = await enter(page);
      report.stage = old ? "reload" : "save";
      await story(page, frame, old, { report, screenshot });
      await leave(page);
    }
    assert(report.ranges > 0 && report.objects > 0);
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } finally {
    await ctx.close();
  }
}
try {
  await run();
} catch (e) {
  report.passed = false;
  report.failure = e.name;
  console.error(
    "Browser check failed",
    report.stage,
    e.name,
    e.stack?.split("\n").find((s) => s.includes("tyrano-v49795.mjs")),
  );
  if (!report.status) process.exitCode = 1;
} finally {
  const data = JSON.stringify(report, null, 2);
  await writeFile(join(output, "report.json"), data, {
    flag: "wx",
    mode: 0o600,
  });
  process.stdout.write(
    JSON.stringify({
      nonce,
      artifactDigest,
      manifestSha256,
      status: report.status ?? (report.passed ? 200 : 500),
      loaded: !!report.loaded,
      advanced: !!report.advanced,
      saved: !!report.saved,
      reentered: !!report.reentry,
      restored: !!report.reentry,
      errorFree: report.errors.length === 0,
      evidence: sha(data),
    }),
  );
}
