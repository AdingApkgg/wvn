import { strict as assert } from "node:assert";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { createRequestHandler, RouterContextProvider } from "react-router";
import type { AccountService } from "../../src/accounts/service.server.ts";
import { fileResponse } from "../../src/server/resources.ts";

// 用构建后的 RR 页面、真实路由和测试管理员会话。所有请求在 Playwright 内部交付。
export async function mountPublishingPage(service: AccountService) {
  const handler = createRequestHandler(
    await import(pathToFileURL(resolve("build/server/index.js")).href),
    "production",
  );
  for (const path of ["/dash/publishing", "/__manifest"])
    service.app.get(path, (c) =>
      handler(c.req.raw, new RouterContextProvider()),
    );
}

export async function openPublishingPage(
  service: AccountService,
  cookie: string,
) {
  const origin = service.config.origin;
  const browser = await chromium.launch({ headless: true, executablePath: process.env.WG_CHROME_PATH });
  try {
    const page = await browser.newPage({
      permissions: ["clipboard-read", "clipboard-write"],
      viewport: { width: 1280, height: 920 },
      serviceWorkers: "block",
    });
    page.setDefaultTimeout(9000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.name));
    await page.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.origin !== origin) {
        errors.push("NONLOCAL");
        return route.abort();
      }
      const headers = new Headers(request.headers());
      headers.set("cookie", cookie);
      const local = new Request(url, {
        method: request.method(),
        headers,
        body: request.postData() ?? undefined,
      });
      const res = url.pathname.startsWith("/assets/")
        ? await fileResponse(local, resolve("build/client"), url.pathname)
        : await service.app.request(local);
      const safe = new Headers(res.headers);
      safe.delete("set-cookie");
      if (res.status >= 400 && url.pathname !== "/favicon.ico")
        errors.push(`${url.pathname} ${res.status}`);
      return route.fulfill({
        status: res.status,
        headers: Object.fromEntries(safe),
        body: Buffer.from(await res.arrayBuffer()),
      });
    });
    await page.goto(`${origin}/dash/publishing?work=v112233`);
    await page
      .locator("#pub-source")
      .waitFor()
      .catch(async (e) => {
        console.error(
          "browser",
          errors,
          await page.locator("h1").allTextContents(),
        );
        throw e;
      });
    assert.deepEqual(errors, []);
    // 第一次用真实页面签发再撤销；不截图或记录令牌正文。
    await page.getByRole("button", { name: "签发验收令牌" }).click();
    const key = page.locator("#pub-key");
    await key.waitFor();
    assert.ok(
      await key.evaluate(
        (e) => e instanceof HTMLInputElement && /^wvn_admin_/.test(e.value),
      ),
    );
    await page.getByRole("button", { name: "已保存，隐藏令牌" }).click();
    await key.waitFor({ state: "detached" });
    const revoke = page.getByRole("button", { name: /^撤销令牌/ });
    await revoke.click();
    await revoke.waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
    return {
      close: () => browser.close(),
      async prompt(mode: "publish" | "rollback" | "validate") {
        const updated = page.waitForResponse(
          (r) => new URL(r.url()).pathname === "/api/dash/publishing",
        );
        await page.getByRole("button", { name: "刷新状态" }).click();
        assert.ok((await updated).ok());
        await page.locator("#pub-source:enabled").waitFor();
        const index = { validate: 0, publish: 1, rollback: 2 }[mode];
        await page.locator('[name="pub-mode"]').nth(index).check();
        const text = page.getByLabel("AI 提示词", { exact: true });
        const copy = page.getByRole("button", { name: "复制提示词给 AI" });
        for (const width of [1280, 390]) {
          await page.setViewportSize({ width, height: 900 });
          await copy.waitFor();
          assert.equal(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth + 1,
            ),
            true,
          );
          if (mode === "validate" && process.env.WVN_PUBLISHING_SCREENSHOTS)
            await page.screenshot({
              path: resolve(
                process.env.WVN_PUBLISHING_SCREENSHOTS,
                `admin-${width}.png`,
              ),
              fullPage: true,
            });
        }
        await copy.click();
        await page.getByText("已复制，不含令牌。").waitFor();
        const prompt = await page.evaluate(() =>
          navigator.clipboard.readText(),
        );
        assert.ok(
          prompt === (await text.inputValue()) &&
            !prompt.includes("wvn_admin_"),
        );
        await copy.click();
        assert.ok(prompt === (await text.inputValue()));
        if (mode === "validate") {
          await page.evaluate(() =>
            Object.defineProperty(navigator, "clipboard", {
              value: undefined,
              configurable: true,
            }),
          );
          await copy.click();
          await page.getByText("已选中全文，请手动复制。").waitFor();
          assert.ok(
            await text.evaluate(
              (e) =>
                e instanceof HTMLTextAreaElement &&
                e.selectionStart === 0 &&
                e.selectionEnd === e.value.length,
            ),
          );
          await page.evaluate(() =>
            Reflect.deleteProperty(navigator, "clipboard"),
          );
        }
        assert.deepEqual(errors, []);
        return prompt;
      },
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}
