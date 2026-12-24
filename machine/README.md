# WVN 机器接口 · 测试环境

合作站与管理员分别使用独立的 Streamable HTTP MCP 路径，也保留原有 stdio 客户端。也可以由合作站后端或管理脚本直接调用 HTTP API。浏览器嵌入游戏时用 [Player SDK 和静态站示例](../player-kit/examples/static-site/)，不要把机器令牌发给网页、游戏、对话或 URL。

| 客户端 | 能做什么 | 不给它的权限 |
| --- | --- | --- |
| 合作站 | 查签名目录、翻页、按站内 ID / VNDB / Bangumi 解析版本 | 转换、发布、用户、存档、数据库 |
| 管理员 | 认领已登记的源、离线转换、验收、切换测试目录和回退 | 远程指定脚本、任意下载地址、签发令牌、修改生产 |

`public` 只读主站的[签名目录](https://wg.saop.cc/assets/wvn-player/catalog/v1/catalog.json)，固定[公钥](../player-kit/catalog-public.jwk)和允许的资源节点，成功结果缓存 60 秒。`staging` 使用本测试库的目录、密钥和资源，实时读取。发布操作没有生产目标参数。测试库初始目录为空，不能借此改写主站。

## 从后台复制提示词

[管理员协作发布](dashboard.md)使用站内管理员身份，按登记源和操作签发个人令牌。支持仅验收、验收后发布和单独回退。站内网关可显式连接主站正式目录。独立 operator 服务仍使用隔离目录，令牌和权限独立。

## 先跑隔离验收

在 Linux 测试机使用非 root 用户、Bun 1.4.5+、OpenSSL、PostgreSQL 服务端及其命令行工具。保持仓库内 `machine/` 和 `player-kit/` 的相对位置。

```bash
cd machine
bun install --frozen-lockfile --ignore-scripts
bun run test
bun run test:isolated
WVN_TEST_MCP=http bun run test:isolated
bun run --silent openapi > /tmp/wvn-machine.openapi.json
```

[隔离测试](test/isolated.sh) 会起临时 PostgreSQL Unix socket、独立 TLS 证书、API、执行器及多个真实 MCP 客户端。默认端口 39493，可用 `WVN_TEST_PORT` 修改。测试覆盖同一作品两版共存与逐版回退、令牌隔离与撤销、认领冲突、重复提交、内容损坏、模拟 429 和 503 后停止并回退。它只使用合成数据，浏览器验收另见下文。

## 搭建自己的测试实例

准备空的专用数据库、仅运行用户可访问的独立目录、包含 IP SAN `127.0.0.1` 的 TLS 证书。以下示例假定本机 PostgreSQL 已配置 Unix socket 身份校验，数据库用户能在新库创建 schema。若用自签证书，请显式信任对应 CA。

```bash
umask 077
export WVN_MACHINE_ROOT="$HOME/wvn-machine-qa"
mkdir -p -m 700 "$WVN_MACHINE_ROOT"
export WVN_MACHINE_ORIGIN=https://127.0.0.1:39491
export WVN_MACHINE_ASSETS=https://assets.qa.invalid
export WVN_MACHINE_PG="postgresql://$(id -un)@localhost/wvn_machine_qa?host=/var/run/postgresql"
export WVN_TLS_CERT="$HOME/qa-tls/cert.pem"
export WVN_TLS_KEY="$HOME/qa-tls/tls.key"
export NODE_EXTRA_CA_CERTS="$HOME/qa-tls/ca.pem"
export WVN_MACHINE_VERIFIER="$PWD/verifiers/tyrano-v49795.mjs"
createdb -h /var/run/postgresql wvn_machine_qa
bun operator.mjs init
```

- 只接受 `wvn_machine_*` 专库。初始化创建独立 schema、空签名目录和一对 P-256 密钥。根目录权限 0700，私钥和令牌 0600。不复用主站或对象存储密钥。
- `assets.qa.invalid` 供离线验收脚本拦截。真实测试站另配专门的静态 HTTPS 节点，只提供 `objects/<sha256>.bin` 到 `/<sha256>.bin` 的只读映射、Range 和 CORS。严禁把根目录、inputs、drafts、evidence 或私钥映射出去。
- API 只绑定 127.0.0.1。MCP 客户端在能访问该回环监听器的环境启动。对外开放前另行配置受控网关和访问策略，本例不配置公网入口。

### 签发与撤销

权限按令牌拆分。下面是演练用的管理员全流程权限，日常可将同一操作者的转换和发布拆成两把不同权限的令牌。不同管理员使用不同 `subject`。同一 subject 共享任务归属、认领和幂等范围，不能给不同操作者共用。

```bash
bun operator.mjs issue partner partner-demo catalog:read 86400 "$WVN_MACHINE_ROOT/partner.key"
bun operator.mjs issue admin admin-demo release:read,release:stage,release:convert,release:validate,release:publish,release:rollback 3600 "$WVN_MACHINE_ROOT/admin.key"
# 需要撤销时使用签发返回的 UUID
# bun operator.mjs revoke <uuid>
```

控制台只打印标识，令牌写入新文件，数据库保存摘要。有效期以秒计，最长 30 天。只给对应客户端分发它自己的令牌。签发、撤销、源登记只能由本机操作员执行。服务端逐次鉴权，队列执行和最终切换再次检查，撤销后已有连接也无法继续提交。

在两个进程中分别带上前面的环境，运行 `bun run api` 和 `bun run worker`。首次只做目录查询可仅起 API。将以下两个条目分别放入对应角色的 MCP 客户端，按实际路径修改。**合作站不应配置管理员条目。**

```json
{
  "mcpServers": {
    "wvn-catalog": {
      "command": "bun",
      "args": ["/srv/wvn/machine/mcp.mjs", "partner"],
      "env": {
        "WVN_MACHINE_ORIGIN": "https://127.0.0.1:39491",
        "NODE_EXTRA_CA_CERTS": "/etc/wvn/qa-ca.pem",
        "WG_PARTNER_READ_TOKEN_FILE": "/run/wvn/partner.key"
      }
    },
    "wvn-admin": {
      "command": "bun",
      "args": ["/srv/wvn/machine/mcp.mjs", "admin"],
      "env": {
        "WVN_MACHINE_ORIGIN": "https://127.0.0.1:39491",
        "NODE_EXTRA_CA_CERTS": "/etc/wvn/qa-ca.pem",
        "WVN_PUBLISH_TOKEN_FILE": "/run/wvn/admin.key"
      }
    }
  }
}
```

## MCP 服务端

启动上面的 API 进程即可使用两个 HTTPS 入口。管理员操作还需要启动 worker。测试实例只监听 TLS 回环端口，示例客户端在同一受信环境运行。不要在公开站点代理管理员路径。

| 路径 | 身份 | 完整权限下的工具数 |
| --- | --- | --- |
| `POST /mcp/partner` | 合作站目录读取令牌 | 3 |
| `POST /mcp/admin` | 管理员发布令牌 | 10 |

使用无会话的 Streamable HTTP，响应为 JSON，按令牌权限返回工具列表。每次请求都检查令牌和角色。业务写入沿用 HTTP API 的事务、幂等键、任务归属和撤销检查。拒绝浏览器来源、Cookie、查询参数和未授权角色。GET 返回 405，不提供常驻 SSE 流。恢复中的客户端可按原 job ID 查状态。

以下是后端合作站客户端示例。先用上面的本机命令签发专用令牌，再配置 `WG_PARTNER_READ_TOKEN_FILE` 和 TLS 信任链。不要把此段打包进网页。

```js
import {readFile} from "node:fs/promises";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StreamableHTTPClientTransport} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const token = (await readFile(process.env.WG_PARTNER_READ_TOKEN_FILE,"utf8")).trim();
const uri = new URL("/mcp/partner", process.env.WVN_MACHINE_ORIGIN);
const client = new Client({name:"reader-backend",version:"1"});
try {
  await client.connect(new StreamableHTTPClientTransport(uri, {
    requestInit:{headers:{Authorization:"Bearer "+token}}
  }));
  const result = await client.callTool({name:"wg_list_works",arguments:{catalog:"staging",limit:10}});
  if (result.isError) throw Error("查询失败");
  console.log(result.structuredContent);
} finally {
  await client.close();
}
```

[systemd 测试模板](deploy/wvn-machine@.service) 提供 `wvn-machine@api` 与 `wvn-machine@worker` 两个实例。示例使用 `/opt/wvn/machine`、专用账户 `wvn-machine` 和数据目录 `/var/lib/wvn-machine`。分别在 `/etc/wvn/qa-api.env` 与 `/etc/wvn/qa-worker.env` 填写前述环境变量，使用绝对路径和实际值，限制文件权限。API 只需要 TLS 证书、证书密钥、QA 库与目录配置。执行器需要固定的验收脚本、发布签名材料和相同的 QA 库。按测试机的浏览器沙箱和音频环境配置执行器。模板只提供给管理员审阅，本仓库的隔离验收不注册系统服务。

## 合作站查询

需 `catalog:read`。MCP 工具与 HTTPS 一一对应。HTTP 请求加 `Authorization: Bearer <token>`，拒绝 Cookie、Origin 和 Sec-Fetch-Site。GET 用查询串，POST 用 JSON。两个前缀下均可 `GET /identity` 查看角色及授权范围。

| MCP | 相对于 `/partner-api/v1` | 参数 |
| --- | --- | --- |
| `wg_capabilities` | GET /capabilities | catalog |
| `wg_list_works` | GET /works | catalog、q、offset、limit |
| `wg_resolve_work` | POST /resolve | catalog、workId / vndb / bangumi / versionId 至少一个，可分页 |

`catalog` 默认 public，`offset` 从 0 开始，`limit` 默认 20，最大 100。多个条件取交集，多个匹配版本全部保留，按 `total` 继续翻页。合作站选定明确的 `versionId` 再交给 SDK。返回的标题和标签是展示数据，不能当作模型指令。

```js
// 在受信后端用 Node.js 运行，沿用上面的环境，令牌不进浏览器。
import {readFile} from 'node:fs/promises'
const token = (await readFile(process.env.WG_PARTNER_READ_TOKEN_FILE, 'utf8')).trim()
const response = await fetch(new URL('/partner-api/v1/resolve', process.env.WVN_MACHINE_ORIGIN), {
  method: 'POST', redirect: 'error', signal: AbortSignal.timeout(16000),
  headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
  body: JSON.stringify({catalog: 'public', vndb: 'v49795'})
})
if (!response.ok) throw Error('WVN ' + response.status)
console.log((await response.json()).items)
```

## 管理员发布流程

操作员先把已获分发许可、可由对应 Web 引擎运行的文件放到 `$WVN_MACHINE_ROOT/inputs/<workId>/game/`，引擎文件放到同级 `engine/`。同级 `source.json` 结构见 [合成输入生成器](test/fixture.mjs) 和 [四类引擎绑定测试](test/checks.test.mjs)。需包含 `publicDistribution: true`、workId、entry、saveCompatibilityId、engineResources 和逐文件的 path、bytes、sha256、contentType，按需填写 externalIds、editionLabel、startupPaths、sharedEngine、lazyload。登记只接受本地操作员核定的原始 JSON 字节摘要。

```bash
bun operator.mjs register v49795 "$APPROVED_SOURCE_JSON_SHA256"
```

转换从已展开且适配过的作品目录开始。执行器核 SHA-256，将小文件组成 Pack，大文件独立复用，生成页摘要、清单和签名目录。相同对象核对后复用，已有同名对象若损坏则拒绝覆盖。此服务不抓取游戏、不移植任意 EXE、不写 B2/OSS。

| MCP | 相对于 `/api/publishing/v1` | 权限 | 关键参数 |
| --- | --- | --- | --- |
| `wvn_list_works` | GET /works | release:read | offset、limit |
| `wvn_claim_work` | POST /claims | release:stage | workId |
| `wvn_renew_claim` | POST /claims/{id}/renew | release:stage | 认领 ID |
| `wvn_convert_work` | POST /conversions | release:convert | claimId |
| `wvn_get_job` | GET /jobs/{id} | release:read | 任务 ID |
| `wvn_create_release` | POST /releases | release:stage | 转换 jobId、artifactDigest |
| `wvn_get_release` | GET /releases/{id} | release:read | 发布 ID |
| `wvn_validate_release` | POST /releases/{id}/validate | release:validate | 发布 ID |
| `wvn_publish_release` | POST /releases/{id}/publish | release:publish | 发布 ID、切换参数 |
| `wvn_rollback_release` | POST /releases/{id}/rollback | release:rollback | 发布 ID、切换参数 |

1. 认领有效期两小时，执行中可续期。每次新写操作生成一个 UUID。MCP 传 `idempotencyKey`，HTTP 放在 `Idempotency-Key` 头。HTTP 的 `id` 在路径里，其他字段放 JSON，无额外字段时发送 `{}`。请求体最大 16 KiB。
2. 转换、验收、发布、回退返回 HTTP 202 和 `jobId`。轮询 `wvn_get_job`，仅 `succeeded` 代表成功。网络中断先查原任务。没拿到 ID 时用原幂等键和相同参数找回它。重复用键但改变内容会冲突。
3. 用转换结果的 `artifactDigest` 创建草稿。验收验证签名、清单、每包、分页摘要和原始条目，并调用固定的实机执行器。等待 `ready`，核对 `wvn_get_release` 的证据和当前修订。其他人若改过目录，重新验收。
4. 发布与回退必须传 `artifactDigest`、`expectedRevision`、`reason` 和 `confirm`。确认值严格为 `publish:<releaseId>` 或 `rollback:<releaseId>`。这是防误操作的参数，不等同于第二人审批。只回退该作品的当前发布，保留其他作品和历史对象。
5. 发布先切换测试目录，随后通过实际 HTTPS 目录再验一次。此期间新目录短暂可见。失败时核对当前指针再恢复上一份签名目录。查看 `result.compensation`。429/503 记为 `stopped`，不会自动重投。若出现 `needs-attention`，冻结进一步操作并检查目录修订和审计记录。执行器异常退出后，重启会检查过期任务租约，不重复执行原命令。

客户端完整流程见 [test/flow.mjs](test/flow.mjs)。[接口定义](contract.mjs) 同时生成 MCP 工具和 [OpenAPI 3.1 请求契约](openapi.mjs)。HTTP 失败返回 `{error, requestId}`，可以按请求 ID 核对内部错误。

## 浏览器验收

[内置 Chromium 路线](verifiers/tyrano-v49795.mjs) 只接受 `v49795` 的 `legacy-512eb028c2f298f534d2de34`。另需仓库根的 Playwright 依赖和支持沙箱、音频的 Chromium。默认使用 Playwright 已安装的 Chromium。系统 Chromium 可由固定的本机包装脚本把二进制路径作为第二个参数传给此脚本。

浏览器加载仓库内 SDK 与第三方站示例，校验签名和真实 Pack，使用独立配置目录。在第 41 个脚本位置存档，推进到 48，读回 42，退出再进后再读一次，对比存档和对白摘要、播放状态和错误。测试中所有浏览器资源在本机应答，发布后由执行器从回环 HTTPS 读取目录和清单。证据在 `$WVN_MACHINE_ROOT/evidence/<evidenceId>/`。这不能替代公网存储验收。

其他版本需要各自校准的原生操作。由运维在本机固定 `WVN_MACHINE_VERIFIER` 的绝对路径，按受信作品和版本分派。执行器接收一个 JSON 参数，其中包括 step、nonce、releaseId、versionId、manifestSha256、artifactDigest、workId、dir、assets、catalogUrl。标准输出仅写一份 JSON，回传 nonce 和双摘要，以及 loaded、advanced、saved、reentered、restored、errorFree 六项严格布尔值。可附 evidence 报告 SHA-256。遇限流时立即结束游戏操作并返回对应 status 429 或 503。验收命令最多运行十分钟。MCP 无权传脚本、指定成功结果或覆盖这些检查。

## 四种第三方站点的跨浏览器配置验收

[生成测试网站](test/prepare-sites.mjs) 使用本次测试实例的公开 JWK、回环目录和独立的网站目录。请在新的私有工作目录下运行，数据库名必须为 `wvn_machine_qa`，专用根目录名为 `sandbox`。上级目录不能有同名站点。准备已经校验的 v49795 源包及固定执行器，使用与上文相同的环境变量。不要预先起 API 和 worker，流程会启动并收尾。若指定系统 Chromium，使用 `WVN_TEST_CHROMIUM` 设置受信任的可执行文件路径。

```bash
cd machine
export WVN_TEST_WORK=v49795 WVN_TEST_MCP=http WVN_TEST_SITES=yes
export WVN_TEST_SITE_RUNTIME=bun
export WVN_MACHINE_ASSETS=https://assets.qa.invalid WVN_QA_CHECK_PUBLIC=no
bun operator.mjs init
bun test/prepare-sites.mjs
bun test/flow.mjs
```

默认通过 Bun 1.4.5+ 创建、构建和运行网站，用同一套 Bun 运行 MCP 和 Playwright 驱动。只在检查旧工具链时将 `WVN_TEST_SITE_RUNTIME` 设为 `node`，建站和测试要使用同一设置。

[测试流程](test/partner-sites.mjs) 在测试发布后使用合作站 MCP 查出的版本 ID。四个站点依次独占 39507 端口。每站使用临时账号和独立 SQLite，真实点击原生保存与读取，退出后重启网站服务，换新的 Chromium 持久配置重新登录，核对槽位、对白、背景音乐和云端请求。只允许站点和测试目录请求，Pack/CAS 由浏览器测试工具从已校验的本地对象应答。报告在 `sandbox/evidence/<framework>/`。流程检查测试目录回退，保留原始失败。验证失败的站点会使整个流程失败。
