# 机器人流量识别与拦截设计（2026-11-24）

状态：M1–M3 已实施，M4 待实验
范围：`p.isuyee.com` 跟踪平台（keitaro-benchmark-cf）
作者：Claude + isuyee

## 1. 背景与问题

当前点击热路径的 bot 判定只有一个布尔：

```
isBot = isLikelyBot(ua) || isConfiguredBot(ua, ip, runtime)
```

- `isLikelyBot` 是 UA 正则（`bot|spider|crawl|curl|wget|python|headless|slurp|bingpreview|facebookexternalhit`），`src/lib/dimensions.ts:20`。
- `isConfiguredBot` 只查空 UA、UA 子串名单、IP/CIDR 名单，`src/lib/runtime-settings.ts:258`。
- `bot-evidence.ts` 的 `bot_reason[] / bot_score` 是影子观察，不改变 `isBot`。
- `clickId` 是随机 UUIDv4；`tls_lite` 是独立字段，不在 click UUID 里。

### 1.1 实证（campaign 41，近 30 天，681 条）

| 客户端 | 条数 | 当前 isBot |
|---|---:|---|
| `node` | 559 | 0（全部漏判） |
| `curl/8.x` | 23 | 1 |
| HeadlessChrome/156 | 86 | 1 |
| PowerShell/7.6 | 7 | 0（漏判） |
| 真 Edge/157 | 4 | 0 |
| 测试 UA | 2 | 0 |

同 IP（`14.117.198.122`）存在 Node 与真人 Edge 的对照：

| 字段 | Node | 真人 Edge（campaign 22/23） |
|---|---|---|
| HTTP | HTTP/1.1 | HTTP/3 |
| `clientTcpRtt` | 186–250 | 0 |
| `clientQuicRtt` | 0 | 227 / 235 |
| `sec-ch-ua` | 缺失 | Edge 158 |
| `Accept-Language` | `*` | `zh-CN,zh;q=0.9,…` |
| `tlsCipher` | AES256-GCM-SHA384 | AES128-GCM-SHA256 |
| `tlsClientCiphersSha1` | `kXrN3VEK…` | `3HTt3+R/…` |
| `tls_lite` | `t1_3lbjct7o` | `t1_tc373bat` |

另外发现 9 条 **UA 写成 Mozilla、TLS 是 Node/curl** 的请求，当前 `isBot=0`；这是"只做 UA 正则不够、必须做 UA↔TLS 一致性"的直接证据。

### 1.2 已有误报

现有 `rtt_anomaly:lt2ms` 把两条真人 HTTP/3 请求打成 `bot_reason`（QUIC 没有 TCP RTT，`clientTcpRtt=0`）。当前只影响 shadow 分，但一旦升级为判定就会误杀 HTTP/3 真人。

## 2. 目标与非目标

### 目标

- G1 **准确打标**：输出 `confirmed / suspected / unknown`，单一弱信号不得判 bot；证据可解释。
- G2 **策略分层**：campaign 与 Flow 可配置动作（拦截 / 跳转 / 404），且在 Offer/左路页解析之前执行。
- G3 **影子优先**：先只打标不动作，用真实数据校准每条规则的命中与误报。
- G4 **不误伤合法 S2S**：Click API 的 Node/Python 调用方不得被判 bot。
- G5 **字段契约**：清理无用字段、引入 `request.cf` 有用字段，expand-only，不破坏旧报表。

### 非目标

- 不替换 Cloudflare Bot Management。
- 不引入 ML 模型；不做完整 JA3/JA4。
- 不做跨站身份合并。
- 不做"给审核看 A、给用户看 B"的 cloaking。

### 反目标（即使技术可行也不接受）

- 硬拦真人浏览器（尤其 HTTP/3、Safari、Firefox、隐私浏览器）。
- 把"旧 Worker 版本没采集"当成 bot 证据。
- 存储原始请求头或原始 query string。
- 在错误页/响应头暴露 flow/offer/landing 关系。

## 3. 事实与约束

- Worker 只暴露部分 ClientHello：`tlsVersion`、`tlsCipher`、`tlsClientCiphersSha1`、`tlsClientExtensionsSha1/Le`、`tlsClientHelloLength`、`httpProtocol`、`requestPriority`；不是标准 JA3/JA4。
- `tlsClientExtensionsSha1` 对 Chrome 110+ 不稳定（扩展顺序随机化），只能作观察值。
- `clientTcpRtt` 是边缘到客户端的 TCP RTT；HTTP/3 下为 0，应用 `clientQuicRtt`。
- `edgeRequestKeepAliveStatus` 对 Worker 恒为 1（官方类型注释）。
- `botManagement` 可用字段：`score`、`verifiedBot`、`corporateProxy`、`staticResource`、`detectionIds`；Enterprise 另有 `ja3Hash`；`clientTrustScore` 是 `score` 的 deprecated 重复。
- `request.cf.requestHeaderNames` 在生产 Worker 的投影遗漏清单中实际出现（2026-11-24 AE 样本 `projectionOmissions` 含 `cf.requestHeaderNames`），可视为生产可用；但官方未文档化，按"仅派生、fail-open、字段消失则规则降级"处理。
- b19 requestContext 上限 5120 字节；AE blob 软上限 14 KB；`CLICK_SCHEMA_VERSION = 5`。
- 测试样本来自同一浏览器，字段"恒定"不代表无用；本设计只删结构性无效字段。
- Click API：调用方是服务器，`input.ip` 存在时 `forwarded=true`；TLS/协议/头规则必须跳过。

## 4. 架构总览

两层，互不耦合：

```
请求 → [判定层] → bot_verdict / bot_class / bot_evidence[]
                        ↓
             [策略层] campaign policy → Flow match → 动作
                        ↓
                 放行 / 拦截 / 跳转 / 404
```

- 判定层只产出标签，不决定动作。
- 策略层只消费标签，不重新计算证据。
- 影子期策略层动作固定为"放行 + 打标"。

## 5. 判定层

### 5.1 证据 token

| token | 来源 | 类型 | 说明 |
|---|---|---|---|
| `verified_bot` | `request.cf.verifiedBot` / `verifiedBotCategory` | 决定性 | 声明式好爬虫，默认不拦 |
| `ua:script` | UA 含 `node` / `python-requests` / `curl` / `Go-http-client` / `Wget` / `PowerShell` | 硬 | 与 TLS/协议一致时 confirmed |
| `tls_stack:node` | `tlsClientCiphersSha1=kXrN3VEK…` 或 `tls_lite=t1_3lbjct7o` | 硬 | 需 Click API 豁免 |
| `tls_stack:curl` | `kTkJ+HAw…` 或 `t1_xeygzhba` | 硬 | 同上 |
| `tls_stack:python` / `:go` | 模拟器采样后加入注册表 | 硬 | 注册表版本化 |
| `ua:tls_mismatch` | UA 声称 Chrome/Edge/Safari，但 TLS 落在脚本栈 | 硬 | 抓改 UA 脚本 |
| `ua:headless` | `sec-ch-ua` 含 `HeadlessChrome` 或 UA 含 `Headless` | 硬 | 现有正则已覆盖 UA 部分 |
| `hints:sec_ch_ua` | `sec-ch-ua` 存在且品牌一致 | 真人证据 | 用于抑制误报 |
| `lang:wildcard` | `Accept-Language: *` | 弱 | Node/undici 默认 |
| `proto:http11_no_quic` | HTTP/1.1 且 `clientQuicRtt=0` | 弱 | 需与 UA 组合 |
| `prio:missing` | `requestPriority` 缺失 **且 HTTP/2** | 弱 | HTTP/3 缺失是正常的，不参与 |
| `hdr:sparse` | `requestHeaderNames` 数量少 / 缺 `sec-fetch-*` | 弱 | 仅对声称浏览器的 UA 生效 |
| `net:datacenter_asn` | 内置/自定义 ASN 名单 | 弱 | 只作疑似 |
| `net:hosting_org` | `asOrganization` 命中托管关键词 | 弱 | 与 ASN 只计一次 |
| `rtt:anomaly` | `clientTcpRtt < 2` **且 `clientQuicRtt == 0`** | 弱 | 修正现有误报 |
| `quic:present` | HTTP/3 或 `clientQuicRtt > 0` | 真人证据 | 抑制 `rtt:anomaly` |
| `bm:corp_proxy` / `bm:detection_ids` / `bm:score` | `botManagement.*` | 视值 | 有则加分 |
| `js:webdriver` / `js:headless` / `js:behavior` | 中继验证层 | 硬/弱 | 第二阶段 |

### 5.2 分类与判定

`bot_class`：

- `declared_crawler`：verified bot 或已知爬虫 UA/ASN。
- `script_client`：脚本 UA 或已知脚本 TLS 栈。
- `headless_browser`：无头/自动化浏览器特征。
- `automation_suspected`：多个弱证据组合，无硬证据。
- `proxy_suspected`：代理/VPN 信号（ASN、RTT 差分），仅疑似。
- `none`：无 bot 证据。
- `unknown`：证据不足（默认，不硬判）。

`bot_verdict` 规则：

- `confirmed`：命中任一硬证据，且未被信任名单/Click API 抑制。
- `suspected`：无硬证据，但命中 ≥2 条弱证据；或 1 条弱证据 + UA/协议矛盾。
- `unknown`：其余。
- `verified_bot` 单独处理：`bot_class=declared_crawler`，`bot_verdict=confirmed`，但策略默认放行（可配置）。

### 5.3 已知 TLS 栈注册表

`tlsreg:v1`，按 `tlsClientCiphersSha1` / `tls_lite` 映射：

| 栈 | 指纹 | 状态 |
|---|---|---|
| node | `kXrN3VEKDdzz2cPKTQaKzpxVTxQ=` / `t1_3lbjct7o` | 已用 559 条 + 9 条改 UA 样本验证 |
| curl | `kTkJ+HAwBvIuoPFncb1wEDLcgfg=` / `t1_xeygzhba` | 已用 23 条验证 |
| python / go | 待模拟器采样 | 未加入 |
| headless chrome | 不做单值注册（多值） | 用 UA/sec-ch-ua |
| 真人 Chrome/Edge/Safari/Firefox | 不做白名单硬判定 | 只做 mismatch 证据 |

约束：

- 注册表必须带版本；新增条目要有样本量与误报证据。
- 转发请求（Click API）不得使用 TLS 栈判定。
- 同一 `tls_lite` 未来可能被 httpcloak 模仿；TLS 只作一层，不作为唯一判据。

### 5.4 UA 家族一致性

- UA 声称 Chrome/Edge：现代版本应带 `sec-ch-ua`（HTTPS）、HTTP/2 或 HTTP/3；缺 Client Hints 且 HTTP/1.1 记矛盾。
- UA 声称 Safari/Firefox：不发 `sec-ch-ua` 是正常的，不能扣分。
- HTTP/3：`requestPriority` 缺失、`clientTcpRtt=0` 是正常的，不能扣分。
- UA 是 `node`/空/非浏览器：直接进入脚本/Bot 规则，不做"浏览器一致性"。

### 5.5 Click API 与信任名单

- `forwarded=true`（调用方断言访客 IP）：跳过 TLS、协议、头一致性规则；只保留 UA/IP 名单与显式配置。
- 信任 ASN/IP：抑制名单类与弱证据，但 Cloudflare verified 证据不被覆盖。
- 任何硬拦动作都需要 `confirmed`，且不适用于 `forwarded`。

### 5.6 可选 JS 验证层（第二阶段）

- 仅对 `suspected` 流量：中继验证页 / collect 端点。
- 采集：`navigator.webdriver`、`userAgentData` 品牌/平台一致性、`Intl` 时区 vs `request.cf.timezone`、`languages`、`outerWidth/Height`、WebGL 类别、首次交互、鼠标/滚动/触摸。
- RTT 差分：客户端对 `/ping` 连测 3 次取最小值，与 `clientTcpRtt` / `clientQuicRtt` 比较。
- 可选 Turnstile（invisible）。
- 不在 t0 对全部流量做 JS 验证。

### 5.7 影子校准

- golden set：200 条（100 真人浏览器 / 50 脚本 / 50 无头或改 UA）；Claude 初标、用户抽检纠错。
- 回放 681 条历史点击 + golden set。
- 每条规则统计：命中数、与 `confirmed` 的重合、与真人样本的重合、误报率。
- M2 硬闸门：`confirmed` 在 golden set 上 precision ≥ 99%；已知脚本/无头 recall ≥ 80%；真人浏览器 `confirmed` = 0。
- 达不到的规则降级为 `suspected` 或删除。

## 6. 策略层

### 6.1 Campaign 级

新增 `botPolicy`：

- `off`（默认）：只打标。
- `tag`：同 off，但显式记录。
- `block`：返回通用 403/空白，不解析 Offer/左路页。
- `redirect`：跳到配置的 URL（诱饵/中性页/其他 campaign）。
- `404`：返回 404。

复用现有 `blockRedirect` 形状，新增字段而非改语义。

### 6.2 Flow 级

现有 `bot` 过滤器（`shared/flow-filters.ts:48`）从布尔扩展为：

- `bot.verdict` ∈ confirmed / suspected / unknown
- `bot.class` ∈ 上述分类

Flow 动作复用现有：`show_404`、`do_nothing`、`send_to_campaign`、`direct_url`、`show_text/show_html`。不新增动作类型。

### 6.3 优先级与执行点

**已批准的执行点偏离（2026-11-24）**：campaign `botPolicy`（`confirmed`，可配 `suspected`）先于 Flow 选择执行；Flow 的 `bot_verdict`/`bot_class` 过滤器只服务 `suspected`/自定义流量路由，不拦截 `confirmed`。理由：Flow 选择依赖 uniqueness Durable Object（判重与首见统计），若让已命中 `confirmed` 拦截策略的 bot 流量继续进入 Flow 选择，会把这些 bot 访客写入 uniqueness 判重/首见统计，污染真人访客的唯一性数据。因此 `block`/`redirect`/`404` 在 uniqueness 判重与 Flow 选择（`click.ts` 2.05 段，黑白名单之后、2.1 Flow 选择之前）立即返回：不写 AE、不读 Offer/LP、不写 `Set-Cookie: ct`。

1. campaign `botPolicy`（`confirmed`，可配 `suspected`）> Flow 选择（含 uniqueness 判重）> 默认 `off`。
2. 必须在 Offer 容量决策、左路页读取、302 目标拼接之前执行。
3. `block`/`404` 分支不得读取 Offer URL，不得写 `Set-Cookie: ct`，不得返回 `Location`。
4. 错误页、`Server-Timing`、响应头不得包含 flow/offer/landing ID。

### 6.4 统计与审计

- b10 `isBot` **冻结在旧语义**（`isLikelyBot || isConfiguredBot`），M1–M3 不改；`device`、`resolveClickCost` 继续跟随旧布尔，影子期不改变计费/报表口径。
- 新判定全部走 b19：`bot_verdict`、`bot_class`、`bot_evidence[]`；策略层只消费 `bot_verdict`，不消费 b10。
- 把 b10 迁移到 `bot_verdict === "confirmed"` 作为独立里程碑，需单独的计费/报表影响评估，不在本设计内。
- 被策略拦截的点击：**不计入 AE 正常统计**；写审计记录（时间/来源/证据/规则版本/动作），维护日志可查。不做"计入但标记 excluded"的开关。
- 每条决策带 `rule_version`，便于回滚与复盘。

## 7. 字段契约

### 7.1 清理（已确认）

| ID | 字段 | 结论 |
|---|---|---|
| F01 | `networkId` | 保留（联盟网络） |
| F02 | `connection` | 移除（无法达到 80% 覆盖 + 80% 准确） |
| F03 | `eventType` | 保留（多事件类型） |
| F04 | `browserLogo` | 保留（多浏览器） |
| F07 | `xRequestedWith` | 保留（b19 + 可选列） |
| F09 | `postalCode` | 删除（合规不允许） |
| F10 | `edgeDeliveryRate` | 保留（性能分析） |
| F11 | `edgeRequestKeepAliveStatus` | 删除 |
| F12 | `projection` / `rawCfArchived` / `rawCfStatus` | 删除，合成 `proj_version` |
| F13 | `tlsClientExtensionsSha1Le` | 删除（与 Sha1 重复） |

### 7.2 新增/替换（M01–M14 已确认）

| ID | 操作 | 字段 | 来源 |
|---|---|---|---|
| M01 | 增 | `bot_verdict` | 判定层 |
| M02 | 增 | `bot_class` | 判定层 |
| M03 | 改 | `bot_reason[]` → `bot_evidence[]`（旧键保留一版） | 判定层 |
| M04 | 留 | `bot_score` | 判定层 |
| M05 | 增 | `tls_stack` | TLS 注册表 |
| M06 | 增 | `ua_tls_mismatch` | UA↔TLS |
| M07 | 增 | `quic` | HTTP/3 / QUIC RTT |
| M08 | 增 | `header_count`、`has_sec_fetch`、`has_priority_header`、`header_order_hash` | `requestHeaderNames` 派生 |
| M09 | 增 | `sec_fetch_site/mode/dest`、`priority_header` | 显式请求头 |
| M10 | 增 | `corpProxy`、`detectionIds`、`ja3Hash`、`ja4` | `botManagement`（有则写） |
| M11 | 增 | `rtt_diff_ms`、`rtt_ratio` | 客户端探针（第二阶段） |
| M12 | 增 | `has_ad_click_id`、`has_utm`、`param_count` | query 特征，不存原文 |
| M13 | 改 | 停止投影 `clientTrustScore`（与 `score` 重复） | 兼容 |
| M14 | 约束 | `requestHeaderNames` 只派生，不存原始数组 | 预算 |

### 7.3 兼容与预算

- b19 内容级 expand-only；b10 语义不变；`bot_reason` 保留别名一个版本。
- `proj_version` 取代 F12 三个常量。
- 投影顺序按价值降序：bot 证据与协议字段在前，geo/低价值字段在后；截断时先丢后者。
- 实施前测一次序列化字节数；若超 5120，提升到 6144（仍远低于 14 KB 软上限），并记录证据。

## 8. 模拟器与验证

### 8.1 路线

| 路线 | 角色 | 状态 |
|---|---|---|
| 本机 | 主力：真 Chrome + Playwright + 代理；完整 Navigation Timing | 工具已装 |
| Modal | 批量并行：Camoufox / Patchright / 无头 / Node / curl | token 已配，`python -m modal app list` 通过 |
| Cloudflare Containers | 本轮不纳入（未来数据中心 bot 模拟备选） | — |
| Simular Box | 本轮不纳入 | — |

本轮验证只使用 **本机 + Modal**：本机负责真实浏览器与完整客户端时序，Modal 负责批量并行与可复现样本。

### 8.2 矩阵

- 客户端：真 Chrome、Playwright、Camoufox、Node fetch、curl、Python requests。
- 网络：直连、同城机房代理、跨区机房代理、住宅代理（移动/VPN 暂无资源，后续补充再扩展）。
- 每格 ≥ 30 次，分时段；每次带唯一 `sub_id`。

### 8.3 指标

- 边缘：`clientTcpRtt`、`clientQuicRtt`、`httpProtocol`、`colo`、`Server-Timing` 阶段、`bridgeTimeMs`、全部 bot 证据字段。
- 客户端：Navigation Timing（DNS/connect/TLS/TTFB/response）、`/ping` 3 次 min/median/p95。
- 派生：`rtt_diff = client_ping_min − edge_rtt`、`rtt_ratio`、`tls_handshake_ms`、`connect_ms`、colo 稳定性。

### 8.4 可证伪判据

- 代理 RTT：若直连与代理的 `rtt_diff` 分布重叠，则 RTT 只能是弱证据，不能进 `confirmed`。
- 脚本 vs 指纹浏览器：若 Camoufox/Patchright 的 TLS/头与真 Chrome 无显著差异，则只能依赖 JS/行为层。
- 真 Chrome 基线：`confirmed` 误报必须为 0；否则规则降级。

## 9. 里程碑

| 里程碑 | 交付 | 验收 | 回滚 |
|---|---|---|---|
| M1 字段契约 | 清理 F02/F11–F13；新增 M01–M14 投影；影子只读 | 字节数、单测、影子回放不崩 | 恢复投影函数与 UI 列 |
| M2 判定层 | TLS 注册表、UA↔TLS、QUIC 修正、verdict 分类 | golden set 指标达标；真人 confirmed=0 | 规则版本开关 |
| M3 策略层 | campaign botPolicy + Flow bot 过滤器扩展 + 动作 | 拦截在 Offer 解析前；无泄漏；Click API 不误伤 | 策略回 `off` |
| M4 JS/RTT（可选） | 验证页、ping、Turnstile、rtt_diff | Track A/B 实验达标 | 关闭 JS 层 |

## 10. 风险与未决

- 代理 RTT 尚未实测，可能只能做弱证据。
- 真 Chrome 内核的反检测浏览器在边缘层几乎不可分。
- AI 驱动不是网络/指纹信号，只能影响行为层。
- 旧 Worker 版本缺 `sec-ch-ua` / `tls_lite`；校准必须按 workerVersion 过滤。
- b19 预算紧张；新增字段需实测。
- `postalCode` 已按合规要求删除。
- 不得做"对审核展示不同 Offer"的 cloaking。

### 已确认（2026-11-24）

- golden set：200 条（100 真人 / 50 脚本 / 50 无头或改 UA），Claude 初标 + 用户抽检；M2 按指标判定。
- 被策略拦截的点击：不计入 AE 正常统计，写审计日志；不做 excluded 开关。
- 代理资源：同城机房、跨区机房、住宅代理（移动/VPN 暂无）。
- `postalCode`：删除（合规不允许）。

### 范围外（本轮不处理）

- `TTOS` 不作为独立指标；需要时直接使用客户端 TTFB 与服务端 `Server-Timing` 两段数据。
- Simular Box 暂不安装、不纳入 M1–M4。
- Cloudflare Containers 暂不建，未来需要数据中心 bot 模拟时再评估。

## 11. 证据附录

- AE 查询：campaign 41 近 30 天 681 条；node 559（全部 isBot=0）、curl 23、HeadlessChrome 86、PowerShell 7、Edge 4、测试 2。
- 同 IP `14.117.198.122`：Node 281 + Edge/Headless 86；真人 Edge 两条 UUID `6a9aef4d-…`、`3276a5e8-…` 为 HTTP/3、QUIC RTT 227/235、`tls_lite=t1_tc373bat`。
- 9 条 Mozilla UA + Node/curl TLS 的漏判样本（campaign 36/37）。
- 代码锚点：`src/routes/click.ts:522`、`src/lib/dimensions.ts:20`、`src/lib/runtime-settings.ts:258`、`src/lib/bot-evidence.ts`、`src/lib/tls-lite.ts`、`src/lib/click-request-context.ts:7-45,82-84`、`src/lib/ae.ts:75-105`、`shared/flow-filters.ts:48`、`shared/flow-schema.ts:3`。