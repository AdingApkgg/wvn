import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const previous = /^(?:@(?:base-ui|radix-ui)\/|(?:radix-ui|tailwind-merge|shadcn|lucide(?:-react)?|tw-animate-css)(?:\/|$))/;
const files = readdirSync(new URL("../src", import.meta.url), { recursive: true })
  .filter(f => /\.(?:css|[mc]?[jt]sx?)$/.test(f)).map(f => "src/"+f);
test("主站和锁文件只有 Kumo、Phosphor 和 Tailwind 作为直接 UI 依赖", () => {
  for (const pkg of [JSON.parse(read("package.json")),Bun.JSONC.parse(read("bun.lock")).workspaces[""]]) {
    assert.deepEqual(Object.keys({...pkg.dependencies,...pkg.devDependencies}).filter(x => previous.test(x)), []);
    const deps = {...pkg.dependencies, ...pkg.devDependencies};
    for (const name of ["@cloudflare/kumo", "@phosphor-icons/react", "tailwindcss", "@tailwindcss/vite"]) assert.ok(deps[name]);
  }
});
test("站点、构建和浏览器夹具不直接使用旧组件、图标或样式插件", () => {
  const imports = /(?:from\s*|import\s*(?:\(\s*)?|@import\s*)["']([^"']+)["']/g;
  const sites = [...files, "vite.config.ts", ...readdirSync(new URL(".", import.meta.url))
    .filter(f => /(?:browser\.mjs|fixture\.jsx)$/.test(f)).map(f => "tests/"+f)];
  assert.deepEqual(sites.filter(f => [...read(f).matchAll(imports)].some(x => previous.test(x[1]))), []);
  assert.match(read("src/components/site-navigation.tsx"), /@phosphor-icons\/react/);
});
test("主站由 Tailwind 编译 Kumo 主题，沿用系统字体，避免叠加独立样式", () => {
  const css = files.filter(f => f.endsWith(".css")).map(read).join("\n");
  assert.match(css, /@import "@cloudflare\/kumo\/styles\/tailwind";\s*@import "tailwindcss"/);
  assert.match(css, /@source "\.\.\/node_modules\/@cloudflare\/kumo\/dist\/\*\*\/\*\.js"/);
  assert.match(read("vite.config.ts"), /tailwindcss\(\)/);
  assert.equal(css.match(/styles\/standalone|@font-face\b|--font-sans\s*:/g), null);
});
