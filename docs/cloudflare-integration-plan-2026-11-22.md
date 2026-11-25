# Cloudflare 能力融合规划 v2：分层 Bot/代理判定 + ID 编码 + 防火墙地域闸门 + 缓存版本 + 渐进发布

> v1 2026-11-22；**v2 2026-11-23 并入用户裁决与新增需求**（§1）。状态：设计定稿待确认 §11 的 4 项后执行。不新增收费服务。
> 前序文档：[cloudflare-native-advantage-plan.md](cloudflare-native-advantage-plan.md)（11-12：Bot 证据组影子期、PX7、不订阅 Bot Management）、[traffic-intelligence-plan.md](traffic-intelligence-plan.md)（证据组、H/S/V 分段指纹、ID 语义）、[click-hot-path-latency-2026-11-16.md](click-hot-path-latency-2026-11-16.md)。本文对这些文档的增改以本文为准。

## 1. 用户裁决与新增需求（2026-11-23）

| # | 事项 | 裁决 | 本文落点 |
|---|---|---|---|
| 1 | GraphQL Analytics | 暂不做 | §8 去掉平台侧指标 |
| 2 | 缓存清除 | 方案 B（Workers Caching `ctx.cache.purge`） | §7（含官方事实修正） |
| 3 | Turnstile invisible | 落地页上可配置 | §4.4 |
| 4 | 住宅代理付费库 | 不考虑 | §4.3 只用免费启发式 |
| 5 | 渐进发布 | 按百分比切流量写进发布脚本 | §9 |
| 6 | EU 访客 | 默认不采设备指纹 | §4.5 |
| N1 | 简配版 TLS 指纹 | 新增 | §3 |
| N2 | 落地页指纹脚本：选型以开源/行业规范为准，只留必要信号 | 新增 | §4 |
| N3 | click/event/访客 ID 结合；参考 Keitaro 编码；稳定段在前、易变段在后；含访问次数 | 新增 | §5 |
| N4 | 按地区的防火墙闸门：如 US campaign 只放行美国流量，其他国家在防火墙拦截，不消耗平台额度 | 新增 | §6 |

## 2. 现状（代码证据，2026-11-22/23）

| 能力 | 现状 | 证据 |
|---|---|---|
| request.cf 投影 | asn/colo/tls*/clientTcpRtt/verifiedBotCategory 已进点击上下文 | `src/lib/click-request-context.ts:8-71` |
| Bot 证据组 | 影子期：只打分，不改 isBot | `src/lib/bot-evidence.ts`；`src/routes/click.ts:546-564` |
| 点击 ID | `crypto.randomUUID()`，即 UUIDv4，不按时间排序 | `src/routes/click.ts:369,428` |
| 访客识别 | 唯一性 DO 按 ip_ua 判重；cookie 只作重复访问佐证；没有访问次数 | `src/durable/UniqueShard.ts:3,155` |
| 出站 subid | ct3 签名令牌（自校验，防伪造转化） | `src/lib/ct3.ts` |
| 落地页 | HTMLRewriter 改写 CTA；CTA 统一走 `/lp-redirect/:token` | `src/lib/landing-cta.ts:50`；`src/routes/cta.ts:95` |
| 配置缓存 | KV 全局版本号 + `caches.default`；任何后台写入使全部 campaign 缓存失效 | `src/lib/live-config-cache.ts` |
| PX7 / 落地页 JS / Cache-Tag / 防火墙闸门 | 都未实现 | 仓内无相关代码 |

## 3. 简配版 TLS 指纹（N1）

### 3.1 可用字段（官方文档 workers/runtime-apis/request）

| 字段 | 含义 | 稳定性判断 |
|---|---|---|
| `tlsVersion` | 协商的 TLS 版本 | 稳定 |
| `tlsCipher` | 协商的密码套件（受服务端影响） | 同一客户端对同一边缘基本稳定 |
| `tlsClientCiphersSha1` | 客户端提供的密码套件列表 SHA-1 | 预期稳定；是否剔除 GREASE 随机值官方未说明 [未验证] |
| `tlsClientExtensionsSha1` / `…Le` | 扩展列表 SHA-1（大端/小端编码，顺序相关） | Chromium 自 110 版起每次连接随机打乱扩展顺序，所以对 Chrome 不稳定 [行业事实，需实测确认] |
| `tlsClientHelloLength` | ClientHello 字节长度 | 受 padding、ECH、会话恢复影响，波动 |
| `httpProtocol` | HTTP/1.1、HTTP/2、HTTP/3 | 稳定 |
| `requestPriority` | 浏览器发出的 HTTP/2 优先级参数 | 按浏览器引擎区分明显，稳定 |
| `tlsClientRandom` | 32 字节随机数 | 每次都变，**弃用** |

### 3.2 设计

- `tls_lite_v1` = base32(SHA-256(`tlsVersion|tlsClientCiphersSha1|httpProtocol|requestPriority 结构`)) 取前 8 位。
- 扩展哈希和 Hello 长度不进稳定指纹，单独作为观察值保留。
- 用法：
  1. **TLS 与 UA 矛盾**：UA 声称是 Chrome/Safari，但 `tls_lite` 不在该浏览器已知集合里 → `tls_ua_mismatch`。这是识别"冒充浏览器 UA 的脚本"（python-requests、Go、curl 改 UA）的主力证据。
  2. 已知脚本客户端指纹表：用 §10 的对照样本建立。
  3. 我方流量里 `tls_lite × UA 家族` 的分布中出现稀有组合 → 弱证据。
- 已知局限：httpcloak 这类工具能完整模仿 Chrome 的 TLS，TLS 指纹只拦得住"不伪装 TLS 的脚本"。这符合预期，所以要和 L2 落地页层配合。
- **P0 闸门**：先实测稳定性（Chrome/Edge/Firefox/Safari 各 20 次新连接）。只有同一浏览器版本下一致率 ≥ 95% 的字段才进指纹。

## 4. 落地页检测脚本（N2）

### 4.1 选型

| 候选 | 许可（npm 实测 2026-11-23） | 体积（unpacked） | 结论 |
|---|---|---|---|
| FingerprintJS 5.3.0 | MIT | 650 KB | 不整包引入：Canvas/音频/字体等信号已被 Safari、Firefox、Brave 的反指纹机制随机化，价值下降，且 EU 合规风险最高 |
| BotD 2.0.0（FingerprintJS 出品） | MIT | 82 KB | **借鉴它的自动化检测项**（webdriver、headless 特征等），按 MIT 要求保留署名 |
| ThumbmarkJS 1.13.0 | MIT | 449 KB | 不用，信号与 FingerprintJS 重合 |
| ClientJS 0.2.1 | Apache-2.0 | 1 MB | 不用，长期未更新 |
| Cloudflare Turnstile | 免费计划可用 | 外部脚本 | **用**：invisible 模式按落地页配置；它基于 Private Access Token（Privacy Pass，RFC 9576–9578）等机制证明"是真人"，不靠我方做指纹，符合当前行业方向 |

**结论**：自建最小脚本（目标 ≤ 3 KB gzip，内联注入），借鉴 BotD 的检测项，再叠加可配置的 Turnstile。不引入任何 npm 运行时依赖。

### 4.2 保留与舍弃的信号

| 组 | 保留 | 理由 |
|---|---|---|
| 自动化 | `navigator.webdriver`；UA 与 `userAgentData` 品牌/平台矛盾；`outerWidth/outerHeight` 为 0；`languages` 为空；Chrome UA 却没有 `window.chrome` | 低成本、高命中，不涉及设备身份 |
| 硬件（H 段） | `hardwareConcurrency`、`deviceMemory`、屏幕宽高/色深、`devicePixelRatio`、`maxTouchPoints`、WebGL 渲染器**类别**（如 SwiftShader/llvmpipe 视为虚拟 GPU，只存类别不存原串） | 识别虚拟机、云手机和 headless；组合起来足够区分设备档次 |
| 软件（S 段） | 平台、`Intl` 时区、首选语言 | 和边缘的 `cf.timezone`、country 做一致性比对 |
| 网络/代理 | RTT 差分、WebRTC 公网地址比对（可选） | §4.3 |
| 行为 | 首次交互时间；CTA 点击前有没有 pointer/touch/scroll 事件 | 识别秒点和零交互 |

**舍弃**：Canvas 哈希、AudioContext、字体枚举、插件列表哈希、电池、mediaDevices 枚举、`tlsClientRandom`。理由：被主流浏览器随机化、只增加合规风险，或对判定没有增量。

### 4.3 住宅代理/VPN（免费启发式，不确证）

- **RTT 差分**：边缘的 `cf.clientTcpRtt` 测的是"代理出口 → 边缘"这一段；脚本对 `/api/collect/ping` 测 3 次、取最小值，测的是"浏览器 → 代理 → 边缘"全程。差值明显（初始阈值：差值 > 60ms 且比值 > 3，影子期校准）→ `suspected_proxy`。对 HTTP 代理、住宅代理和 VPN 都有效。
- **WebRTC**：通过 STUN 拿到的公网地址和请求 IP 不一致 → 代理/VPN 证据。很多浏览器默认屏蔽，拿不到就不扣分；EU 默认关闭。
- **时区/语言一致性**：`Intl` 时区 vs IP 国家 vs 语言。三者同源，只计一次。
- 输出只有 `suspected_proxy`，不写"确认是住宅代理"。

### 4.4 注入、上报与 Turnstile

- `landing-cta.ts` 的 HTMLRewriter 在 `</body>` 前注入内联脚本。脚本用 `sendBeacon` 发到 `/api/collect`，payload 带落地页已有的签名点击令牌（防止伪造别人的 clickId）。
- Turnstile：每个落地页有一个开关（默认关）。开启后加载 invisible 组件，token 随 beacon 一起提交，`/api/collect` 带 `remoteip` 做 siteverify。前提是落地页隐私政策引用 Turnstile Privacy Addendum（官方条款）。
- 测试使用官方测试 sitekey（`1x00000000000000000000BB` 永远通过，`2x00000000000000000000BB` 永远失败，都是 invisible）。
- 决策点：CTA 经过 `/lp-redirect` 时读取 L1+L2 综合判定。影子期一律放行，只打标。

### 4.5 EU 访客（裁决 6）

`cf.isEUCountry = "1"` 时，不采 H 段和 WebRTC，只采自动化、行为和 RTT。自动化检测项是否也需要同意属于法律判断，标记为 [合规待确认]，可以一键关闭。

## 5. ID 编码（N3）

### 5.1 Keitaro 实测（demo 只读采样，2026-11-23）

| 字段 | 样本 | 解码 |
|---|---|---|
| Event id | `01a1fca7-f25d-715f-a0c6-93249e268c03` | **UUIDv7**（RFC 9562），时间部分是入库时间（样本里比点击时间晚约 4 秒） |
| Subid | `1o3cp51.2.14gvt7` | `访客段(36进制，值<2³²，像 CRC32 [推断]).访问次数.点击号(36进制自增；连续样本 14gvt2…14gvt7 = 67972358…67972363)` |
| Visitor code | `ebba5f2b0052619eee4151a1f7913a0e.2` | 32 位十六进制访客哈希 + `.访问次数` |

Keitaro 的规律正是"稳定段在前、易变段在后、带访问次数"。

### 5.2 我方方案

| ID | 格式 | 稳定性顺序 | 说明 |
|---|---|---|---|
| `click_uuid`（event id） | UUIDv7，取**点击发生时刻** | — | 新点击改用 v7，旧 v4 照常有效（格式都是 UUID，不改表）。按时间排序，D1 索引更友好。自实现约 15 行，不加依赖 |
| `visitor_code` | `<vkey>.<visitN>` | 稳定 → 易变 | `vkey` = HMAC(站点密钥, 第一方 visitor cookie；没有 cookie 时用 ip+ua+tls_lite) 取 40 位，转 36 进制（8 位）。`visitN` = 该访客在本 campaign 的第几次访问，由现有唯一性 DO 在同一次调用里返回，不增加网络往返 |
| `sid`（可读点击 ID） | `<vkey>.<visitN>.<clickPart>` | 稳定 → 易变 | `clickPart` = UUIDv7 的 48 位毫秒时间戳 + 16 位随机数，转 36 进制（约 13 位）。用于报表、筛选、人工排查，提供宏 `{sid}` |
| `fp`（环境指纹） | `FP2.<H>.<S>.<N>` | 硬件 → 软件 → 网络 | 三段各自独立哈希（6 位 base32），缺失段写 `_`。直接 302 路径没有 H 段。S 段含 `tls_lite`，N 段含 ASN、/24、代理标记。沿用 traffic-intelligence-plan §6 的禁令：指纹不是人的身份，不能自动合并访客 |
| 出站 subid | **26 位 Crockford Base32 点击引用** | — | 2026-11-25 起取代 §11 D1 的 sid 出站方案；解码回 clickId 后按 7 天 `click-attr:v1` 归因记录还原，见 [短 outbound subid 设计](superpowers/specs/2026-11-25-short-outbound-subid-design.md) |

热路径成本：HMAC 和 UUIDv7 生成都小于 0.1ms；访问次数随现有 DO 调用一起返回。

兼容性检查：`src/lib/visitor-binding.ts:5` 的正则只接受 v4，但它校验的是访客 cookie 里的 `visitorId`，不是点击 ID。所以 `visitorId` 保持随机 v4，不带时间信息，避免泄露首访时间；`click_uuid` 改用 v7 不受这条正则影响。实施时再全仓检索有没有其他地方只认 v4。

## 6. 防火墙地域闸门（N4）

### 6.1 官方事实

- WAF 自定义规则所有计划都可用；Free 计划最多 5 条，不支持正则（waf/custom-rules）。
- `starts_with`、`substring`、`lower`、`concat` 在所有计划可用（rules-language/functions）。
- 等值比较的右侧**可以是字段或函数结果**（rules-language/operators），所以一条规则就能做"路径里的国家码 ≠ 访客国家 → 拦截"，不需要每个国家写一条。
- 自定义规则的 Block 是终止动作，后续阶段不再执行。"被 WAF 拦下的请求不触发 Worker、不计 Worker 请求数"在官方文档里没找到明文，这是按执行顺序推断的；上线前用 §10 K6 实测确认。

### 6.2 设计

- **URL 约定**：`/g/<国家码>/<原路径>`，例如 `https://t3.isuyee.com/g/us/c/<token>`。campaign 设置"地域闸门：US"后，跟踪链接生成器自动加前缀。不用 `/c/us-…` 别名前缀，因为 ct3 令牌是 base64url，可能本身就以"两个字母加 -"开头，会误伤。
- **规则 1（单国家，一条覆盖全部国家码）**：

  ```
  starts_with(http.request.uri.path, "/g/")
  and substring(http.request.uri.path, 5, 6) eq "/"
  and substring(http.request.uri.path, 3, 5) ne "eu"
  and substring(http.request.uri.path, 3, 5) ne lower(ip.src.country)
  and not cf.client.bot
  ```

  动作：Block。

- **规则 2（EU 组，可选）**：`starts_with(http.request.uri.path, "/g/eu/") and not ip.src.is_in_european_union and not cf.client.bot` → Block。
- **多国组合**（如 US+CA）：WAF 的 `in` 右侧不能用动态值，这种只能在 Worker 里判（会计 Worker 请求，但仍然拦得住）。
- **Worker 兜底**：`/g/:cc/*` 路由去掉前缀后走正常点击流程，并再次校验 `cf.country === cc`，防止 WAF 规则被误删时失守。已验证爬虫（`cf.client.bot`）走 Bot Flow（安全页）。
- **业务风险**：广告平台的审核爬虫可能来自其他国家。已验证爬虫已经豁免，未验证的会被拦，存在广告被拒的风险。所以闸门按 campaign 选择开启，默认关。
- **对标优势**：Keitaro 的地域过滤在跟踪器内部执行，要消耗跟踪器资源；我方在 Cloudflare 边缘的 WAF 拦截，在 Worker 之前。
- **实施方式**：`ops/scripts/dev/waf-geo-gate.mjs`，默认 dry-run。用 Rulesets API 先 GET 入口规则集，再按 `ref` 增改我方规则，**不整体 PUT 覆盖**，避免冲掉现有规则。规则先用 API 校验表达式；`--apply` 需要你批准（§11 D3）。

## 7. 缓存与版本（裁决 2：方案 B）

### 7.1 官方事实（修正 v1 的假设）

- Workers Caching 和 Cache API（`caches.default`）是**两套独立缓存**，`ctx.cache.purge()` 只清 Workers Caching（workers/cache/limitations）。
- 启用 Workers Caching 后，Cloudflare **在运行 Worker 之前先查缓存**，命中时 Worker 不执行；只缓存 Cache-Control 允许缓存的响应；带 Set-Cookie 的响应永不缓存。
- `ctx.cache.purge` 始终按 Free 档限流；支持按标签和路径前缀清除，不支持按 host。
- 我方热路径配置缓存用的是 `caches.default` + KV，**方案 B 清不到它们**。

### 7.2 落地

| 缓存对象 | 机制 |
|---|---|
| 公开、可缓存的 GET：落地页静态资源、品牌 logo、直接访问的公开落地页、（若外置）检测脚本 `/t/<ver>.js` | **Workers Caching + Cache-Tag**（`lp-<id>`、`brand`、`collector-<ver>`），后台写入后 `ctx.cache.purge({tags})` |
| 热路径配置（campaign/flow/offer/landing） | 继续用 KV + `caches.default`，把全局版本号改成**按 campaign 的版本号**：只 bump 受影响的 campaign（复用现有 KV 发布的依赖查询）。全局版本保留给全局设置。不需要清除接口，也没有限流 |
| KV 元数据 | 写配置快照、落地页、PX7 分片时附带 `{schemaVer, sha256, updatedAt, deployId}`，`list` 就能审计 |
| 版本号 | `CF_VERSION_METADATA.id/tag` 写进每条点击 AE 事件和响应头 `x-tc-version`，可按版本对比延迟和 Bot 率 |

**启用前置条件**：启用 Workers Caching 会改变全站请求路径。必须先加测试，断言 `/c`、`/g`、`/lp-redirect`、`/api/*` 全部返回 `no-store` 或 `private`；必要时用"按入口启用缓存"。官方示例的 compatibility_date 是 2026-11-22，我方是 2026-11-01，启用条件 [待验证]。

## 8. 性能观测（裁决 1：不做 GraphQL）

保留：点击 Server-Timing（已有）、点击 AE 事件加 `worker_ms/colo/version`（新增）、落地页脚本顺带采 Navigation Timing（TTFB/FCP/LCP，新增）、`latency-probe.mjs` 同任务对打 Keitaro（已有）。去掉：GraphQL 平台侧指标。

## 9. 渐进发布（裁决 5）

官方事实（versions-and-deployments/gradual-deployments）：

- `wrangler versions upload` 上传，再用 `wrangler versions deploy` 按百分比分配两个版本。
- 默认每个请求独立分配版本；可开启 version affinity，让同一键的请求落到同一版本。
- 每个 Durable Object 同时只能运行一个版本，需要专门处理。
- 有待执行的 DO 迁移时必须用 `wrangler deploy`。
- 只能用最近 100 个上传版本。

`ops/run.mjs deploy prod` 改造：

1. 保留现有全部门禁（merged PR、收据、D1 drift、expand-only 迁移）。
2. 检测 `wrangler.jsonc` 里有没有新增的 DO 迁移标签：有 → 走原整量发布，并在输出里说明原因。
3. 没有 → `versions upload --tag <git sha> --message <PR 号>` → 10% → 最小核验（版本号、健康、关键绑定；用版本覆盖请求头直接打新版本）→ 50% → 100%。
4. 每一步失败都自动回到旧版本 100%。
5. 分阶段期间新旧版本同时在跑，依赖 expand-only 迁移保证两版都兼容当前库结构。

发布脚本属于门禁变更，按 AGENTS.md 先审查再使用；脚本内调用 wrangler，不在外部裸调。

## 10. 验收与度量

性能口径：同一任务下低于 Keitaro（用户裁决）。

| # | 指标 | 阈值 | 脚本/命令 | 测量 |
|---|---|---|---|---|
| K1 | 点击热路径新增延迟 | p50 增量 ≤ 5ms，p95 ≤ 25ms | `latency-probe.mjs` 开关对比 | 同一 campaign 开/关各 200 击 |
| K2 | 同任务对标 | 点击、后台列表、报表三类的 p50 均低于 Keitaro demo | `latency-probe.mjs` Keitaro 任务集 | 同时段各 50 次以上 |
| K3 | TLS 字段稳定性 | 入选字段一致率 ≥ 95% | 新增 `ops/scripts/dev/tls-stability.mjs` | 4 种浏览器 × 20 次新连接 |
| K4 | 脚本客户端识别 | curl / python-requests / Go / Playwright headless 各 20 击，`suspected` 以上 ≥ 90%；真人浏览器 20 次误报 0 | 新增 `ops/scripts/dev/bot-sample.mjs` | AE 查询 |
| K5 | 代理 RTT 差分 | 走本机代理 vs 直连各 20 次可区分，直连误报 0 | `bot-sample.mjs --proxy` | 同上 |
| K6 | 地域闸门 | 国家不匹配 20 次全被拦且 Worker 侧零记录；匹配国家和已验证爬虫正常进入 | `waf-geo-gate.mjs --verify` | Security Events + 我方 AE 计数 |
| K7 | ID 编码 | UUIDv7 版本位/时间正确；`visitN` 随访问递增；`sid` 稳定段对同一访客不变 | 新增单测 | vitest |
| K8 | 精准失效 | 改一个 campaign 后其他 campaign 缓存命中率不降；被改对象下一击读到新配置 | 单测 + `dev:remote` | Server-Timing cfgSrc |
| K9 | 渐进发布 | 演练 10→50→100 和失败自动回滚各一次 | `ops/run.mjs` 演练模式 | 版本分布、健康检查 |
| K10 | 前端质量 | 控制台 error 为 0，warning 逐条处置 | CDP 检查 | `dev:remote` |

## 11. 分期与里程碑

| 期 | 交付物 | 继续/调整/终止判据 | 假设 |
|---|---|---|---|
| P0 | TLS 稳定性实测 + `tls_lite` 影子；L1 新信号（asOrganization、时区一致性、Client Hints、requestPriority）；UUIDv7；版本号进 AE | K1 超预算 → 回退；K3 不达标的字段剔除 | request.cf 字段生产可用 |
| P1 | 地域闸门（`/g/` 路由、链接生成器、WAF 脚本 dry-run → 批准后上线）；`visitor_code`/`visitN`/`sid`；按 campaign 的配置版本号 | K6 不达标不启用；实测确认拦截不计 Worker 请求 | ip.src.country 与 cf.country 一致 |
| P2 | 落地页脚本 + `/api/collect` + Turnstile 开关 + RTT 差分 + CTA 判定（影子）+ RUM；PX7 影子 | K4/K5 达标才允许分流；真人误报 > 0 → 调参重测 | 落地页允许内联脚本 |
| P3 | 渐进发布进 `ops/run.mjs`；Workers Caching（审计通过后启用）；按 campaign 开启 Bot 分流 | K9 演练通过才用于生产 | 无待执行 DO 迁移时可分阶段发布 |

每期流程：本地 `dev:remote` 联调 → 提交 → PR 审查 → `node ops/run.mjs deploy prod --yes`。不建 Issue（用户 2026-11-22 指示）。

### 用户裁决（2026-11-23 第二轮）

| # | 裁决 | 实施要点 |
|---|---|---|
| D1 | ~~发给联盟的 subid 用**新的可读 ID**（sid）~~ **已被 2026-11-25 的 26 位点击引用取代** | 原方案：clickId 由 (密钥, vkey, 时间戳, 24 位随机) 派生（`src/lib/click-ids.ts`），回传只拿到 sid 也能重算 clickId；生成 sid 时把归因字段写进点击上下文分片，写失败退回 ct3。现行方案：`subid = CrockfordBase32(clickId UUID)`，归因写入独立 `click-attr:v1` 记录（7 天 TTL），回传同时接受短引用和旧 ct3；写失败仍发短引用，不回退 ct3 |
| D2 | 闸门动作用 Block | §6.2 规则 1/2 |
| D3 | 批准在账号内配置的跟踪流量子域名上写 WAF 规则 | 规则表达式限定 `http.host in {Domains 表里的跟踪域名}`，按 zone 分组；不覆盖其他规则 |
| D4 | EU 访客保留自动化和行为检测 | §4.5 去掉 [合规待确认]，仍不采设备指纹（H 段、WebRTC） |

执行进度：

- 第 1 步（本地完成，未提交）：`tls-lite.ts`（tls_lite_v1 影子记录）、证据组新增 hosting_org / client_hints:missing / brand_mismatch / version_mismatch / http11:modern_ua（转发请求跳过）、请求上下文增加 sec-ch-ua 三个头、点击事件 context 带 workerVersion、`click-ids.ts`（sid/UUIDv7 库，尚未接入点击流程）。

### 原待确认项（已全部裁决）

- **D1 出站 subid**：推荐继续用 ct3 签名令牌。它能自校验，防伪造转化，回传时不需要查库；`sid` 用于展示、报表和宏。如果要像 Keitaro 那样把短 `sid` 直接发给联盟，回传时就要按 `sid` 查点击，并且失去签名防伪。
- **D2 闸门动作**：推荐 Block（成本最低）、按 campaign 选择开启、已验证爬虫豁免；你需要接受未验证的广告审核爬虫可能被拦的风险。
- **D3 WAF 写入授权**：允许脚本在哪些 zone（如 `isuyee.com`）增改这两条自定义规则。这是对外生效的生产配置变更，需要你明确批准。
- **D4 EU 自动化检测**：EU 访客是否保留自动化和行为检测（不含设备指纹），还是全部关闭。
