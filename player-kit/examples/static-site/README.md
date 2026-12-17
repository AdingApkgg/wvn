# 在自己的网站播放 WVN 作品

这是独立的第三方作品页。它从 [WVN 签名目录](https://wg.saop.cc/assets/wvn-player/catalog/v1/catalog.json) 查找版本，直接从资源节点读取 Pack 或 CAS，在宿主站内启动游戏。只依赖 [@web-visual-novel/player 0.1.0-alpha.11](https://www.npmjs.com/package/@web-visual-novel/player/v/0.1.0-alpha.11)。不用部署主站、申请 API Key、接入 MCP 或连接 WVN 数据库。

## 使用框架或自建云存档

如果需要 React、Vue、Svelte 或 Lit 组件，在新目录运行下面的命令。

```bash
bunx @web-visual-novel/connect my-site --framework react --install
cd my-site
bun run start
```

框架参数可选 `vanilla`、`react`、`vue`、`svelte`。启用测试登录前只写本机存档。参见[云端读回示例](../../connect/README.md#从空目录运行)。

## 运行纯静态示例

安装 [Bun](https://bun.sh/)。已有仓库时只需进入本目录执行最后两行。也可以只取示例和锁文件。

```sh
git clone --depth 1 --filter=blob:none --sparse https://github.com/AdingApkgg/wvn.git wvn-example
cd wvn-example
git sparse-checkout set player-kit/examples/static-site
cd player-kit/examples/static-site
bun install --frozen-lockfile --ignore-scripts
bun run start
```

打开 [http://127.0.0.1:4173/](http://127.0.0.1:4173/)。不要双击 HTML。端口占用时可运行 `PORT=4180 bun run start`，浏览器会将不同端口视为不同的存储区。

1. 看到「目录签名已验证」后选择《情人节小剧场》或《CLANNAD》。首次尝试建议选前者。
2. 点「准备资源」才开始读取清单和启动资源。可以取消。就绪后点「开始阅读」，让真实点击触发音视频和游戏启动。
3. 在游戏菜单存入一个槽位，推进几句，点「保存并退出」。回到同一地址，再选同一版本，从游戏内读取该槽位。本机存档依赖浏览器数据，请避免使用临时窗口或随意清除站点数据。

<details>
<summary>查看手机宽度下的作品页</summary>

![手机上的版本选择与按需加载入口](preview.png)

</details>

## 浏览器会请求什么

| 操作 | 浏览器请求 | 校验 |
| --- | --- | --- |
| 打开作品页 | 读取 `catalog.json` | 用固定公钥验签，取签名目录与宿主允许节点的交集 |
| 选版本，点准备 | 在总目录同一目录下读取 `<manifest_sha256>.bin` | 核对清单长度、SHA-256 和版本绑定 |
| 读取启动资源和推进 | 从选定对象节点请求 `<sha256>.bin`，Pack 可按字节范围读取 | SDK 按清单校验对象或分页内容 |
| 保存并退出 | 把进度写入本站的 IndexedDB | 等 `closed` 为真再移除播放器 |

目录和对象都能匿名读取。应用不需要转发游戏正文。若自己的资源需要访问控制，请使用受控存储，不能只隐藏入口。

## 换成自己的作品页

- [config.mjs](config.mjs) 是要改的第一处。它固定验签公钥、允许的资源域名、运行时路径和站点选定的版本。示例不从查询参数接受公钥或资源地址。公钥轮换时，通过可信渠道核对[发行公钥](https://github.com/AdingApkgg/wvn/blob/70cdeb85bdc5e7ded9519b59a5ba66f6f73a82ac/player-kit/catalog-public.jwk)后再更新。
- [host.mjs](host.mjs) 示范选版、准备、取消、启动、菜单、错误和退出。页面由宿主提供，播放器只接管 `#game`。给容器和里面的 iframe 明确宽高，保留 `sandbox="allow-scripts"`。
- 要增加作品，可以在签名通过后用 `catalog.findAll({vndb: 'v4'})`、`catalog.findAll({bangumi: '12345'})` 或 `catalog.findAll({workId: 'v4'})` 查询。Bangumi 编号只填数字字符串。将选定记录的 `versionId` 和对应查询字段写入 `editions`。如使用 Bangumi，需同步把 [host.mjs](host.mjs) 中的查找字段改为 `bangumi`。同一作品可能有多个版本，不能用数组第一项代替选版。
- 目录公开意味着其他人也能独立定位资源。宿主仍需自行落实作品授权、分级和访问策略。示例的版本列表只控制页面展示。主站的登录态和账号权限不随 SDK 分发。

已有前端工程可安装 `bun add --exact @web-visual-novel/player@0.1.0-alpha.11`。下方展示最小接入逻辑，假设页面上已经有 `#game`、`#start` 和 `#exit`，使用示例里的固定公钥和同源运行时。完整交互请直接用 [host.mjs](host.mjs)。

```js
import { createPlayer, createStaticCatalog } from '@web-visual-novel/player'
import { catalogOptions } from './config.mjs'

const catalog = await createStaticCatalog({ ...catalogOptions, runtimeBase: '/player/' })
const item = catalog.find({ versionId: 'legacy-512eb028c2f298f534d2de34' })
if (!item) throw Error('版本当前不可用')
const player = createPlayer(document.querySelector('#game'), catalog.source)
const info = await player.prepare({ versionId: item.versionId })
document.querySelector('#start').onclick = () =>
  player.start(info.needsPlayerName ? { playerName: '旅人' } : undefined)
document.querySelector('#exit').onclick = async () => {
  const result = await player.close()
  if (!result.closed) return alert('保存未完成，请保留页面并重试')
  document.querySelector('#game').hidden = true
}
```

初次使用建议采用 `demand` 按需加载。`background` 会在启动后继续下载，`complete` 等完整缓存就绪才可启动。不要替用户默认下载整部作品。需要切换节点时，用 `catalog.origins` 展示当前签名和宿主同时允许的域名，在下一次创建播放器时传入 `catalog.forOrigin(origin)`。

## 部署为静态站点

```sh
SITE_ORIGIN=https://play.example.com bun run build
```

把域名换成自己的真实 HTTPS 源，不带末尾斜杠。只上传生成的 `dist/` 到该站点根目录。构建复制页面、同版本 SDK 的 `src/`、`runtime/`、`shell/` 及许可文件。没有游戏文件、密钥或服务端代理。开发服务器只监听回环地址。若把播放器放在自己的前端项目里，请将 npm 包中的 `shell/` 和 `runtime/` 一起原样复制到宿主同源的 `/player/` 下，勿只打包 JS 入口。

核对静态站的实际响应头。支持 `_headers` 的托管平台可使用生成的规则，其他服务器按 [headers.txt](headers.txt) 对应路径配置。部署子目录时同步修改路径前缀、`runtimeBase` 和 CSP 的 runtime 地址。

| 路径 | 需满足的条件 |
| --- | --- |
| 宿主页 | HTTPS 或本机回环地址。若已有 CSP，允许 `frame-src 'self'`，并把目录源和所选对象源列入 `connect-src` |
| `/player/shell/*.html` | HTML 类型。只在这两个隔离页应用沙箱 CSP，禁止同源特权。不要给整站放开脚本执行限制 |
| `/player/runtime/*` | JS 和 MJS 返回 JavaScript MIME。允许匿名跨域读取并设置 `Cross-Origin-Resource-Policy: cross-origin`，供不透明沙箱导入。不要把这些头应用到账户接口 |
| 总目录和版本清单 | 允许匿名 GET。总目录宜短缓存并支持 ETag。签名覆盖清单摘要，清单按摘要命名，可长期缓存 |
| 资源节点 | 单段 Range 请求返回准确的 `206` 和 `Content-Range`。跨域响应暴露 `Content-Range`，不要压缩改写区间字节或把缺件回退到站点 HTML |

## 存档和排障

示例固定本机访客分区，未配置云端。多账号站点应按登录身份分配稳定的非敏感 `profileKey`，切换账号前关闭上一实例。需要云同步时由宿主实现 [CloudPort](https://github.com/AdingApkgg/wvn/blob/main/player-kit/packages/player/README.md#可选云存档) 并处理冲突。使用公开 CAS 时，在起名和上传前提示玩家勿填真实姓名、联系方式或密码。拿到文件直链的人可直接下载，撤回分享也不保证直链失效。

- `UNTRUSTED_ORIGIN` 表示没有共同允许的资源节点。使用 WVN 公共目录时，将 `config.mjs` 中的 `assetOrigins` 设为 `["https://cdn.galgame.ing"]`，同步更新宿主页 CSP 的 `connect-src` 并重新构建。不要从目录自动放行所有来源。
- `CATALOG_SIGNATURE` 或 `CATALOG_DIGEST` 表示目录信任校验失败。核对发布版本、公钥和 CDN 缓存，切勿关闭校验。
- `INVALID_RANGE` 或 `PAGE_INTEGRITY` 时，核对跨域暴露头、字节范围与对象版本。SDK 对 429、503 会按 `Retry-After` 与 10 秒、20 秒的退避下限最多重试两次。跨域错误响应需暴露 `Retry-After`。403 或退避后仍失败时请排查权限或限流，不要在宿主页循环重试。
- 存档未写完时要处理 `close()` 返回的 `closed: false`。保留原播放器，提示重试，不能直接移除 iframe。

完整接口见 [SDK 文档](https://github.com/AdingApkgg/wvn/blob/main/player-kit/packages/player/README.md)，自建目录见 [发布说明](https://github.com/AdingApkgg/wvn/blob/main/player-kit/README.md#独立接入和发布)。
