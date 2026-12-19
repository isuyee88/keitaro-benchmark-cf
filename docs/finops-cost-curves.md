# FinOps 成本曲线：固定/变动拆分与 1M / 10M / 100M 三档投影（#1197 D11 F10）

> **基线 commit / 部署版本**：模型与脚本核对基线 `5bd4cb8e`（`main`）；生产部署 tag `gh-0508b506`（DB `1.71.0`）
> **核对日期**：2026-12-17
> **观测口径**：Cloudflare 用量快照 + Workers Paid 官方单价 + `CLASSIFICATION.fixedRatio` **估算**外推（模型输出，**不是账单**）。用量来自 `cf-usage-baseline.mjs` 的 GraphQL/AE 只读采集；单价见 `ops/scripts/dev/cf-usage-pricing.mjs`（developers.cloudflare.com，2026-11-30 检索）。
> **样本量 / 窗口**：沿用 S0 快照（[`docs/evidence/2026-12-06-cf-baseline-v2.md`](evidence/2026-12-06-cf-baseline-v2.md)）：production，**2026-11-29 00:00 → 2026-12-06 00:00 UTC，7 天，2,130 点击**（模拟流量）；`missing=[]`，仅 `logsEvents=null`（GraphQL 不暴露）。按 `30/7` 线性折算为月用量：月点击 **9,128.57**。
> **未在 2026-12-17 重新拉取 GraphQL**（本机无 `CLOUDFLARE_API_TOKEN`）；因此本表是「S0 用量 × 官方单价 × 估算 fixedRatio」的投影，不是 2026-12-17 的实时用量或账单。

## 0. 结论速览

- 按当前估算，**固定计费/月 = $0.00**（固定部分毛成本 ≈ **$0.06/月**，全部落在免费额度内）；**变动边际成本 ≈ $159.20 / $1M 点击**。
- 三档月成本（已按档位冲抵免费额度）：**1M → $109.71**；**10M → $1,452.40**；**100M → $15,768.59**。
- 按当前估算，**最先被击穿的免费额度是 DO requests（1M/月）≈ 22,015 点击/月**；其次 KV writes（1M/月）≈ 67,348 点击/月、KV reads（10M/月）≈ 143,679 点击/月。
- ⚠️ **`fixedRatio` 是估算值，不是实测事实**：S0 基线里 DO 请求以 alarm 固定开销为主，但 `CLASSIFICATION` 把 `doRequests` 整桶归为变动，所以「DO requests 先击穿」很可能是估算伪影，真实击穿点会晚得多（见 §6）。所有固定/变动与击穿点结论必须用路由级遥测校准后才能对外承诺。

## 1. 证据四要素

| 要素 | 本报告取值 |
|---|---|
| 基线 | 模型/脚本核对 `5bd4cb8e`；生产部署 tag `gh-0508b506`（DB `1.71.0`）；用量输入为 S0 快照（当时代码基线 `78424b0a`，见 [`2026-12-06-cf-baseline-v2.md`](evidence/2026-12-06-cf-baseline-v2.md)） |
| 核对日期 | 2026-12-17 |
| 观测口径 | Cloudflare GraphQL/AE 用量快照（线上已发生）+ 官方单价 + `fixedRatio` 估算外推（未来档位）；**模型/实验室口径，不是账单** |
| 样本量 / 窗口 | 7 天（2026-11-29→12-06 UTC），2,130 点击（模拟流量）；月化后 9,128.57 点击；三档为外推档位（1M = 109.5×、100M = 10,954× 当前月点击） |

## 2. 模型与输入

### 2.1 公式

```text
月用量_m       = 窗口用量_m × 30 / days
固定用量_m     = 月用量_m × fixedRatio_m           # bucket: fixed→1；variable→0；mixed→fixedRatio；未分类→0
变动/点击_m    = 月用量_m × (1 - fixedRatio_m) / 月点击
档位用量_m(T)  = 固定用量_m + 变动/点击_m × T
计费用量_m(T)  = max(0, 档位用量_m(T) - includedPerMonth_m)
固定计费_m     = max(0, 固定用量_m - includedPerMonth_m)   # 约定免费额度先冲抵固定，故固定计费在各档恒定
变动计费_m(T)  = 计费USD_m(T) - 固定计费_m
```

- 固定用量**平铺**（不随档位变化），变动用量按 `T / 基线月点击` 线性缩放；每档按**完整月** `includedPerMonth` 冲抵（不按天折算）。
- 免费额度「先冲抵固定、余额冲抵变动」只影响固定/变动归因，不改变总金额。
- 基线 `clicks` 缺失或为 0 时无法换算每点击变动量：全部用量按固定部分平铺，变动不投影（`variableUsdPerMillionClicks=null`）。
- 缺失 metric 不伪造为 0：写入 `missing` 并从成本中剔除。

### 2.2 S0 基线输入（7 天 → 月）与估算拆分

| metric | 7 天用量 | 月用量（×30/7） | fixedRatio（估算） | 固定用量/月 | 变动/点击 | 免费额度/月 |
|---|---:|---:|---:|---:|---:|---:|
| workerRequests | 40,270 | 172,585.71 | 0.10 | 17,258.57 | 17.02 | 10,000,000 |
| workerCpuMs | 365,670 | 1,567,157.14 | 0.10 | 156,715.71 | 154.51 | 30,000,000 |
| doRequests | 96,754 | 414,660.00 | 0.00 | 0 | 45.42 | 1,000,000 |
| doRowsRead | 220,956 | 946,954.29 | 0.00 | 0 | 103.74 | 25,000,000,000 |
| doRowsWritten | 35,718 | 153,077.14 | 0.00 | 0 | 16.77 | 50,000,000 |
| kvReads | 155,530 | 666,557.14 | 0.05 | 33,327.86 | 69.37 | 10,000,000 |
| kvWrites | 33,056 | 141,668.57 | 0.05 | 7,083.43 | 14.74 | 1,000,000 |
| d1RowsRead | 5,610,228 | 24,043,834.29 | 0.15 | 3,606,575.14 | 2,238.82 | 25,000,000,000 |
| d1RowsWritten | 34,998 | 149,991.43 | 0.00 | 0 | 16.43 | 50,000,000 |
| aeWrites | 2,130 | 9,128.57 | 0.00 | 0 | 1.00 | 10,000,000 |
| logsEvents | null | — | — | — | — | — |

> `fixedRatio` 取自 `ops/scripts/dev/cf-usage-pricing.mjs` 的 `CLASSIFICATION`（`mixed` 桶按 `fixedRatio` 拆、`variable` 桶为 0）；**全部是分析师估算值**，不是按 route/RPC 的实测。`logsEvents` 无法经 GraphQL 采集，记为 `null`，不进入成本。

## 3. 三档总览

| 档位（月点击） | 固定/月 | 变动/月 | 有效变动/$1M | 总计/月 | 固定占比 |
|---|---:|---:|---:|---:|---:|
| 1,000,000（1M） | $0.00 | $109.71 | $109.71 | **$109.71** | 0% |
| 10,000,000（10M） | $0.00 | $1,452.40 | $145.24 | **$1,452.40** | 0% |
| 100,000,000（100M） | $0.00 | $15,768.59 | $157.69 | **$15,768.59** | 0% |

| 成本结构项 | 数值 | 说明 |
|---|---:|---|
| 固定/月（计费） | $0.00 | 固定部分用量全部在免费额度内（`fixedUsdPerMonth`），各档恒定 |
| 固定/月（毛，冲抵前） | $0.06 | `grossFixedUsdPerMonth`；被免费额度吸收，不计入账单 |
| 变动/$1M（边际，不含额度） | $159.20 | `variableUsdPerMillionClicks`；有效变动/$1M 随档位从 $109.71 升到 $157.69，因固定额度被摊薄 |
| 首个击穿免费额度 | DO requests（1M/月）@ 22,015 点击/月 | `firstExhaustedInclusion`；**估算伪影待校准**（见 §6） |
| 三档总计 | $109.71 / $1,452.40 / $15,768.59 | 见上表；不含税费、R2/D1 存储与其他账户服务 |

**读法**：当前模拟流量（~9.1k 点击/月）全部落在免费额度内，所以「固定/月」与基线账单都是 $0；曲线的主要成本来自**变动用量突破免费额度**，且 KV writes（$5/M）与 KV reads（$0.5/M）是最大的两个单项（见 §5）。1M 档有效变动/$1M 明显低于边际 $159.20，是因为各 metric 的免费额度在低档位尚未用满。

## 4. 免费额度击穿点

「首个计费点击量/月」= 线性投影下该 metric 的用量首次严格超过 `includedPerMonth` 的整月点击量（`floor((included - 固定)/变动每点击) + 1`；若固定用量本身已超额度则记 0）。金额四舍五入到分，故真正产生 >$0.00 账单的点击量可能略高。

| metric | 免费额度/月 | 固定用量/月（估算） | 变动/点击（估算） | 首个计费点击量/月 | 1M 档 | 10M 档 | 100M 档 |
|---|---:|---:|---:|---:|:---:|:---:|:---:|
| doRequests | 1,000,000 | 0 | 45.42 | **22,015** | ✅ | ✅ | ✅ |
| kvWrites | 1,000,000 | 7,083.43 | 14.74 | **67,348** | ✅ | ✅ | ✅ |
| kvReads | 10,000,000 | 33,327.86 | 69.37 | **143,679** | ✅ | ✅ | ✅ |
| workerCpuMs | 30,000,000 | 156,715.71 | 154.51 | **193,150** | ✅ | ✅ | ✅ |
| workerRequests | 10,000,000 | 17,258.57 | 17.02 | **586,686** | ✅ | ✅ | ✅ |
| doRowsWritten | 50,000,000 | 0 | 16.77 | **2,981,690** | — | ✅ | ✅ |
| d1RowsWritten | 50,000,000 | 0 | 16.43 | **3,043,032** | — | ✅ | ✅ |
| aeWrites | 10,000,000 | 0 | 1.00 | **10,000,001** | — | — | ✅ |
| d1RowsRead | 25,000,000,000 | 3,606,575.14 | 2,238.82 | **11,164,969** | — | — | ✅ |
| doRowsRead | 25,000,000,000 | 0 | 103.74 | **240,998,208** | — | — | — |

> 按当前估算排序：`doRequests → kvWrites → kvReads → workerCpuMs → workerRequests → doRowsWritten → d1RowsWritten → aeWrites → d1RowsRead → doRowsRead`。`doRowsRead` 在 100M 档仍未击穿（用量约 10.37B < 25B 额度）。`logsEvents` 缺失，未计入。

## 5. 分 metric 三档金额明细（USD/月）

| metric | 1M 档 | 10M 档 | 100M 档 |
|---|---:|---:|---:|
| kvWrites | $68.75 | $732.20 | $7,366.68 |
| kvReads | $29.70 | $341.86 | $3,463.41 |
| doRowsWritten | $0.00 | $117.69 | $1,626.90 |
| d1RowsWritten | $0.00 | $114.31 | $1,593.10 |
| doRequests | $6.66 | $67.99 | $681.22 |
| workerRequests | $2.11 | $48.05 | $507.47 |
| workerCpuMs | $2.49 | $30.30 | $308.42 |
| d1RowsRead | $0.00 | $0.00 | $198.89 |
| aeWrites | $0.00 | $0.00 | $22.50 |
| doRowsRead | $0.00 | $0.00 | $0.00 |
| **合计** | **$109.71** | **$1,452.40** | **$15,768.59** |

> 每档固定/变动均为固定 $0.00 + 变动 = 合计；分项先按分四舍五入再累加，因此分项之和与合计一致（与 `costBreakdown` 记账方式一致）。`logsEvents` 缺失，未计入。

## 6. 假设与局限（必读）

1. **`fixedRatio` 是估算值，不是实测事实。** `CLASSIFICATION` 的固定占比是保守估算（`workerRequests` 0.10、`workerCpuMs` 0.10、`kvReads/kvWrites` 0.05、`d1RowsRead` 0.15、`logsEvents` 0.30；其余按变动），S0 基线是「按 metric 聚合」的平坦计数，无法拆出 route/RPC。要让曲线从估算变成实测，需按 `scriptRoute` / `request.url` 前缀（`/c`、`/api/postback`、`/api/report`、cron、alarm、`/api/admin/*`）补遥测后重新校准。
2. **「DO requests 最先击穿」很可能是估算伪影。** S0 的 96,754 次 DO 请求中，alarm 占绝对多数（M0 快照：133,474 次中 alarm 123,857 次）；alarm 是固定开销，但 `CLASSIFICATION.doRequests` 是 `variable`（fixedRatio=0），于是模型把它全部按点击线性放大，得到 22,015 点击/月即击穿。若按 alarm 固定开销校准，DO requests 击穿点会大幅后移，`variableUsdPerMillionClicks` 也会下降；次早的 KV writes（≈67,348）与 KV reads（≈143,679）更接近 D11 审计的原始判断。
3. **基线是模拟流量，且未在 2026-12-17 重采。** S0 仅 2,130 点击/7 天（~9.1k/月）；1M 档已是 109.5×、100M 档 10,954× 当前月点击，属于远距离线性外推，不建模阶跃变化（DO 分片扩容、KV 热键、D1 体积/索引、AE 采样与保留、D1 只读副本等）。
4. **线性外推假设**：固定用量平铺；变动用量与点击严格线性；每档按完整月免费额度冲抵（不按天折算）；不含一次性费用、税费、Enterprise 折扣、R2/D1 存储费、其他账户服务费和免费额度的现金价值。
5. **`logsEvents` 缺失**：Workers Logs 事件量无法经 GraphQL 采集（`logsEvents=null`），未计入成本；若后续计入（$0.6/M，20M 免费），实际成本会高于本表。
6. **单价时效**：官方单价检索于 2026-11-30（见 `cf-usage-pricing.mjs` 文件头）；报价或免费额度调整后必须同步更新 `PRICES` 并重新出表。
7. **不是账单**：本表是容量规划模型；实际账单以 Cloudflare 账单与 GraphQL 用量为准，且 `perMillionClicksUsd`/`variableUsdPerMillionClicks` 是边际口径、不等于当期应付。

## 7. 账户级预算告警与仓库侧护栏

### 7.1 账户级（Cloudflare 账户）

- **现状**：Cloudflare 账户已有启用中的自动创建预算告警 `billing_budget_alert`，阈值 **$10**；2026-12-17 核对确认，首次记录见 [`docs/evidence/2026-12-m1-release.md:52`](evidence/2026-12-m1-release.md)（「账户已有自动创建的总花费预算告警（`billing_budget_alert`，阈值 $10）」）。
- **机制**：Cloudflare 自 2026-06-15 起对符合条件的 Pay-as-you-go 账户默认创建 **$10 账户级**预算告警（官方公告与文档：<https://developers.cloudflare.com/billing/manage/budget-alerts/>、changelog `2026-06-15-budget-alerts-default-on`）。告警**仅邮件通知、信息性**，不封顶、不影响账户；按日计算（T+1 触发），每个账期触发一次；只统计 usage-based 产品，**不含** Workers Paid 月费等订阅费。可创建多个不同阈值的告警，系统会去重。
- **如何查看 / 修改（owner 操作）**：Cloudflare Dashboard → **Manage Account** → **Billing** → **Billable Usage** → **Budget alerts**（按钮旁计数显示已配置数量；可编辑阈值 / 增删告警）；或 **Notifications** → **Add** → **Budget Alert**。字段：Alert name、Description、Budget threshold (USD)、Email recipients。此配置在账户控制台，仓库与脚本无账户 billing 写权限，本次不改。
- **与曲线的差距（待 owner 决策）**：$10 是面向当前 ~$0 账单的默认值；按本表，1M 档月成本 $109.71、10M 档 $1,452.40、100M 档 $15,768.59。若业务进入 1M+ 档，$10 告警会在账期早期即触发，应改为分档阈值（如 $100 / $1,500）或新增多阈值告警，并确定通知渠道（邮件收件人；是否加 Webhook / 飞书）。**阈值与渠道由 owner 决定，本文件不擅自改账户配置。**

### 7.2 仓库侧（规划护栏，非账单门禁）

- `cf-usage-baseline.mjs` 输出新增 `projection`（三档投影）与 `budget`（护栏结果）。
- `--budget-usd N` 或环境变量 `CF_BUDGET_USD`：把每一档的 `totalUsd` 与阈值比较；**默认只告警**（stderr 打印首超档位与金额，exit 0）。加 `--budget-strict` 后，任一档超过阈值则 **exit 3**（仍先输出完整 JSON）。
- `budget` 对象：`configured`、`budgetUsd`、`strict`、`exceeded`、`firstExceededTier`、`tiers[{clicksPerMonth,totalUsd,overByUsd}]`；未配置时 `configured=false`，不影响 exit 0。
- 这是**规划模型护栏**（不是账单），与账户级 `billing_budget_alert`（真实累计用量）互补：前者在改架构/放量前评估档位成本，后者在真实花费越线时通知 owner。仓库侧默认不内置阈值（避免把未经 owner 确认的数字写死）；如需在巡检/CI 中使用，由调用方显式传 `--budget-usd`（例如 owner 确认的 10M 档阈值）。

## 8. 运行与复现

```bash
# 1) 只读采集 + 三档投影（需要 CLOUDFLARE_API_TOKEN，仅读权限；在仓库根执行，脚本读取 wrangler.jsonc）
node --use-env-proxy ops/scripts/dev/cf-usage-baseline.mjs --days 7

# 2) 预算护栏（默认只警告，exit 0）
node --use-env-proxy ops/scripts/dev/cf-usage-baseline.mjs --days 7 --budget-usd 1500

# 3) 严格模式：任一档超过预算则 exit 3
node --use-env-proxy ops/scripts/dev/cf-usage-baseline.mjs --days 7 --budget-usd 1500 --budget-strict

# 4) 环境变量形式（等价于 --budget-usd 1500）
CF_BUDGET_USD=1500 node --use-env-proxy ops/scripts/dev/cf-usage-baseline.mjs --days 7

# 5) 纯模型单测（无需凭据/网络）
node --test ops/scripts/dev/cf-usage-pricing.test.mjs
```

- 退出码：`0` 成功（`missing` 如实列出）、`1` 请求失败、`2` 参数非法、`3` `--budget-strict` 下投影超过预算。
- 输出字段：`window`、`usage`、`costs`（`unitCosts`）、`costBreakdown`（`costBreakdown`）、`projection`（`projectTiers`）、`budget`、`missing`、`sources`。
- 纯函数 API（`ops/scripts/dev/cf-usage-pricing.mjs`）：`projectTiers(usage, prices?, classification?, { tiers? })` 三档（可用 `tiers` 传任意点击量）；`projectMonthly(usage, multiplier, prices?, classification?)` 任意倍率单档；`budgetGuardrail(projection, budgetUsd)`；另有既有的 `unitCosts` / `costBreakdown`。
- **刷新曲线**：有新用量窗口时重跑 `cf-usage-baseline.mjs`（`--days 7` 或 `--days 30`），取输出 `usage`/`projection` 更新 §2–§5，并同步更新 §1 的证据四要素（基线、核对日期、口径、窗口/样本量）。若单价变化，先改 `PRICES` 并附官方引用，再重出表。
- 复现本表（S0 输入）：把 [`2026-12-06-cf-baseline-v2.md`](evidence/2026-12-06-cf-baseline-v2.md) §1 的 7 天用量（`days=7`、`clicks=2130`、`logsEvents=null`）传给 `projectTiers`，应得到 §3–§5 的数字。

## 9. 未覆盖项与待决策

| 项 | 状态 | 说明 |
|---|---|---|
| 账户预算告警阈值 / 渠道 | **待 owner 决策** | 现为默认自动创建的 $10；1M/10M 档下需重新定阈值（可多阈值）与收件人/渠道（邮件、Webhook、飞书）；仓库侧 `--budget-usd` 默认值同样待定 |
| `fixedRatio` 校准 | **待遥测** | 按 route/RPC 补遥测后替换 `CLASSIFICATION` 估算；重点校准 `doRequests` 的 alarm 固定开销、cron 降频（D11 F9）后的固定/变动占比 |
| `logsEvents` | **缺失** | GraphQL 不暴露；需 Observability 导出或 API，当前不计入成本 |
| 竞品定价对照（D11 F10 步骤 3） | **未包含** | 外部价格需 URL + 抓取日期；未核实前不写入对比，必要时标 `[未验证]` |
| 真实业务流量下的曲线 | **未验证** | S0 为模拟流量；真实流量放量后需重采并重出表 |
| 多地域 / 边缘差异对成本的影响 | **未建模** | 成本按账户级用量聚合，不区分地域；延迟与地域验收见 [`docs/acceptance-contract.md`](acceptance-contract.md) 与 [`2026-12-17-overseas-perf-400.md`](evidence/2026-12-17-overseas-perf-400.md) |

关联：父 Issue [#1185](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1185)（D11 [#1197](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1197)）；审计原文 [`docs/reviews/audit-2026-12-10/D11.md`](reviews/audit-2026-12-10/D11.md) F10；既有成本基线 [`2026-12-cf-baseline.md`](evidence/2026-12-cf-baseline.md)（M0）、[`2026-12-06-cf-baseline-v2.md`](evidence/2026-12-06-cf-baseline-v2.md)（S0）。
