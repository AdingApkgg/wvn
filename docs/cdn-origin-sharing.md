# 公开 CAS 的跨站缓存核验

交给 [#16](https://github.com/AdingApkgg/wvn/issues/16) 的 `cdn.galgame.ing` 区域管理员。此文档和脚本均不配置 Cloudflare。以下规则尚未在线上应用。

同一个新节点样本在 SIN 出现过主站 HIT、另一来源 MISS，随后两端均 HIT 且 Age 不同。该样本提示缓存可能按 Origin 分开。它无法证明历史 429 的账户级原因。不同机房、缓存过期和此前从未缓存的对象仍可能回源。

## 配置前

- 确认域名是代理记录，检查现有 Cache Rules、请求与响应头规则、Worker 路由、Vary 配置及执行顺序。用 Cloudflare Trace 记录同一个公开请求带与不带 Origin 时的匹配结果。在区域管理员自己的受控位置保存受影响规则和顺序，不把 API 凭据、签名参数或日志中的 Cookie 发到 issue。
- 仅当目录中声明的资源是匿名、不可变、不同来源返回完全相同的内容时才使用。先限定到下面的公开样本，核实该路由完全不处理账号、签名访问、私有资源或存档索引。只凭文件名后缀无法确认可公开范围。
- 初始匹配条件如下。后续仅在确认整个命名空间均符合上述条件且支持正则时，才考虑将路径等值判断替换为 `http.request.uri.path matches r"^/[0-9a-f]{64}\.bin$"`。保持其余限制不变。

```text
(http.host eq "cdn.galgame.ing" and ssl
 and http.request.method in {"GET" "HEAD"}
 and http.request.uri.path eq "/f344e30c2d8bc02bf9aff072fab4ace79aa592c7d609c03e92b6ed6a47ffcee0.bin"
 and http.request.uri.query eq ""
 and not http.request.headers.truncated
 and not any(lower(http.request.headers.names[*])[*] in {"authorization" "cookie" "x-bz-authorization" "x-amz-security-token" "x-api-key" "cf-access-jwt-assertion"}))
```

## 最小变更

1. 先在该条件的成功响应（200、206、304）设置 `Access-Control-Allow-Origin: *`，设置 `Access-Control-Expose-Headers: ETag, Content-Length, Content-Range, Accept-Ranges`，移除 `Access-Control-Allow-Credentials`。若源已给出相同结果，无需重复设值。遇到 Set-Cookie 或用户相关的响应立刻停止。保留 OPTIONS 预检原流程。不要删除整个 Vary，尤其要保留内容协商相关维度。
2. 若套餐支持自定义缓存键，在上述范围内沿用现有策略，仅排除 Origin。对应 Rulesets API 的字段为 `action_parameters.cache_key.custom_key.header.exclude_origin = true`。保留已有键、TTL、重定向、错误不缓存规则和其他条件。若另有启用的 Vary 规则，也需检查它是否重新将 Origin 纳入变体。勿扩大到全域，勿设置忽略所有查询参数，勿将 206 当完整对象自行缓存。
3. 若无此功能，在测试范围用 Trace 检查是否允许在缓存阶段前通过 Request Header Transform 移除 Origin。平台可能限制该头。只有实际允许、确认处理顺序并通过下方实测时才能采用。若不允许，请保留原策略，另评估受控 Worker 或上层缓存。单改响应头无法保证缓存键合并。不要自动创建 Worker、变更套餐或全域开启 Tiered Cache。

请求头名要[先转为小写](https://developers.cloudflare.com/ruleset-engine/rules-language/fields/reference/http.request.headers.names/)。上线前先用目标区域的表达式编辑器验证字段和套餐权限。参考 [Cache Keys](https://developers.cloudflare.com/cache/how-to/cache-keys/)、[Cache Rules 可用设置](https://developers.cloudflare.com/cache/how-to/cache-rules/settings/)、[API 参数](https://developers.cloudflare.com/api/resources/rulesets/subresources/rules/methods/edit)、[请求头限制](https://developers.cloudflare.com/rules/transform/request-header-modification/) 和 [执行阶段](https://developers.cloudflare.com/ruleset-engine/reference/phases-list/)。

## 复测与回退

仅由获得授权的域名管理员在同一出口运行。脚本默认显示帮助。显式执行以下命令才会向上述公开对象串行发出至多 3 次请求，间隔 8 秒。无鉴权、无重定向、无重试。首个请求如遇冷缓存，边缘节点可能向上游获取完整对象。

```bash
python3 scripts/verify-cdn-origin.py --live
```

- 使用相同 URL 和 `Range: bytes=0-15`，依次不带 Origin、带主站 Origin、带本轮新生成的第三方 Origin。首个允许一次 MISS 或已有 HIT，之后必须同机房 HIT、Age 连续、206 区间及总长正确、16 字节一致、无凭据并具有可读的跨域头。脚本只输出状态、机房 Ray、Age、Vary、区间和片段摘要。片段摘要不能替代整文件校验。
- 在 Trace 中核实 OPTIONS、带查询串、凭据和其他路径均不匹配，核对同一时段的源站请求数。没有上游证据时只报告抽样命中。403、429、503 或异常立即结束，保留首条 Ray ID，不用另一个出口重试。
- 任何检查失败，先撤销本次键变更或请求头规则，再恢复本次响应头变更，逐项对比先前顺序和参数。不要覆盖他人同时修改的规则或清缓存。不改 DNS、桶权限、对象或主站。
