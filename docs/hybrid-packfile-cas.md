# 混合 Packfile CAS 与页对齐 Range 缓存运维与灰度说明

本文档记录 WVN 混合 Packfile CAS + 页对齐 HTTP Range 206 缓存方案的离线拼包、版本绑定、灰度开关、回滚步骤与实测数据。完整架构决策见 [docs/superpowers/specs/2026-11-29-hybrid-packfile-cas-design.md](superpowers/specs/2026-11-29-hybrid-packfile-cas-design.md)，浏览器缓存契约见 [docs/ons-resource-cache.md](ons-resource-cache.md) 与 [docs/player-loading.md](player-loading.md)。

## 1. 核心分层与默认参数

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| 小文件打包阈值 (`--small-max`) | `262144`（256 KiB） | `<= 256 KiB` 文件无压缩拼接进 Pack；`> 256 KiB` 文件保持原 `{sha256}.bin` 单对象直读，零重传 |
| 页对齐大小 (`--page-size`) | `524288`（512 KiB） | 流式 Pack 按 512 KiB 对齐发起单范围 `Range: bytes=start-end` 拉取、逐页校验 SHA-256 并按页入库 |
| 冷启动小包上限 (`--boot-pack-max`) | `4194304`（4 MiB） | 仅收集启动必需小文件，冷启动整包 `200` 拉取、校验整体与分页 SHA-256 后单事务拆页入库 |
| 流式包目标上限 (`--stream-pack-max`) | `16777216`（16 MiB） | 按目录局部性与自然数字序聚簇，硬上限 `32 MiB`（与 `MAX_CACHE_FILE_BYTES` 一致） |
| 静态清单格式 | `wvn-pack-manifest-v1` | 以不可变对象 `{manifestSha256}.bin` 挂在固定 CAS CDN，集中保存路径 → Pack 偏移/大文件引用 → 精确 MIME |
| 数据库迁移 | `008-version-pack-bindings` | 新增 `wvn_version_pack_bindings` 表，默认 `enabled = false`，不改动既有 `003`/`006`/`007` 迁移与 `wvn_resources` 数据 |

> **历史版本兼容**：未绑定或 `enabled = false` 的版本完全不走 Pack 链路，`/api/player/:id/resources` 原样返回 `delivery: 'cas'`；已启用的版本单主键查表直接返回紧凑 `delivery: 'cas-pack'` 指针（~550 B），消除运行期万级文件分页扫库。

## 2. 离线拼包与版本绑定操作手册

所有离线工具默认**只读预演（dry-run）**，显式传入 `--apply` 才会落盘或写入数据库；`pack-cas.mjs` 通过暂存文件 + 硬链接防覆盖保证幂等性，且绝不重复写出 `> 256 KiB` 的大文件。

### 步骤 1：导出引擎元数据并只读预演拼包分布

先从现网接口导出精确的 `engineResources`（`--apply` 会强制校验此文件，避免写入占位字节数）及当前 `versionId` / `inventorySha256`：

```bash
curl -fsS https://wg.saop.cc/api/player/clannad/resources | jq '.engineResources' > /tmp/ons-engine-files.json
curl -fsS https://wg.saop.cc/api/player/clannad/resources | jq '{versionId, inventorySha256}'
```

执行只读预演（不写盘）：

```bash
node scripts/migration/pack-cas.mjs \
  --source /path/to/game/clannad \
  --pilot clannad \
  --version <versionId> \
  --inventory <64位inventorySha256> \
  --engine-files /tmp/ons-engine-files.json
```

核对标准输出 JSON 中的 `packCount`、`bootPackCount`、`streamPackCount`、`directLargeObjects`、`manifestSha256`、`manifestBytes` 与 `entryCount`。

### 步骤 2：生成 Packfile 与静态清单对象

```bash
node scripts/migration/pack-cas.mjs \
  --source /path/to/game/clannad \
  --objects /path/to/cas/objects \
  --pilot clannad \
  --version <versionId> \
  --inventory <64位inventorySha256> \
  --engine-files /tmp/ons-engine-files.json \
  --apply
```

### 步骤 3：独立逐字节完整性核对（必做）

上传 B2 之前，必须对生成的静态清单、每个 Pack 的整包与每页 `pageHashes`、以及切片还原后的任意文件与源目录原文件做 100% 字节级 SHA-256 核对：

```bash
node scripts/migration/pack-cas.mjs \
  --objects /path/to/cas/objects \
  --manifest-sha256 <步骤2输出的manifestSha256> \
  --source /path/to/game/clannad \
  --verify
```

确认输出 `"ok": true` 后，仅需将新生成的 Packfile `{packSha256}.bin` 与静态清单 `{manifestSha256}.bin` 同步到对象存储（设置 `Cache-Control: public, max-age=31536000, immutable`、`Content-Type: application/octet-stream`、无传输压缩编码）。大文件保持原对象零重传。

### 步骤 4：写入版本 Pack 绑定（默认保持 `enabled = false`）

先预演：

```bash
WG_DATABASE_URL="$WG_DATABASE_URL" \
WG_RESOURCE_DATABASE_URL="$WG_RESOURCE_DATABASE_URL" \
node --import @oxc-node/core/register scripts/bind-version-packs.ts \
  --version <versionId> \
  --namespace <namespace> \
  --inventory <inventorySha256> \
  --manifest-sha256 <manifestSha256> \
  --manifest-bytes <manifestBytes> \
  --pack-count <packCount> \
  --entry-count <entryCount> \
  --catalog-schema <catalogSchema> \
  --resource-schema <resourceSchema>
```

核对无误后加 `--apply` 写入（此时 `enabled` 仍为 `false`，不影响线上流量）。如同一版本需替换清单，显式附加 `--replace-manifest`。

## 3. 灰度上线与双层即时回滚

### 灰度启用（推荐双闸门）

1. 在运行环境中先设置 `WG_CAS_PACK_PILOTS=clannad,ons-v1194-1`，限制仅指定试点作品允许下发 `delivery: 'cas-pack'`。
2. 对单个试点版本执行启用：

```bash
node --import @oxc-node/core/register scripts/bind-version-packs.ts \
  --version <versionId> \
  --catalog-schema <catalogSchema> \
  --resource-schema <resourceSchema> \
  --enable --apply
```

3. 实测验证沙箱播放、加载进度条、清理单作品缓存与云存档无异常后，再视情况放宽或清空 `WG_CAS_PACK_PILOTS`（未设置时遵循各版本自身的 `enabled` 状态）。

### 即时回滚（两级零停机）

- **L1 全局秒级熔断（免操作数据库）**：设置环境变量 `WG_CAS_PACK_DISABLED=1` 并重载服务，`/api/player/:id/resources` 立即全部退回 `delivery: 'cas'` 单文件模式。
- **L2 单版本精细回退**：对指定版本执行关闭，不删除既有 `wvn_resources` 或 Pack 对象：

```bash
node --import @oxc-node/core/register scripts/bind-version-packs.ts \
  --version <versionId> \
  --catalog-schema <catalogSchema> \
  --resource-schema <resourceSchema> \
  --disable --apply
```

已缓存的旧 Pack 页会在用户下次“清理本作资源缓存”或 7 天 TTL / LRU 淘汰时自然回收，与历史单文件缓存 key 空间互不冲突。

## 4. 试点实测与基准对比数据

### 4.1 线上公网清单只读分布统计（未改动生产 DB / B2）

基于线上公开接口 `https://wg.saop.cc/api/player/<pilot>/resources` 只读拉取并按默认参数（256 KiB 阈值 / 16 MiB 流式包）模拟分包的结果如下（注：缘之空 `ons-v1194-1` 匿名访问返回 `401 SIGN_IN_REQUIRED`，故同步抽样 3 部公开高语音 ONS 作品对照）：

| 作品 | 总文件数 | 原唯一 CAS 对象数 | 语音文件数（均大小） | 打包后对象总数（Pack + 大文件 + 清单） | 对象数降幅 | 清单原文 / Gzip 体积变化 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `clannad`（CLANNAD） | 45,511 | 44,642 | 43,061（20.3 KiB） | 359（70 + 288 + 1） | **-99.20%** | 19.77 MiB → 4.71 MiB（5.11 → 1.96 MiB gz） |
| `ons-v182-1`（青空下的约定） | 23,527 | 22,829 | 17,741（16.9 KiB） | 93（34 + 58 + 1） | **-99.59%** | 10.22 MiB → 2.41 MiB（2.64 → 0.99 MiB gz） |
| `ons-v3770-1`（秽翼的尤斯蒂娅） | 44,182 | 44,100 | 38,534（24.6 KiB） | 1,488（81 + 1,406 + 1） | **-96.63%** | 20.00 MiB → 4.97 MiB（5.02 → 1.94 MiB gz） |
| `ons-v8158-1`（大图书馆的牧羊人） | 40,493 | 40,376 | 30,705（85.1 KiB） | 2,813（208 + 2,604 + 1） | **-93.03%** | 18.35 MiB → 4.56 MiB（4.61 → 1.79 MiB gz） |

同时对 `public/player/registry.mjs` 登记的全部 **94 部四引擎作品** 做了只读公开清单全量扫描（40 部公开可读、54 部需登录鉴权）：

| 引擎 | 登记总数 | 公开可读数 | 256 KiB 对象数降幅区间 | 关键观察 |
| --- | ---: | ---: | --- | --- |
| **ONS** | 26 | 4 | **-93.03% ~ -99.58%** | 语音数字序占比 99.8%~100%，零调参直接适配 |
| **Artemis** | 42 | 22 | **-75.64% ~ -95.80%** | 默认 256 KiB 全面适用；`artemis-v27449-1`（常轨脱离Creative）有 1,976 条语音在 256~512 KiB，可按需 `--small-max 393216`；`.sli` 已与音频同组聚簇 |
| **Ren'Py** | 15 | 7 | **-92.44% ~ -98.83%**（1 部例外 -39.44%） | `renpy-v50789-1`（星之旅途 后日谈）仅 615 文件且多为未压缩 WAV/大图，适合跳过打包保留直读 |
| **Tyrano** | 11 | 7 | **-90.12% ~ -97.75%** | 清单含 51~66 个 `.js/.html`，离线打包器已强制排除可执行扩展名不入 Pack |
| **合计** | **94** | **40** | **整体 -91.77%**（635,591 → 52,307 对象） | 39/40 部高度适配；仅重打包 ~29.8% 总字节，~70.2% 大文件零重传 |

同时已在真实 Chromium（`sandbox="allow-scripts"`、`Origin: null`）内对线上固定 CDN `https://wvn-s3-zi0.saop.cc/{sha256}.bin` 完成只读跨域 Range `206` 实测，确认 `Access-Control-Allow-Origin: *`、`Cross-Origin-Resource-Policy: cross-origin`、`Content-Range` 暴露与精准字节切片均已就绪（见 `tests/pack-browser.browser.mjs`）。

### 4.2 真实 Chromium + IndexedDB 端到端切换前后对比

使用可复现脚本 `node scripts/benchmark-ons-pack.mjs` 在真实无头 Chromium、真实 `wvn-public-resource-cache-v1` IndexedDB 与模拟高语音跨节点网络（单次冷对象 RTT ~195 ms、Range 页 RTT ~240 ms、连续推剧情 120 句、含语音+立绘切句并发读取）下对比 `clannad` 与 `ons-v1194-1` 两套试点画像：

| 试点画像 | 指标 | 切换前（单文件 CAS） | 切换后（混合 Pack + 512 KiB 页缓存） | 变化 |
| --- | --- | ---: | ---: | ---: |
| **`clannad`**<br>高密度短语音（20 KiB 语音 + 立绘差分） | 托管对象数 | 167 | 4（1 boot + 1 stream + 1 large + 1 manifest） | **-97.60%** |
| | 冷启动耗时 | 354.4 ms | 543.9 ms<sup>1</sup> | +189.5 ms（含一次性 boot 整包校验入库） |
| | 二次启动耗时（热缓存） | 49.6 ms | 46.0 ms | **-7.3%** |
| | 连续推剧情切句 P50 | 214.4 ms | **0.4 ms** | **-99.8%** |
| | 连续推剧情切句 P95 | 230.2 ms | **0.8 ms** | **-99.7%** |
| | 触发 180 ms 顶部加载条次数 | 117 次 | **1 次** | **-99.1%** |
| | IndexedDB 事务数 | 338 次 | **33 次** | **-90.2%** |
| | HTTP 请求数（含闲时预读） | 170 次 | **13 次**（空闲预读 8 页） | **-92.4%** |
| **`ons-v1194-1`**<br>缘之空中高码率语音（~58 KiB）+ 立绘差分 | 托管对象数 | 171 | 4（1 boot + 1 stream + 1 large + 1 manifest） | **-97.66%** |
| | 冷启动耗时 | 294.1 ms | 578.6 ms<sup>1</sup> | +284.5 ms（含一次性 boot 整包校验入库） |
| | 二次启动耗时（热缓存） | 45.8 ms | 79.0 ms | 均 < 80 ms |
| | 连续推剧情切句 P50 | 216.6 ms | **0.7 ms** | **-99.7%** |
| | 连续推剧情切句 P95 | 223.3 ms | **6.6 ms** | **-97.0%** |
| | 触发 180 ms 顶部加载条次数 | 117 次 | **5 次** | **-95.7%** |
| | IndexedDB 事务数 | 346 次 | **69 次** | **-80.1%** |
| | HTTP 请求数（含闲时预读） | 174 次 | **26 次**（空闲预读 16 页） | **-85.1%** |

> <sup>1</sup> 注：基准画像特意构造了 6~10 个启动小文件以覆盖 `boot` 整包拆页路径，因此冷启动包含一次整包 SHA-256 校验与批量入库耗时；而在真实线上 `clannad` 全量资源中，`default.ttf`（3.19 MiB）与 `nscript.dat`（7.36 MiB）均大于 256 KiB 阈值，仍走大文件直读，冷启动不会增加 boot 拆包开销。

## 5. 安全边界与后续多引擎演进

- **零放松红线**：继续保持 `sandbox="allow-scripts"`、不透明 `Origin: null`、绑定 iframe / nonce / 版本的 MessagePort 只读代理、无 Service Worker、无 `allow-same-origin`；所有公共资源及静态清单请求均强制 `credentials: 'omit'` 与 `redirect: 'error'`，异常或残缺 Range 响应绝不写入缓存。离线打包器 [`classifyAndOrderEntries`](../scripts/migration/pack-cas.mjs) 显式禁止 `.js/.mjs/.cjs/.html/.htm/.wasm/.svg/.py/.exe/.ps1` 进入 Packfile，确保持久页缓存只存纯数据资源。
- **多引擎复用路径**：`public/player/pack-manifest.mjs`、`wvn_version_pack_bindings` 与 `scripts/migration/pack-cas.mjs` 均与引擎解耦（清单携带 `engine` 与每路径独立 `mime`，并已将 Artemis `.sli` 语音伴随文件纳入音频同组聚簇）。后续接入 Ren'Py、Artemis、Tyrano 时，只需补充对应引擎的文件列表提取器并在只读代理层复用 `readCasManifest` 与页对齐 Range 读取器（注：Ren'Py 存在如 `renpy-v7738-1` 的 `game/cg/sys/phone/sma_num_#.png`，接入时需在路径校验放行图片中的 `#`）。
