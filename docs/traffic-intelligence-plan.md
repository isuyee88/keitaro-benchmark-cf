# 点击、访客与 BOT 检测完整规划

> 模块实施更新（2026-11-11）：统一实施见[模块交付契约](module-delivery-plan.md)。为先打通可靠点击→转化，当前采用独立ClickContextShard与仅转化时D1快照，保留AE统计职责；这不替代本文完整明细/长期归档PoC。旧单值Subid展示迁移为Click UUID；十槽业务参数、visitor_id及H/S/V指纹保持不同语义。

> 执行状态补充（2026-11-11）：用户已批准仓库审计 R01–R18 的建议修复，并要求全平台对标。总范围、专业分工和开放 Issue 依赖见 [全平台改进计划](platform-improvement-plan-2026-11-11.md)。本文 §3 是旧分支审计快照；新 main 基线上的 AE 当前槽位、写读血缘、字段来源、超限语义和实际验证见 [实施记录](audit-remediation-results-2026-11-11.md)。完整 cf 归档、浏览器 SDK 和新查询基础设施仍未交付。下文原“待批准”描述保留为该候选架构的历史边界，已批准的具体修复以执行计划和测试记录为准。

> 2026-11-11｜评审建议稿，等待用户批准后实施。依据本次对话、当前工作树代码、规划文档和官方资料；不代表生产已部署，也不代表已获得新增基础设施预算。产品与工程评审分别采用 plan-ceo-review、plan-eng-review 的审查框架。

## 1. 推荐结论与产品目标

建议建立“可解释的流量质量系统”：先把数据采集、存储、关联和筛选做实，再组合网络、协议、浏览器及行为证据。成功标准是能够回答：**这次访问发生了什么、字段来自哪里、为何被怀疑、是否影响分流、转化对应哪一次原始点击。** 字段数量、指纹长度都不是成功指标。

保留用户已确定的范围：10 个独立 Sub ID、至少前 5 个独立筛选；完整 IP；网络/软件/硬件分组 JSON；Canvas 等只存摘要；H/S/V 分段指纹；request.cf、PX7、httpcloak 防守研究；点击和转化 Filters 的一致性。推荐分期交付，最终范围不缩减。

本稿的关键架构建议：

1. **AE 保留统计投影；完整事件另有归档和可查询明细。** 推荐新增 Queues → 私有 R2 + ClickHouse 明细读模型。它们是待批准的新组件，当前仓库没有这些绑定。
2. **兼容扩展原 AE，保留 b1–b13。** b14–b18 放 Sub ID 1–5，b19 网络 JSON，b20 扩展上下文 JSON。软件/硬件属于后到的浏览器事件，不能伪装成原 AE 点击行已被更新。
3. **分清关联与判定。** visitor_id 维持第一方访问连续性；H+S 只是相似环境组；proxy_risk、automation_risk、业务处置分别表达。
4. **两阶段检测。** 302 前只用当时可获得的证据；落地页脚本补充后形成新评估。默认先影子运行，验证误报后才启用影响分流的规则。

最重要的取舍是新增明细存储：如果不批准，仍可改善 AE 采集与五槽筛选，但必须接受采样、留存及迟到事件关联的限制，不能将该简化版验收为“完整点击追溯”。

## 2. 最近六组讨论的评审结论

以下按主题归纳最近六组实质讨论，不把未提供的历史助手答复当作已经批准的决定。

| 讨论 | 保留 | 修正或补足 |
|---|---|---|
| 字段究竟存在哪里、对照规划 | 逐字段追踪生产者、写入、读取、引用 | UI 列数、配置项数、业务字段数、AE 物理槽数必须分开统计 |
| Sub ID 从 30 收敛到 10 | 十槽独立保留，至少五槽筛选；Issue #276 | 当前是 30 组别名折叠为一个值；历史 b13 无法还原原编号 |
| 软硬件、网络归组 JSON 与 16 KB | 分组合理，摘要有利于控制容量 | 16 KB 是所有 blobs 合计；JSON 不自动提供筛选；后到数据不能 UPDATE AE |
| Canvas 等只存指纹字符串 | 不保存图片；保留组件摘要和算法版本 | UUID、环境摘要和 clickId 各有用途；摘要不是可信硬件身份 |
| H/S/V 分段及跨 Offer 观察 | 三段独立归一化、独立哈希，人工可读 | H+S 相同不能合并访客；全空和常见配置尤其容易碰撞 |
| 语言、字体、地区一致性 | 经验证的技术矛盾可提供辅助证据 | 美国 IP+es-MX、葡语缺某指定字体不能独立认定造假；需要正常基线 |

前面关于 Cloudflare、PX7、httpcloak 的讨论是本方案的网络和威胁模型基础；不会将 httpcloak 降格为只做测试的工具。

## 3. 当前实现：已存在什么，缺口在哪里

审计基于工作树（分支 `fix/161-163-object-edge`，HEAD `7b57392`，默认分支 `main`）。工作树存在其他未完成修改，不能把本地新测试或 UI 修改当成生产已交付。

### 3.1 实际存储

| 存储 | 现在保存什么 | 不能据此声称什么 |
|---|---|---|
| AE `keitaro_click_events` | b1–b13、d1–d4、index1 | 没有完整 cf/软硬件 JSON，也没有十槽 Sub ID |
| D1 `conversions` / `conversion_attribution` | 转化事实及归因信息 | 不是原点击网络和浏览器上下文 |
| D1 `click_stats_hourly` | 从 AE 生成的小时汇总 | 不是完整逐点击档案；汇总不会恢复采样前的事实 |
| D1 `app_settings` + KV 快照 | 参数别名、业务与运行时设置 | 30 个别名设置不是 30 个已存点击值 |
| UniqueShard DO | 包含原始 IP+UA 等的去重键和时间戳 | 不是按 clickId 查询的访客库；逻辑 TTL 不等于已证明物理删除 |
| KV | 配置/页面/报表缓存 | 不是完整事件真值库 |

`src/lib/ae.ts:31` 的现存布局：

| 类型 | 当前映射 |
|---|---|
| index1 | campaignId |
| b1–b5 | clickId、offerId、flowId、landingId、sourceId |
| b6–b9 | country、device、os、browser |
| b10–b13 | isBot 字符串、referrer、ISO ts、legacy subId |
| d1–d4 | isUnique、cost、revenue、常量 1 |
| 空槽 | b14–b20、d5–d20；d5–d7 已有成本/转化扩展规划，不能随意抢占 |

注意：d4 常量不是平台 `_sample_interval`；不能关闭采样。成本字段已有运行时计算，旧注释“恒 0”不能覆盖代码事实。`src/lib/report.ts` 使用 Analytics SQL binding，不能把另一 SQL 接口的采样公式不加验证地照搬进来。

### 3.2 字段血缘与谁负责写读

| 字段 | 当前生产者/用途 | 当前缺口 | 规划生产者 → 写入 → 读取 |
|---|---|---|---|
| IP | click.ts 读 CF-Connecting-IP，含 XFF 回退；参与名单、去重 | AE 无 IP；Click UI 是 missing 占位 | 边缘上下文采集器 → 完整事件/AE b19 → 明细 API、名单和规则 |
| 原始 UA | click.ts、dimensions.ts；设备分类和 BOT 正则 | AE 不保存原始 UA | 请求上下文 → 完整事件/有界 b20 → 详情、一致性检测 |
| country | request.cf.country → AE b6 | 其他 CF 信息未形成链路 | cf 原始值及来源 → 归档/投影 → 详情与过滤 |
| Search engine | dimensions.ts 已推导 | 无持久化及实际消费者 | 参数/Referrer 解析器 → context → 日志/规则；记录来源 |
| Keyword | alias/dimensions → Flow 选择 | 日志没落库 | 同一解析结果 → context → Flow 与日志共用，避免两套解析 |
| X-Requested-With | 只找到 UI 名称 | 无采集链 | 请求头白名单采集 → context → 详情；缺失是常态之一 |
| Sub ID | runtime-settings.ts:196 扫描 30 aliases，首个非空即返回 | 丢失其他值及编号 | 十槽独立解析 → context 全十槽+b14–18 → 服务端筛选/导出 |
| isBot | UA/自定义规则；会把 device 改为 bot | 无证据、版本、多阶段评估 | 旧兼容判定保留；新评估独立事件，真实设备类别另存 |
| visitor/UV | 每击新 clickId；ct Cookie 被覆盖；DO 默认约 30 分钟 campaign 内 IP+UA 去重 | 无持久 visitor_id、无硬件档案 | 新第一方 visitor_id + 独立 UV 口径，旧 UV 不悄悄换算法 |
| 浏览器环境 | 未发现 SDK 和正式上报路由 | 不是已有功能 | 第一方脚本 → 校验接口 → browser_observed → 明细详情/后续规则 |
| 转化环境 | conversion-log 只连 attribution | 国家/IP/UA/Sub 等仍占位 | clickId 关联原点击及浏览器事件；绝不冒用 postback 服务器环境 |

证据入口：`src/routes/click.ts:334`、`src/lib/runtime-settings.ts:196`、`src/lib/dimensions.ts:133`、`src/lib/clicks.ts:125`、`src/lib/table-filters.ts:7`、`src/durable/UniqueShard.ts:94`、`src/lib/conversion-log.ts:119`、`web/src/lib/clicks.ts:130`、`web/src/lib/conversions.ts:174`。行号是本轮审计快照，后续以符号和 git diff 为准。

存在尚未配套实现的 `click-request-context.test.ts`，不能据此认定新采集链完成；也不能未经协调让其 cf 排除列表替代用户“保留 request.cf”的要求。

## 4. 架构方案比较与推荐

| 方案 | 优点 | 缺点 | 评审意见 |
|---|---|---|---|
| A. 仅 AE 分组 JSON | 变更少、复用当前统计查询 | 采样、留存、精确逐条关联、迟到更新及高级筛选不足 | 可作为中间阶段，不能满足最终完整追溯 |
| B. AE + D1 逐点击明细 | 复用 SQL、关联直观 | 改变本仓“点击不进 D1”契约；高频写与查询争用、容量扩展要另做设计 | 不作为默认方案；小流量实测后才有重新评估价值 |
| C. AE + Queue + R2 + ClickHouse | 统计与精确日志各司其职；支持十槽/环境/跨 Offer 关联；归档可重建 | 增加服务、查询费用、消费延迟、凭证与故障处理 | **推荐最终方案，新增基础设施须批准，先做有退出条件的 PoC** |

不为追求纯 Cloudflare 而自行制造一个分布式日志搜索引擎。R2 归档本身不是可直接用于准确分页的搜索数据库；R2 SQL/数据目录方案若后续评估，只作为替代 PoC，不能与 ClickHouse 双建。没有预算许可时停在 A 的真实能力边界，不能暗中扩大基础设施。

### 4.1 技术栈及职责

- 保留 TypeScript/Hono、React、Zod、Vitest、Playwright、ipaddr.js。
- Worker：可信边缘上下文、十槽解析、入口规则、302、签发采集票据；不在热路径查询 ClickHouse。
- DO：复用既有 UV 语义；新增行为计数/票据幂等有独立命名空间与逻辑，不把画像状态塞入旧 UV 键。按站点/访客或分片键限制热点，避免全站一个 DO。
- KV：版本化规则、字段契约和 PX7 manifest 缓存，不承担强一致判定真值。
- R2：完整规范事件、原始 request.cf、PX7 分片；私有访问，日志里只输出 ID/错误码和字节数。
- Queues：事件异步消费、重试和死信；不是无限期存档。
- ClickHouse：去重后的可查询明细、点击与浏览器/评估/转化关联、服务端过滤分页导出。
- D1：业务配置、转化事实和低频转化 outbox；继续不逐点击写入 D1。
- AE：当前统计和兼容查询；原数据集只接收一次点击记录。可选独立 browser dataset 用于环境统计，见 §7.3。

```mermaid
flowchart LR
  Req[入口请求] --> Edge[Worker 上下文与入口判定]
  PX[PX7 版本分片缓存] --> Edge
  DO[UV 与短期行为状态] --> Edge
  Edge --> AE[AE 点击统计投影]
  Edge --> Q[Queue 规范事件]
  Edge --> Redirect[302 或落地页]
  Redirect --> SDK[有落地页时浏览器采集]
  SDK --> Ingest[票据校验与幂等接收]
  Ingest --> Q
  Q --> R2[R2 完整事件归档]
  R2 --> CH[ClickHouse 去重与明细读模型]
  CH --> API[日志 Filters 详情 导出]
  PB[Postback] --> D1[D1 转化和 outbox]
  D1 --> Q
  CH --> Assess[后续评估事件]
  Assess --> Q
```

图中 R2→CH 由同一个队列消费者顺序执行“归档成功→写明细→确认消息”；不是宣称 R2 自动触发精确一次写入。评估服务只订阅规定的原始事件，不能因自身 assessment 事件无限循环重评。

### 4.2 可靠性与重放

默认建议保住 302 可用性，同时尽可能获得持久接收回执：在热路径有界等待 Queue 接收，成功后表示事件已接受；失败或超时仍按现有业务规则响应，记录 `ingest_failed/uncertain` 与监控计数。超时请求可能最终入队，因此重试必须复用 event_id。确实未被持久接受的请求无法保证恢复，不能宣称零丢失。

这会改变现有仅 AE 非阻塞写的延迟结构，必须在 PoC 用现有 T02 门槛验证；不预设一个未经实测的超时数来偷偷放宽 TTFB<300ms。若无法满足，需用户在“跳转可用性优先”与“无持久接收则不跳转”之间明确取舍。后者不是默认方案。

AE 仍由入口尝试一次写入，不由 Queue 消费者重放。Queue 至少一次投递与 AE 无事件主键去重结合会造成重复点击，因此二者不做伪装的原子提交。AE 与完整明细可能短暂或永久不同，要公开采样、接收缺口及水位差异。

进入查询库前，必须原子绑定 `(site_id,event_id) → canonical_payload_hash`。推荐在固定事件对象键上使用 R2 条件创建（仅对象不存在时写入），正文同时保存规范事件和摘要；条件失败则读取已存在摘要，同摘要视为重试，不同摘要隔离。P0 必须验证所用 API 的条件语义及并发创建结果。若使用 event_id+hash 内容路径，也必须另有条件写 manifest 仲裁，路径本身不提供去重或冲突检测。只有规范事件进入业务查询，冲突审计独立保存。

消费者只有归档与明细都成功才 ack。R2 成功、CH 失败可重试；CH 成功、ack 失败也必须安全重试。死信保留引用和原因，处理后从归档回放 CH，禁止回放原点击 AE。仲裁记录至少覆盖事件接收/重试/允许回放的整个窗口，不能 TTL 一过又接受同 ID 的另一内容。

ClickHouse 不能仅依赖 ReplacingMergeTree 后台合并。明细查询使用显式去重（FINAL 或等价事件去重视图），再按确定的服务端 assessment_revision 选最新状态；排序键使用稳定字段，不能含会变化的 verdict。严禁在未去重的输入上用直接累加物化视图假装精确计数。PoC 必须证明先过滤最新状态与先取最新状态的差异已处理正确。

## 5. 字段契约：采什么、何时采、怎么表达空值

每个字段登记：`key/type/source/producer/event_kind/storage/queryable/filterable/operators/sensitivity/retention/schema_version/missing_reason`。注册表是 API、UI、导出和文档的共同契约；服务端 SQL 通过受控映射编译，不接受客户端任意列名。

### 5.1 请求与网络

| 组 | 目标字段 | 保存与用途 |
|---|---|---|
| 事件标识 | event_id、click_id、site_id、campaign/flow/landing/offer/source、服务端 occurred_at/received_at、schema_version | 完整明细；核心维度 AE 保留 |
| 请求上下文 | 可信 client_ip、原始 UA、Referrer、方法、必要 URL 参数、Accept-Language、Accept、Client Hints、X-Requested-With、Sec-Fetch-* | 只采明确需要的头；URL 中凭证不进入画像；客户端头可伪造 |
| 归因 | sub_id_1…10、keyword、search_engine、每项解析来源与版本 | 区分显式参数、别名、Referrer 推导及未知 |
| CF 地理 | country、region/regionCode、city、continent、postalCode、latitude/longitude、timezone、isEUCountry（如提供） | 保留 CF 原始值和来源；是 IP 推断地理，不是设备 GPS |
| CF 网络 | asn、asOrganization、colo、httpProtocol、clientAcceptEncoding、clientTcpRtt/clientQuicRtt、edgeL4、requestPriority 等（如提供） | colo 是服务此请求的 CF 机房；asOrganization 不强行标为零售 ISP |
| CF TLS | tlsVersion、tlsCipher、tlsClientCiphersSha1、tlsClientExtensionsSha1/Le、tlsClientHelloLength，以及运行时其他已暴露字段 | TLS 片段相似度和一致性；不是标准 JA3/JA4 |
| CF 其他 | tlsClientAuth、tlsExportedAuthenticator、tlsClientRandom、verifiedBotCategory、requestHeaderNames 等实际暴露属性 | 私有原始 cf 归档；不自动参与稳定指纹/评分，不进入普通导出默认列 |
| 可选 CF Bot Management | score、verifiedBot、ja3Hash、ja4 等（仅有能力时） | 明确 absent/not_entitled；不以付费能力作为基线 |
| PX7 | match_status、proxy_type、country/region/city、isp、domain、usage_type、asn/as_name、db_version、checked_at | 和 CF 分别保存，保留冲突与来源；未命中不填充伪造 ISP |

Sub ID 解析契约须复用 main 已上线的 `click-input`：Campaign aliases 优先于 canonical，显式空值优先于后备 alias（#190 已有生产证据）。同名重复/冲突、Source 与全局别名优先级以共享解析器和测试为准，不另建日志专用解析次序。空值状态不与 absent 合并。旧 sub_id/subid/s1 的兼容优先级单独冻结，b13 继续用旧规则投影；新十槽不能由 b13 反推。设置收敛为 7+10，但原 11–30 配置先保留可导出的 legacy 配置快照和命中计数，仍支持旧 b13 兼容读取；有明确映射方案后才迁移，不能自动挤入前十槽或直接删除。

**request.cf 保留策略：**对真实入口运行时提供、可序列化的 cf 对象做完整私有归档，包括未识别的新键；原样记录键和值、schema 与字节数。已知字段另外投影用于查询。采集字段全保留不等于无限保留时间，也不等于所有字段都进入 AE、评分或公开导出。附件 Observability 外层的日志元数据不是全部属于 request.cf。

HTTP Cookie、Authorization、回传密钥、采集签名不因“采集所有 cf”而被一并归档。cf 中握手材料/客户端证书相关内容单独标为受限原始证据，不把每次变化的 tlsClientRandom 当稳定身份。隐私开关仍优先决定是否采集；超限与序列化失败必须暴露缺口，不能声称完整。

可信 IP 来源按 Cloudflare 实际入站链路处理；不信任互联网客户端自行填的 X-Forwarded-For。部署时测试 Worker 子请求、同区/跨区和内部代理路径。IP 无法确认时用明确 unknown，不将 `0.0.0.0` 合并为一个真实访客。保存 IP 规范文本及用于 CIDR 查询的规范二进制/等价表示；IPv6 不能塞进 JS 不安全整数。

### 5.2 浏览器软件与硬件

| 类别 | 可以规划采集 | 边界 |
|---|---|---|
| 硬件可见环境 | hardwareConcurrency、deviceMemory、screen/viewport、DPR、colorDepth、touch 能力、WebGL vendor/renderer/必要能力 | 多为近似值或受限值；不是 CPU/内存/显示器的完整硬件身份 |
| 渲染 | Canvas/WebGL/受控字体渲染摘要及测试版本 | 不上传图片；渲染受浏览器、驱动、系统影响 |
| 稳定软件偏好 | navigator.languages、Intl locale/timezone、平台、功能支持、受控字体支持摘要 | 自报且可伪造；不是已验证的系统语言 |
| 易变软件 | UA/可获得的 Client Hints 与版本 | 保留受限/不可用状态，不强迫高熵权限或提示 |
| 动态环境 | 视口、缩放相关观测、网络信息/电量如自然可得 | 不当稳定 H；首期不为低价值字段触发权限请求 |
| 不承诺 | 硬盘序列号、MAC、静默枚举蓝牙、全浏览器扩展清单、真实 CPU 型号 | 普通网页无法可靠提供；navigator.plugins 不能代表全部插件 |

字体采用小型版本化候选集/字形测试和结果 bitset 或摘要，bitset 是测试结果位集合，不保存渲染图片，避免几百个冗长字体名。`document.fonts.check()` 成功不等于指定字体安装。首期先验证渲染测试方法，语言字体规则影子观察；不可按国籍/语言假设默认误报很少。

### 5.3 缺失、可信度与采集权限

状态至少包括 `present / absent / unsupported / denied / disabled / not_applicable / timeout / truncated / legacy_unknown / pending`；空字符串与不存在分别记录。PX7 使用独立 `matched / not_listed / error / stale`。

客户端自报、CF 边缘观察、服务端推导分开标识。字段不是每次都能采到：纯 302 没有页面执行环境，不能补造硬件；脚本未执行也不能直接判 BOT。SDK 发放、上报接收、归档、行为状态和导出均继承当前 allowCollectingData/collectClicks 语义；运行中关闭采集时，已签发票据也要重新检查策略。

## 6. 身份、UV 与分段指纹

| 标识 | 语义 | 禁止的混用 |
|---|---|---|
| click_id | 一次点击 | 不作为持久访客 ID |
| event_id | 一次规范事件，供重试去重 | 不因重试重新生成 |
| visit_id / pageview_id | 一次访问连续段 / 一次页面浏览；可没有 click_id | 直接打开落地页不伪造归因点击 |
| visitor_id | 第一方、站点/租户范围内服务器签发随机 UUID，基于可用 Cookie/会话延续 | 不由 H+S 自动赋予，不跨客户追踪 |
| session_id | 有明确超时的访问会话 | 不是永久身份 |
| FP1.H.S.V | 三段分别生成的环境摘要，供人工比较 | 不是标准 UUID，也不是人的唯一身份 |
| cohort_key | 版本+有足够覆盖的 H/S 相似组 | 不自动合并 visitor/profile |

展示建议：`FP1.H_<摘要>.S_<摘要>.V_<摘要>`，旁边另列 visitor UUID。H 为可见硬件环境，S 为相对稳定软件偏好，V 为易变版本。字段排序、类型、单位、空值、支持状态、规范化和算法版本必须固定。摘要完整值保存，显示缩写可展开；不能把一次整体哈希切三段。

visitor Cookie 采用服务端 MAC 签名或可验证的随机凭证，绑定站点、签发/到期时间和版本；不能接受客户端自行指定 UUID。按第一方部署设置 Secure、HttpOnly、合适的 SameSite 与域范围，SDK 通过票据取得事件授权而非读取身份 Cookie。初始有效期作为保留策略的一部分审批，阻止伪造不代表能阻止已窃取合法 Cookie 的重放。

服务端从验证后的组件重算可重算摘要，按站点加命名空间/密钥域隔离；轮换记录 key_version。Canvas 摘要本身仍来自不可信客户端，重算组合不能证明其真实。H/S 覆盖不足时不生成可关联 cohort，避免“空设备”聚成一个大群。

跨 Offer 视图先在同站点/租户内显示：时间窗、不同 Offer 数、会话数、事件速率、顺序、IP/ASN 分布、已知转化、覆盖度与规则原因。H+S 不变且高频固定遍历可提高风险；普通比价访问多个 Offer 不单独加分。不同追踪域默认有不同 visitor 连续性，跨域关联必须有明确签名关联流程，不能靠指纹自动全局合并。

cohort 的累计行为只产生群体异常观察。只有可信 visitor/session 连续性支持时，才能将跨 Offer 速率计入相应主体评分；不能因为组内其他访客的行为给全部成员提分或处置。

Cloudflare 不直接给出业务 UV。现有 UV 是 campaign+IP/UA 的窗口去重，新系统先保留该口径；另报 `visitor_uuid_count`、`session_count`、`environment_cohort_count`。缺 Cookie/采集关闭分别报告，不能将这些数字都命名为“真实人数”。

## 7. AE 槽位与 16 KB 的完整答案

AE 限制为 20 blobs、20 doubles、1 index；全部 blob 内容合计 16 KB，index 最大 96 字节。数字槽用于数值，不编码任意字符串；AE 的 index 也不是传统关系库的任意索引。

### 7.1 推荐的兼容扩展布局（待批准）

| 槽 | 内容 | 说明 |
|---|---|---|
| index1 | campaignId | 保持原语义 |
| b1–b13 | 现有字段原义 | b13 保持 legacy_sub_id，不能当作 sub1 |
| b14 | sub_id_1 | 独立物理筛选列 |
| b15 | sub_id_2 | 同上 |
| b16 | sub_id_3 | 同上 |
| b17 | sub_id_4 | 同上 |
| b18 | sub_id_5 | 同上 |
| b19 | network_json | CF/PX7/IP 的有界分析投影，含 completeness 与 raw_event_ref |
| b20 | context_json | 全十槽 Sub ID、UA、keyword/search_engine/X-Requested-With、标识/来源/字段状态等有界上下文 |
| d1–d4 | 原值 | 不改变旧读者；d4 仍非采样系数 |
| d5–d7 | 旧规划预留 | 本方案不占用 |
| d8 | schema_version | 旧行缺此值按 legacy 解析 |
| d9 | initial_automation_score | 缺失用约定 sentinel，并配状态；不是概率 |
| d10 | initial_evidence_coverage | 指定证据组覆盖，而非“真实性” |
| d11 | ASN 数字 | 来源与缺失状态仍在 network |
| d12 | PX7 状态枚举 | matched/not_listed/error/stale 的稳定编码 |
| d13–d20 | 预留 | 未经契约不随意占用 |

原列表暂可筛 b14–18，但精确日志最终走去重明细。b20 的十槽和 b14–18 必须从同一规范对象生成，不能再次打平为一个 subId。AE 过渡查询仅开放能正确实现的操作符；不能让 `is_missing` 将 empty、absent 与 not_projected 混为一谈，完整状态筛选由明细读模型提供。Sub6–10 第一阶段详情/导出即可，是否开放筛选由查询能力决定，不因为有十个字段就必须占十个 blob。

### 7.2 字节预算

附件真实 cf 紧凑 UTF-8 为 1,881 字节；网络+模拟软硬件+十槽+旧字段合计示例 9,268 字节，压力例 21,528 字节。详见 [容量评估](ae-json-capacity-assessment.md)。样本是 `/api/runtime/currency`，不是全部点击的统计分布；9.05 KiB 不含新增独立 Sub 筛选值的全部重复开销。

推荐入口 AE 投影预算：旧 b1–13 合计目标≤2,048B；b14–18 合计≤1,280B；b19≤5,120B；b20≤4,096B，合计目标≤12,544B。14 KiB 作为应用检查阈值，平台硬限额仍按官方 16 KB 执行。以上是设计预算，需要实测并批准，不是当前参数长度限制。

对最终序列化后每个字符串用 TextEncoder 计数，包含转义、重复值和多字节字符。完整事件保留合理有界的原始业务值；AE 投影不能把截断值仍暴露为可精确筛选原值。长 Sub ID 的 AE 投影标 `not_projected`，明细保留并正常筛选；原有字段超预算时记录 `ae_projection_omitted`，不悄悄截断 b1–13 改语义。原数据集只读 AE 的旧报表必须展示此覆盖缺口。

完整规范事件初始建议上限 64 KiB，浏览器上报初始建议上限 16 KiB，均需 P0 样本验证。若 cf 导致规范事件超限，采用私有 R2 外置原始对象+引用路径并单独测试接收/超时；外置失败显示缺口。没有任何有限系统能承诺无限大输入完整保存。

### 7.3 软件和硬件究竟在哪里

**完整软件/硬件 JSON 在 browser_observed 规范事件，保存到 R2 和 ClickHouse，通过 clickId 组成“点击详情”。它们不在原 AE 点击行上原地补写。** 默认不增加无消费需求的 AE 写入。

若环境统计经批准确实需要 AE，启用独立 `browser_observations_v1`：b1 clickId、b2 eventId、b3 visitorId、b4 H、b5 S、b6 V、b7 hardware_json、b8 software_json、b9 status/version_json；d1 schema、d2 coverage、d3 occurred_at_ms，其余保留。仍独立执行总字节预算与采样说明。该 dataset 不参与旧 click COUNT，重试去重后的精确计数仍在明细层。

因此，几十甚至上百个业务属性可放入 JSON 与明细列中；**“采到了”不等于“每个属性都独占 AE 槽”**。字段注册表明确展示 archive/query/filter/AE projection 四种位置，避免再次出现“规划了但不知道存哪”的问题。

## 8. 事件、转化关联与浏览器上报

统一事件封套包含 `event_id,event_kind,site_id,click_id,visit_id,pageview_id,occurred_at,received_at,schema_version,collector_version,payload_hash,payload,status`，按事件类型规定必填字段。事件类型至少：`click_observed`、`pageview_observed`、`browser_observed`、`assessment_created`、`conversion_recorded`。拒绝/路由失败可用单独 outcome 事件，不得混入旧成功点击统计改变分母。

直接打开/收藏返回落地页也纳入访问采集：第一方 bootstrap 接口校验站点、页面和采集策略，分配 visit/pageview 及上报票据；没有可信点击关联时 click_id 为空。URL 自报 clickId 不足以完成关联。pageview 和直接访问不进入原点击 AE，点击数与浏览数分开统计；关联存在时浏览器事件同时引用 click 和 pageview。

```text
入口已知证据 -> initial assessment -> 已完成的跳转
                     |
浏览器事件/后续行为 -> 新 revision -> latest assessment
                     |
                保留原始评估及变化原因
```

落地页 SDK 使用短期签名票据，绑定 click（如有）、visit/pageview、site、campaign（如有）、允许 origin、purpose、expires_at、collector 版本和服务器生成的 jti/nonce。票据不放到普通日志/导出，CORS 允许列表不是身份认证。接收端检查签名、作用域、期限、请求大小、schema、值域和频率；同 event_id 同内容返回幂等成功，冲突内容拒绝或隔离。重试次数和 backoff 有界，页面离开上报失败记 coverage，不伪造成功。

初始目标：每个授权页面采集批次最多一个首批环境事件；绑定点击时还受该 click 的采集预算限制。服务端按 jti+事件类型仲裁消费额度，换 event_id 不重置限额；原请求可幂等重试。必要补充事件带 component/revision，有总数限额。SDK 部署用版本化第一方静态资源，票据端与 SDK 版本向后兼容，允许关闭采集；发送失败不得阻断用户浏览或重复创建 click。

转化仍以 D1 为事实源。新增 outbox 与 conversion 写入保持同一事务/原子批次；现有统一 Cron 负责投递和失败重试，避免 D1 写成了但异步发消息丢失。转化快于点击入库时标 pending，后续重连；保留超过追溯窗口/无法恢复的 orphan 状态。明细转换视图使用同范围 clickId 关联，不能只按 SubID 或 offer 猜测。

转化业务键为 `(site_id,conversion_id)`。每次有效状态/金额变更在 D1 原子批次内递增 conversion_revision，同时写该版本完整快照到 outbox；重复输入不凭空生成业务版本。查询层先取快照水位内最大 revision，再过滤状态/计算金额和数量；v1 晚到不能盖掉 v3，撤销/删除用明确状态或 tombstone。转化数量不按事件消息条数计算，不擅自改变现有业务允许的状态转换。

首期自动关联以在线明细保留窗为边界。31–90 天点击即使仍在 R2，也先标 `outside_online_retention`；需要时按受控回填流程恢复上下文并生成新快照，不能宣称归档仍在就已实现在线即时关联。更长期归因需要另批最小关联投影/保留期调整。

列表过滤转换字段时必须先得到正确的点击上下文再过滤、计数、排序、分页。不能先取一页 D1 conversions，再拉点击详情过滤。D1 原列表可用于旧模式，新模式等待同步水位并显示数据延迟。

## 9. BOT：证据组、权重与处置

采用可解释规则先行，暂不训练复杂模型。输出：`automation_score/verdict`、`proxy_status/risk`、`evidence_coverage`、`reason_codes`、`ruleset_version`、`evaluated_at`、`initial/latest`、`policy_action`。风险分表示排序，不在未校准时称为百分比机器人概率。

候选六组，分组上限用于避免相关特征重复加分；下表仅供影子运行起点，未校准前不能直接开启拦截：

| 组 | 初始上限建议 | 证据例子 |
|---|---:|---|
| 协议/请求一致性 | 20 | TLS 片段、HTTP 能力、UA/Client Hints 的可靠矛盾；普通浏览器模板相同不加分 |
| 浏览器环境一致性 | 10 | 经过验证的多组件矛盾；语言/字体子组至多 3，单纯地区差异 0 |
| 会话/上报完整性 | 20 | 票据重放冲突、非法事件关联、明显不可能的状态序列 |
| 时间行为 | 25 | 单会话或可靠连续身份短时并发/速率、固定节奏；共享 IP 单独不够 |
| 业务路径行为 | 25 | 固定遍历 Offer、事件链异常，结合有效到达和转化 |
| 网络/代理属性 | 独立轴 | PX7 PUB、ASN/ISP、数据库时效；不直接等价 automation |

同源证据只累计一次；例如 CF country/timezone/ASN 不组成三个独立强证据。缺失不默认加分；缺少某组时不把已观测得分自动归一放大到 100。每次评估保留命中的规则、贡献、组封顶前后值、缺失组与取证时间。

无效签名或作用域不符的请求仅记接口滥用，不能写进其自称的 click/visitor 画像，避免伪造他人 ID 污染受害者评分。只有验证归属后的重放/冲突才在对应作用域评估，且合法网络重试不算恶意。

`verified_bot` 应作为已知自动化类别，仍由业务策略决定放行/排除，不能叫“真人”。用户可以设置“排除已知公开代理”业务规则，即使 automation=unknown；界面应显示“因代理政策排除”，不要改写成“已证实机器人”。

首期只有 `observe`，可选 `review`；经过标注验证后再启用路由排除/限制。需要交互验证时另评估验证组件，不作为纯 302 必需步骤。规则版本可逐 campaign 灰度、立即回滚；已经发生的 302 不可被后到规则撤回。

## 10. httpcloak、TLS 与 PX7 的具体用法

### 10.1 httpcloak：从攻击能力反推防守

| 项目声明的能力 | 防守侧规划 |
|---|---|
| 模仿 JA3/JA4、TLS/GREASE/ECH | 降低“像 Chrome 就是真人”的权重，研究可观测跨层矛盾；不拉黑浏览器模板 |
| HTTP/2、HTTP/3 与浏览器头/Client Hints | 只用 Worker 确实能看到的特征；不能假定拿到 H2 SETTINGS 或线上原始头顺序 |
| Cookie/会话维持 | 不把有 Cookie 当真人证据；观察合法连续性、事件顺序、行为和业务结果 |
| 自定义预设、代理轮换 | PX7 只是一个信号；IP 变化不能简单重置风险，也不能把共享出口并成一个人 |
| 协议层高度一致 | 承认存在无法单靠请求识别的访问；用浏览器补充与行为，保留 unknown |

持续流程：固定研究版本和证据 → 建立攻击能力矩阵 → 提出/降权生产规则 → 对抗和正常样本验证 → 更新规则版本。测试同时包含真实浏览器自动化，因为 httpcloak 的协议模拟不能代表所有攻击方式。README 能力是项目声明，不等于本项目实测已绕过。

Worker 无完整原始 ClientHello，CF 片段哈希不能逆推出标准 JA3/JA4。可以设计自有 `tls_observation_signature_v1`，明确输入和缺失，名称不能冒充 JA4。向 tls.peet.ws 发 Worker 子请求测到的是 Worker 出站 TLS，不是原访客。用户此前所说“T20”不作为已确认协议字段名；本方案统一采用实际文档中的 TLS 字段名称。

开源借鉴层次：优先学习 httpcloak 的可伪装能力；参考 FoxIO JA4 的规范化思想；评估 FingerprintJS 的组件采集方式。具体库版本、许可证、商用条件、包体积和浏览器支持需在接入前核定；本稿没有选定可直接商用嵌入的版本，也不将 JA4+ 各项目授权混为一谈。

### 10.2 PX7 LITE

PX7 是 IP2Proxy LITE 系列。官方 LITE 页面描述的是公开/开放代理 PUB，不能当成完整 VPN/Tor/住宅代理库。命中支持“已知公开代理”政策；未命中只说明未列入，查询错误和库陈旧另列状态。

采用离线 Node 构建任务解析数据库，规范 IPv4/IPv6 区间、构建有界分片/范围索引与 manifest、校验数量/边界/校验和后上传私有 R2。分片必须支持跨前缀范围，不能只按区间起点前缀存而漏掉后半段；IPv6 用二进制或 BigInt，不能用普通 Number。

Worker 加载小型 manifest 和有界分片缓存；冷 miss 受延迟预算限制，无法及时返回时使用 unknown，随后异步补全。版本切换先发布不可变分片，再切 manifest；旧版本保留一段回滚窗口。更新入口接入既有单 Cron 的任务调度，不新增第二个抢写定时体系。不得每个点击调用外部付费查询 API，也不把整个数据库打进 Worker。

CF 与 PX7 地理/ASN 冲突保留两个来源与版本，按规则指定主值，禁止后写覆盖导致不可解释。PX7 命中以外的普通访问 ISP 可能仍未知；asOrganization 不能冒充该缺口已解决。

## 11. Filters、完整 IP 和人工排查界面

字段分三种能力：可显示、可过滤、可分组。以 API 实际能力决定 UI，不能把“有列名”当作“可以筛选”。旧记录或尚未启用的能力展示具体原因，不能所有空白都显示一个无解释短横线。

统一过滤 AST 与操作符：字符串 eq/in/contains（按能力）、数字范围、日期范围、枚举、is_missing；IP 支持规范等值/CIDR，全部服务端参数化。先过滤，再计算总数/排序/游标分页；导出复用相同查询与数据水位。过滤器变动重置游标，保存视图带契约版本，不支持字段迁移时提示用户。

页面审计范围：

| 页面/入口 | 重点 |
|---|---|
| ClickLog | Sub1–5、IP/ASN、Search engine/XRW、初始/最新判定、缺失原因 |
| ConversionLog | 同一字段定义，原点击上下文关联，pending/orphan，筛选计数与导出一致 |
| CreateReport / Trends | 与聚合后端能力匹配；AE 采样和 D1 汇总不伪装成全量明细 |
| EntityEditor Flow Filters | 执行时间与日志筛选不同；初始路由只能用当时有的字段，不允许依赖未来硬件上报 |
| maintenance Logs / 对象列表 | 各自数据域的字段白名单、空值、日期范围、搜索和过滤关系；不强塞访客字段 |

IP 列默认完整文本，可换行/横向滚动且可复制；不得省略号截断 IPv4/IPv6，不能仅 hover 才看到完整值。仅相应权限角色可查看和导出原始 IP。点击详情分网络/软件/硬件/证据/事件时间线，展示来源、版本、采集时点；指纹段可展开完整摘要。

列表固定查询层已提交、可重现的摄入快照 snapshot_id，再使用稳定 `(occurred_at,event_id)` 游标。快照不能用客户端 occurred_at 或 Worker received_at 冒充：晚入库的旧事件仍可能穿入。所有 click/browser/assessment/conversion 在同一已提交事件集合内先去重/取最新，再关联、过滤、计数、分页；导出复用同一快照，晚到数据只在刷新后显示。

P0 推荐验证“不可变批次+提交 manifest”：数据写入并确认可读后才登记提交；每个快照固定已完成批次集合，不能只用最大已分配批次号放进尚未成功的批次。消费者/读副本的可见性、提交标记重试和过期快照必须有测试；若需单写者协调由独立 DO 承担，不占旧 UV DO。快照过期返回明确重新查询提示，不能悄悄换水位。该机制成本不满足预算则重新选择存储架构，不能删掉准确分页承诺。

初始首屏、零结果、请求失败、后台同步延迟、历史字段未采集、用户离开页面后请求取消均要设计。

## 12. 安全、权限与保留

本节针对已规划的数据与新接口，不引入额外权限弹窗流程。原始 cf/UA/IP/环境摘要进入受限明细，普通统计默认不暴露；所有读写带服务器确定的 site/tenant 范围，客户端不能靠修改 ID 访问其他站点。当前单租户部署可使用显式 site_id，不能假称已拥有完整多租户授权体系。

原始数据保留建议：可查询明细 30 天，完整归档 90 天，行为窗口按用途更短；这些是等待批准的容量假设，不是当前配置。环境摘要也属于可关联数据，不能因为“只保存 UUID”就无限留存。清理覆盖 R2、CH、DO、导出文件与重放入口；删除标记防止归档重放复活已删除数据。现有 DO 原始 IP/UA 的清理需要单独核实。

采集接口防滥用、SDK 版本固定、SQL 字段白名单、Secret 轮换、私有 R2 和审计权限必须进入实现验收。保留 hash/version，不将签名票据内容或真实用户原始 cf 样本提交仓库。

## 13. 故障与恢复表

下列错误码是拟定契约，不代表已有实现。每项必须有处理测试和可见状态。

| 故障/错误码 | 恢复策略 | 使用者看见什么 |
|---|---|---|
| CF_FIELD_ABSENT | 保留 absent，不构造默认国家/ASN | 字段未提供 |
| CF_SERIALIZE_FAILED / RAW_OVERSIZE | 有界序列化，外置对象或记录归档缺口 | 部分采集及原因，监控告警 |
| PX7_LOOKUP_TIMEOUT / STALE | unknown/旧版带版本；异步补充 | 未知/数据库陈旧，不显示干净 |
| QUEUE_SEND_FAILED / UNCERTAIN | 有界重试同 event_id，默认保跳转 | 接收覆盖告警；不承诺事后必恢复 |
| ARCHIVE_WRITE_FAILED | 消费重试，禁止 ack，最终死信 | 同步滞后/归档错误指标 |
| QUERY_STORE_WRITE_FAILED | 归档保留，重试或回放 | 日志水位滞后 |
| EVENT_ID_CONFLICT | 拒绝/隔离，避免覆盖旧事实 | 上报冲突原因 |
| TICKET_INVALID / EXPIRED | 401/403 等明确错误，不接受伪造事件 | SDK 失败状态，不影响已有点击 |
| SCRIPT_NOT_OBSERVED | pending 到 deadline 后 no_observation | 无脚本数据，不自动 BOT |
| CLICK_CONTEXT_PENDING / EXPIRED | 重试关联或孤立标记 | 转化环境待关联/超出留存 |
| AE_PROJECTION_OVERSIZE | 有界投影或跳过 AE，完整归档另存 | AE 覆盖不足，不静默截断业务值 |
| BEHAVIOR_STORE_TIMEOUT | 不启用依赖该状态的硬判定 | coverage 降低/规则未评估 |
| QUERY_TIMEOUT / UNSUPPORTED_FILTER | 可重试错误或 400 能力说明 | 不返回空列表假装无结果 |
| PARTIAL_RELEASE / SCHEMA_UNKNOWN | reader 容忍新可选字段，按版本降级，关闭新 writer | 明确版本/能力不可用 |
| DELETE_REPLAY_CONFLICT | 回放检查删除标记，拒绝复活 | 审计可追溯，数据保持删除 |

## 14. 性能、规模和成本边界

保留本仓 T02：点击 TTFB<300ms，p95 做趋势，具体脚本及云端门槛仍以现有 runbook 为准。PoC 同时测入口 CPU、Queue 接收、DO 热点、PX7 冷/热缓存、日志 P95/P99、查询扫描量及事件积压。浏览器采集在首屏后有界执行，测主线程长任务和移动端耗电，不同步扫描大量字体拖慢落地页。

尚无真实日量，以下仅容量假设。设日点击 N、脚本成功比例 p、额外评估事件每点击 r、平均点击/浏览器/评估字节 C/B/A，则日原始事件量约 `N*(C+p*B+r*A)`，另加转化；Queue 消息约 `N*(1+p+r)+conversions`。按 N=100,000、p=0.5、r=1、C=6KiB、B=4KiB、A=1KiB，约 250,000 条/天、0.86GiB/天，90 天约 77GiB 未压缩，仅用于量级判断。

初期按不可变事件对象归档，简单但对象操作数高；若实测费用明显，后续以可重放 manifest 批量归档优化，不能在首期同时建设复杂湖仓压缩。预算必须包含 R2 请求、Queue 操作及重试、CH 写/存/扫描、DO、日志和导出，不只算字节。供应商价格需采购时重新核实，本稿不承诺固定月费。

完整方案的退出门：以预计 N 和 3N 回放量验证正确性、延迟、消费追平速度和总费用；若明显超过批准预算，回到方案选择，不削弱“准确日志”的定义来假装验收通过。

## 15. 分期、依赖、责任与可并行部分

| 阶段 | 交付与责任 | 前置 | 验收/退出 |
|---|---|---|---|
| P0 契约与存储 PoC | 后端/数据负责人：字段注册表、AE 布局、Queue→R2→CH 幂等、过滤/关联/成本样本 | 用户批准架构方向 | 可重复重放、分页和去重正确；T02/成本过关，否则停止扩功能 |
| P1 数据链与基础日志 | 后端：可信 IP/cf/十槽、Search/keyword/XRW、conversion outbox；前端：五槽过滤、完整 IP、缺失原因 | P0；#276 | 真请求十个不同值往返、跨页计数导出与转换关联一致 |
| P2 网络风险影子 | 数据/检测负责人：PX7 更新/缓存、自有 TLS 观测签名、规则与证据解释 | P1 | IPv4/6 区间/版本/超时正确，无未命中=真人假设 |
| P3 浏览器与 H/S/V | 客户端：有界 SDK；后端：点击关联和直接访问、票据、归档、版本摘要；前端：访问/点击事件详情 | P1 稳定、采集策略已定 | 无 JS 不误判、直接访问不增点击、重试不超票据限额、覆盖/碰撞/稳定性有样本报告 |
| P4 行为关联与策略 | 检测：跨 Offer/会话状态、校准；前端：候选组/评估时间线；运维：规则灰度 | P2+P3、正常标注集 | 误报与检出达批准阈值、延迟/成本合格，才可开启处置 |

并行安排：P0 先冻结事件/字段/过滤契约；随后网络采集与归档服务一组、前端能力和详情一组、离线 PX7 构建/威胁研究一组。共同修改 `src/routes/click.ts`、共享类型或 `wrangler.jsonc` 的工作串行合并；SDK 与接口先约定版本。共享工作树既有改动逐项归属，不覆盖他人实现。

每阶段 PR 独立可回滚；D1 仅 expand-only 新迁移，禁止修改已应用历史。新增 Queue/R2/CH 在 Preview 必须物理隔离，演练不触碰生产；staging 与生产共享 Worker 的事实继续遵守，不能因名为 staging 便绕过发布门禁。

功能开关至少包括 capture_v2、archive_events、log_reader_v2、px7_lookup、browser_collector、risk_shadow、risk_enforce；禁用新读者不删除新事实。运行时回滚优先切旧查询/关规则，已发生分流不可撤回，历史数据也不能恢复从未采集的值。

## 16. 验证计划与通过标准

当前只评审/写规划，下面是实施必须做的测试，不代表已经运行通过。

```text
采集契约单测 -> 入口/事件集成 -> 云端绑定验收 -> 浏览器 E2E -> 影子样本评估 -> 小范围策略灰度
     |                 |                  |                 |
     +--空/超限/多字节  +--乱序/重试/冲突  +--超时/重放/采样 +--跨页/导出/禁JS/语言
```

| 层 | 关键用例 |
|---|---|
| 单元 Vitest | 十槽不同值与 alias 冲突/重复参数/empty；UTF-8 边界；未知 cf 键；IP/CIDR；归一化版本；H/S 全空；评分相关组封顶；search 来源 |
| 接口与存储集成 | 同 scope/event_id 不同内容并发仅一条规范事件；乱序 browser/conversion、归档成功查询失败、ack 失败、死信回放、不能重复 AE 点击；伪造 visitor Cookie、换 event_id 绕额度、无效票据冒用他人 ID、采集关闭后旧票据失效 |
| 查询 | 跨页不同 Sub 值；过滤先于分页；最新 verdict；转化 approved→rejected/金额修订、v3→v1→v2 乱序和重复 outbox；相同已提交快照内计数/导出一致，未提交批次不可见；混合旧新/超留存数据 |
| Playwright | Click/Conversion Filters 操作符与值控件、完整 IPv6、详情来源、复制/导出、翻页/返回/空结果/失败提示、权限范围 |
| 云端 | 真实 request.cf 字段可用性与付费缺失、AE/Analytics SQL 采样行为、Queue/R2/CH 重试、PX7 冷热缓存、T02 和消费者积压 |
| 正常与对抗样本 | 桌面/移动、多语言、VPN/共享 IP、隐私模式、禁 JS、字体加载失败、浏览器升级、httpcloak、真实浏览器自动化 |

训练/调权与最终验证按会话/设备和时间隔离；不能用同一批样本一边调权一边宣称准确。报告正常样本误报率、已知自动化检出率、unknown 比例、各组增益、H/S 碰撞与变化、脚本缺失/重复率、入口延迟，附样本数和置信区间。没有实测前不承诺“99% 准确”或固定拦截阈值。

实现遵循仓库 TDD 与覆盖要求（至少 80%，关键错误路径全部验证），然后 typecheck、相关单测/集成、build/check:bundle、受影响 E2E 和云端门禁。不要为文档改动声称全套代码测试已通过。

## 17. 规划文档交叉核实与待处理事项

已修正的 8 份规划：db-plan、api-plan、m1-plan、m2-plan、90-PLAN、m5-rollup-plan、m6.2-reports、m6.4-settings-users；本轮继续以工作树内容为准，尚未提交发布。

| 冲突/漂移 | 本稿处理 | 后续实施前契约动作 |
|---|---|---|
| 30 aliases 被说成 30 存储字段 | 明确当前单值和目标十槽 | #276 已 OPEN，保持 Backlog 待实施 |
| b21/b22 越界 | 已在前序修订撤销；本稿只到 b20 | 批准后更新正式布局表和读写测试 |
| d4=1 被称作禁采样 | 已纠正部分规划，代码注释仍有旧说法 | 配套修订注释及 SQL 接口口径 |
| 历史规划说“点击只进 AE” | 本稿提出 AE+归档/查询副本的架构变更 | 批准前不冒称既有契约已允许；“不逐点击写 D1”仍保持 |
| D1 小时汇总被称永久精确 | 不能还原上游采样前事实 | 标明统计来源、采样/舍入/迟到与保留口径 |
| 旧规划的部署状态/日期 | 历史记录不能当当前生产证明 | 正式迁移前用 schema/发布证据核实 |
| profile_id 由指纹查找复用 | 改为第一方连续身份与 cohort 分离 | 容量评估同步更正，不做自动身份合并 |

Issue #276 已创建并重新核实 OPEN；其范围是十槽与至少五槽过滤，不扩大为整个 BOT 项目。其余建议拆分为“字段契约与可靠事件”“准确日志/转化关联”“PX7 数据管道”“SDK/指纹”“检测/影子与灰度”“Filters 全页能力审计”六个实施议题，批准后建立依赖和验收，不在本次自动创建一批未经确认的 Issue。

## 18. 本期不做与需要批准的决策

不做：永久唯一硬件身份、按 H/S 合并真人、普通网页枚举 MAC/硬盘/蓝牙、Worker 自行重建 JA3/JA4、按语言国籍一票判 BOT、全面 VPN 检测承诺、未经校准的 ML、全站跨客户身份图谱、同时建设多套明细引擎。它们分别超出浏览器/Worker 能力或缺乏现阶段收益证据。

待批准的主要决策：

1. 是否采用方案 C（Queue/R2/ClickHouse）作为最终方向，并先做 P0；批准 PoC 不等于批准生产采购或迁移。
2. 是否接受默认“有界等待入队、失败保跳转并暴露缺口”，以及明细 30 天/归档 90 天的初始测算假设。
3. 是否采纳兼容 AE 布局、独立浏览器事件、visitor 与 H/S cohort 分离及代理风险独立轴。
4. 实施时提供实际日量/峰值、可接受预算和正常样本来源，用来定型性能与误报门槛；本稿已经给出无这些数字时可执行的 PoC 方法。

## GSTACK REVIEW REPORT

此表记录本次实际完成的审查，不伪造 gstack CLI 日志、跨模型投票或用户已批准状态。用户要求先完整方案再批准，因此建议项集中呈现，逐项交互批准流程仍待进行。

| 评审 | 实际状态 | 核心结果 |
|---|---|---|
| CEO / 产品范围 | 建议稿完成，范围/架构待批准 | 聚焦可解释流量质量；比较三种存储路径；保留用户目标并分期 |
| ENG / 架构 | 审查完成，PoC 待执行 | 拆清统计与事实、迟到事件、幂等、转换关联与 AE 兼容 |
| ENG / 代码质量 | 只读审计完成 | 别名折叠、字段无消费者、占位列、身份误用；复用解析器与公共契约 |
| ENG / 测试 | 测试计划完成，未运行实现测试 | 单元/集成/E2E/云端/对抗、故障恢复均有验收用例 |
| ENG / 性能 | 预算模型完成，未实测新架构 | T02、冷缓存、队列延迟、扫描量与成本是 P0 出口 |
| 独立审查 | 本轮三个只读专项 Agent 提供证据 | 字段血缘、存储、检测设计；不称已获用户批准或跨模型共识 |
| 设计/交互 | 需求与边界已纳入 | Filters 能力、完整 IP、缺失原因、时间线；未做视觉稿验收 |

阻止直接开工的决策已经明确列在 §18；技术不确定性通过 P0 验证。没有本轮运行时修改、部署、迁移或采购。

## 19. 资料与证据

本地证据以 §3 文件及当前工作树为准。官方/原项目资料核对日期 2026-11-11；部分网页检索工具未返回可用文本，补以官方页面直接读取和 Context7，未据此编造引用编号。

- [Cloudflare request.cf](https://developers.cloudflare.com/workers/runtime-apis/request/#incomingrequestcfproperties)
- [AE limits](https://developers.cloudflare.com/analytics/analytics-engine/limits/)、[sampling](https://developers.cloudflare.com/analytics/analytics-engine/sampling/)、[Analytics SQL functions](https://developers.cloudflare.com/analytics/sql-api/sql-reference/functions/)
- [Queues delivery guarantees](https://developers.cloudflare.com/queues/reference/delivery-guarantees/)
- [R2 Workers API 与条件写](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)
- [ClickHouse ReplacingMergeTree](https://clickhouse.com/docs/engines/table-engines/mergetree-family/replacingmergetree)
- [IP2Proxy LITE PX7](https://lite.ip2location.com/database/px7-ip-proxytype-country-region-city-isp-domain-usagetype-asn)
- [httpcloak](https://github.com/sardanioss/httpcloak)
- [MDN hardwareConcurrency](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/hardwareConcurrency)、[deviceMemory](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory)、[plugins](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/plugins)、[FontFaceSet.check](https://developer.mozilla.org/en-US/docs/Web/API/FontFaceSet/check)、[languages](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/languages)
- [容量实验和更多浏览器来源](ae-json-capacity-assessment.md)
- [Issue #276](https://github.com/isuyee88/keitaro-benchmark-cf/issues/276)
