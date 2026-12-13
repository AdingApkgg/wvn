import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { chromium } from "playwright";
import { sha } from "../db.mjs";
import { story } from "../verifiers/tyrano-story.mjs";

const host = "http://127.0.0.1:39507";
const assetOrigin = "https://assets.qa.invalid";
const sandboxEnv = Object.fromEntries(
  [
    "PATH",
    "HOME",
    "TMPDIR",
    "DISPLAY",
    "XAUTHORITY",
    "XDG_RUNTIME_DIR",
    "PULSE_SERVER",
    "PULSE_SINK",
    "PULSE_COOKIE",
  ]
    .filter((k) => process.env[k])
    .map((k) => [k, process.env[k]]),
);

async function device({
  root,
  base,
  versionId,
  manifestSha256,
  cwd,
  password,
  second,
  report,
  output,
  allowed,
}) {
  const child = spawn(
    process.env.WVN_TEST_SITE_RUNTIME === "node" ? process.execPath : "bun",
    ["serve.mjs"],
    {
      cwd,
      env: {
        ...sandboxEnv,
        NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS,
        PORT: "39507",
        WVN_DEMO_LOGIN: password,
      },
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const exited = once(child, "exit");
  let context;
  try {
    await Promise.race([
      once(child.stdout, "data"),
      exited.then(() => {
        throw Error("HOST_FAILED");
      }),
    ]);
    context = await chromium.launchPersistentContext("", {
      executablePath: process.env.WVN_TEST_CHROMIUM,
      chromiumSandbox: true,
      headless: true,
      env: sandboxEnv,
      ignoreDefaultArgs: ["--mute-audio"],
      args: [
        "--disable-dev-shm-usage",
        "--enable-unsafe-swiftshader",
        "--enable-automation",
      ],
      serviceWorkers: "block",
      viewport: { width: 1280, height: 960 },
    });
    const counts = { ranges: 0, objects: 0, head: 0, commit: 0, read: 0 };
    report.devices.push(counts);
    await context.routeWebSocket(/.*/, (ws) => {
      report.errors.push("SOCKET");
      ws.close();
    });
    await context.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      try {
        if (url.origin === host) return await route.continue();
        assert.equal(req.method(), "GET");
        const headers = {
          "access-control-allow-origin": "*",
          "access-control-expose-headers": "Content-Range,Content-Length",
        };
        if (url.origin === base) {
          assert(
            [
              "/catalog/v1/catalog.json",
              "/catalog/v1/" + manifestSha256 + ".bin",
            ].includes(url.pathname),
          );
          const r = await fetch(url, {
            redirect: "error",
            signal: AbortSignal.timeout(10000),
          });
          assert.equal(r.status, 200);
          const bytes = Buffer.from(await r.arrayBuffer());
          if (url.pathname.endsWith(".bin"))
            assert.equal(sha(bytes), manifestSha256);
          return await route.fulfill({ status: 200, headers, body: bytes });
        }
        assert.equal(url.origin, assetOrigin);
        const key = /^\/([a-f0-9]{64})\.bin$/.exec(url.pathname)?.[1];
        assert(allowed.has(key));
        const b = await readFile(join(root, "objects", key + ".bin"));
        assert.equal(b.length, allowed.get(key));
        assert.equal(sha(b), key);
        const range = req.headers().range;
        if (!range) {
          counts.objects++;
          return await route.fulfill({ status: 200, headers, body: b });
        }
        const [, l, r] = /^bytes=(\d+)-(\d+)$/.exec(range);
        const start = Number(l),
          end = Number(r);
        assert(start <= end && end < b.length && end - start < 2097152);
        counts.ranges++;
        headers["content-range"] = `bytes ${start}-${end}/${b.length}`;
        await route.fulfill({
          status: 206,
          headers,
          body: b.subarray(start, end + 1),
        });
      } catch (e) {
        report.errors.push("REQUEST_" + url.origin + "_" + e.name);
        await route.abort().catch(() => {});
      }
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => {
      report.errors.push("JS_" + e.name);
      console.error("page", e.message.slice(0, 120));
    });
    page.on("console", (e) => {
      if (e.type() === "error") {
        report.errors.push("CONSOLE");
        console.error(e.text().slice(0, 100));
      }
    });
    page.on("response", (r) => {
      const url = new URL(r.url());
      if (r.status() >= 400)
        report.errors.push(
          "HTTP_" + r.status() + "_" + url.pathname.slice(0, 64),
        );
      if (
        url.origin === host &&
        url.pathname.startsWith("/_wvn/") &&
        r.status() === 200
      )
        counts[url.pathname.slice(6)]++;
    });
    const screenshot = async (p, name) => {
      const b = await p.screenshot({
        path: join(output, name + ".png"),
        timeout: 10000,
      });
      report.screens[name] = sha(b);
    };
    report.stage = second ? "relogin" : "login";
    await page.goto(host + "/");
    await page.locator('input[type="password"]').fill(password);
    await page.getByText("登录", { exact: true }).click();
    const player = page.locator("wvn-player");
    const click = (action) =>
      player
        .locator('[data-action="' + action + '"]')
        .click({ timeout: 20000 });
    try {
      await player.waitFor({ timeout: 15000 });
      assert.equal(await player.evaluate((el) => el.versionId), versionId);
      report.stage = second ? "pull" : "prepare";
      await click("prepare");
      await player.locator('[data-action="start"]').waitFor({ timeout: 65000 });
      if (second)
        assert.match(
          await player.locator("output").textContent(),
          /已从云端恢复/,
        );
      report.stage = "start";
      await click("start");
      await page.mouse.move(1234, 699);
      await page
        .locator('#reader[data-state="playing"]')
        .waitFor({ timeout: 65000 });
      assert.equal(
        await player.locator("iframe").getAttribute("sandbox"),
        "allow-scripts",
      );
      const frame = page.frames().find((f) => f !== page.mainFrame());
      await frame.waitForFunction(
        () => globalThis.TYRANO?.kag?.ftag?.array_tag?.length,
      );
      report.stage = second ? "restore" : "story";
      await story(page, frame, second, { report, screenshot });
      if (!second) {
        report.stage = "sync";
        await click("flush");
        await player.locator('[data-action="flush"]:enabled').waitFor();
        assert(counts.commit > 0);
      }
      report.stage = "exit";
      await click("exit");
      await page
        .locator('#reader[data-state="closed"]')
        .waitFor({ timeout: 40000 });
      assert.equal(await player.locator("iframe").count(), 0);
      assert(counts.head >= 1 && counts.objects > 0 && counts.ranges > 0);
      if (second) assert(counts.read === 1);
      assert.deepEqual(report.errors, []);
    } catch (e) {
      const frame = page.frames().find((f) => f !== page.mainFrame());
      if (frame)
        report.lastPoint = await frame
          .evaluate(() => {
            const game = globalThis.TYRANO?.kag;
            if (!game) return null;
            return {
              scenario: game.stat.current_scenario,
              index: game.ftag.current_order_index,
              tag: game.ftag.array_tag[game.ftag.current_order_index]?.name,
            };
          })
          .catch(() => null);
      console.error(
        report.stage,
        report.lastPoint,
        (await page.locator("#notice").textContent()).slice(0, 100),
        await player.locator("output").allTextContents(),
        counts,
        report.errors,
      );
      await screenshot(page, "failure").catch(() => {});
      throw e;
    }
  } finally {
    await context?.close();
    if (child.exitCode === null) child.kill("SIGTERM");
    await exited;
  }
}

export async function checkSites({ base, root, versionId, manifestSha256 }) {
  assert.equal(versionId, "legacy-512eb028c2f298f534d2de34");
  assert.equal(process.env.WVN_MACHINE_ASSETS, assetOrigin);
  assert(
    root.endsWith("/sandbox") && /^https:\/\/127\.0\.0\.1:\d+$/.test(base),
  );
  const res = await fetch(base + "/catalog/v1/" + manifestSha256 + ".bin", {
    redirect: "error",
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.equal(sha(bytes), manifestSha256);
  const m = JSON.parse(bytes);
  const allowed = new Map(
    [
      ...m.packs,
      ...m.engineResources.files,
      ...m.entries
        .filter((f) => f.length === 5)
        .map((f) => ({ sha256: f[3], bytes: f[2] })),
    ].map((f) => [f.sha256, f.bytes]),
  );
  const failures = [];
  for (const framework of ["vanilla", "react", "vue", "svelte"]) {
    const cwd = join(dirname(root), framework),
      output = join(root, "evidence", framework);
    await mkdir(output, { recursive: true });
    const password = randomBytes(32).toString("hex");
    const report = {
      framework,
      versionId,
      manifestSha256,
      devices: [],
      screens: {},
      errors: [],
      passed: false,
    };
    try {
      for (const second of [false, true]) {
        console.log(
          "partner",
          framework,
          second ? "new-device" : "first-device",
        );
        await device({
          root,
          base,
          versionId,
          manifestSha256,
          cwd,
          password,
          second,
          report,
          output,
          allowed,
        });
      }
      report.passed = true;
    } catch (e) {
      failures.push(framework);
      console.error(
        framework,
        report.stage,
        e.name,
        e.stack
          ?.split("\n")
          .find(
            (s) =>
              s.includes("tyrano-story.mjs") || s.includes("partner-sites.mjs"),
          ),
      );
    } finally {
      await writeFile(
        join(output, "result.json"),
        JSON.stringify(report, null, 2),
        { flag: "wx", mode: 0o600 },
      );
    }
  }
  assert.deepEqual(failures, []);
}
