import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";

// 仅在隔离的浏览器上下文运行，用构建产物还原静态首屏和较晚返回的 RR 根数据。
export async function verifyDocsHydration(browser, client, catalog) {
  const root = resolve(client);
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  let releaseRoot, releaseCatalog;
  const rootGate = new Promise(done => { releaseRoot = done; });
  const catalogGate = new Promise(done => { releaseCatalog = done; });
  const data = JSON.parse(await readFile(resolve(root, "docs.data"), "utf8"));
  const fields = data.find(value => value && typeof value === "object" &&
    Object.keys(value).some(key => data[Number(key.slice(1))] === "contentEnabled"));
  assert.ok(fields);
  for (const name of ["release", "contentEnabled"]) {
    const key = "_" + data.indexOf(name);
    assert.equal(data[fields[key]], false);
    fields[key] = data.push(true) - 1;
  }
  const site = "https://wg.saop.cc";
  const requests = [];
  try {
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;
      if (url.origin !== site || request.method() !== "GET") return route.abort();
      if (path.endsWith(".data")) {
        requests.push(path);
        await rootGate;
        return route.fulfill({ contentType: "text/x-script", body: JSON.stringify(data) + "\n" });
      }
      if (path === "/assets/wvn-player/catalog/v1/catalog.json") {
        requests.push(path);
        await catalogGate;
        return route.fulfill({ contentType: "application/json", body: catalog });
      }
      const file = resolve(root, path === "/docs" ? "docs/index.html" : path.slice(1));
      if (file.startsWith(root + sep) && (path === "/docs" || path.startsWith("/assets/"))) {
        return route.fulfill({ path: file });
      }
      return route.fulfill({ status: 404, body: "" });
    });
    page.setDefaultTimeout(8000);
    const pending = page.waitForRequest(req => new URL(req.url()).pathname.endsWith(".data"));
    await page.goto(site + "/docs", { waitUntil: "domcontentloaded" });
    await pending;
    const vue = page.locator("button[data-fw=vue]").first();
    await vue.click();
    assert.equal(await vue.getAttribute("aria-pressed"), "true");
    const button = page.locator("#verify");
    assert.equal(await page.locator(".preview-badge").count(), 1);
    const node = await button.elementHandle();
    const started = page.waitForRequest(req => req.url().endsWith("/catalog/v1/catalog.json"));
    await button.click();
    await started;
    assert.ok(await button.isDisabled());
    releaseRoot();
    await page.locator(".preview-badge").waitFor({ state: "detached" });
    assert.ok(await node.evaluate(el => el.isConnected), "文档在根数据刷新后被重新挂载");
    assert.equal(await vue.getAttribute("aria-pressed"), "true");
    assert.ok(await button.isDisabled());
    releaseCatalog();
    await page.locator("#result").filter({ hasText: "签名有效" }).waitFor();
    assert.deepEqual(errors, []);
    return { requests, text: await page.locator("#result").innerText() };
  } finally {
    releaseRoot();
    releaseCatalog();
    await context.close();
  }
}
