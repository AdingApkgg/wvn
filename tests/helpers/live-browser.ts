import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import type { AccountService } from "../../src/accounts/service.server.ts";
import { fileResponse } from "../../src/server/resources.ts";

// 由调用方挂载 RR 页面并提供合成管理员会话。所有请求只交给测试应用。
// 截图仅在首次签发之前进行，令牌只通过内存返回，供调用方验证撤权。
export async function exerciseLivePage(
  service: AccountService,
  cookie: string,
  versionId: string,
) {
  const origin = service.config.origin;
  const tokens = "/api/dash/publishing/tokens";
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.WG_CHROME_PATH,
  });
  try {
    const page = await browser.newPage({
      permissions: ["clipboard-read", "clipboard-write"],
      viewport: { width: 1280, height: 900 },
      serviceWorkers: "block",
    });
    page.setDefaultTimeout(10000);
    const errors: string[] = [];
    let grants = 0;
    let revocations = 0;
    page.on("pageerror", (error) => errors.push(error.name));
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) {
        errors.push("NONLOCAL");
        return route.abort();
      }
      if (request.method() === "POST" && url.pathname === tokens) grants++;
      if (
        request.method() === "POST" &&
        url.pathname.startsWith(`${tokens}/`) &&
        url.pathname.endsWith("/revoke")
      )
        revocations++;
      const headers = new Headers(request.headers());
      headers.set("cookie", cookie);
      const req = new Request(url, {
        method: request.method(),
        headers,
        body: request.postData() ?? undefined,
      });
      const response = url.pathname.startsWith("/assets/")
        ? await fileResponse(req, resolve("build/client"), url.pathname)
        : await service.app.request(req);
      const safe = new Headers(response.headers);
      safe.delete("set-cookie");
      if (response.status >= 400 && url.pathname !== "/favicon.ico")
        errors.push(`HTTP ${response.status}`);
      return route.fulfill({
        status: response.status,
        headers: Object.fromEntries(safe),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    await page.goto(`${origin}/dash/publishing?work=v112233`);
    await page.getByText("正式目录", { exact: true }).waitFor();
    const select = page.locator("#pub-source:enabled");
    await select.selectOption({ value: versionId });
    assert.equal(await select.inputValue(), versionId);
    assert.ok(
      (await select.locator("option:checked").innerText()).includes("隐藏"),
    );
    await page.locator('[name="pub-mode"][value="publish"]').check();
    const copy = page.getByRole("button", {
      name: "复制提示词给 AI",
      exact: true,
    });
    const key = page.locator("#pub-key");
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await copy.waitFor();
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      assert.equal(grants, 0);
      assert.equal(await key.count(), 0);
      assert.ok(
        await page.evaluate(
          () =>
            !/wvn_(admin|partner)_/.test(document.body.innerText) &&
            !Array.from(document.querySelectorAll("textarea,input")).some(
              (element) =>
                element instanceof HTMLInputElement ||
                element instanceof HTMLTextAreaElement
                  ? /wvn_(admin|partner)_/.test(element.value)
                  : false,
            ),
        ),
      );
      if (process.env.WVN_PUBLISHING_SCREENSHOTS)
        await page.screenshot({
          path: resolve(
            process.env.WVN_PUBLISHING_SCREENSHOTS,
            `live-${width}.png`,
          ),
          fullPage: true,
          mask: [key],
        });
    }
    await copy.click();
    await page.getByText("已复制，不含令牌。").waitFor();
    const prompt = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(
      prompt ===
        (await page.getByLabel("AI 提示词", { exact: true }).inputValue()),
    );
    assert.ok(
      prompt.includes("target=production") &&
        prompt.includes(`versionId=${versionId}`),
    );
    assert.ok(
      !/wvn_(admin_|partner_|claim|convert|create|get_job|renew|rollback)/.test(
        prompt,
      ),
    );
    const writes = [...prompt.matchAll(/^(wvn_\w+) (\{.*\})$/gm)];
    assert.deepEqual(
      writes.map((entry) => entry[1]),
      ["wvn_validate_release", "wvn_publish_release"],
    );
    const publish = JSON.parse(writes[1][2]);
    const issue = page.getByRole("button", {
      name: "签发发布令牌",
      exact: true,
    });
    const dialog = page.getByRole("alertdialog");
    await issue.click();
    await dialog.waitFor();
    assert.ok((await dialog.innerText()).includes(versionId));
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(grants, 0);
    assert.equal(await key.count(), 0);
    await issue.click();
    await dialog.waitFor();
    assert.equal(grants, 0);
    const issued = page.waitForResponse(
      (r) =>
        r.url() === `${origin}${tokens}` && r.request().method() === "POST",
    );
    await dialog
      .getByRole("button", { name: "确认签发发布令牌", exact: true })
      .click();
    const receipt = await issued;
    assert.ok(receipt.ok());
    assert.equal(grants, 1);
    const body = receipt.request().postDataJSON();
    assert.equal(body.target, "production");
    assert.equal(body.mode, "publish");
    assert.equal(body.versionId, versionId);
    assert.equal(body.revision, publish.expectedRevision);
    assert.equal(body.confirmation, `publish:${publish.id}`);
    const { id } = await receipt.json();
    await page.waitForFunction(
      () => document.getElementById("pub-key") instanceof HTMLInputElement,
    );
    const token = await page.evaluate(
      () => (document.getElementById("pub-key") as HTMLInputElement).value,
    );
    assert.ok(/^wvn_admin_[\w-]{43}$/.test(token));
    await page.getByRole("button", { name: "已保存，隐藏令牌" }).click();
    await key.waitFor({ state: "detached" });
    const revoke = page.getByRole("button", {
      name: `撤销令牌 ${id.slice(0, 8)}`,
      exact: true,
    });
    const revoked = page.waitForResponse(
      (r) =>
        r.url() === `${origin}${tokens}/${id}/revoke` &&
        r.request().method() === "POST",
    );
    await revoke.click();
    assert.ok((await revoked).ok());
    await revoke.waitFor({ state: "detached" });
    assert.equal(revocations, 1);
    assert.equal(grants, 1);
    assert.deepEqual(errors, []);
    return { prompt, token };
  } finally {
    await browser.close();
  }
}
