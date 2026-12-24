import { reactRouter } from "@react-router/dev/vite";
import { compile } from "@mdx-js/mdx";
import connect from "./player-kit/connect/package.json" with { type: "json" };
import player from "./player-kit/packages/player/package.json" with { type: "json" };
import { defineConfig, normalizePath, type Plugin } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
// 只编译明确登记的仓库内 MDX。禁止将运行时请求或其他笔记作为代码。
const guide = normalizePath(fileURLToPath(new URL("./docs/portal/index.mdx", import.meta.url)));
const docs: Plugin = {
  name: "wvn-docs",
  enforce: "pre",
  async configurePreviewServer(server) {
    if (process.env.IS_RR_BUILD_REQUEST !== "yes") return;
    // 在预渲染开始前载入 RR 同一个服务端入口，避免冷启动占用首个数据请求的超时额度。
    const entry = resolve(server.config.root, "build/server/index.js");
    await import(pathToFileURL(entry).href);
  },
  async transform(source, id) {
    if (normalizePath(id) !== guide) return;
    if (connect.dependencies["@web-visual-novel/player"] !== player.version)
      throw Error("SDK_VERSION_MISMATCH");
    const mdx = source.replaceAll("CONNECT_VERSION", connect.version)
      .replaceAll("PLAYER_VERSION", player.version);
    return { code: String(await compile(mdx)), map: null };
  },
};

export default defineConfig({
  plugins: [docs, tailwindcss(), reactRouter()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  // 让服务端构建裁掉未用图标，避免预渲染首请求在运行时加载整个图标库。
  ssr: { noExternal: ["@phosphor-icons/react", "@cloudflare/kumo"] },
  // React Router 构建时从本地预览服务取回 /docs 和 /docs.data。
  preview: { host: "127.0.0.1" },
  build: { sourcemap: false },
});
