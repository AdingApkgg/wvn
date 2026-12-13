// 先在全新 QA 目录执行 operator init，再为四个独立的站点固定这次的公钥。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile, access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, isAbsolute } from "node:path";

const {
  WVN_MACHINE_ROOT: root,
  WVN_MACHINE_ORIGIN: origin,
  WVN_MACHINE_ASSETS: assetOrigin,
} = process.env;
assert(isAbsolute(root) && root.endsWith("/sandbox"));
assert(/^https:\/\/127\.0\.0\.1:\d+$/.test(origin));
assert.equal(assetOrigin, "https://assets.qa.invalid");
const publicKey = JSON.parse(await readFile(join(root, "public.jwk"), "utf8"));
assert(!publicKey.d && publicKey.kty === "EC" && publicKey.crv === "P-256");
const cli = fileURLToPath(
  new URL("../../player-kit/connect/bin/wvn-init.mjs", import.meta.url),
);
const dir = dirname(root);
const sites = ["vanilla", "react", "vue", "svelte"];
for (const name of sites)
  await assert.rejects(access(join(dir, name)), { code: "ENOENT" });
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    /^(PATH|HOME|TMPDIR|BUN_INSTALL_CACHE_DIR|NODE_EXTRA_CA_CERTS|https?_proxy|no_proxy|npm_config_(offline|cache|strict_ssl|https_proxy|proxy))$/i.test(
      key,
    ),
  ),
);
for (const name of sites) {
  const opts = { env, stdio: "inherit", timeout: 120000 };
  execFileSync(
    process.env.WVN_TEST_SITE_RUNTIME === "node" ? process.execPath : "bun",
    [cli, name, "--framework", name, "--install"],
    { ...opts, cwd: dir },
  );
  const cwd = join(dir, name);
  const catalogOptions = {
    catalogUrl: origin + "/catalog/v1/catalog.json",
    publicKey,
    assetOrigins: [assetOrigin],
    mode: "demand",
    runtimeBase: "/player/",
  };
  await writeFile(
    join(cwd, "config.mjs"),
    "export const catalogOptions=" +
      JSON.stringify(catalogOptions) +
      ';\nexport const versionId="legacy-512eb028c2f298f534d2de34";\n',
  );
  execFileSync(
    process.env.WVN_TEST_SITE_RUNTIME === "node" ? "npm" : "bun",
    ["run", "build"],
    { ...opts, cwd },
  );
}
