# 战略评审与路线图：Keitaro 基线 + 自动化/AI 差异化（2026-12-06）

> 定位：评审结论 + 决策记录 + 落盘路线图。**本文不含代码改动**；实施以 GitHub Issue 为唯一事实源（见 §9）。
> 评审视角：资深 AI 开发工程师 / Cloudflare 平台架构师 / 联盟营销业务专家。
> 关联 open issue：#664（冷击与 DO 热点）、#720（性能门禁）、#874（Mantine 官方化）、#881（设计与交互）、#753（架构 V2）、#719（架构规范）、#670（发布工具链）。

## 1. 决策记录（2026-12-06 用户拍板）

| # | 决策 | 落地含义 |
|---|---|---|
| D1 | 战略从"完整替代 Keitaro"转向 **"Keitaro 基线 + 自动化/AI 差异化"** | Keitaro 差异只补低成本高价值项；投入重心 = 成本同步、联盟同步、告警、自动化/AI |
| D2 | 凭据已在本机用户环境变量，由评审方自行分析验证平台类型 | 见 §3；接入前必须只读探活 + 命名归一 |
| D3 | 归因窗口最长 **90 天** | 设计要点见 §6 |
| D4 | 容量缓存方案 **已确认 A+B**（触顶 bump epoch + 容量 TTL 与配置 TTL 解耦） | 见 §5；实施见 #932 |
| D5 | Mantine 收敛与业务闭环 **并行** | 批次与写集互斥见 §8 |
| D6 | 评审落盘 + 建 Issue | 本文 + §9 |
| D7 | 报表时区改为**全球 IANA 时区下拉可选**（默认值是否改 `America/New_York` 另行确认） | 见 #942 |
| D8 | 新建里程碑 **M7 业务闭环与自动化** | #926–#942 已移入 |
| D9 | **问题导向优先**：以「生产力最高价值的问题」排序，优化与修复只作为解决路径 | 见 §10 与 #941 |

## 2. 证据边界

- **已读**：docs 索引与 12 篇关键文档、open issue #664/#720/#874/#881 正文、`src/` 路由与库结构 + 20 余个关键文件、`web/src` 结构与关键组件、`wrangler.jsonc`、CI 与 e2e 清单、AE schema、迁移/依赖计数、本机用户环境变量**名称与长度**（未读取任何值）、`AFFILIATE_OPS_HOME` 下的流水线配置与文档、5 个平台 ops 技能的鉴权章节。
- **未验证**：生产真实指标（冷/热 P95、缓存命中率）、真实浏览器/移动端截图、Lighthouse（仓库根 `lighthouse-baseline.json` 是一次 `CHROME_INTERSTITIAL_ERROR` 失败运行，不能当基线）、各平台 API 的实时可用性（**本轮未发起任何外部请求**）、竞品官网现状（`web_search` 返回 402，行业对标来自评审方知识，截止 2026-06，需后续联网复核）。
- **工作树**：本地 `main` 落后 `origin/main` 14 个提交，且有未提交改动（`src/routes/admin.ts`、`web/src/components/MantineEntityList.tsx` 等）；本文结论基于当前工作树。

## 3. 本机凭据盘点与平台分类（只读名称与长度，值未读取/未落盘）

### 3.1 流量源（Traffic Sources）

| 环境变量 | 平台 | API 形态（验证来源） | 建议用途 | 状态 / 风险 |
|---|---|---|---|---|
| `SSP_API_TOKEN` | **PropellerAds** | `https://ssp-api.propellerads.com/v5`，Bearer（pa-mcp 技能 §Base） | **成本同步首选**（官方 Integration 支持同步 cost / 回传转化 / 管状态） | 需只读探活确认权限范围 |
| `propellerads_hermes` | PropellerAds | 官方 MCP `mcp.propellerads.com`，Bearer | 仅本地自动化，**不进 Worker** | MCP 协议不适合边缘运行时 |
| `TRILLION_API_KEY` / `TRILLION_API_TOKEN`（同值） | **Trillion Direct** | `trillion.com/api.html?mode=…`，Bearer；`report` / `get_balance` / `list_traffic_opportunities`（trillion-ops 技能） | 成本同步（首批）+ 余额可见 | 成本宏是 `$CPV` → 需要 **CPV 成本模型**（见 §7.1 F7） |
| `activerevenue_USER` / `activerevenue_password` | **ActiveRevenue**（AdventureFeeds） | `GET /advertiser/auth?login&password` 返回裸 token；报表 `XmlClickReports`（activerevenue-ops 技能） | 成本/报表同步（首批） | 密码式凭据，需 token 缓存与轮换 |
| `ODDBYTES_API_KEY` | **OddBytes** | SOAP v3 `api.oddbytes.com`，SOAP 头 `apiKey`（oddbytes-ops 技能） | 成本/报表（次批） | SOAP 需在 Worker 内手写 XML；API 层无流量类型字段 |
| `ZEROPARK_API_KEY` | **Zeropark** | 未验证（affiliate-ops 2026-10-05 有 probe 记录） | 成本同步（次批） | 需重新探活 |
| （无凭据） | **Google Ads**（MaxConv 侧账号 `GA_PM-suyee88`、`GA_PM-flyfish202210`） | 本机**无** Google Ads API 凭据 | 成本同步需 OAuth / MCC | **阻塞项**，需用户提供 |

### 3.2 联盟（Affiliate Networks）

| 环境变量 | 平台 | API 形态（验证来源） | 建议用途 | 状态 / 风险 |
|---|---|---|---|---|
| `MAXCONV_TOKEN`、`MAXCONV_WORKSPACE_ID`、`MAXCONV_WORKSPACE_ID_PUBLIC`、`MACONV_HERMES` | **MaxConv**（现行 tracker + 联盟聚合，191 源 / 48 联盟模板） | 内部 API `api.maxconv.com`（`Authorization: <token>`）；papi `papi.maxconv.com/v1`（`X-Api-Key`） | **迁移导入器**（源/campaign/offer/域名/postback 配置） | **命名漂移**：`MAXCONV_API_KEY` 不存在；文档里的 `maxconv_hermes` 实为 `MACONV_HERMES`（拼写错误）；两套 API 用不同凭据 → 接入前必须归一 + 探活 |
| `IMPACT_Account SID_0684` / `IMPACT_Auth Token_0684` | **Impact** | Partner REST（SID + Token） | offer / 转化 / 余额（首批） | 已有 marketplace 批量申请脚本走浏览器 cookie，**不得进 Worker** |
| `MYLEAD_USERNAME` / `MYLEAD_PASSWORD` | **MyLead** | API（只读）；postback 宏 `ml_sub1..ml_sub5` | offer / 转化（首批） | 密码式凭据 |
| `PARTNERBOOST_API_KEY` | **PartnerBoost** | API 或导出（流水线标注 `partnerboost_readonly_api_or_export`） | offer / 转化（首批） | 需探活确认 API 能力边界 |
| `MONETIZER_API_TOKEN` / `MONETIZER_DOMAIN` | **Monetizer** | API（只读） | offer / 转化（次批） | 2026-10 曾 403（凭据/权限），需轮换后探活 |
| （无 API） | **Mobipium** | 无公开 API，仅 CDP 抓取已批准 offer | **不进 Worker**；人工导出 CSV → 走 `generic_csv` | 明确排除 |
| `MARKETCALL_API_KEY` | MarketCall | 未验证 | 疑似 pay-per-call 联盟 | 待确认，本轮不接入 |
| `HONGEYCOMB_API_KEY` | 未知 | 未验证 | — | 待确认 |
| `OFFER_TABLE_ID` | 疑似 MaxConv offer table | 未验证 | — | 待确认 |

### 3.3 Spy 工具 / 通知 / AI

| 环境变量 | 类型 | 用途建议 | 约束 |
|---|---|---|---|
| `OAL_TOKEN`、`openadlibrary_API_KEY` | **Spy**（OpenAdLibrary） | 内部竞品/漏斗研究 | **不进 tracker**：Founders 计划仅限内部使用，对外展示需 "API for business" |
| `FEISHU_AFFOPS_APP_SECRET` 等 9 个 bot secret、`FEISHU_USER_ACCESS_TOKEN`、`FEISHU_API_TOKEN` | **通知通道**（飞书） | **告警通道首选**（替代自建 Telegram/邮件） | 需确认 bot 权限、群与频控 |
| `OPENROUTER_API_KEY`、`AIHUBMIX_API_KEY`、`LK888_API_KEY`、`NVIDIA_API_KEY`、`CHERRYIN_API_KEY`、`AIWANWU_API_KEY` | **LLM** | 自然语言 → 报表参数（§7.3 I1）、异常解释 | 数据出境与成本需评估；Worker 侧需 Workers secrets |
| `MEM0_API_KEY`、`SUPERMEMORY_*` | 记忆服务 | 暂不接入 | — |
| `tavilyApiKey`、`BRAVE_API_KEY` | 搜索 | 内部研究 | — |
| `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID` | 基础设施 | 现有 | — |

### 3.4 凭据接入的强制约束（写入每个适配器 Issue）

1. 凭据值永不落盘、永不进日志/聊天/Issue；本轮只读取了变量名与长度。
2. Worker 侧一律使用 Workers secrets（`wrangler secret put`）；不写 `wrangler.jsonc` vars、不进仓库、不进提交的 `.dev.vars`。
3. D1 只存"凭据引用"（secret 名称）；多租户凭据用 `src/infra/crypto` 加密，不存明文。
4. **只读优先**：先 `GET` 探活（余额 / 报表 / offer 列表）；建/停 campaign 等写操作不进 tracker。
5. 每个适配器必须有超时（10s）、行数上限、速率限制（尊重平台 RPS，MaxConv 为 2 rps）。
6. Spy 数据不入库；LLM 调用前评估数据出境范围。

## 4. 战略与能力地图

| 层 | 内容 | 现状 | 本轮动作 |
|---|---|---|---|
| **Keitaro 基线** | 点击/归因/转化/报表/反欺诈/权限/审计/监控/模拟 | 已具备且多数更深（边缘热路径、三层判重、AE+D1 双查询面） | 只补低成本高价值差异（宏、CPV、iframe、postback 未知状态） |
| **差异化层** | 成本自动同步、联盟自动同步、外部对账、指标告警、自动化规则、AI 意图与异常诊断 | 0 分或半成品（connector 仅后端、cost_pull 未实现、通知只读聚合） | **投入重心**（§7.1、§7.3） |
| **明确不做** | LP 生成器、spy 数据入库、媒体买量写操作（建/停 campaign） | — | 保持边界 |

## 5. 容量缓存详解（决策 D4，待确认）

### 5.1 机制（读路径）

`src/lib/offer-capacity-cache.ts:255-333`：

1. 每个请求先读 **全局配置版本** `version` 与 **该 Offer 的代次** `offerEpoch`；两者各有 1.5s 的 isolate memo（`src/lib/live-config-cache.ts:102-103`），即每个 isolate 每 1.5s 最多各读一次 KV。
2. 用 `version:epoch:offerId` 组成 memo key、`livecfg:v2:{version}:cap:{epoch}:{offerId}` 组成 KV key、同路径组成 Cache API URL。
3. 依次查 **isolate memo → Cache API（本 colo 共享）→ KV（全局）→ D1（回源 ≈160ms）**，命中即返回。
4. 条目内嵌 `at`（回源或写回时刻），新鲜度 = `now - at <= TTL`；TTL = `CLICK_CONFIG_CACHE_TTL` = **3600s**，与路由配置缓存共用同一个值（`wrangler.jsonc:49-54`）。
5. 回源后 fire-and-forget 回填三层；同 isolate 有 singleflight 防击穿。

### 5.2 写路径（转化入库后）

`src/lib/capacity-cache-writeback.ts:39-74`：读 D1 计数 → 判定 `exhausted` → 把新快照写进 **Cache API（仅本 colo）** + **KV（全局）**，`at = now`。**不写其他 colo 的 memo，不改 epoch。**

### 5.3 问题

- **读顺序里 Cache API 在 KV 之前，且只要 Cache API 条目"新鲜"就直接返回，不再看 KV。** 因此即使转化写回已把最新值写进 KV，**其他 colo 仍会继续用自己的 Cache API / memo 旧值**，直到 `at` 超过 TTL（最长 60 分钟）。
- 两个方向的陈旧：① **该停没停**——Offer 打满后仍继续放行（超额 → 联盟拒付/降质，直接亏钱）；② **该放没放**——跨日重置或调高 cap 后仍被拦截（少赚）。两者都 ≤ TTL。
- 量级：超额点击 ≈ `TTL × 该 Offer 峰值 QPS`。60 分钟窗口下，即使 1 click/s 也是 3600 次超额。
- `wrangler.jsonc:49-54` 的注释已明确承认"容量判定缓存没有主动失效路径"。
- **为什么写回不够**：写回只能覆盖 KV + 本 colo 的 Cache API；memo 是 isolate 级、Cache API 是 colo 级，都不在全局可写范围。全局可写的原语只有 KV，而 epoch 正是为此设计的（key 含 epoch，换 epoch 即换 key）。

### 5.4 方案对比

| 方案 | 做法 | 生效时间 | 代价 | 风险 |
|---|---|---|---|---|
| **A 触顶 bump epoch（推荐）** | 转化写回时若 `exhausted` 由 false→true：生成新 epoch → 先把新快照写到 `…cap:{newEpoch}:{id}` 的 KV（+本 colo Cache API）→ 再 `bumpEntityEpoch(offer)` | ≤1.5s（epoch memo TTL）+ 一次 KV 读 | 每次触顶 1 次 KV 写（每 Offer 每天/每次总量触顶一次）；其他 colo 读 KV 命中，**不回源 D1** | 需"false→true 跃迁"判定避免重复 bump；KV 单键 1 写/秒（触顶事件极低频，可接受） |
| **B 容量 TTL 与配置 TTL 解耦** | 容量用独立短 TTL（30–60s），路由配置保持 3600s | ≤60s | 每 colo 每 Offer 每分钟 1 次 KV 读（便宜）；D1 回源仅在 KV miss | 不是"立即"；但同时把"该放没放"与配置编辑后的陈旧压到 ≤60s |
| C 近似计数（colo 预领额度） | 每 colo 预领 N 个额度，用完再领 | 近似实时 | 复杂度高、需回收 | 计数漂移；与现有 DO/计数器重复 |
| D 现状 | 不动 | 最长 60 分钟 | 0 | 超额/少赚 |

### 5.5 推荐（2026-12-06 用户确认采用 A+B）

**A + B 组合**：A 解决最贵的方向（该停没停，≤2s），B 把反向陈旧与配置编辑后的陈旧压到 ≤60s，成本极低。同时把 `exhausted` 跃迁事件写入 AE/结构化日志，便于验收与告警。epoch 目前只参与容量键（读/写两侧），不触发全局版本 bump，因此不会引发全量配置失效风暴。

### 5.6 验收

1. 人工把某 Offer 打到 cap，跨 colo 采样 **60s 内停止放行**（A 生效）。
2. 跨日重置后 **≤60s 恢复放行**（B 生效）。
3. 命中率与 `cap-src` 分布无恶化；D1 回源不因 epoch 变化出现惊群（因为先写 KV 再 bump）。
4. 单测：跃迁只 bump 一次；重复转化不 bump；epoch 变化后旧 memo / Cache API 键不再命中。

## 6. 归因窗口 90 天设计（决策 D3）

### 6.1 现状（代码事实）

- 设置项 `attributionWindowMinutes`：默认 10080（7 天），**上限 43200（30 天）**（`src/lib/settings.ts:85-87`）。
- DO 归因记录 TTL **硬编码 7 天**：`CLICK_ATTRIBUTION_TTL_MS`（`shared/click-attribution.ts:5`），且 `validateClickAttribution` 强制 `expiresAt === capturedAt + TTL`（第 67 行）——改窗口必须改校验。
- DO 上下文（含 raw CF 等隐私事实，≤64KB）TTL 同样 7 天（`shared/click-context.ts:7`）。
- 入站 postback：DO 记录过期 → D1 `conversion_attribution` 兜底（**仅已转化过的点击**）→ 否则 422 `attribution_context_expired`（`src/routes/postback.ts:293-331`）。
- 结论：**首次转化超过 7 天的点击物理上无法归因**；当前"可配置窗口"只在 7 天内有意义。

### 6.2 目标

窗口可配置，**最大 90 天**；首次转化在窗口内可归因；隐私事实（上下文）仍只留 7 天。

### 6.3 实施要点

1. **记录版本化**：`ClickAttributionV2` 携带 `windowMs`（或校验放宽为 `1min ≤ expiresAt-capturedAt ≤ 90d`），保留 v1 读取兼容；`buildClickAttribution(input, windowMs)` 参数化。
2. **设置上限**：`attributionWindowMinutes` 上限 43200 → **129600（90 天）**；默认值建议 30 天（待确认），并按 campaign 可覆盖（`campaign.attribution_window_days`）作为后续增强。
3. **只延长归因 ID，不延长上下文**：上下文（64KB、含 raw CF）保持 7 天；归因记录只含配置 ID（≤2KB），延长不增加隐私暴露面。
4. **分片容量**：归因命名空间 `click-attr:v1:` + SHA-256 前 4 hex = **65,536 分片**，每片上限 4096 条（`shared/click-attribution.ts:6-7`）→ 理论容量 ≈ 2.68 亿条；90 天窗口下约 **290 万点击/天** 触顶。超过需提高每片上限或改分片前缀（`v2`，旧记录自然失效，需评估）。
5. **成本**：请求数不变（每击一次写、每次 postback 一次读），只有存储随窗口线性增长。按 100 万点击/天 × 90 天 × ~300B ≈ **27 GB** DO 存储（按 Cloudflare 现行 DO 计费自行核算，本轮未核价）。
6. **观测**：把 `attribution_context_expired` / `attribution_window_exceeded` 计入指标与告警，并在转化日志显式标注"超出窗口"，让业务看得见归因损失。
7. **迁移**：存量 v1 记录保持 7 天自然过期，无需回填（无历史数据可补）。

### 6.4 验收

- 设置 90 天后，第 8–90 天的首次转化可归因（真实 postback 联调 + 单测）。
- 超过 90 天返回 422 且有明确错误码与日志。
- DO 容量与存储有实测数字（压测 + 用量面板），无 `capacity` 错误。
- 上下文仍在 7 天后不可读（隐私边界回归）。

## 7. 分项评审（原因 / 步骤 / 验收）

### 7.1 功能与业务闭环

| # | 问题 | 优先级 | 原因 | 实施步骤 | 验收 |
|---|---|---|---|---|---|
| F1 | 联盟 Connector 有后端没入口 | P0 | 每天最高频动作仍是手工；后端已投入却不可用 | Networks 编辑器加 Connector 区块；`sync-offers` 支持 `apply=true` 直落；凭据加密；cron 定时同步；首批真实适配器（Impact / MyLead / PartnerBoost） | UI 同步 100 条幂等；D1 无明文凭据；失败可重试留痕 |
| F1b | MaxConv 迁移导入器缺失 | P0 | 现行 191 源 / 685 campaign / 数十 offer 无法一次性迁入 | 只读拉取 papi（源/campaign/offer/域名/postback）→ dry-run 计划 → 幂等导入；凭据命名归一 | dry-run 与 MaxConv 读回一致；二次导入 unchanged |
| F2 | 流量源成本自动同步缺失（`cost_pull` 标注 not implemented） | P0 | CPM/CPC/CPV 按 zone/时段浮动，静态成本让 ROI 失真 | 定义 `TrafficSourceConnector`；首批 PropellerAds(SSP v5) / Trillion / ActiveRevenue；成本落到 click 维度；报表标注成本来源 | 与平台后台某日花费误差 <2%，可下钻到 zone |
| F3 | 指标告警与外发通道缺失 | P1 | 靠人盯报表，异常发现晚 | 规则表 + cron 评估（复用 rollup）+ 通道抽象（**飞书优先**）+ 通知中心已读/静默/跳转 | 构造 ROI 跌破阈值，1 分钟内产生可跳转通知 |
| F4 | 归因窗口硬上限 7 天 | P1 | 试用/订阅/延迟成交常超 7 天，收入漏记 | 见 §6 | 见 §6.4 |
| F5 | 报表维度缺口（ISP/城市/连接/语言/关键词；subId6–10；历史段 sub_id） | P1 | push/原生优化的常用切面；>90 天无法按 sub_id 回看 | 解析 b19 请求上下文成维度；新增 AE blob（append-only）；rollup 加列（expand-only）；维度目录单一真源 | 按 ISP/城市分组与点击日志一致；>90 天可按 sub_id 查 |
| F6 | 出站宏与重定向类型少于 Keitaro | P3 | 动态参数与多 offer 页内链场景 | 补 `{random}/{sample}/{date}/{visitor_code}/{offer:ID}` 与 `{x:_}` 原样通道；Offer 补 iframe / blank-referrer | 宏目录页 + 往返测试 |
| F7 | 成本模型 4/8；多币种不换汇 | P2 | **Trillion 用 `$CPV`**；业务含 USD/CAD | 补 CPV / RevShare；汇率表（定时拉取 + 目标币种换算，保留原币） | 多币种联盟月度 revenue 折算后与财务一致 |
| F8 | CAPI 只覆盖 Meta/TikTok | P2 | Google Ads 是现有投放源之一 | 加 Google Enhanced Conversions；事件带 `event_id` 与浏览器像素去重；失败重试与死信可见 | Google 侧收到去重后的事件 |
| F9 | postback 未知状态返回 400 | P3 | 对端会把新状态当故障并重试 | 改为 202 + 记日志（对齐 Keitaro"忽略并记录"） | 未知状态不再 4xx，日志可查 |
| F10 | 反欺诈缺 proxies 指标与垃圾源建议 | P3 | 代理/数据中心流量是 push 常见损耗 | 报表加 proxies/bot_share；基于 IP 信誉与 bot 分数给黑名单建议 | 指标可查；建议可一键应用 |

### 7.2 性能与可靠性

| # | 问题 | 优先级 | 原因 | 实施步骤 | 验收 |
|---|---|---|---|---|---|
| P1 | 冷击 4 层串行 + 热路径 3 处 D1 直读 + 替代链最多 8 跳（#664 H1/H2） | P0 | 冷击 P95 远高于 200ms 目标 | 三处并入按版本寻址的 live-config 快照；替代链在快照生成时预展开；版本号前移到 memo/Cache | 快照命中时请求内 D1 = 0；冷/热分桶统计 |
| P2 | 缓存命中率无监控（40% → 95%） | P0 | 没有数字就无法证明"快" | `src/infra/cache` 出口打 AE 计数；按小时出曲线；阈值告警 | 连续 7 天有曲线，口径入文档 |
| P3 | 容量缓存 60 分钟陈旧、跨 colo 不可失效 | P1 | 超额放行 = 联盟拒付/降质 | 见 §5（A+B） | 见 §5.6 |
| P4 | Flow 点击上限单 DO 热点 + DO 失败即放行（#664 H3） | P1 | 热门 campaign 热点；失败时 cap 失效 | 按 colo 预领 + 回收；`locationHint`；失败改保守拒绝/降级 D1 计数 | 单 campaign 1k rps 压测 DO 不过载 |
| P5 | 单 Cron 每分钟串行 9 任务 | P2 | 逼近 Cron 时限 | 子任务超时隔离（`Promise.race`）+ 按依赖分组并发 + 统一 JSON 日志 | 单任务超时不影响其余任务 |
| P6 | SPA 首屏串行瀑布 + CSS 251KB / 图表 chunk 382KB（raw） | P2 | 首屏白屏等待 | 边缘注水（bootstrap 内联进 HTML）；CSS 分层按需；图表按需 | 首屏请求数减少、Lighthouse 提升 |
| P7 | 性能证据链断裂 | P2 | 三套 P95 口径并存；Lighthouse 基线是失败运行 | 统一口径文档 + 可重复脚本 + 原始 JSON 归档 `docs/evidence/lighthouse/<date>/` | 每次回归可对比 |

### 7.3 交互逻辑

| # | 问题 | 优先级 | 原因 | 实施步骤 | 验收 |
|---|---|---|---|---|---|
| I1 | 命令面板缺位；意图搜索只是正则（时间/国家/状态 → 三个日志页） | P1 | 高频操作仍靠层层点菜单 | 接 `@mantine/spotlight` 索引页面/实体/动作/最近报表；把 `search-intent` 扩到"维度+指标+筛选 → 报表参数"，先确定性解析，再可选 LLM 兜底 | 输入"昨天美国 ROI 最低的 5 个 offer"直达带筛选的报表 |
| I2 | `window.confirm` ×10 + `window.alert` ×1 | P1 | 确认语义不统一、破坏暗色主题、阻塞线程 | 统一 `ConfirmDialog` / `ModalsProvider`（危险等级、busy、Esc）批量替换 | 全仓零 `window.confirm/alert` |
| I3 | `EntityEditor` 3161 行 / `MantineEntityList` 2729 行 + 手写 `fixed inset-0` 浮层 | P1 | 巨型文件阻碍一切交互改进 | 按职责拆分；浮层迁 `Modal.Stack` | 单文件 ≤400 行（门禁棘轮） |
| I4 | 自研 `DateRange`(294) / `RelationSelect`(380) 与 Mantine 并存 | P2 | 双套原语、无障碍需各自维护 | 迁 `@mantine/dates` + `Combobox`（#874 Phase 3） | 移除自研组件与对应 e2e |
| I5 | 报表"发现 → 动作"断链 | P1 | 看到亏损仍要手工去改 | 报表行内动作（暂停 flow / 加黑名单 / 调权重）+ 异常信号快捷筛选 | 从报表到生效 ≤2 次点击 |
| I6 | Privacy 文案失真 | P2 | 页面写"未接入点击路径"，实际已接入；且文案是"产品遥测"语义 | 改文案并写清影响范围 | 文案与行为一致 |
| I7 | 通知中心只读 | P3 | 无法已读/静默/跳转 | 加状态与跳转 | 通知可处理 |

### 7.4 外观与设计系统

- **V1 · P1**：Token 三层断裂（Base 与 Semantic 混写同一 `:root`）+ `.tc-*` 手写控件约 500 行与 Mantine 并存 → 主题漂移风险（soft 档已出过对比度事故）。
- **V2 · P2**：大量硬编码 px / 固定宽度，缺 `rem`/`clamp()` 等比缩放基线。
- **V3 · P3**：Integrations 14 处品牌硬编码色，需逐个核对比度。
- **V4 · P3**：视觉回归门禁薄（`visual.spec.ts` 42 行）；设计评审技能仍是人工清单，未进 PR 门禁。
- 已修好（不再跟踪）：主按钮/链接/弱文字对比度、KPI 卡截断、`tabular-nums`、skip link、`prefers-reduced-motion`、a11y 与对比度 e2e 清零。

### 7.5 工程与 AI 协作

- **E1 · P1**：E2E 与 UI 选择器强耦合——最近 25 个提交几乎全是 `fix(e2e)`，一次选择器变更要动 35 条断言。步骤：`data-testid` 契约 + page object。
- **E2 · P2**：KV 直连仍 124 处（`infra/cache` 只覆盖部分）；D1 已收敛到 11 处 `.prepare(`（方向正确）。
- **E3 · P2**：文档新鲜度——`docs/README.md` 写 82 篇（实际 144），`parity-todo.md` 停在 11-24，根目录留着失败的 Lighthouse 产物。
- **E4 · P3**：缺机器可读的能力矩阵，每次评审都要重新考古。

## 8. 并行批次（业务闭环 × Mantine 收敛，写集互斥）

| 批次 | 内容 | 写集 | 依赖 |
|---|---|---|---|
| **B1（业务）** | F1 Connector UI + apply 直落 + 凭据加密；F1b MaxConv 导入器 | `web/src/pages/EntityEditor.tsx`（networks 区块）、`src/modules/networks/connector/*`、`src/routes/admin.ts` | 凭据探活与命名归一 |
| **B1（工作台）** | I2 统一确认弹窗；I6 Privacy 文案 | `web/src/components/*`、`web/src/pages/settings/PrivacySettings.tsx` | 与 B1 业务写集不重叠 |
| **B2（业务）** | F2 成本同步框架 + PropellerAds/Trillion/ActiveRevenue；F3 告警（飞书） | `src/modules/sources/*`（新）、`src/lib/monitoring.ts`、`src/routes/admin-notifications.ts` | B1 的 connector 抽象可复用 |
| **B2（工作台）** | I1 命令面板 + 意图扩展；I3 拆分 EntityEditor / MantineEntityList | `web/src/components/GlobalSearch.tsx`、`web/src/lib/search-intent.ts`、两个巨型文件 | 需先冻结 EntityEditor 字段契约 |
| **B3（业务）** | F4 归因 90 天；F5 报表维度；F7 CPV/多币种 | `shared/click-attribution.ts`、`src/routes/postback.ts`、`src/lib/report*.ts`、migrations | 容量评估先行 |
| **B3（可靠性）** | P2 命中率监控；P3 容量缓存 A+B；P4 DO 热点 | `src/infra/cache/*`、`src/lib/offer-capacity-cache.ts`、`src/routes/click.ts` | 与 B3 业务写集不重叠 |
| **持续** | E1 选择器契约；P7 证据链；#664 冷击 | e2e / ops / click 热路径 | — |

## 9. Issue 清单（本次创建）

> 2026-12-06 创建 **#941（epic）+ #926–#942**，随后按「问题导向优先」拆分 **#947–#955**。全部带 `source:review` 标签，均在里程碑 **M7 业务闭环与自动化**（milestone #6）。
>
> **优先级标签在 2026-12-06 07:5x 按问题导向重排**（Q1/Q2 升 p0，Q7–Q9 降 p1/p2）——标签只反映「先做什么」，具体执行顺序见 #941 正文与 §10。

| # | 标题 | 优先级 | 标签 |
|---|---|---|---|
| #941 | epic: Keitaro 基线 + 自动化/AI 差异化（2026-12-06 战略转向） | — | epic, source:review, p1 |
| #942 | [p0][Q1] 报表时区改为全球 IANA 时区下拉可选 | p0 | enhancement, area/reports, area/settings |
| #947 | [p0] Q1.1 报表时区：服务端 IANA 校验 + Settings → Main 时区下拉 | p0 | enhancement, area/settings, area/reports |
| #948 | [p0] Q1.2 自定义时间区间时区感知（`calendar.ts` 硬编码 UTC+8）+ 历史 URL 兼容 | p0 | enhancement, area/reports |
| #928 | [p0][Q2] 流量源成本自动同步：TrafficSourceConnector + Trillion / ActiveRevenue | p0 | enhancement, area/objects, area/reports |
| #949 | [p0] Q2.0 外部数据源只读探活（8 个平台的凭据 / 端点 / 字段事实表） | p0 | enhancement, area/objects |
| #950 | [p0] Q2.1 成本只读适配器：Trillion | p0 | enhancement, area/objects, area/reports |
| #951 | [p0] Q2.2 成本只读适配器：ActiveRevenue | p0 | enhancement, area/objects, area/reports |
| #952 | [p1] Q2.3 成本口径落到点击维度 + 报表来源标注 + 误差验收 | p1 | enhancement, area/reports |
| #929 | [p1][Q3] 指标告警与通知通道（飞书优先） | p1 | enhancement, area/settings |
| #953 | [p1] Q3.1 告警规则表 + cron 评估（ROI<0 / 转化骤降 / cap 触顶） | p1 | enhancement, area/settings |
| #954 | [p1] Q3.2 飞书通知通道 + 通知中心已读 / 跳转 / 静默 | p1 | enhancement, area/settings |
| #932 | [p1][Q4] 容量缓存触顶主动失效 + 容量 TTL 与配置 TTL 解耦 | p1 | debt, area/click-path, known-issue |
| #930 | [p1][Q5] 归因窗口可配置至 90 天 | p1 | enhancement, area/click-path |
| #935 | [p1][Q6] 报表「发现→动作」闭环：异常信号 + 行内动作 | p1 | enhancement, area/reports |
| #955 | [p1] Q6.0 最小切片：统一确认弹窗替换全仓 `window.confirm` / `window.alert` | p1 | enhancement, area/objects |
| #926 | [p1][Q7] 联盟 Connector 产品化：UI + apply 直落 + 凭据加密 + 定时同步 | p1 | enhancement, area/objects |
| #927 | [p1][Q8] MaxConv 迁移导入器：源 / campaign / offer / 域名 / postback | p1 | enhancement, area/objects |
| #934 | [p2][Q9] 命令面板（Spotlight）+ 确定性意图 → 报表参数 | p2 | enhancement, area/reports |
| #936 | [p2][Q10] 成本模型补 CPV 与多币种汇率（USD/CAD） | p2 | enhancement, area/reports |
| #938 | [p2] 统一确认弹窗 + EntityEditor / MantineEntityList 拆分（承接 #874/#881） | p2 | debt, area/objects |
| #931 | [p2] 报表维度扩展：ISP / 城市 / 连接类型 / 语言 / 关键词 + subId6–10 | p2 | enhancement, area/reports |
| #933 | [p2] 缓存命中率监控与口径 | p2 | enhancement, area/click-path |
| #937 | [p2] CAPI 扩展 Google Enhanced Conversions + event_id 去重 | p2 | enhancement, area/settings |
| #940 | [p2] E2E 选择器契约（data-testid + page object） | p2 | debt, area/ci |
| #939 | [p2] Privacy 文案修正 | — | ✅ 已合入 PR #945（commit `3b6844e9`） |

**后续批次（暂不建票）**：F6 出站宏与 iframe/blank-referrer、F9 postback 未知状态 202、F10 proxies 指标与垃圾源建议、P5 Cron 隔离、P6 边缘注水、V1–V4 设计系统收敛、E2/E3/E4 工程与文档治理。

## 10. 问题导向优先级（2026-12-06 用户定调）

判断标准：**① 是否影响每天的决策正确性**（数字错 → 决策错）；**② 是否消除每天的重复劳动**；③ 每个问题先交付 1–3 天可独立验收的最小切片，验收用业务判据（"和平台后台对上"）而非技术指标；④ **优化与修复只是解决路径，不单独立项**。

| 序 | 问题（业务语言） | 最小切片 | Issue |
|---|---|---|---|
| **Q1** | 按纽约时间决策，系统按 UTC+8 切天 → "今天/昨天"、cap 日界、环比全错 | ① 服务端校验 + 时区下拉 ② `calendar.ts` 时区感知 + URL 兼容 | #942 → #947、#948 |
| **Q2** | 成本是静态的 → ROI 不可信，停/加预算都在赌 | ⓪ 外部源只读探活 ① Trillion ② ActiveRevenue ③ 落到点击维度 + 来源标注 | #928 → #949、#950、#951、#952 |
| **Q3** | 异常靠人盯，亏钱时没人知道 | ① 规则表 + cron 评估 ② 飞书通道 + 通知中心处理 | #929 → #953、#954 |
| **Q4** | Offer 打满后仍放行最长 60 分钟 → 联盟拒付/降质 | A+B：触顶 bump epoch + 容量 TTL 解耦 | #932 |
| **Q5** | 超过 7 天的首次转化被丢 → 收入漏记 | 归因 v2 + DO TTL 参数化 | #930 |
| **Q6** | 看到亏损到停掉它要跳 5 次 | ⓪ 统一确认弹窗 ① 报表行内动作 + 异常筛选 | #935、#955 |
| **Q7** | 每天手工搬 offer、核转化 | Connector UI + `apply` 直落 + 一个真实适配器 | #926 |
| **Q8** | 新 tracker 里没有家底（191 源 / 685 campaign 还在 MaxConv） | 种子导入（源 / offer / 联盟 / 模板 / postback） | #927 |
| **Q9** | 找页面/对象靠点菜单 | 命令面板（确定性，不接 LLM） | #934 |
| **Q10** | 多币种混算（USD/CAD） | CPV + 汇率 | #936 |
| **Q11** | 对账与余额看不见 | 依赖 Q2 / Q7 | 后续 |

**两周排期与「明确不做」清单见 #941 正文**（单一事实源，避免本文与 Issue 双写漂移）。

## 11. 未决与风险

1. **报表时区默认值**：下拉已定（#942）；默认值是否从 `Asia/Shanghai` 改为 `America/New_York` 待确认（业务时区为纽约）。
2. **Google Ads 无 API 凭据** → 成本同步覆盖不到两个 GA_PM 账号，需用户提供 OAuth / MCC。
3. **MaxConv 凭据命名漂移**（`MAXCONV_API_KEY` 缺失、`MACONV_HERMES` 拼写错误、papi 与内部 API 不同凭据）→ 迁移导入器开工前必须归一 + 只读探活。
4. **LLM 数据出境与成本**：自然语言 → 报表会把业务数据发给第三方中转，需评估范围与预算。
5. **多币种**：业务含 USD/CAD，当前报表只分桶不换汇（#936）。
6. **工作树**：本地 `main` 落后 14 提交且有未提交改动；本文通过独立 worktree + `module-deliver` 提交（不触碰这些改动）。
7. **行业对标未联网复核**（`web_search` 402），竞品能力描述来自评审方知识，需后续核。
