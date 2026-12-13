# 把 WVN 播放器嵌进自己的网站

这一层使用 [Lit](https://lit.dev/) 封装 `<wvn-player>`，复用 npm 上的 `@web-visual-novel/player@0.1.0-alpha.6`。游戏仍在只允许执行脚本的独立沙箱里运行。宿主拥有账户、目录选择、播放资格和云存档后端。机器令牌只放在受信任的后端。

## 从空目录运行

需要 Node.js 24.13+ 和 npm。在仓库根目录选择一套框架运行，`--framework` 支持 `vanilla`、`react`、`vue` 和 `svelte`。CLI 和适配层随本仓库分发，无需全局注册命令。

```bash
node player-kit/connect/bin/wvn-init.mjs reader --framework react --install
cd reader
npm start
```

打开 [本机阅读站](http://127.0.0.1:4173/)。默认只用本机存档。要验证跨设备同步，在测试站所在终端设置仅本次使用的随机口令，再运行以下命令。用第二个浏览器登录同一测试身份即可恢复。

```bash
read -rs WVN_DEMO_LOGIN
export WVN_DEMO_LOGIN
npm start
```

口令至少 16 个字符。重启后需重新登录。演示只模拟一个账户，只允许回环访问。请勿在游玩时输入个人敏感信息。将 `.data/`、登录口令和数据库留在宿主服务端，禁止把项目根目录当作静态目录。

CLI 拒绝已存在的目标目录。不带 `--install` 时只生成文件。生成的 `vendor/` 包含适配层源码，安装时只引入所选前端需要的依赖。修改 `config.mjs` 后重新构建。目录公钥应从独立的可信渠道核对，资源节点只允许使用已签名目录与宿主配置的交集。示例的默认配置读取公开目录，隔离验收使用单独的目录和本地资源。

## 接入现有项目

先用 CLI 生成相应框架的示例，再将 `vendor/`、`assets.mjs` 和所需依赖带入现有构建。构建完执行 `node assets.mjs`，将 SDK 的 `runtime` 和 `shell` 复制到同源 `/player/`。按 [响应头模板](starter/headers.txt) 配置运行区 CORS、沙箱 CSP 和父页面来源，参考 [测试站服务端](starter/serve.mjs)。仅允许前端访问公开文件、签名目录和宿主指定的云存档接口。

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

[服务端模块](src/server.mjs) 使用 Node 内置 SQLite。将以下处理器挂到自己的 HTTP 服务，`authorize` 每次都由后端根据会话、作品权限和已验签注册表推导存档空间。下面的 `sessions`、`canPlay` 由宿主实现。生产反向代理须保留外部 Host，Cookie 应为 Secure、HttpOnly，绑定当前网站。不要把浏览器提交的用户 ID 当成身份。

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

客户端调用同源 POST `/_wvn/head`、`/_wvn/read`、`/_wvn/commit`。请求体为 JSON，二进制按 Base64 传输。写入按 SDK 限制校验路径、文件数、单文件 32 MiB 和合计 64 MiB，服务端重新计算 SHA-256。相同快照共用内容，分区独立保存历史与游标。写入在事务内比较游标，重送同一次操作返回原回执。并发冲突不自动覆盖。默认每个分区最多 5,000 次提交，到达上限拒绝新写入，保留旧数据。

此后端用于单机接入和联调。部署前应按可用磁盘设置配额、请求速率、存档保留策略和备份。SQLite 存档库不会和主站账号自动互通。公开游戏目录也不提供个人存档访问权限。

## 验证

```bash
cd player-kit/connect
npm ci --ignore-scripts
npm test
```

[两套 MCP、测试目录和端到端验收](../../machine/README.md) 提供从转换到站点接入及回退的步骤。
