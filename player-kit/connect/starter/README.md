# 第三方阅读站

这个示例由 Connect 0.1.0-alpha.10 生成。运行 `bunx @web-visual-novel/connect --version` 可查看当前解析到的 CLI 版本。重新生成时请使用新目录，保留原站点的配置和存档。

[npm 包](https://www.npmjs.com/package/@web-visual-novel/connect) · [接入指南](https://github.com/AdingApkgg/wvn/tree/main/player-kit/connect) · [更多示例](https://github.com/AdingApkgg/wvn/tree/main/player-kit/connect#readme)。

在本目录运行 `bun run start`，打开 http://127.0.0.1:4173/ 。若初始化时未加 `--install`，先运行 `bun install --ignore-scripts`。要新建另一个站点，可在父目录运行 `bunx @web-visual-novel/connect another-site --framework vue --install`。

若用 Node.js 24.13+ 初始化，运行 `npm install --ignore-scripts` 和 `npm start`。两种方式均绑定本机回环地址，默认仅本机存档。替换 config.mjs 中的公钥、目录、节点和选择的作品版本时请重新构建。公钥从可信渠道单独取得。

本地测试云存档时，在终端设置环境变量 `WVN_DEMO_LOGIN` 为随机长口令，至少 16 个字符。重启服务后重新登录，存档留在 .data。不要在前端代码或版本库中保存口令。此示例只模拟一个用户，禁止转发到公网。生产宿主需将 serve.mjs 中的登录示例替换成自己的会话，并针对每个账户与版本鉴权。在 HTTPS 下使用 Secure、HttpOnly Cookie。

站点只公开 dist 资源。运行区和沙箱页面必须提供 headers.txt 中的响应头，用实际站点源和运行区 URL 替换占位符。换作品、路由或用户时先 await 元素的 close()，只有 closed 为 true 才能卸载。
