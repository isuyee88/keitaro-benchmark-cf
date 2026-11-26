# 入站参数与成本（Inbound Parameters & Cost）

面向投放运营：如何把流量来源 URL 上的参数（如 `t1…t10`、`cost`）记录进点击与转化，并在日志/报表中看到。

## 1. 入站别名映射

Campaign 的 **Parameters** 页提供入站别名编辑器，把来源 URL 的查询参数名映射到规范点击字段：

- 规范字段：`keyword`、`cost`、`currency`、`external_id`、`creative_id`、`ad_campaign_id`、`source`、`sub_id_1…sub_id_10`。
- 每个字段可配置多个入站名（逗号分隔，按优先级），第一个出现的参数生效（含空值）。
- 优先级：**Campaign 别名 > Source 别名 > 规范名 > 全局别名**。
- 规范名本身始终可用：`sub_id_1`（及 `subid`/`s1`）、`sub_id_2…10`（及 `s2…s10`）无需配置即可记录。

### T1…T10 一键预设

Campaign Parameters 页的 **“Map T1…T10”** 按钮把 `sub_id_1…sub_id_10` 的入站名依次设为 `t1…t10`：

- 只填充**缺失或为空**的 Sub ID 槽位；已配置的非空映射保持不变。
- 点击后需确认；保存 Campaign 后生效。
- Source 编辑器不提供该预设（避免跨来源默认映射撞名）。

配置示例（`campaigns.inbound_parameters`）：

```json
{ "sub_id_1": ["t1"], "sub_id_2": ["t2"], "cost": ["cost"] }
```

跟踪链接组件会显示“来源参数 → 规范字段”摘要（如 `t1 → Sub ID 1`）；未映射的参数标为 `not mapped`，提示去 Parameters 配置。

## 2. 成本（Cost AUTO）

- **Cost AUTO 开启**时，URL 中匹配 `cost` 别名的参数值覆盖该点击的静态成本。
- **关闭**时，使用 Campaign 的静态 Cost 与成本模型（cpc/cpa/fixed 原值；cpm 除以 1000）。
- **新建 Campaign 默认开启 Cost AUTO**；存量 Campaign 不改变，可在 Parameters 页手动开关。
- 成本按全局报表币种记录；`bots.skipBotCost` 开启时已判定 Bot 的点击成本计 0。

## 3. 日志与报表显示

- 点击日志默认列包含 **Sub ID 1** 与 **Cost**（替换了原先两个恒为 `—` 的占位列）。
- 点击/转化明细可展开全部 **Sub ID 1–10** 列。
- 创建报表当前支持按 **Sub ID 1–5** 分组/筛选；Sub ID 6–10 已入库并在明细可见，报表聚合在后续 AE v7 批次开放。
- 列偏好从 `clicklog.columns.v2` 自动迁移到 `v3`：保留已选列并追加 Sub ID 1 与 Cost，不重置自定义顺序。

## 4. 验证

- 单测：`web/src/lib/inbound-parameters-form.test.ts`（预设）、`web/src/lib/source-tracking-params.test.ts`（映射摘要）、`src/routes/admin.test.ts`（Cost AUTO 默认）。
- E2E：`e2e/campaign-inbound-params.spec.ts`（预设填充与保存）、`e2e/click-log.spec.ts`（默认列）。
- 生产探针：对已配置 `t1…t10` 的 Campaign 发一次真实点击，AE `blob20.subIds` 应含十项、`double2` 为传入成本。