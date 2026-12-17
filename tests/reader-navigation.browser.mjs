// 构建后运行 node tests/reader-navigation.browser.mjs chromium（也支持 firefox、webkit）。
// 独立进程使用真实路由、对话框、表单及浏览器存储，替换服务端数据和沙箱游戏。
import assert from "node:assert/strict";
import { resolve, sep } from "node:path";
import { createRequestHandler } from "react-router";
import { findPlayer } from "../public/player/registry.mjs";

const site = "https://reader.invalid";
const versions = [1, 2].map(number => {
  const item = findPlayer("artemis-v27448-" + number);
  return { id: item.versionId, title: item.title, number, url: item.route, engine: "Artemis", checks: [] };
});
const work = { id: "v27448", title: "QA", url: "/27448/", aliases: [], versions, defaultVersionId: versions[0].id };
const queries = [];
const frame = `<script>
addEventListener("message", e => {
  if (e.data.type !== "WG_ONS_INIT") return;
  const {pilot, nonce} = e.data, port = e.ports[0];
  let seq = 0;
  port.onmessage = ({data}) => {
    if (data.type !== "snapshot") return;
    const files = [{path:"qa.dat", data:new Uint8Array([1,2,3])}];
    port.postMessage({type:"snapshot", nonce, pilot, requestId:data.requestId, seq:++seq,
      snapshot:{schema:1, pilot, files}});
  };
  port.postMessage({type:"started", pilot, nonce});
});
</script>`;

function projection(request) {
  const u = new URL(request.url);
  if (!u.pathname.endsWith("/save-shares"))
    return Response.json({ v27448: { reads: 1, likes: 0, favorites: 0 } });
  const { versionId, progress, cursor } = Object.fromEntries(u.searchParams);
  queries.push([versionId || "", progress || "", cursor || ""]);
  const version = versions.find(v => v.id === versionId) ?? versions[0];
  const id = [versionId ? version.number : 0, progress || "all", cursor || "first"].join("-");
  return Response.json({
    items: [{
      id, title: id, work, version, progress: progress || "chapter", author: "QA",
      description: "", spoiler: false, mode: "public", metadataBasis: "published", publicSource: null,
      createdAt: 1000000, expiresAt: null, files: [], bytes: 0, claims: 0,
      integrity: "sha256", compatibility: "author-declared",
    }],
    next: cursor ? null : "next",
  });
}

async function fixture(context) {
  Object.assign(process.env, {
    WG_ALL_ENGINES: "1", WG_SHARE_ACCOUNT_ORIGIN: site, WG_SHARE_BACKEND_ORIGIN: site,
    WG_ONS_CLOUD: "0", WG_CONTENT_GATE: "0", WG_RESOURCE_CACHE_ORIGIN: "",
  });
  globalThis[Symbol.for("wvn.catalog.runtime.v1")] = {
    get: async id => id === work.id ? work : undefined,
    resolveRoute: async () => ({ workId: work.id, ...versions[0] }),
  };
  globalThis[Symbol.for("wg.public-share-projection")] = { origin: site, fetch: projection };
  const handle = createRequestHandler(await import("../build/server/index.js"), "production");
  const root = resolve("build/client");
  await context.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin !== site) return route.abort();
    if (path === "/probe") return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
    if (path === "/api/public/works/v27448/read")
      return route.fulfill({ json: { counted: true, stats: { reads: 1, likes: 0, favorites: 0 } } });
    if (path.startsWith("/__player/runtime/"))
      return route.fulfill({ contentType: "text/html", body: frame });
    if (path === "/api/me") return route.fulfill({ status: 401, json: { error: "UNAUTHORIZED" } });
    if (path === "/api/login-options")
      return route.fulfill({ json: { passkey: false, signup: "closed", password: false, mode: "test", isolated: true } });
    if (path.startsWith("/27448") || path === "/__manifest") {
      const response = await handle(new Request(req.url(), { headers: req.headers() }));
      const headers = Object.fromEntries(response.headers);
      return route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) });
    }
    const file = resolve(root, path.slice(1));
    if (file.startsWith(root + sep) && /^\/(assets|ons|player|cache)\//.test(path))
      return route.fulfill({ path: file });
    return route.fulfill({ status: 404, body: "" });
  });
}

// 通过构建后的播放器，在浏览器里验证两种原生请求都走本地 404。
async function archive(page) {
  await page.goto(site + "/probe");
  const statuses = await page.evaluate(async () => {
    const { createCasResolver, casOrigin } = await import("/player/cas-resources.mjs");
    const { prepareWebgalResolver, installWebgalProbeFallback } = await import("/player/webgal-artemis.mjs");
    const entry = { id: "artemis-v27448-2", versionId: "legacy-" + "a".repeat(24) };
    const bytes = new TextEncoder().encode("system.ini," + "b".repeat(40));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const sha256 = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    const resolver = createCasResolver({
      schema: 1, delivery: "cas", pilot: entry.id, versionId: entry.versionId,
      inventorySha256: "c".repeat(64), resourceOrigin: casOrigin,
      resources: [{ path: "hashlist.txt", key: "qa", contentType: "text/plain",
        bytes: bytes.length, sha256, url: casOrigin + "/" + sha256 + ".bin" }],
      engineResources: { id: "engine", files: [] },
    }, entry);
    const prepared = await prepareWebgalResolver(resolver, { fetcher: async () => new Response(bytes) });
    installWebgalProbeFallback(window, prepared);
    const url = prepared.base + "system.ini";
    const response = await fetch(url);
    const xhr = new XMLHttpRequest();
    xhr.open("GET", url);
    const end = new Promise(resolve => { xhr.onloadend = resolve });
    xhr.send();
    await end;
    return [response.status, xhr.status];
  });
  assert.deepEqual(statuses, [404, 404]);
}

async function filters(page) {
  const select = page.locator("#share-version-filter");
  const progress = page.locator("#share-progress-filter");
  async function check(n, kind, cursor = "") {
    const version = n ? versions[n - 1].id : "";
    const id = [n, kind || "all", cursor || "first"].join("-");
    await page.locator('[data-public-share-id="' + id + '"]').waitFor();
    const query = new URL(page.url()).searchParams;
    assert.deepEqual(["saveVersion", "saveProgress", "saveCursor"].map(k => query.get(k) || ""), [version, kind, cursor]);
    assert.deepEqual(queries.at(-1), [version, kind, cursor]);
    assert.deepEqual([await select.inputValue(), await progress.inputValue()], [version, kind]);
  }
  async function submit(n, kind) {
    await select.selectOption(n ? versions[n - 1].id : "");
    await progress.selectOption(kind);
    await page.getByRole("button", { name: "筛选玩家存档" }).click();
    await check(n, kind);
  }
  await page.goto(site + work.url);
  await check(0, "");
  await page.waitForFunction(() => Boolean(window.__reactRouterDataRouter));
  await submit(2, "route");
  await page.getByRole("link", { name: "更多玩家存档" }).click();
  await check(2, "route", "next");
  await submit(1, "complete");
  await page.goBack();
  await check(2, "route", "next");
  await page.goForward();
  await check(1, "complete");
  await page.reload();
  await page.waitForFunction(() => Boolean(window.__reactRouterDataRouter));
  await check(1, "complete");
  await submit(1, "");
  await submit(0, "");
  // 未提交的改动不能跟着翻页冒充本页的筛选条件。
  await select.selectOption(versions[1].id);
  await progress.selectOption("route");
  await page.getByRole("link", { name: "更多玩家存档" }).click();
  await check(0, "", "next");
}

async function focus(page) {
  await page.goto(site + work.url);
  await page.waitForFunction(() => Boolean(window.__reactRouterDataRouter));
  await page.getByRole("link", { name: "开始阅读", exact: true }).click();
  await page.locator('iframe[aria-busy=false]').waitFor();
  const back = page.getByRole("link", { name: "返回作品" });
  const dialog = page.getByRole("alertdialog", { name: "保存后离开故事？" });
  const cancel = dialog.getByRole("button", { name: "继续阅读" });
  assert.ok(await back.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }), "快速进入阅读页后返回链接可点击");
  const focused = async el => el.evaluate(node => node === document.activeElement);
  for (const action of ["click", "Escape"]) {
    if (action === "click") await back.click();
    else await back.press("Enter");
    await dialog.waitFor();
    assert.ok(await focused(cancel), "对话框初始焦点");
    for (let i = 0; i < 4; ++i) {
      await page.keyboard.press("Tab");
      assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)));
    }
    if (action === "click") await cancel.click();
    else await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "返回作品", null, {timeout: 2000});
    assert.ok(await focused(back));
    assert.equal(page.url(), site + versions[0].url);
  }
  const toggle = page.locator('button[aria-controls="reader-toolbar"]');
  await toggle.click();
  await page.evaluate(() => history.back());
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-controls") === "reader-toolbar");
  assert.ok(await focused(toggle));
  await toggle.click();
  await back.click();
  await dialog.getByRole("button", { name: "保存并离开" }).click();
  await page.waitForURL(site + work.url);
  await page.getByRole("link", { name: "继续阅读", exact: true }).waitFor();
}

export async function verifyReaderNavigation(browser) {
  const errors = [];
  for (const run of [archive, filters, focus]) {
    const context = await browser.newContext({ serviceWorkers: "block" });
    try {
      await fixture(context);
      const page = await context.newPage();
      page.setDefaultTimeout(6500);
      const failures = [];
      page.on("pageerror", err => failures.push(err.message));
      page.on("response", res => { if (res.status() >= 500) failures.push(res.url()) });
      page.on("request", req => {
        if (new URL(req.url()).origin !== site) failures.push(req.url());
      });
      await run(page);
      assert.deepEqual(failures, []);
      console.log(run.name, "passed");
    } catch (err) {
      errors.push(new Error(run.name, { cause: err }));
    } finally {
      await context.close();
    }
  }
  if (errors.length) throw new AggregateError(errors, "阅读页回归失败");
}

if (import.meta.main) {
  const name = process.argv[2] ?? "chromium";
  assert.ok(["chromium", "firefox", "webkit"].includes(name));
  const playwright = await import("@playwright/test");
  const browser = await playwright[name].launch();
  try {
    await verifyReaderNavigation(browser);
  } finally {
    await browser.close();
  }
}
