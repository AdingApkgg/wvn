# @web-visual-novel/player · 0.1.0-alpha.11

Player Kit 自有代码和示例采用 [MIT 许可证](./LICENSE)。第三方代码、引擎与游戏资源的许可范围见[来源说明](NOTICE.md)。

让已有作品页直接挂载 WVN 播放器。宿主负责页面、账号、作品授权和资源地址。SDK 管理引擎沙箱、Pack/CAS 读取和浏览器本机存档。网页无需跳转，游戏脚本只在单独的沙箱内执行。

## 安装

```sh
bun add --exact @web-visual-novel/player@0.1.0-alpha.11
```

这是预发布版本，亦可用 `bun add ./web-visual-novel-player-0.1.0-alpha.11.tgz` 离线安装。完整宿主示例在 WVN 源码的 `player-kit/examples/` 下。请同时部署同一版本的静态文件，升级时一并更新。

## 静态目录

[GitHub 源码、目录导出和完整示例](https://github.com/AdingApkgg/wvn/tree/main/player-kit) · [问题反馈](https://github.com/AdingApkgg/wvn/issues)

从宿主配置读取受信的 P-256 公钥，也可用构建时固定的原始目录 SHA-256。资源镜像必须同时获得宿主和目录批准。版本清单与目录放在一起。播放器模块和沙箱由宿主同源提供。

```js
import {createPlayer,createStaticCatalog} from '@web-visual-novel/player'

const library = await createStaticCatalog({
  catalogUrl: 'https://metadata.example/catalog.json',
  publicKey: trustedPublicJwk,
  assetOrigins: ['https://cdn.example', 'https://oss.example']
})
const editions = library.findAll({vndb: 'v1234'})
// 由宿主展示 editions 并让玩家选版和节点
const game = library.find({versionId: selectedVersionId})
if (!game) throw Error('版本未上架')
const player = createPlayer(container, library.forOrigin(selectedOrigin))
await player.prepare(game)
// 在玩家点击时调用 player.start()，退出时检查 await player.close() 的结果
```

默认使用独立的本地访客分区。多账号站点须提供稳定的 profileKey 或由 resolveLaunch 返回鉴权结果。CloudPort 继续由宿主实现。静态文件可被直接读取，受限作品应沿用授权服务和受控对象访问。

## 最小接入

将本包的 `runtime/` 和 `shell/` 按原目录结构放在宿主同源的 `/packages/player/` 下，配置静态文件响应头。页面提供容器与开始、退出按钮。使用打包工具时可按下列方式导入。直接引用源码时改用 `../packages/player/src/index.mjs`。

```js
import { createPlayer } from '@web-visual-novel/player'

const player = createPlayer(document.querySelector('#game'), {
  policy, catalog, objects, mode: 'demand'
})
const off = player.onEvent(event => {
  if (event.type === 'resource-activity') {
    document.querySelector('#game').setAttribute('aria-busy', String(event.active > 0))
  }
  if (event.type === 'error') console.error(event.code)
  if (event.type === 'saved') console.log(event.revisionId)
})
const info = await player.prepare({ versionId })
startButton.onclick = () => player.start(info.needsPlayerName
  ? { playerName: nameField.value } : undefined)
exitButton.onclick = async () => {
  const result = await player.close()
  if (!result.closed) return showSaveError()
  off()
  leaveGame()
}
```

在 `prepare` 前订阅，初值按 0 处理。`resource-activity` 在未完成的沙箱请求数变化时触发。收到 `ons-resource` 或 `cache-resource` 后计入，直到回复成功或失败、取消或播放器释放。等待包含宿主排队、缓存读取、下载正文与摘要校验。即使两个请求共用一次下载，也分别计数。

宿主可用 `active > 0` 控制场景加载提示。`session.fill()` 自身不会增加计数，后台预载期间沙箱等待同一资源仍会计入。全版本下载进度继续看 `progress` 的 `cache` 阶段。

`policy` 来自宿主可信的版本登记表。`catalog.resolve` 经过宿主授权后返回当前玩家的启动描述。`catalog.readManifest` 返回登记版本的清单原始字节。`objects.locate` 仅根据 SHA-256 和长度定位公共对象。所有类型见 `index.d.ts`、`resources.d.ts`、`saves.d.ts`。

| 入口 | 可单独使用的能力 |
| --- | --- |
| `@web-visual-novel/player` | `createPlayer`、开始、游戏菜单、事件、存档与退出 |
| `@web-visual-novel/player/resources` | `openReader` 校验清单和摘要，按文件及字节区间读取 |
| `@web-visual-novel/player/saves` | `openLocalSaves`、`validateSnapshot`、`snapshotDigest`、本机历史和恢复 |

`prepare` 可以传入 AbortSignal。每个容器同时只能有一个实例。`start` 从用户点击入口调用。`started` 表示引擎已启动，剧情可推进和读档成功要另外验收。`menu()` 请求游戏原生菜单。`flushSaves()` 只持久化已产生的引擎快照，游戏里的原生存档仍由玩家操作。退出失败时保留当前游戏，阻止宿主导航。退出成功后重进请新建实例。

`history()` 返回当前分区的历史。`restoreLocal(revisionId)` 只允许在准备完成、尚未启动时调用，使用当前版本号做并发检查。禁止把浏览器存档分区标识当作服务器登录凭证。切换账号前先关闭旧实例。同源内的可信宿主代码能访问本机存档，站点需要自行管理设备和账号边界。

## 首帧预取

当前源码支持签名目录的 `registration.firstFrameHints`。此功能尚未发布到上面的 npm 版本。宿主无需自行抓包，使用新版目录和播放器即可。需要关闭时，将开关传给 `createPlayer`。

```js
const player = createPlayer(container, {...library.source, firstFrameHints: false})
```

- 只有当前版本、清单 SHA-256 与签名提示一致，且命中 `kernels` 中的桌面 `chromium`、`firefox` 或 `webkit` 才尝试预取。识别依据是浏览器报告的 UA，仅用于性能选择，不能作权限判断。移动端、无法识别或缺少内核列表时跳过。`firstFrameHints: true` 也不会强开未校准的组合。
- `demand` 与 `background` 在必需文件就绪后才尝试预取，`complete` 和浏览器明确启用节省流量时跳过。没有提示、版本或清单摘要不符时照常按需读取。提示不能指定 URL、绕过登记、改变存档身份或代替严格校验的 `startupPaths`。
- 每次准备最多并行 2 个可选读取。按实际 CAS 或 Pack 窗口规划至多 8 个请求、4 MiB 正文和 4 MiB 交付文件。共享窗口只算一次。预算不包含必需读取、目录、请求头和协议开销。
- 先读取并校验必需文件，包括非 ONS 引擎的启动文档。从开始读取必需文件到准备就绪，若耗时达到 1.5 秒，这次启动跳过预取。计时不含此前的目录、清单、存档检查，不发测速请求。
- 通过上述检查后，预取本身最多运行 1.5 秒，不额外等待提示完成。只随沙箱初始化交付已经校验好的文件，此后停止排新任务。前台可以接手已发出的同一请求。取消预取会释放自己的订阅，前台仍需要的读取继续。失败时仍按正常读取流程校验资源与处理限流。

## 资源读取约定

- `demand` 为默认模式。`background` 在引擎启动后按序补齐当前版本。`complete` 在进入前逐个读取并校验，要求 Cache Storage 可用。持久缓存仍可能被浏览器回收。没有断点队列或跨设备同步保证。
- Pack 使用原清单页摘要，每个读取窗口以 2 MiB 为目标，单页更大时按整页取。单文件整读再核文件 SHA-256。相同会话里重复的在途请求会合并。
- 未打包的独立对象只提供整件摘要。大于 2 MiB 时分窗传输，整件校验完成后才能返回首段。单次公开 `reader.read` 上限 32 MiB，不能据此推断整个游戏的内存峰值。
- 可信对象源须提供 HTTPS、跨域 GET、单区间 206 以及可读的 `Content-Range`。禁止把长期对象存储凭据放进浏览器。
- SDK 对公开目录、清单、Pack、CAS 和公开存档的匿名 GET 遇到 `429` 或 `503` 时最多重试两次。按 `Retry-After` 的秒数或 HTTP 日期等待，第一次至少 10 秒，第二次至少 20 秒，退避下限各加不足 1 秒的随机抖动。单次 GET 累计等待预算为 120 秒，超出预算直接报错，绝不缩短服务端要求。跨域时请让错误响应也允许 CORS，并通过 `Access-Control-Expose-Headers` 暴露 `Retry-After` 和 `Date`。状态可读但提示缺失或无效时使用本地退避。
- 同一 SDK 实例按源共享冷却。到期先放一个请求，其他读取等待它返回响应头。重试沿用原 URL 和 Range，保留全部摘要检查。最后一个读取者取消或会话关闭会终止等待。对象读取不会直连源站或自动切换节点。网络异常、校验失败、登录和云存档写入均不自动重试。宿主应避免再套一层重试。
- 存档按宿主 profileKey、versionId、pilotId、engineReleaseId 和 saveCompatibilityId 组合隔离。引擎与存档兼容标识变化后不会主动迁移数据。联机房间和站点登录由宿主提供。

## 引擎退出与后台预载

- ONS、RenPy 和 Artemis 在游玩期间调用 Emscripten 的 `onExit` 时，播放器进入 `ended`，只通知一次。事件包含 `engine`、`versionId` 和可选的 `exitCode`。宿主主动关闭不触发这个事件。Tyrano 没有统一退出信号，回到标题、暂停、切换标签页都不推断为退出。
- 收到 `ended` 后请调用 `await player.close()`。存档端口保留到关闭完成。只在返回的 `closed` 为真时卸载，保存未完成时可以再次保存或关闭。
- `error.scope` 区分 `foreground`（当前读取或引擎）、`background`（后台预载）、`cache`（缓存写入）和 `save`（存档）。同一资源有两类读取者时，两个来源各自收到失败通知。
- 后台预载失败会暂停。若 `retryable` 为真，可让用户稍后调用 `await player.resumePreload()`，也适用于后台模式的 Reader 和 Web Component。并发调用合并，已完成的文件会跳过。再次失败会拒绝 Promise，请勿套循环重试。
- 公开 GET 遇到 429 或 503 仍优先遵循 `Retry-After`，最多重试两次。耗尽预算后，已校验的缓存仍可读取。同源冷却期间不会提前发新请求，冷却到期后可再次读取。403 会终止资源会话。

## 可选云存档

不传 `cloud` 时只有本机存档。接入时给 `createPlayer` 传入宿主实现的 `CloudPort`。类型从主入口或 `/saves` 导入。身份验证和持久存储由合作站负责，游戏沙箱拿不到适配器。示例项目的 `examples/memory-cloud.mjs` 仅适合联调，进程退出会丢失数据。

| 方法 | 宿主责任 |
| --- | --- |
| `head(key, signal)` | 返回当前游标。未保存时返回 `{partition: partition(key), head: null, generation: 0, digest: null}`。有存档时填不可变版本 ID、递增正整数和存档摘要。 |
| `read(key, id, signal)` | 返回指定版本的 `{cursor, snapshot}`。把文件解码为 Uint8Array，SDK 逐项检查路径、大小、版本和摘要。 |
| `commit(key, input, signal)` | 在同一事务内按主体、分区及 captureId 去重，校验正文摘要并比较 expected 游标。成功保留旧版，写入新 ID，代数加一，返回 `{status:'committed', cursor}`。冲突返回 `{status:'conflict', current}`。重复提交相同操作返回原回执。 |

每次请求由服务端按会话重新核对用户、作品许可和完整版本绑定。不要信任前端传来的 profileKey 或分区值。摘要须与 `snapshotDigest` 一致，拒绝同一 captureId 下不同的操作。适配器应支持取消。单次调用超时 30 秒，网络异常或适配器抛错返回 pending，没有自动重试。服务端可能已经完成写入。

准备时若本机为空，播放器校验云端进度并写入本机历史，再交给游戏。两端不同时，先在宿主 UI 让玩家选择。传回本次冲突对象和选择，保留旧存档历史。

```js
const player = createPlayer(root, {policy, catalog, objects, cloud})
const info = await player.prepare({versionId})
let result = info.cloud
while (result?.status === 'conflict') {
  const choice = await askPlayer(result) // 'local' 写云端新版本，'cloud' 写本机新版本
  if (!choice) { await player.close(); return }
  result = await player.resolveCloud(result, choice)
}
if (result?.status === 'pending') { await player.close(); return }
// 仅在宿主收到玩家的开始操作后调用 start()
```

游玩期间原生快照优先写本机。宿主可主动调用 `flushSaves()`，正常退出也会同步。强制刷新不会等待云端确认。重进后重新比较摘要，离线期间两端出现不同内容时仍需选择。游玩中发生冲突或断网时，`close()` 返回 `closed:false` 并保留画面。可重试，或在玩家明确选择后调用 `close({localOnly:true})`，仅在本机保存确认后离开，下次准备时再处理冲突。此选项不会撤回已发出的请求。

## 公开存储与云存档

WVN 主站把文件按 SHA-256 放在公开对象存储中。不同账号的文件只有在字节完全相同时才共用同一对象。任何拿到文件直链的人都可以免登录下载。账号记录、版本和写入权限仍由宿主控制。删除记录、撤回分享或注销账号后，直链仍可能有效。

采用公开存储的宿主应在游戏起名处和首次启用云同步前明确提示玩家使用昵称，不要输入或上传真实姓名、联系方式、口令等敏感信息。提供本机保存选项。需要保密时应使用私有存储。不要把对象地址或摘要写入分析日志。

```js
import {createPublicSaves, readPublicSaveFile} from '@web-visual-novel/player'

const shares = createPublicSaves('https://wg.saop.cc')
const page = await shares.list(game.workId, {versionId: game.versionId})
// 展示卡片时使用 textContent，尊重 spoiler 标记。url 指向主站详情和登录领取页。
if (page.items.length) console.log((await shares.get(page.items[0].id)).title)

// 在玩家主动提供文件摘要和字节数后，读取并校验单个 CAS 对象
const data = await readPublicSaveFile({origin: trustedResourceOrigin, sha256, bytes})
```

列表与详情按主站即时审核和分级返回。卡片的 bytes 为整个存档大小，不能代替每个文件的大小。直读只校验传入的单个文件，调用方还须核对来源、版本、文件名和存档格式。用户选择导入前不要替换当前进度。公共目录中没有全站玩家和存档摘要的对应表。
