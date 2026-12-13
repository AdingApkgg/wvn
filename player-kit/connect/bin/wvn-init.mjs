#!/usr/bin/env bun
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { execFileSync } from "node:child_process";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    framework: { type: "string", short: "f", default: "vanilla" },
    install: { type: "boolean" },
    version: { type: "boolean", short: "v" },
    help: { type: "boolean", short: "h" },
  },
});
// 由启动 CLI 的运行时决定整条工具链，避免 Bun 生成的项目还依赖 npm。
const bun = Boolean(process.versions.bun);
const pm = bun ? "bun" : "npm";
const targets = {
  vanilla: [],
  react: ["@lit/react", "react", "react-dom"],
  vue: ["vue"],
  svelte: ["svelte", "@sveltejs/vite-plugin-svelte"],
};
const root = new URL("../", import.meta.url);
const metadata = JSON.parse(await readFile(new URL("package.json", root)));
if (values.version && process.argv.length === 3) {
  console.log(metadata.version);
  process.exit(0);
}
const fw = values.framework;
if (
  values.version ||
  values.help ||
  !Object.hasOwn(targets, fw) ||
  positionals.length !== 1 ||
  !positionals[0]
) {
  console.log(
    "wvn-init <新目录> --framework vanilla|react|vue|svelte [--install]\nwvn-init --version | -v",
  );
  process.exit(values.help && !values.version ? 0 : 2);
}
const versions = { ...metadata.dependencies, ...metadata.devDependencies };
const dependencies = Object.fromEntries(
  [
    "lit",
    "@web-visual-novel/player",
    ...targets[fw].filter((x) => !x.startsWith("@sveltejs")),
  ].map((x) => [x, versions[x]]),
);
const devDependencies = { vite: versions.vite };
if (fw === "svelte")
  devDependencies["@sveltejs/vite-plugin-svelte"] =
    versions["@sveltejs/vite-plugin-svelte"];
const destination = resolve(positionals[0]);
await mkdir(destination, { mode: 0o700 });
const save = (name, text) =>
  writeFile(resolve(destination, name), text + "\n", { flag: "wx" });
const starter = new URL("starter/", root);
for (const file of await readdir(starter))
  await cp(new URL(file, starter), resolve(destination, file), {
    recursive: true,
    force: false,
    errorOnExist: true,
  });
await cp(new URL("src/", root), resolve(destination, "vendor"), {
  recursive: true,
  force: false,
  errorOnExist: true,
});
const framework = {
  vanilla: `import "./vendor/element.mjs";
 export function mount(container,{options,versionId,onWvnEvent}){
 const node=document.createElement("wvn-player");
 node.options=options;node.versionId=versionId;
 node.addEventListener("wvn-event",onWvnEvent);
 container.append(node);
 }`,
  react: `import {createElement} from "react";
 import {createRoot} from "react-dom/client";
 import {WvnPlayer} from "./vendor/react.mjs";
 export function mount(container,props){createRoot(container).render(createElement(WvnPlayer,props))}`,
  vue: `import {createApp,h} from "vue";
 import {WvnPlayer} from "./vendor/vue.mjs";
 export function mount(container,props){createApp({render:()=>h(WvnPlayer,props)}).mount(container)}`,
  svelte: `import {mount as render} from "svelte";
 import Player from "./vendor/Player.svelte";
 export function mount(container,props){render(Player,{target:container,props})}`,
};
await save("mount.mjs", framework[fw]);
if (fw === "svelte")
  await save(
    "vite.config.mjs",
    'import {svelte} from "@sveltejs/vite-plugin-svelte";\nexport default {plugins:[svelte()]};',
  );
await save(
  "package.json",
  JSON.stringify(
    {
      name: "wvn-reader-" + fw,
      private: true,
      type: "module",
      engines: bun ? { bun: ">=1.4.5" } : metadata.engines,
      dependencies,
      devDependencies,
      scripts: bun
        ? {
            build: "bun --bun vite build && bun assets.mjs",
            start: "bun run build && bun serve.mjs",
            serve: "bun serve.mjs",
          }
        : {
            build: "vite build && node assets.mjs",
            start: "npm run build && node serve.mjs",
            serve: "node serve.mjs",
          },
    },
    null,
    2,
  ),
);
await save(".gitignore", "node_modules/\ndist/\n.data/\n.env*");
if (values.install)
  execFileSync(
    bun ? process.execPath : pm,
    bun
      ? ["install", "--ignore-scripts"]
      : ["install", "--ignore-scripts", "--no-audit", "--no-fund"],
    { cwd: destination, stdio: "inherit" },
  );
console.log(
  "已创建",
  destination,
  "。进入目录后运行",
  (values.install ? "" : pm + " install && ") +
    (bun ? "bun run start" : "npm start"),
);
