# WVN Player Kit

[快速接入 · Lit 组件、React / Vue / Svelte、初始化 CLI 和宿主云存档](connect/)

[npm 安装包](https://www.npmjs.com/package/@web-visual-novel/player/v/0.1.0-alpha.11) · [签名目录](https://wg.saop.cc/assets/wvn-player/catalog/v1/catalog.json) · [主站验签公钥](catalog-public.jwk) · [静态接入](packages/player/README.md#静态目录)

## 用 Bun 新建带云存档后端的站点

[初始化工具](https://www.npmjs.com/package/@web-visual-novel/connect) 可直接运行，无需克隆仓库。[查看示例](https://github.com/AdingApkgg/wvn/tree/main/player-kit/connect#readme)。`react` 还可以换成 `vue`、`svelte` 或 `vanilla`。

```sh
bunx @web-visual-novel/connect --version
bunx @web-visual-novel/connect my-site --framework react --install
cd my-site
bun run start
```

默认采用本机存档。登录和跨浏览器读档按[接入说明](connect/README.md#从空目录运行)启用。站点只需要 Bun，管理工具和 MCP 服务的运行要求见[独立文档](../machine/README.md)。

## 直接运行第三方作品页

在仓库根目录执行下面三行，即可用锁定的公开 npm 包启动[独立示例](examples/static-site/)。它从主站读取签名目录与版本清单，浏览器向资源节点按需读取游戏，进度保存在自己网站的浏览器存储区。

```sh
cd player-kit/examples/static-site
bun install --frozen-lockfile --ignore-scripts
bun run start
```

打开 [本机示例](http://127.0.0.1:4173/)。选版和公钥配置在 [config.mjs](examples/static-site/config.mjs)，准备、启动和退出逻辑在 [host.mjs](examples/static-site/host.mjs)。自有站点可用 `SITE_ORIGIN=https://play.example.com bun run build` 生成独立的静态目录。如果你的站点要自行实现启动鉴权，请看下方的[动态接入](#动态接入)。

## 独立接入和发布

读取已有目录只需要 SDK 和固定公钥。只有自己发布目录时才需要导出工具和签名私钥。

在宿主构建时固定公钥。不要同时信任同一未知来源临时返回的目录和公钥。将安装包内的 shell 和 runtime 部署在宿主同源，使用 createStaticCatalog 读取目录，向 assetOrigins 传入你允许的节点，例如 https://cdn.galgame.ing 。只从签名目录和宿主共同允许的节点获取对象。用 findAll 选择作品与版本，用 forOrigin 切换下一次启动的节点。独立接入无需访问主站数据库。主站的账号、游玩资格、分级和云端管理继续走原有鉴权。

发布机在候选版本生效前运行 `node --experimental-transform-types player-kit/tools/release-catalog.mjs release.json`。仅服务端设置 WG_RESOURCE_DATABASE_URL、WG_B2_CONTROL_FILE 以及指向签名私钥文件的 WVN_CATALOG_PRIVATE_JWK。副本站点要使用自己的密钥。release.json 需要 dir、namespace、inventorySha256、assetOrigins、expectedVersions 和 versionIds 白名单。仅当全部已发布作品均允许公开分发时才用 allPublished 设为 true。目录先在隔离目录生成，核对后随版本切换。任一清单校验失败即中止。已存在的摘要文件逐字节核对并复用，原始游戏资源无需重新上传。

Player Kit 自有代码和示例采用 [MIT 许可证](./LICENSE)。第三方代码、引擎与游戏资源的许可范围见[来源说明](packages/player/NOTICE.md)。

### 首帧预取的离线采集

Player 自 `0.1.0-alpha.11` 起支持首帧预取。该版本压缩包内 README 中的“尚未发布”说明已过时。采集由版本维护方在测试站执行一次，接入方使用升级后的 SDK 和签名目录即可。提示只影响可选读取，`startupPaths` 仍用于同步启动必需资源。

1. 使用一个版本、一个空白测试身份、一个播放器。每轮创建全新浏览器配置，禁用首帧提示。用本地验过 SHA-256 的副本响应匿名资源请求，拒绝其它地址。不要在用户页面或已有玩家身份上采集。
2. 在导航前注入下方观察器。用同一个系统时钟记录准备起点和首张有效游戏画面的采样时间。检查画面，排除空白、引擎加载图和进度条。`started` 事件与首帧可能先后互换。截帧判据由作品验收器决定。
3. 为每轮保留独立 `first.png` 与 `report.json`，记录版本、清单摘要、实测时间、读取和错误。确认首帧与启动都正常后，只把通过人工检查的校准样本交给归集器。

```js
import {observeFirstFrameReads} from './tools/first-frame-trace.mjs'

await page.addInitScript(observeFirstFrameReads)
// 现有验收器导航、准备、启动，记录 begin、frame、首帧 PNG 和错误。
const reads = await page.evaluate(() => window.wvnFirstFrameReads)
const report = {
  mode: 'trace', passed, versionId, manifestSha256, frame, firstSha256,
  errors, foreign, app: {times: {begin}, reads, errors: playerErrors}
}
```

`begin`、`frame` 为 Unix 毫秒。三个错误或越界请求列表须为空，`firstSha256` 为同目录截图的 SHA-256。归集器只保留版本、清单摘要和首帧前的资源标识，不输出原始回执。也可以在验收器里直接调用 `firstFrameTrace({versionId, manifestSha256, begin, frame, reads})`，收集成 JSON 数组。

```sh
bun tools/collect-first-frame.mjs qa/chromium/report.json qa/firefox/report.json qa/webkit/report.json > first-frame-traces.json
```

导出时在 `release.json` 设置 `firstFrameTracesFile`，路径相对于导出进程工作目录。编程接口是 `exportCatalog({...options, firstFrameTraces})` 或 `exportDatabaseCatalog({...options, firstFrameTraces})`。导出器读取[离线校准规则](tools/first-frame-policy.mjs)，也可用参数 `firstFramePolicy` 传入规则数组。每版对应一条 `{versionId, manifestSha256, kernels, digests}`。同一版和清单摘要下，规则缺失、重复、内核列表非法或没有校准样本时省略提示。传入空数组可关闭整批提示。

只导出规则、清单登记、校准记录三者交集。文件须在超过半数的校准样本中出现，单轮重复读取只算一票。签名目录包含版本、清单摘要、允许的内核及最多 64 个文件摘要。原文件、Pack 与版本清单均不变，无需重新上传。目录过大时先移除可选提示再重新签名，必需内容仍按原上限校验。

SDK 先完成本次启动的必需读取。若这一步耗时达到 1.5 秒，即使命中签名规则，也直接按需加载。该耗时包含文件校验和本地存储开销，不能用来反推用户带宽。

新增规则时按版本和内核分别测量开关两组的冷启动中位数、资源请求次数、沙箱读取次数与传输字节。在不同延迟和带宽下逐项比对对象摘要与 Range，检查预算到期是否导致前台重复取同一区间。仅把对照中真正提前交付的可选文件摘要放入 `digests`。任一内核的收益不稳定，移除对应的 `kernels` 项后重新签名。清单变化必须重新校准。接入方可在启动前[单独关闭预取](packages/player/README.md#首帧预取)。

## 动态接入

当宿主需要通过自己的后端签发启动信息时，可使用下方的动态示例。接入方沿用自己的作品页、账号、导航、按钮、统计和资源存储。网页直接导入 SDK，游戏仍运行在只有 `allow-scripts` 的子沙箱。无需部署 WVN 全站、登录本站或调用 MCP。

[播放器 API](packages/player/README.md) · [最小页面](examples/index.html) · [前端对接](examples/host.mjs) · [后端示例和响应头](examples/site.mjs) · [测试范围](验收.md)

### 使用自己的启动接口

1. 源码接入时保留 `examples` 与 `packages/player` 的相对位置。使用 Bun 安装 `bun add --exact @web-visual-novel/player@0.1.0-alpha.11`，或从本地安装 `bun add ./web-visual-novel-player-0.1.0-alpha.11.tgz`。已发布的 `@web-visual-novel/player@0.1.0-alpha.4` 只支持本机存档。三个公开入口分别为 `@web-visual-novel/player`、`@web-visual-novel/player/resources`、`@web-visual-novel/player/saves`。本包不依赖 React 或本站数据库。
2. 把包里的 `shell/` 和 `runtime/` 原样放在自己 HTTPS 站点的 `/packages/player/` 下。静态服务器按 `staticHeaders(origin, pathname)` 给两个沙箱文档和运行模块加响应头。文档路径直接返回对应文件，禁止跳登录页、SPA 回退和跨域重定向。宿主页面 CSP 需要允许同源 frame 和登记的资源域名。只给公开运行模块开放跨域读取，账号接口沿用宿主鉴权。
3. 给有权使用的作品准备已经转换好的 WVN Pack v1 或 CAS 清单、配套对象和引擎登记信息。不要重新序列化清单。示例需要同站点的启动接口。`file://` 双击页面不会运行游戏。交付包不带作品或引擎二进制。
4. 在自己的请求处理器中按下例挂载一个已登记版本。`identify` 由接入方实现，按登录会话和游玩许可返回稳定的匿名分区名，拒绝时返回 `null`。浏览器不能自己选择他人的身份。`createSite` 只提供元数据，不代理资源正文。其他请求回到站点原有路由。

```js
import {createSite} from './examples/site.mjs'

const route = await createSite({
  origin: 'https://play.example',
  assetOrigin: 'https://assets.example',
  entry: trustedVersion.entry,
  manifest: trustedVersion.manifestBytes,
  saveCompatibilityId: trustedVersion.saveCompatibilityId,
  sharedEngine: trustedVersion.sharedEngine,
  startupPaths: trustedVersion.startupPaths,
  mode: 'demand',
  identify: async (request, versionId) => {
    const user = await mySite.authorizePlay(request, versionId)
    return user?.saveNamespace ?? null
  }
})

export async function handle(request) {
  return (await route(request)) ?? mySite.handle(request)
}
```

5. 在站内作品页挂载 `createPlayer`。直接用 `examples/index.html` 时，按示例路径提供 HTML、`host.mjs` 和 SDK 的 `src` 文件。对象地址默认按 `/objects/<sha256>.bin` 生成，目录不同只改 `objects.locate`。对象服务需要支持字节区间和可读的 `Content-Range`，无服务端实时打包。
6. 复查同一账号退出重进时能读回原生存档，换账号时看不到原有本机历史。切换路由前等待 `close()` 返回 `closed: true`。如果需要给原生按钮留出空间，宿主可以完全替换示例工具栏。

## 版本登记

从构建时已审核的版本登记表取得 `entry` 和原始清单。不能用用户临时粘贴的未知脚本路径作为引擎。`createSite` 只选取公开字段，计算字节数、SHA-256、清单声明的资源域名、inventorySha256 和 engineReleaseId。页面得到的 `policy.versions` 是宿主提供的信任依据。授权结果只决定 profileKey、有效期和已登记的版本。

| 字段 | 约定 |
| --- | --- |
| `entry.id`、`versionId` | 与清单中的 pilot、versionId 一致。业务作品 ID 由宿主映射到该版本 |
| `entry.title`、`engine` | 展示标题与引擎指纹。沿用转换生成的值 |
| `runtimeKind` | ONS 按原登记表省略。其他为 `Artemis`、`Tyrano` 或 `RenPy` |
| `engineFiles`、`packageFiles` | 引擎和启动文件路径到 SHA-256 的映射，保持原始大小写 |
| `mount`、`extraMount` | 沿用游戏虚拟文件系统的存档挂载点。Tyrano 可以为 null |
| `sharedEngine` | 使用 RenPy 共用引擎时设为 true。原版与共用引擎的存档分区分开 |
| `saveCompatibilityId` | 由宿主在不兼容版本间分别登记。不要使用每次请求随机生成的值 |
| `startupPaths` | 可选。引擎在异步加载器就绪前会同步引用的已登记文件，如网页字体或启动图标。最多 256 项、32 MiB。不能填任意 URL |

## 沿用站点自己的云存档

保留现有登录与作品授权。站点实现 [CloudPort](packages/player/README.md#可选云存档)，传给 `createPlayer`。接口不依赖 WG 账号、域名、数据库或统一的网络协议。参照 [内存服务示例](examples/memory-cloud.mjs) 实现服务端事务。前端只转交这一版作品的存档请求。

```ts
import type { CloudPort } from '@web-visual-novel/player/saves'

// siteSaves 是宿主已有的鉴权客户端。客户端需要能无损传输 Uint8Array。
const cloud: CloudPort = {
  head: (key, signal) => siteSaves.head(key, { signal }),
  read: (key, id, signal) => siteSaves.read(key, id, { signal }),
  commit: (key, input, signal) => siteSaves.commit(key, input, { signal })
}
```

在 [前端示例](examples/host.mjs) 中替换 `const cloud=undefined`。不接云端时保留默认值即可。示例用原生对话框让玩家选择进度，接入方可以换成自己的界面。切换登录账号前先等待旧实例退出。若玩家选择仅在本机保存，要提示该设备上的进度还没有同步。

服务端按当前会话和登记表校验完整分区，原子提交版本、游标和去重回执。不要用裸文件覆盖，也不要把来自另一账号的同摘要文件当作读档授权。游戏文件的公共缓存和玩家存档分开存储。真实对接时至少要用两个受控账号核对隔离，并测试撤销权限、并发编辑和服务端重启后的重试。

## 验证与升级

在目录根运行 `node --test packages/player/test/*.test.mjs examples/site.test.mjs` 可执行无外网测试。`examples/check-storage.mjs` 暴露的 `checkStorage()` 用于全新临时浏览器环境，会写入随机隔离的测试分区。只在 QA 中调用。

运行时已经随源码提供，接入方不需要生成它。维护者要从 WVN 项目提取新驱动时，用 `node tools/runtime.mjs /path/to/wvn`。工具会先核对 `tools/upstream-sha256.json`。锁定文件不同时先审阅变更和提取逻辑，再更新锁和重跑浏览器回归。不要直接拿旧驱动覆盖新版。升级时同步替换宿主包和沙箱静态文件。

本版提供可选的云存档接口。持久化服务、一起玩房间、托管站点接口和 AI 管理工具由接入方单独部署。
