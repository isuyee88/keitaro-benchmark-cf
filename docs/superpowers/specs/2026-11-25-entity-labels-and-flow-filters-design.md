# 实体 ID+名称显示与 Flow 过滤增强设计

- 日期：2026-11-25
- 状态：待用户批准
- 关联：`2026-11-25-campaign-flow-and-inbound-params-design.md`（共享 Flow 模型）
- 对标：Keitaro Click log / Create report 的实体名称列；Keitaro Flow Filters 的字段目录（docs.keitaro.io `campaigns-and-streams/streams.html`）

## 1. 意图

1. **ID 与名称组合显示**：前端大量位置只显示 Offer ID、Campaign ID、群组 ID；查找时数字难记、操作时数字最快，需要同时看到 `名称 (ID)`。范围以点击日志、转化日志、相关报表为主。
2. **Flow 过滤条件增强**：把点击日志中**在路由决策时已可用**的字段全部纳入 Flow Filters，并支持数值比较（大于/大于等于/小于/小于等于/等于/不等于）与文本包含，便于组合判断机器人流量（如边缘速率、TCP RTT、ASN、Bot 分类等）。

## 2. 已核实现状

- 点击日志列已包含部分 `requestContext` 字段（ASN、colo、clientTcpRtt、clientQuicRtt、edgeDeliveryRate、TLS、HTTP 协议等），但**Flow Filters 目录没有这些字段**。
- Flow Filters 目录（`shared/flow-filters.ts`）已有 country/region/city/continent/ip/asn/isp/device/os/browser/user_agent/language/sub_id 等；`match` 仅支持 `exact | contains | mask`，**没有数值比较**。
- 运行时 `flow-filter-runtime.ts` 从 `NormalizedClickInput.values` 取值；当前只有入站参数、geo/UA 维度和 IP 信誉被注入。
- `requestContext`（`src/lib/click-request-context.ts`）已采集 `clientTcpRtt`、`clientQuicRtt`、`edgeDeliveryRate`、`tlsVersion`、`httpProtocol`、`verifiedBotCategory`、`score`、`clientTrustScore` 等。
- 点击日志、转化日志、报表维度目前显示实体 ID；实体名称需要 D1 批量查询。
- Mantine 迁移：M3.1（报表/日志）已完成；M3.2a/M3.2b/M3.3/M3.4 未完成，见 `docs/superpowers/plans/2026-11-25-mantine-completion-roadmap.md`。

## 3. 目标 / 非目标

**目标**

- 点击日志、转化日志、创建报表的实体维度显示 `名称 (ID)`；CSV 导出同样格式。
- 名称缺失/实体已删除时回退 `#ID`，不伪造。
- Flow Filters 新增请求期可用的 Cloudflare/网络字段，并提供数值比较与文本包含。
- 过滤字段目录、校验、运行时、UI 共用一份定义，避免漂移。

**非目标**

- 不把 **路由决策产生** 的字段（Flow/Offer/Landing 最终选择、转化指标）作为过滤器——它们在过滤时还不存在。
- 不做跨实体模糊搜索；搜索仍按 ID/现有字段。
- 不改变报表分组口径、排序键或 CSV 列序。
- 不在本设计内迁移 Mantine 页面。

**反目标**

- 用点击后写入 AE 的字段冒充点击时可过滤字段（会造成不可解释的 unavailable）。
- 名称查询逐行 N+1，拖慢 200 行日志。
- 数值运算符复用到文本字段导致语义漂移。

## 4. 方案选择

| 决策 | 选择 | 理由 |
|---|---|---|
| 显示格式 | `Name (ID)`；缺失 `#ID` | 名称优先便于阅读，ID 可复制；搜索/排序仍用 ID |
| 名称来源 | 读取时 D1 批量查询当前名称 | 不改 AE 布局；归档实体仍可查；改名后日志跟随当前名称 |
| 查询方式 | 按页/按报表结果去重 ID，每实体一次 `IN` 查询（≤200） | 避免 N+1；日志页最多 200 行 |
| 过滤字段范围 | 仅点击时已可用字段 | 保证三态逻辑可解释 |
| 数值运算符 | `= ≠ > ≥ < ≤`，仅数值字段 | 覆盖阈值判断；文本沿用 exact/contains/mask |
| 目录版本 | 保持 `FLOW_FILTER_VERSION=2`，行结构向后兼容 | 新增字段/运算符不改变旧行语义 |

## 5. 详细设计

### 5.1 实体 ID+名称

**后端**

- 新增 `src/lib/entity-labels.ts`：
  - `type EntityRefTable = "campaigns" | "offers" | "flows" | "landings" | "sources" | "networks" | "groups"`
  - `loadEntityLabels(db, refs: Partial<Record<EntityRefTable, Iterable<string>>>): Promise<Record<EntityRefTable, Record<string, string>>>`
  - 表名白名单；每表一次 `SELECT id, name FROM <table> WHERE id IN (...)`；空集合跳过；超过 200 个 ID 分批。
  - 名称空/缺失不写映射。
- `src/routes/clicks.ts`：`mapClickRows` 后收集 campaignId/offerId/flowId/landingId/sourceId，批量查询，返回每行 `labels: { campaign?: string; offer?: string; flow?: string; landing?: string; source?: string }`。
- `src/routes/conversions.ts`：同样返回 `labels`（campaign/offer/flow/landing/source）。
- `src/routes/report.ts`：分组查询后按维度收集实体 ID（campaignId/offerId/flowId/landingId/sourceId），返回 `labels: Record<dimension, Record<id, name>>`。
- 组（Group）：点击日志没有 group 字段；组名只在实体列表/报表的 Group 维度出现（当前报表无 group 维度）。本批不新增 AE 字段；实体列表已有 group 名称的显示保持现状。

**前端**

- `web/src/lib/entity-label.ts`：`entityLabel(name: string | undefined, id: string | null | undefined): string` → `name ? \`${name} (${id})\` : \`#${id}\``；空 ID → `—`。
- ClickLog/ConversionLog 的 campaign/offer/flow/landing/source 列改为使用 `row.labels?.x`。
- CreateReport/ReportGrid 的实体维度单元格使用响应 `labels[dim][value]`；totals/CSV 使用同一格式。
- 排序、筛选、URL 参数仍使用 ID；列排序不改。

**边界**

- 名称含括号/长名称：直接拼接，不转义（纯文本渲染）。
- 同一 ID 在不同实体表：不合并。
- 归档实体：`archived_at` 不影响名称查询（不过滤）。
- 200 行 × 5 实体 = 最多 5 条 SQL；报表维度最多 5 条。

### 5.2 Flow 过滤增强

**目录扩展（`shared/flow-filters.ts`）**

新增 `control: "number"` 与数值运算符：

```ts
export type FilterMatch = "exact" | "contains" | "mask" | "gt" | "gte" | "lt" | "lte" | "neq";
```

- `rowSchema.match` 枚举同步扩展。
- `flowFilterRowError`：
  - `control === "number"` 只允许 `gt/gte/lt/lte/exact/neq`；
  - 文本字段只允许 `exact/contains/mask`；
  - 数值字段的每个 value 必须是有限数。
- 新增目录项（group `"Network"`/`"Bot"`，dependency `"request"`，control `number` 或 `text`）：
  - `client_tcp_rtt`（number）、`client_quic_rtt`（number）、`edge_delivery_rate`（number）
  - `asn`（number，已有 asn 改为 number 或新增 `asn_number`；保留旧 asn 文本匹配以兼容）
  - `bot_score`（number）、`client_trust_score`（number）
  - `verified_bot_category`（text）、`ja3_hash`（text）、`ja4`（text）
  - `colo`（text）、`http_protocol`（text）、`tls_version`（text）、`tls_cipher`（text）
  - `timezone`（text）、`continent`（text）、`postal_code`（text）、`region_code`（text）
  - `is_eu_country`（boolean）、`request_priority`（text）、`client_accept_encoding`（text）
  - `sec_ch_ua`（text, contains）、`sec_ch_ua_platform`（text）、`sec_ch_ua_mobile`（text）
  - `as_organization`（text, contains）
- 不加入：`flowId/offerId/landingId`（决策后产生）、`isUnique`（已有 uniqueness 专用）、转化指标。

**运行时**

- 新增 `src/lib/request-filter-values.ts`：
  - `requestFilterValues(context: ClickRequestContext): Record<string, ClickInputValue>`，把上述字段映射为 available/unavailable；数字字段只接受有限数。
- `src/routes/click.ts` 构造 `flowInput` 时合并：`{ ...normalizedInput.values, ...requestFilterValues(requestContext), ...(ip 信誉) }`。
- `flow-filter-runtime.ts`：
  - 数值字段按 `match` 做数值比较；`neq` 为不等于；
  - 非数值输入/空值 → `unavailable`（沿用三态）；
  - 文本字段保持 exact/contains/mask。
- 三态语义不变：缺字段不匹配该 Flow，并记录 warning。

**UI**

- `FlowFiltersEditor`：数值字段显示运算符 Select（`= ≠ > ≥ < ≤`）与数字输入；文本字段保持现有匹配选择。
- 目录分组新增 `Network`、`Bot`，按目录自动渲染。
- 帮助文案补充“数值字段支持阈值比较；字段缺失时该条件不匹配”。

**机器人判定场景（文档示例）**

- `edge_delivery_rate < 5000` 且 `client_tcp_rtt > 300` → 可疑；
- `verified_bot_category` contains `"automated"` 或 `bot_score >= 90`；
- 与现有 Bot 过滤器、IP 信誉 `proxy/ip_class` 组合使用；数值阈值由运营按真实数据校准，不预置“准确率”。

## 6. 验收

**B4**

- 单测：`entityLabel` 格式/缺失/空 ID；`loadEntityLabels` 批量与未知表拒绝。
- API：点击日志、转化日志、报表响应包含 `labels`；200 行只发 ≤5 条名称查询（mock D1 计数）。
- E2E：ClickLog/ConversionLog/CreateReport 显示 `Name (ID)`；排序/筛选仍按 ID；CSV 同格式。
- 归档实体仍显示名称；名称缺失显示 `#ID`。

**B5**

- 目录覆盖测试：一份“请求期可用点击日志字段”清单，每个字段都有对应 filter definition；决策后字段不在目录。
- 运行时：数值 >/≥/</≤/=/≠、文本 contains、缺失字段 unavailable、AND/OR 组合。
- UI：数值运算符可选、保存/重载后保持；旧 v2 配置仍可解析。
- 生产/本地远程：一次真实点击按 `edge_delivery_rate` 阈值命中/不命中预期 Flow；记录证据。

## 7. 风险

- 名称查询增加日志/报表读延迟；必须批量并加索引（主键查询）。
- 数值字段在不同 Cloudflare 套餐可能缺失（Bot Management 字段）；三态 unavailable 会跳过 Flow，需在 UI 明确提示。
- 旧 `asn` 文本过滤与新增数值过滤并存时，用户可能混用；文档说明优先用数值字段。
- 过滤目录扩张后 Flow 保存体积仍受现有上限约束；新增行不改变上限。