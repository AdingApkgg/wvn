# 把 WVN 播放器嵌进自己的网站

这一层使用 [Lit](https://lit.dev/) 封装 `<wvn-player>`，复用 npm 上的 `@web-visual-novel/player@0.1.0-alpha.14`。游戏仍在只允许执行脚本的独立沙箱里运行。宿主拥有账户、目录选择、播放资格和云存档后端。机器令牌只放在受信任的后端。

## 从空目录运行

宿主可以通过 `wvn-event` 监听 `event.detail.type === "resource-activity"`，用 `event.detail.active > 0` 显示当前场景的读取提示。纯后台预载不计入此数值。

Player 对公开资源的 429、503 按 `Retry-After` 和指数退避最多重试两次。请保留加载提示，避免在组件里反复重建播放器。现有站点可按下方精确版本升级两个依赖并重新构建，无需重新初始化。云存档写入不参与自动重试。

推荐 Bun 1.4.5 或更高版本。无需克隆仓库或全局安装 CLI。[查看命令和示例](https://github.com/AdingApkgg/wvn/tree/main/player-kit/connect#readme)。`--framework` 支持 `vanilla`、`react`、`vue` 和 `svelte`。

```bash
bunx @web-visual-novel/connect my-site --framework react --install
cd my-site
bun run start
```

从 0.1.0-alpha.2 起，单独运行以下命令可查看 Connect CLI 的实际版本。也可以把 `--version` 写成 `-v`。查询版本不会创建站点，请单独运行，勿与目录名或 `--install` 混用。

```bash
bunx @web-visual-novel/connect --version
bunx @web-visual-novel/connect@0.1.0-alpha.10 -v
```

固定版本可用 `bunx @web-visual-novel/connect@0.1.0-alpha.10 my-site --framework react --install`。用 `bun player-kit/connect/bin/wvn-init.mjs` 可从仓库根目录运行源码，参数相同。

打开 [本机阅读站](http://127.0.0.1:4173/)。默认只用本机存档。要验证跨设备同步，先停止上面的本机模式进程。在同一目录运行以下命令，第一行会静默等待你输入测试口令。

```bash
read -rs WVN_DEMO_LOGIN
export WVN_DEMO_LOGIN
bun run start
```

口令至少 16 个字符。演示只模拟一个账户，只允许回环访问。

1. 在第一个浏览器登录，确认页面显示“云存档已连接”。启动作品，在游戏菜单内保存进度，继续读几句，点击“同步存档”再退出。
2. 停掉服务，保留当前终端中的口令和项目内的 `.data/`。在同一目录用 `bun run serve` 重启。
3. 在另一浏览器或全新浏览器配置中打开同一地址，重新登录。在准备完成后确认“已从云端恢复”，再用作品本身的读档菜单载入原槽位，核对保存时的对白。只看见存档列表还不能确认正文可读。

本机模式和登录模式使用不同的存档分区。请勿在游玩时输入个人敏感信息。将 `.data/`、登录口令和数据库留在宿主服务端，禁止把项目根目录当作静态目录。

用 Bun 运行 CLI 时会用 Bun 安装依赖、构建站点和启动云存档服务。已有 Node.js 24.13+ 项目也可以显式用 `node` 运行同一份 CLI，此时生成的脚本使用 npm 和 Node。

已有站点（含用 Connect 0.1.0-alpha.2 生成的站点）请把 `config.mjs` 中 WVN 公共目录的 `assetOrigins` 改为 `["https://cdn.galgame.ing"]`，并更新宿主页 CSP 的 `connect-src`。重新构建即可，无需重新初始化或改动存档。自建目录继续使用自己批准的节点。

CLI 拒绝已存在的目标目录。不带 `--install` 时只生成文件。生成的 `vendor/` 包含适配层源码，安装时只引入所选前端需要的依赖。修改 `config.mjs` 后重新构建。目录公钥应从独立的可信渠道核对，资源节点只允许使用已签名目录与宿主配置的交集。示例的默认配置读取公开目录，隔离验收使用单独的目录和本地资源。

## 接入现有项目

已有项目可以安装组件包，框架本身由宿主提供。

```bash
bun add --exact @web-visual-novel/connect@0.1.0-alpha.10 @web-visual-novel/player@0.1.0-alpha.14
```

前端入口为 `@web-visual-novel/connect`、`/react`、`/vue`、`/svelte`，同一个包的 `/cloud` 用于浏览器，`/server` 只能在后端导入。下文示例使用生成站点的相对路径。例如在现有站点中把 `./vendor/react.mjs` 换成 `@web-visual-novel/connect/react` 即可。两种引入方式只选一种。

从生成目录复制 `assets.mjs` 到宿主根目录，若产物目录不是 `dist`，先调整脚本中的输出路径。构建完执行 `bun assets.mjs`，将 SDK 的 `runtime` 和 `shell` 复制到同源 `/player/`。按 [响应头模板](https://github.com/AdingApkgg/wvn/blob/main/player-kit/connect/starter/headers.txt) 配置运行区 CORS、沙箱 CSP 和父页面来源，参考 [测试站服务端](https://github.com/AdingApkgg/wvn/blob/main/player-kit/connect/starter/serve.mjs)。仅允许前端访问公开文件、签名目录和宿主指定的云存档接口。

```js
import {createStaticCatalog} from "@web-visual-novel/player";
import {httpCloud} from "./vendor/cloud.mjs";
import {catalogOptions, versionId} from "./config.mjs";
import "./vendor/element.mjs";

// 由宿主的登录接口返回稳定的、不含个人信息的分区标识。
const session = await (await fetch("/session")).json();
const catalog = await createStaticCatalog({...catalogOptions, profileKey: session.profileKey});
if (!catalog.find({versionId})) throw Error("VERSION_NOT_REGISTERED");
const options = {...catalog.source, ...(session.cloud ? {cloud: httpCloud()} : {})};
const element = document.createElement("wvn-player");
element.options = options;
element.versionId = versionId;
element.addEventListener("wvn-event", ({detail}) => {
  if (detail.type === "state") console.log(detail.state);
});
document.getElementById("reader").append(element);
```

以下组件都接收相同的 `options` 和 `versionId`。选用一种挂载方法即可，保持 `options` 引用稳定。仅在客户端挂载。

| 宿主 | 导入 | 使用方式 |
| --- | --- | --- |
| React | `import { WvnPlayer } from "./vendor/react.mjs"` | `<WvnPlayer ref={ref} options={options} versionId={versionId} onWvnEvent={onEvent} />` |
| Vue 3 | `import { WvnPlayer } from "./vendor/vue.mjs"` | `<WvnPlayer ref="reader" :options="options" :version-id="versionId" @wvn-event="onEvent" />` |
| Svelte 5 | `import Player from "./vendor/Player.svelte"` | `<Player bind:element {options} {versionId} onWvnEvent={onEvent} />` |

React 用 `ref.current`，Vue 用 `reader.value.element`，Svelte 用 `element` 调用元素方法。浏览器组合事件 `wvn-event` 携带状态、资源进度、成功保存、冲突和错误等信息。CSS 可用 `--wvn-accent`、`--wvn-ink` 与 `::part(screen)`、`::part(controls)` 定制。

- `prepare(signal)` 校验清单并准备本机和云端进度。发生冲突时，先让玩家选择 `resolveCloud("cloud")` 或 `resolveCloud("local")`。后者会提交新版本。
- 由玩家点击触发 `start({playerName})`。需要名字的作品以准备结果为准。`menu()` 打开原生菜单。先在游戏里保存，再用 `flushSaves()` 同步当前快照。
- 在准备阶段可以调用 `history()`、`restoreLocal(id)` 选择本机历史快照。
- 切换路由、账号、版本或卸载前等待 `await element.close()`。仅当 `closed === true` 才离开。冲突或网络中断时保留当前画面供重试，也可让玩家明确选择 `close({localOnly:true})`，下次准备时解决冲突。直接关闭浏览器不能保证异步保存完成。

## 接入宿主的存档服务

[服务端模块](https://github.com/AdingApkgg/wvn/blob/main/player-kit/connect/src/server.mjs) 使用 Bun 和 Node 均可加载的 `node:sqlite` 接口。将以下处理器挂到自己的 HTTP 服务，`authorize` 每次都由后端根据会话、作品权限和已验签注册表推导存档空间。下面的 `sessions`、`canPlay` 由宿主实现。生产反向代理须保留外部 Host，Cookie 应为 Secure、HttpOnly，绑定当前网站。不要把浏览器提交的用户 ID 当成身份。

```js
import {createCloudHandler, saveKeyFor} from "./vendor/server.mjs";
const store = createCloudHandler({
  filename: "/var/lib/reader/saves.sqlite",
  origin: "https://play.example.org",
  async authorize(req, versionId) {
    const user = await sessions.lookup(req);
    if (!user || !await canPlay(user, versionId)) return null;
    return saveKeyFor(catalog, user.profileKey, versionId);
  }
});
// 在读取请求体之前分发。服务退出、在途请求完成后调用 store.close()。
if (req.url.startsWith("/_wvn/")) return store.handle(req, res);
```

页面可继续设置 `Referrer-Policy: no-referrer`。请保留 `httpCloud()` 对单次请求的 `referrerPolicy: "same-origin"`，避免 Firefox 和 WebKit 将同源 POST 的 `Origin` 发送为 `null`。服务端继续校验完整来源、Host 和登录会话。不要为消除 403 放行空来源。

客户端调用同源 POST `/_wvn/head`、`/_wvn/read`、`/_wvn/commit`。请求体为 JSON，二进制按 Base64 传输。写入按 SDK 限制校验路径、文件数、单文件 32 MiB 和合计 64 MiB，服务端重新计算 SHA-256。相同快照共用内容，分区独立保存历史与游标。写入在事务内比较游标，重送同一次操作返回原回执。并发冲突不自动覆盖。默认每个分区最多 5,000 次提交，到达上限拒绝新写入，保留旧数据。

此后端用于单机接入和联调。部署前应按可用磁盘设置配额、请求速率、存档保留策略和备份。SQLite 存档库不会和主站账号自动互通。公开游戏目录也不提供个人存档访问权限。

## 在源码仓库验证

```bash
cd player-kit/connect
bun install --frozen-lockfile --ignore-scripts
bun test test/*.test.mjs
```

[两套 MCP、测试目录和端到端验收](https://github.com/AdingApkgg/wvn/tree/main/machine) 提供从转换到站点接入及回退的步骤。

## 处理游戏退出和预载暂停

监听 `wvn-event` 的 `detail`。收到 `ended` 后可调用 `await element.close()`，仅在 `closed` 为真时离开页面。后台失败的 `error.scope` 为 `background`，若 `retryable` 为真可由用户稍后调用 `await element.resumePreload()`。
