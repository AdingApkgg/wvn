# 混合 Packfile CAS 与页级 Range 缓存演进设计（ONS 灰度试点）

> 日期：2026-11-29 · 适用范围：WVN 公共资源 CAS 分发与 ONS 播放器试点（为 Ren'Py / Artemis / Tyrano 复用铺路）

## 1. 与既有规划的对齐与演进差异

核对 `.superpowers/sdd/2026-10-29-cas-delivery/task-1-report.md`、`docs/superpowers/specs/2026-10-29-cas-delivery-design.md`、`docs/superpowers/specs/2026-10-29-cas-browser-direct-design.md`、`docs/cas-browser-direct.md`、`docs/cas-origin-alignment-20261104.md`、`docs/cas-long-cache-20261114.md`、`docs/ons-resource-cache.md` 与 `docs/player-loading.md` 后，明确以下对齐与演进：

| 维度 | 既有架构决策（保留不变） | 本次演进（增量叠加） |
| --- | --- | --- |
| CDN 与传输边界 | 无 Cloudflare Worker、无 Service Worker、无服务端正文转发；固定公共源 `https://wvn-s3-zi0.saop.cc/{64-hex}.bin`；10 年 `immutable, no-transform`；已打通 `Origin: null` 与 CORS `Range` / `Content-Range` | 复用同一 `{sha256}.bin` 命名与 CDN 规则存储 Packfile 与静态版本清单，无需新增 Worker、域名或边缘计算 |
| 单文件 CAS 链路 | `wvn_resource_objects` / `wvn_resources` / `wvn_version_resources`、`GET /api/resources/*`、`GET /api/player/:id/resources` (`delivery: 'cas'`) | 历史未打包版本零感知继续走原有链路；大文件直接复用现有 `{sha256}.bin` 零重传 |
| 清单与 MIME | 运行期分页扫描 `wvn_resources`（最多 60,000 行 / ~100 次分页查询）；对象级 `http_content_type` 无法按逻辑路径区分同哈希不同 MIME | 打包版本通过不可变静态清单 `{manifestSha256}.bin` 表达 `逻辑路径 → Pack 偏移/长度或原大文件 → 精确 MIME`；API 退化为单主键查询返回紧凑指针，彻底消除运行期逐文件查库与同哈希 MIME 冲突 |
| 沙箱与父页代理 | `sandbox="allow-scripts"` 不透明 origin + 绑定 `pilot` / `nonce` / 版本的 `MessagePort` 只读代理；所有公共请求 `credentials: 'omit'`、`redirect: 'error'` | 在可信父页 `public/ons/resource-cache.mjs` 中增量支持 Pack 页对齐 Range 拉取、并发同页合并、页级 IndexedDB 缓存与切片回传，沙箱安全边界零放宽 |
| 加载进度与配额 | `docs/player-loading.md`（180 ms 顶部加载条、禁 clone/tee、区分缓存与网络真实字节）；`wvn-public-resource-cache-v1`（256 MiB & 1/4 剩余配额、单文件 32 MiB、单事务原子 LRU、按作品清理不误删共享 WASM） | Pack 页以 `game/${pilot}/${versionId}/${revision}/pack/${packSha256}/page/${pageIndex}` 纳入既有 `wvn-public-resource-cache-v1` 与原子 LRU；新增批量原子事务写页 (`putBoundedBatch`)；按作品清理天然覆盖 Pack 页且保留 `engine/${wasmHash}` |

## 2. 复用的现有模块与计划改动文件

### 直接复用的既有模块
- **PostgreSQL 迁移框架**：`src/database/migrations.ts`（不修改 `003` / `006` / `007` 已落库迁移校验和，仅追加新迁移 `008-version-pack-bindings`）。
- **版本资源与目录校验**：`src/platform/version-resources.server.ts`（`VersionResources`）、`src/resources/repository.ts`（`ResourceRepository`）、`src/player/cas-manifest.server.ts`（`CasManifestService`）、`src/player/b2.server.ts`。
- **播放器 CAS 解析与传输**：`public/player/cas-resources.mjs`、`public/player/resource-location.mjs`、`public/player/resource-download.mjs`、`public/ons/loading.mjs`、`public/ons/resource-loading.mjs`、`public/ons/cache-client.mjs`、`public/ons/runtime.js`、`src/ons/player.tsx`。
- **离线 CAS 规范与迁移模式**：参考 `scripts/migration/resource-cas.mjs`（staging + hardlink 防覆盖 + dry-run / apply）与 `scripts/bind-version-resources.ts`（显式 schema、env 读连接串、默认 dry-run）。

### 新增与修改文件清单

| 文件 | 变更类型 | 职责 |
| --- | --- | --- |
| `public/player/pack-manifest.mjs` & `.d.mts` | 新增 | 引擎无关的静态 Pack 清单格式校验、水合为 `CasManifest`、`loadPackManifest`、页跨度计算 `computePageSpans`、严格 `Content-Range` 解析 |
| `public/player/cas-resources.mjs` & `.d.mts` | 修改 | `readCasManifest` / `loadCasManifest` 识别 `delivery: 'cas-pack'` 指针并拉取、校验、水合静态 Pack 清单；兼容旧 `delivery: 'cas'` |
| `public/ons/resource-cache.mjs` & `.d.mts` | 修改 | 接入混合 Packfile 计划、冷启动整包拉取拆页与批量原子入库 (`putBoundedBatch`)、流式 Pack 512 KiB 页对齐 Range 206 拉取与严格校验、同页并发去重、跨页切片与逐文件 SHA-256 校验、空闲顺序下一页预读及前台即时打断 |
| `public/ons/cache-client.mjs` & `src/ons/player.tsx` | 微调 | 透传 `signal` 给 `readCasManifest`；`ons-resource-result` 附带精确 `contentType`（保持 `data` transferable 与既有消息字段 100% 兼容）；统计展示透出页级命中/下载 |
| `src/platform/version-resources.server.ts` | 修改 | 追加迁移 `008-version-pack-bindings`；在 `VersionResources` 增加 `bindPack` / `setPackEnabled` / `findPackBinding` |
| `src/player/cas-manifest.server.ts` | 修改 | 当版本存在已启用且通过发布校验的 Pack 绑定（且未被全局/灰度环境变量关闭）时，直接单次查库返回 `delivery: 'cas-pack'` 紧凑指针，消除逐文件分页扫描；否则走原 `delivery: 'cas'` |
| `src/player/modules.server.ts` & `src/player/cache-bridge.server.mjs` | 修改 | 静态模块白名单加入 `pack-manifest.mjs` |
| `scripts/migration/pack-cas.mjs` | 新增 | 离线拼包与静态清单生成器（支持默认 dry-run、`--apply` 幂等落盘、`--verify` 独立逐字节 SHA-256 核对、大文件零重传） |
| `scripts/bind-version-packs.ts` | 新增 | 版本 Pack 绑定与灰度启停 CLI（默认 dry-run、`--apply`、`--enable` / `--disable`、不打印密钥/连接串） |
| `tests/pack-manifest.test.mjs`、`tests/pack-cache.test.mjs`、`tests/pack-cas.test.mjs`、`tests/pack-browser.browser.mjs`、`tests/version-pack-bindings.test.ts` | 新增 | 完整单元、PG 集成与真实 Chromium (`Origin: null` + Range 206 + IndexedDB) 集成测试及灰度对比基准脚本 |
| `docs/ons-resource-cache.md` & `docs/hybrid-packfile-cas.md` | 更新/新增 | 同步缓存架构说明、运维拼包/绑定/灰度上线与一键回滚手册、试点实测对比数据 |

## 3. 数据存储、静态清单与阈值设计

### 3.1 PostgreSQL 表结构（迁移 `008-version-pack-bindings`）
仅在 `src/platform/version-resources.server.ts` 追加不可变迁移，不触碰历史 `003`/`006`/`007`：
- `wvn_version_pack_bindings`:
  - `version_id text PRIMARY KEY REFERENCES wvn_version_resources(version_id)`
  - `namespace text NOT NULL REFERENCES wvn_resource_snapshots(namespace)`
  - `inventory_sha256 text NOT NULL`（64 位小写 hex）
  - `manifest_sha256 text NOT NULL`（静态清单对象 SHA-256）
  - `manifest_bytes bigint NOT NULL`（`1..33554432`）
  - `page_bytes integer NOT NULL`（`65536..4194304` 且为 2 的幂，默认 `524288`）
  - `small_file_max_bytes integer NOT NULL`（`1024..4194304`，默认 `262144`）
  - `pack_count integer NOT NULL`（`1..4096`）
  - `entry_count integer NOT NULL`（`1..60000`）
  - `enabled boolean NOT NULL DEFAULT false`（按版本独立灰度开关）
  - `created_at` / `updated_at timestamptz`

### 3.2 API 指针与静态版本清单结构
1. **运行期 API 指针（`GET /api/player/:id/resources` 打包版本响应，约 500 B）**：
   ```json
   {
     "schema": 1,
     "delivery": "cas-pack",
     "pilot": "clannad",
     "versionId": "legacy-a1a835ec6184bfd5142f454f",
     "inventorySha256": "<64-hex>",
     "resourceOrigin": "https://wvn-s3-zi0.saop.cc",
     "packManifest": {
       "sha256": "<64-hex>",
       "bytes": 182400,
       "url": "https://wvn-s3-zi0.saop.cc/<manifestSha256>.bin",
       "pageBytes": 524288,
       "smallFileMaxBytes": 262144,
       "packCount": 14,
       "entryCount": 18500
     },
     "engineResources": { "id": "<engine>", "files": [] }
   }
   ```
   服务端仍强制校验目录版本 `published`、快照 `published`、`inventory_sha256` 一致以及共享引擎依赖完整，`Cache-Control: no-store, no-transform` 不变。

2. **静态版本清单（CDN 长缓存对象 `{manifestSha256}.bin`，`wvn-pack-manifest-v1`）**：
   - 顶层：`schema: 1`, `format: 'wvn-pack-manifest-v1'`, `pilot`, `versionId`, `inventorySha256`, `resourceOrigin`, `pageBytes`, `smallFileMaxBytes`, `mimeTable`, `packs`, `entries`, `engineResources`, `ons`。
   - `packs[i]`：`{ id, kind: 'boot'|'stream', sha256, bytes, url, pageBytes, pageHashes }`。其中 `pageHashes` 为每 512 KiB 页的 SHA-256 摘要数组（每 16 MiB Pack 仅 32 个摘要 ≈ 2 KiB），使流式 206 Range 单页拉取也能在写入 IndexedDB 前完成**密码学级逐页完整性校验**。
   - `entries[j]`（紧凑元组，消除重复字段名与 MIME 冗余）：
     - 打包小文件：`[path, mimeIndex, bytes, sha256, lazy(0|1), packIndex, offset]`
     - 原大文件直读：`[path, mimeIndex, bytes, sha256, lazy(0|1)]`
   - 浏览器拉取静态清单后，校验真实字节数 === `packManifest.bytes` 且 `SHA-256 === packManifest.sha256`，再水合为与既有 `CasManifest` 兼容的内存结构（保留 `resources` / `engineResources` / `ons` 并附加 `packManifest`）。

### 3.3 分包与页大小阈值选取依据
结合仓库全量统计（`reports/resource-api/full-rehearsal-20261029.md`：1,420,065 路径 / 1,067,041 对象 / 239.2 GiB，平均约 168 KiB）及客户端缓存安全边界（`public/ons/resource-cache.mjs` 单文件上限 32 MiB，默认总配额 256 MiB）：
- **小文件打包分界线 `smallFileMaxBytes = 256 KiB`（262,144 B）**：ONS 高语音作品中语音 `.ogg`（15~180 KiB）和立绘差分（10~200 KiB）绝大多数落在该阈值以下，单作对象数可下降 90%~98%；大于 256 KiB 的 BGM、OP/ED 视频、字库与大 CG 保持原 `{sha256}.bin` 直读，避免重传。
- **冷启动小包 `bootPackMaxBytes = 4 MiB`（kind = `boot`）**：集中收集 `lazyload === false` 及 `envdata` 等启动必需小文件，单次 `GET 200` 整包拉取并校验整体 SHA-256 后拆为 512 KiB 页单事务批量写入 IndexedDB，兼顾冷启动 RTT 与二次启动瞬开。
- **常规流式包 `streamPackMaxBytes = 16 MiB`（kind = `stream`，硬上限 32 MiB）**：对 `lazyload === true` 的小文件按“目录前缀 + 资源类别”分组并在组内按自然数值顺序（`voice/001.ogg`, `voice/002.ogg`, ...）无压缩拼接。单包控制在 16 MiB，严格低于 32 MiB 单对象安全边界，同时单个流式包可容纳约 200~500 条连续语音。
- **页对齐大小 `pageBytes = 512 KiB`（524,288 B）**：
  - 单次 206 Range（`bytes=0-524287`, `bytes=524288-1048575`, ...）天然与 Cloudflare 分片缓存对齐，避免任意偏移碎片化 CDN 缓存键；
  - 单页可覆盖约 6~15 句连续语音，显著摊薄跨境回源 RTT 与 180 ms 加载条触发率；
  - 单页 512 KiB 在 256 MiB 配额下最多可保留 512 页，LRU 粒度细且单次 IndexedDB 写入仅 1 事务（替代 6~15 次小事务写放大）。
- **无二次压缩**：Packfile 以原始字节拼接，避免与 CDN 传输编码冲突、破坏 Range 字节偏移或引入浏览器端解压耗时；Range 响应严格拒绝非 `identity` 的 `Content-Encoding`。

## 4. 灰度与回退策略

1. **版本级精准灰度**：`wvn_version_pack_bindings.enabled` 默认 `false`。离线拼包并 `--verify` 通过后，先仅对 1~2 部高语音 ONS 试点版本（如 `clannad`、`ons-v1194-1` 缘之空）执行 `bind-version-packs.ts --apply --enable`。
2. **进程级白名单与紧急熔断**：
   - `WG_CAS_PACK_PILOTS=clannad,ons-v1194-1`：可选环境变量，限定仅白名单内的 pilot 下发 `cas-pack`；
   - `WG_CAS_PACK_DISABLED=1`：全局紧急开关，无需改库立即切回原有 `delivery: 'cas'` 单文件直读链路。
3. **无损回退**：对任意版本执行 `bind-version-packs.ts --disable --apply` 或设置 `WG_CAS_PACK_DISABLED=1` 后，API 立即恢复返回原有 `delivery: 'cas'` 清单（因 `/api/player/:id/resources` 始终为 `no-store`），原单文件 CAS 对象与历史存档零改动，客户端自动切换新缓存 revision 并无缝回退。
