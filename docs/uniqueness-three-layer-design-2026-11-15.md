# uniqueness 三层口径设计提案（2026-11-15）

- 任务：A1-B（Phase B 设计提案，A1 语义差异表 #4）；只读分析，唯一产出=本文档。
- 作者：sub-a1b（keitaro-benchmark-cf @ main，只读检视，无 git 操作、无代码改动）。
- 网络说明：本次分析时 `web_fetch`（多 provider 冲突）与 `web_search`（DeepSeek 余额不足）均不可用，所有 docs.keitaro.io 引用以本地缓存原文为准（`tmp/kd_*.txt`、`tmp/benchmark-v2/docs/*`），标注缓存行号；无法本地验证的语义一律标 `[unverified]`。

---

## 1. Keitaro 三层口径：定义与出处

### 1.1 三层定义（权威出处：Click API 文档响应字段）

| 层 | Keitaro 字段 | 文档原文 | 出处 |
|---|---|---|---|
| campaign 层 | `info.uniqueness.campaign` (boolean) | "Unique for a campaign" | docs.keitaro.io/en/development/click-api.html（缓存 `tmp/kd_en_development_click-api.txt:392-394`） |
| stream 层 | `info.uniqueness.stream` (boolean) | "Unique for a flow" | 同上（`:395-397`） |
| global 层 | `info.uniqueness.global` (boolean) | "Unique for the tracker" | 同上（`:398-400`） |

三层判定在同一响应中并列返回；`uniqueness_cookie`（string）要求调用方后续请求回传（`:256-258, 312-313, 356-358`）。文档示例的 uniqueness_cookie 是 JWT，payload 结构为：

```json
{"streams":{"1117":1490705142},"campaigns":{"2":1490705142},"time":1490705142}
```

（缓存 `tmp/kd_en_development_click-api.txt:258`，值=首见时间戳）

**关键推断（带证据）**：cookie 只携带 per-stream 与 per-campaign 两个时间戳 map，**没有 global 键** → campaign/stream 两层是「cookie 首见时间戳」驱动的去重（TTL 从首见起算），global 层只能由 tracker 服务端存储判定 `[unverified：服务端具体机制无公开文档]`。无 cookie 时按 IP（+UA）兜底判定 `[unverified：文档未明示兜底键]`。

- 判重窗口：Click API 响应 `cookies_ttl`（int，**小时**，"How many hours to store cookies on website side"，`tmp/kd_en_development_click-api.txt:359-363`）；Campaign 侧 `cookies_ttl` 默认 24（小时）（OpenAPI Campaign.cookies_ttl default 24，引自 A1 差异表 #5）。
- Flow 侧 UC：streams 文档统计节 "UC — Unique clicks count"（docs.keitaro.io/en/campaigns-and-streams/streams.html，缓存 `tmp/kd_en_campaigns-and-streams_streams.txt:268-269`）。
- 流量日志逐流判定证据：Click API `log` 示例逐 stream 输出 `Filter "uniqueness": allow / rejected`，且 "Is unique in campaign: no" 出现在 campaign 级日志行（`tmp/kd_en_development_click-api.txt:227-233`）→ **uniqueness filter 是 per-stream 求值的，scope 可选**。
- filter scope 证据：filtering 文档 FAQ 给出方案「第一个 flow 配 Uniqueness filter（for the campaign）、第二个 flow 配（for the flow）、第三个不配」（docs.keitaro.io/en/campaigns-and-streams/filtering.html，缓存 `tmp/benchmark-v2/docs/filtering.html:70`）→ filter 的 uniqueness 维度带 **campaign / flow 两种 scope**；global scope 选项 `[unverified：截图/编辑器枚举未取证]`。
- FAQ 语义边界：非 unique 访客去同一组 flow 用 campaign 的 Bind visitors；去新 flow 用 flow 的 Uniqueness filter（streams.html FAQ，缓存 `tmp/kd_en_campaigns-and-streams_streams.txt:300-307`）——即「绑访客」与「判新/判旧」是两个正交机制。

### 1.2 三层在报表面的呈现（demo.keitaro.io 实测列清单）

列清单来自 demo 端 URL 状态编码（多页一致）：

- 聚合指标三粒度：`campaign_unique_clicks` / `stream_unique_clicks` / `global_unique_clicks`（campaigns / traffic_sources / affiliate_networks / reports/build 列目录，缓存 `tmp/benchmark-v2/keitaro/crawl-02*.txt:1`、`crawl-06*.txt:1`、`crawl-04*.txt:1`、`crawl-07*.txt:1`）。
- 三率：`uc_campaign_rate` / `uc_stream_rate` / `uc_global_rate`（同上列目录）。率定义文档未明示分母；参照 custom metrics 文档 "uCR — CR … from unique clicks in the campaign: Conv. / UC (campaign) * 100"（`tmp/benchmark-v2/docs/pages/custom-metrics.txt:31`），uc_*_rate 更可能= UC(层)/clicks [unverified：分母口径未直接取证]。
- 逐行日志列：`is_unique_campaign` / `is_unique_stream` / `is_unique_global`（reports/build 列目录，`tmp/benchmark-v2/keitaro/crawl-07*.txt:1`）。
- 默认可见性实测：Trends 默认启用 `global_unique_clicks`（`tmp/parity-keitaro/dom/walk-trends.json:2`、`tmp/benchmark-v2/keitaro/crawl-12-admin-trends.txt:25` 列头 "UC (global)"）；reports/build 与 clicks log 默认启用 campaign 层（"UC (campaign)"，`crawl-07*.txt:38`、`page-clicks-log.txt:40`）；conversions log 有 UC + Unique 两列（`tmp/benchmark-v2/ours/crawl-09-reports-conversions.txt:33` 对照）。

### 1.3 口径小结（对齐目标）

1. 三层独立判定、独立布尔：campaign = (campaign, 身份) 首见；stream = (flow, 身份) 首见；global = (全 tracker, 身份) 首见。
2. 窗口：cookies_ttl 小时数（默认 24h），从**首见时间**起固定窗口（不滑动续期）——与我方 UniqueShard 现有固定窗口语义一致（`src/durable/UniqueShard.ts:197-202` 注释已对齐该语义）。
3. 判定必须发生在**点击决策时**（供 per-stream filter 与 Click API 同步返回），不可事后推导。
4. cookie 只承载 campaign/stream 首见时间戳；global 由服务端判。

---

## 2. 我方现状与差距

### 2.1 现状（源码锚点）

| 项 | 现状 | 锚点 |
|---|---|---|
| DO 分片 | `UNIQUE_DO` 绑定 `UniqueShard`，`idFromName(campaignId)` → 同 campaign 单实例；new_sqlite_classes tag `v2-do` | `src/routes/click.ts:491`、`src/durable/UniqueShard.ts:1-3`、`wrangler.jsonc:70,75` |
| 判重键 | ip_ua 为主（`seen:v2:` SHA-256(campaignId+tuple)）；旧版 `bindVisitors` s/sl/slo 维度扩展 landing/offer；cookie 命中仅作 repeat 佐证 | `src/durable/UniqueShard.ts:277-318` |
| 窗口 | 固定窗口 TTL，默认 **30min**，`campaign.cookiesTtl`（秒）可覆盖 | `src/durable/UniqueShard.ts:15`、`src/routes/click.ts:499-500` |
| 判定时机 | 决策前一次性 campaign 层判定，结果喂 campaign 级 uniqueness filter（IS/IS_NOT） | `src/routes/click.ts:468-509`、`src/lib/flow-filter-runtime.ts:173-175` |
| Click API | `info.uniqueness` 只回 `{campaign}`；unique=null（隐私抑制）时整字段省略 | `src/routes/click-api.ts:107` |
| 数据面 | AE `d1=isUnique`（采样加权 SUM）；D1 `click_stats_hourly.uniques`；conversions.is_unique=campaign 口径 | `src/lib/ae.ts:69`、`src/lib/report.ts:9,60`、`src/lib/rollup.ts:78`、`src/lib/conversions.ts:95` |
| 前端 | 各页标 "UC (campaign)"；**Trends 误标 "UC (global)"**（实为 campaign 层） | `web/src/pages/Trends.tsx:51` vs `web/src/lib/clicks.ts:179`；`tmp/issue-bodies/04-trends-uc-global.md` |

### 2.2 差距（对应 A1 差异表 #4/#5）

1. **缺 stream 层**：无 per-flow 判重键与判定；split 测试每 Flow 的 UC/CR 算不出（A1 #4 判定 inconsistent）。
2. **缺 global 层**：无跨 campaign 判重；Trends 的 "UC (global)" 是名不副实的 campaign 值（历史遗留误标）。
3. **报表 uc 三率全缺**：聚合三粒度指标、三率、逐行 `is_unique_*` 列均无。
4. **默认 TTL 口径偏差**：30min vs Keitaro 24h（A1 #5，independent inconsistency，须先修，否则三层即使补齐口径仍偏）。
5. filter 目录：我方 uniqueness filter 已有 IS/IS_NOT，但**无 scope 维度**（Keitaro campaign/flow 双 scope）。

---

## 3. CF 实现方案对比（stream 层 + global 层）

### 方案 A：DO 分片键扩展（stream 层同实例批量判定 + global 层独立分片命名空间）

**机制**
- stream 层：`UniqueShard.isUnique` 扩展为 `isUniqueBatch(ip, ua, {ttlMs, flows: flowId[], ...})`，单次 RPC 内对 campaign 键 + 每个候选 flow 键判定（LRU 先行、miss 走并发 storage.get），返回 `{campaign, perFlow}`；选中 flow 后只写回该 flow 键 + campaign 键。判重键 tuple 加 flowId 维（`seen:v3:` 前缀，expand-only，旧 `seen:v2:` 键保留读）。
- global 层：新增 `GLOBAL_UNIQUE_DO` 命名空间（可复用 UniqueShard 类或极简 GlobalUniqueShard），`idFromName("g" + hash(ip_ua) % N)`（N=16~32）按**身份哈希**分片——同一身份恒进同片，避免「单实例全 tracker 热点」。判定放 `waitUntil` 异步（现 Keitaro filter 证据只含 campaign/flow 两档 scope，global 暂不进 filter 热路径），AE datapoint 在回调中补写。

**成本**
- DO 请求数：热路径 campaign+stream 合并为 **1 RPC/点击（不变）**；global +1 RPC/点击（异步）。DO 请求计费不因异步豁免。
- 存储：stream 层 seen 记录 ≈ campaign 层 × (1+平均 flow 数)；global 层 = 全 tracker distinct 身份 × TTL，N 片均摊，alarm 清理机制照搬（`UniqueShard.ts:216-248`）。
- DO 内 CPU：每点击 O(候选 flows) 次键查询，LRU 命中则近零；flow 数典型 <20。

**延迟影响**
- campaign+stream：0 新增跳（同实例单 RPC，流内多查）。
- global：0 热路径延迟（waitUntil），代价是 global 值在响应发出时不可用于同步 filter/Click API info——与「global 暂不进 filter」一致；Click API `info.uniqueness.global` 将缺失或延迟一拍 `[unverified：如需同步 global 值则 +1 同步 RPC（边缘→DO 约 1-5ms）]`。

**一致性**
- campaign/stream：DO 强一致、per-key 队列防并发双判（#174 已修，`UniqueShard.ts:250-263`）。
- global：身份哈希分片内强一致；分片数变更会重排身份→需固定 N 或一致性哈希（建议先固定 N=16 并文档化）。
- KV 不参与（现判重全在 DO，无 KV 墓碑坑）。

**迁移与回滚**
- 迁移：wrangler migrations 增加 tag `v4-global-unique`（new_sqlite_classes）；键前缀 `seen:v3:` 与旧键并存（读兼容已具雏形 `UniqueShard.ts:308-314`）；AE doubles d5/d6 现为 reserved，占用属 expand-only。
- 回滚：分层 flag（stream/global 独立开关）→ 关闭即回到 campaign-only（新键停止写，旧键继续判）；删除 DO 绑定需一次部署回滚（兼容代码须容忍绑定缺失）。

### 方案 B：复用 ClickContextShard

**机制设想**：在 `ClickContextShard`（`src/durable/ClickContextShard.ts`）内加身份→seen 第二存储族，getContext 旁加 identity 判定 RPC。

**为什么错配**：
1. 该 DO 的记录模型是 **per-click 不可变记录**（key=clickId、7 天 TTL、`CLICK_CONTEXT_MAX_RECORDS_PER_SHARD` 容量、campaignIds 白名单校验，`ClickContextShard.ts:16-63`）；判重需要的是 **身份→首见时间的可变集合**，二者 key 语义、生命周期、容量语义全部不同。
2. 容量满返回 `capacity` 会把「存储满」泄漏成「判重结果」，污染三层口径；7 天 expiry 清理器（`:73-88`）与 uniqueness TTL（24h+ 固定窗口）互相打架。
3. 分片键无法复用：其按 clickId 上下文取用，身份没有 clickId 归属。

**结论**：仅可**复用其工程模式**（第二命名空间 + alarm 清理 + 容量上限 + hash 校验），不应复用同一 DO 类。作为对照案保留，不推荐。

### 方案 C：AE/D1 查询推导（近似，不判重）

**机制设想**：点击时不判 stream/global，报表侧从 AE/D1 事后推导。

**为什么只能当辅助**：
1. **身份缺失**：AE 不落 ip/ua（隐私约束，`src/lib/ae.ts` 全槽位无身份字段），D1 亦无逐点击身份投影可查 → 现状无法 COUNT(DISTINCT 访客)。若为此在 AE 加身份哈希新 blob，等于仍要在点击时算哈希+可预期膨胀，且仍解决不了 2。
2. **口径不可表达**：Keitaro 唯一性是「自首见起 TTL 固定窗口」，与查询区间无关；AE 区间查询只能给「区间内去重」（distinct in window），两者数值系统性不同。且 AE `COUNT(DISTINCT)` 不支持 `_sample_interval` 加权，采样下偏差无界（现 uniques 用 SUM(double1)×加权正是为了绕开这点，`src/lib/report.ts:9,28`）。
3. **不可供给同步消费者**：per-stream uniqueness filter 与 Click API `info.uniqueness` 都需要决策时的同步布尔，事后推导原理上不可能。

**定位**：可作为报表侧「区间去重」辅助指标与 A2 对账不变量的交叉核验源（如 UC(campaign) vs AE 区间 distinct 上界），不能作为三层口径主实现。

### 权衡表

| 维度 | A 分片键扩展 | B 复用 ClickContextShard | C AE 查询推导 |
|---|---|---|---|
| stream 层延迟 | 0 新增跳（同实例批判定） | +1 RPC（跨命名空间） | 不可（需同步判定） |
| global 层延迟 | 0（waitUntil 异步）/ +1 跳（若需同步） | 同 A 或更差 | 不可 |
| DO 请求/点击 | 1（+1 异步 global） | 2 | 1（现状） |
| 存储 | stream≈×(1+flow 均值)；global 全局身份集 | 与 click 上下文争容量 | 0（但加哈希 blob 则增 AE 量） |
| 一致性 | 强一致（分片内），窗口语义精确 | 强一致但容量/ TTL 语义冲突 | 近似、采样偏差无界 |
| filter 可用性 | campaign/stream 即刻可用 | 理论可但脏语义 | 不可 |
| 迁移/回滚 | expand-only，双层独立 flag，可逐层回退 | 需大改既有 DO 语义，回滚=删族 | 无存储迁移但口径不可回真 |
| Keitaro 对齐度 | 高（三层布尔+TTL 语义一致） | 低 | 仅报表近似 |

---

## 4. 推荐方案：A（分阶段）

**推荐理由**：唯一同时满足「决策时同步判定（filter/Click API 硬约束）+ 窗口语义精确 + expand-only 可回退 + 热路径零新增跳」的方案；B 语义错配、C 原理性不可行（只能当对账辅助）。

**分期**（每期独立可发布、可回退）：
- **P0（前置，独立于本提案）**：默认 TTL 对齐 24h（A1 #5）+ 修正 `Trends.tsx:51` 误标为 "UC (campaign)"。这两个不修，三层补齐后口径仍是错的。
- **P1 stream 层**：`isUniqueBatch(ip, ua, flows[])` 单 RPC 批判定；AE `d5=streamUnique`（CLICK_SCHEMA_VERSION bump v3，expand-only）；Click log 增 `is_unique_stream` 列；rollup 增列。
- **P2 global 层**：`GLOBAL_UNIQUE_DO`（N=16 身份哈希分片）+ waitUntil 异步判定；AE `d6=globalUnique`；Trends/报表默认指标切到真 `global_unique_clicks`（对齐 Keitaro Trends 默认）。
- **P3 报表面**：三粒度指标 + 三率 + Click API `info.uniqueness{campaign,stream,global}` 全量对齐；uniqueness filter 增加 scope 维度（campaign/flow）。

### 数据面要求（报表 uc 三率）

| 需求 | 字段/查询 | 出处锚点 |
|---|---|---|
| AE 三布尔 | d1=campaign（现有）、**d5=streamUnique、d6=globalUnique**（占用现有 reserved d5-d7，`src/lib/ae.ts:73-76`） | expand-only，schema v3 |
| 聚合查询 | `SUM(double5)`、`SUM(double6)`，与 d1 同样乘 `_sample_interval` 加权 | `src/lib/report.ts:9,60` 模式照搬 |
| D1 rollup | `click_stats_hourly` 增 `uc_stream`/`uc_global` 列（expand-only 迁移），cron 回填读新 doubles | `src/lib/rollup.ts:78`、既有 cron 唯一落点约定 |
| 报表 API | 返回 `campaign_unique_clicks`/`stream_unique_clicks`/`global_unique_clicks` + 三率（分母=clicks [unverified]） | demo 列清单 §1.2 |
| Click log | `is_unique_campaign`/`is_unique_stream`/`is_unique_global` 三列（AE 直读） | `web/src/lib/clicks.ts:179` 扩展 |
| Click API | `info.uniqueness{campaign,stream,global}`；privacy 抑制时按现 null 语义整字段省略 | `src/routes/click-api.ts:107` |
| conversions | `conversions.is_unique` 维持 campaign 口径不动（conversion 侧 UC 语义无三层证据 [unverified]） | `src/lib/conversions.ts:95` |
| 隐私 | global 范围更广的身份指纹复用现有 ip_ua 判重数据，不新增采集；`privacy.allowCollectingData=false` 时三层全部 null（沿用 `src/routes/click.ts:793`） | 既有 privacy 语义 |

---

## 5. 风险与开放问题

1. **global 分片热点与基数**：全 tracker 身份集存储随时段增长，N=16 固定分片需容量压测；分片数一旦上线不可变（重排=判重重置），文档化为一票否决项。
2. **batch 判定的写回纪律**：只有被选 flow 写 flow 键，未选中 flow 的「首见」是否记入需定契约（建议：不写，仅判定——与 Keitaro「filter rejected 即未进 flow」的日志语义一致 [unverified]）。
3. **AE doubles 槽纪律**：d5/d6 占用必须与 schema 演进文档同步 bump `CLICK_SCHEMA_VERSION`，防旧读者误读 reserved 位。
4. **TTL 口径联动**：P0 未落地前 P1-P3 的三率数字与 Keitaro 不可比（30min vs 24h 使 UC 虚高）。
5. **[unverified] 项汇总**：global 层服务端机制、无 cookie 兜底键、filter global scope、uc_*_rate 分母、未选中 flow 是否记首见——建议后续用 demo.keitaro.io 实测或 OpenAPI 复核（本次网络工具不可用未能补证）。

## 6. 与 A1 差异表的关系

本提案落实 A1 #4（三层层级，inconsistent → 目标 consistent）并解耦 A1 #5（TTL 默认值，独立前置修复）；完成判据建议：Click API 三字段返回 + Click log 三列 + Trends 真 global 指标 + 三率报表各一组 TDD 用例绿。
