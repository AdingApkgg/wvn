import { reactRouter } from "@react-router/dev/vite";
import { compile } from "@mdx-js/mdx";
import connect from "./player-kit/connect/package.json" with { type: "json" };
import player from "./player-kit/packages/player/package.json" with { type: "json" };
import { defineConfig, normalizePath, type Plugin } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
// 只编译明确登记的仓库内 MDX。禁止将运行时请求或其他笔记作为代码。
const guide = normalizePath(fileURLToPath(new URL("./docs/portal/index.mdx", import.meta.url)));
const docs: Plugin = {
  name: "wvn-docs",
  enforce: "pre",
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
  build: { sourcemap: false },
});
