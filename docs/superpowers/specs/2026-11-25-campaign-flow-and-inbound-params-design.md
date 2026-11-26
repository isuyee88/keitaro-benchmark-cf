# Campaign 入站参数、成本与共享 Flow 模型设计

- 日期：2026-11-25
- 状态：待用户批准
- 关联：Issue #572（短 subid 归因修复，已实现待发布）；本设计另开实施 Issue
- 对标依据：docs.keitaro.io `campaigns-and-streams/campaign-parameters.html`、`campaigns-and-streams/streams.html`（2026-11-25 抓取）

## 1. 意图

用户反馈三件事：

1. Campaign URL 传入 `T1…T10` 与成本后“没有被记录”；
2. 从 Campaign 编辑 Flow 后跳回 `/flows`，而菜单里没有 Flows 页面；
3. 新建 Flow 时没有 Campaign 上下文，事后要手动挂；多个 Campaign 需要复用同一套 Bot/代理路由逻辑。

第 3 项用户明确裁决：**Flow 不是 Campaign 的私有对象，而是可被任意 Campaign 引用的共享路由/过滤逻辑；修改一次，所有引用 Campaign 保存即生效**。这偏离 Keitaro 的 campaign-owned Flow + Favourite 克隆模型，是有意的产品选择（理由：Bot/代理类逻辑需要单一事实源）。本设计同时修正入站参数链路与 Flow 编辑上下文。

## 2. 已核实的事实（生产证据，2026-11-25）

| 事实 | 证据 |
|---|---|
| canonical `sub_id_1..10` + `cost=1.23` 全链路可记录 | `/c/40?sub_id_1=T1…sub_id_10=T10&cost=1.23` → AE `blob13=T1`、`blob14–18=T1–T5`、`blob20.subIds=[T1…T10]`、`double2=1.23` |
| `t1..t10` 未配置别名时不记录 | 同 URL 改传 `t1…t10` → 10 个 Sub ID 全空；`cost=2.50` 仍记录 |
| 生产真实流量没有 Sub ID | campaign 41：380 clicks，`with_sub1=0`；campaign 41 `cost_auto=0`，URL cost 被忽略 |
| 展示缺口 | 点击日志默认 19 列不含 Sub ID/Cost；报表维度只有 Sub ID 1–5；点击/转化明细支持 1–10 |
| Flow 返回错误页 | `EntityEditor` 保存/取消统一 `navigate(config.path)` → `/flows`；`/flows` 不在菜单 |
| 现有 Flow 单 Campaign 归属 | `flows.campaign_id` 单值；KV 快照 `flows:<campaignId>` 按 campaign 构建，`flow_cap` 已按 campaign 分片 |
| AE SQL 能力 | 实测无 JSON/split/regex 函数；Sub ID 6–10 仅在 `blob20` JSON，无法直接报表聚合 |

Keitaro 规则（官方文档）：Campaign parameters 是“名称/参数/Token”映射表，`cost` 仅在 **Cost AUTO** 勾选时接受来源值；`sub_id_1..30` 可改名；Flow 属 Campaign，Favourite 跨 Campaign 共享但插入时克隆。**共享 Flow 引用是本设计对 Keitaro 的刻意偏离**。

## 3. 目标 / 非目标

**目标**

- 配置一次 `T1…T10 → Sub ID 1…10`，之后所有点击自动记录；新建 Campaign 默认 Cost AUTO=ON。
- 点击日志默认可看到 Sub ID 1 与 Cost；明细展示 Sub ID 1–10；报表先 1–5、后续 6–10。
- Flow 成为独立的共享对象：一次编辑，所有引用 Campaign 下次点击即生效；Campaign 只持有引用与 per-campaign 参数。
- Campaign 内创建/编辑 Flow 不离开上下文；`/flows` 成为一级菜单页面。
- 删除 `/flows/new` 的“无 Campaign 也能建、事后手挂”歧义：Flow 创建不再需要 Campaign，挂载是独立的显式动作。

**非目标**

- 不做 Flow 的版本化发布/灰度（用户选择“保存即全量生效”）。
- 不把 Sub ID 扩到 30（现行契约 10；扩槽另立 Issue）。
- 不做每点击 D1 写入；点击仍只进 AE。
- 不改 postback、转化归因与出站短 subid 语义。

**反目标**

- 全局默认映射 `t1..t10` 造成跨来源撞名。
- 编辑共享 Flow 时无影响面提示、无审计。
- 把 per-campaign 的 weight/position/state/default 留在 Flow 上，导致一个 Campaign 的调整污染全部引用。
- 为报表 6–10 静默丢弃现有可查询字段而不说明。

## 4. 约束

- AE：每条最多 20 blobs / 20 doubles，blobs 合计 16 KB；当前 20 个 blob 已全部占用；AE SQL 仅支持有限聚合/表达式。
- 点击热路径不得新增同步阻塞；管理端 Flow 保存不在热路径。
- D1 expand-only 迁移；不删旧列/旧表。
- 现有运行时快照 `flows:<campaignId>` 与发布队列 `flow_campaign_publications` 必须复用，不能另起一套缓存。
- `flow_cap` 已是 campaign 级语义（UniqueShard 按 campaignId 分片、按 flowId 计数），共享 Flow 后保持不变。

## 5. 方案选择（用户已裁决）

| 决策 | 选择 | 理由 |
|---|---|---|
| Sub ID/成本链路 | 全链路打通，分两批 | 记录与展示先闭环；6–10 报表需 AE 迁移 |
| Cost AUTO 默认 | 新建 Campaign 默认开启 | 避免新用户传 cost 不生效；存量不改 |
| Flow 共享范围 | **整个 Flow 共享**（过滤 + Landing/Offer 动作） | 单一事实源，Bot/代理逻辑改一处全生效 |
| 生效时机 | **保存即全量生效** | 用户明确选择；用影响面提示与审计降低误改风险 |
| Flow 编辑 | **全功能弹层**（从 Campaign 打开）+ 全局 Flows 页 | 保留上下文的成本最低；不砍 Schema 导入导出/Monitoring/进度 |
| Flow 归属 | Flow 独立；Campaign 通过关联表引用 | 多对多；per-campaign 参数放关联行 |
| 新建 Flow | 全局创建，挂载独立动作 | 消除“创建时必须选 Campaign”的歧义 |

被否方案：

- Keitaro 式 campaign-owned + Favourite 克隆：用户明确要求共享引用，不采用。
- 只共享过滤规则、动作各自配：用户选择整个 Flow 共享。
- 模板快照/手动同步：用户选择保存即全量生效。

## 6. 详细设计

### 6.1 批次 B1：入站参数与成本记录闭环

**6.1.1 Campaign Parameters 编辑器**

- `InboundParametersEditor` 在 Campaign 场景改为两个分区：
  - **Sub IDs（1–10）**：每行 `Sub ID N` + 入站参数名（逗号分隔、按优先级）；
  - **其他参数**：keyword/cost/currency/external_id/creative_id/ad_campaign_id/source。
- 增加一键预设 **“Map T1…T10”**：把 `sub_id_1..10` 的入站名依次设为 `t1..t10`；不覆盖已填值，需二次确认。
- Source 编辑器继续使用现有通用别名列表，不出现 Sub ID 预设（避免跨来源默认映射）。
- 存储格式不变：`campaigns.inbound_parameters`（`{"sub_id_1":["t1"],…}`）；服务端 `parseInboundAliases` 不改。

**6.1.2 Cost AUTO**

- 新建 Campaign 默认 `cost_auto=1`；存量行不迁移。
- Parameters 页显式勾选 + 说明：“开启后 URL `cost` 才覆盖静态成本；关闭时使用静态成本/模型”。
- 现有 General tab 的 `cost_auto` 字段迁到 Parameters tab（同一字段，不新增列）。

**6.1.3 默认列与报表**

- 点击日志默认 19 列：移除两个恒为 `—` 的占位列 `networkId`、`connection`，加入 `subId1`、`cost`（仍为 19 列）。
- `localStorage` 列配置从 `clicklog.columns.v2` 迁移到 `v3`：保留用户已选列，追加缺失的 `subId1`/`cost`（而非重置）。
- 报表第一批维持 Sub ID 1–5；明细/转化日志展示 1–10（现状）。

**6.1.4 跟踪链接**

- `CampaignTrackingLink` 已按 Source `api_config` 追加参数；新增只读摘要“来源参数 → 映射字段”（如 `t1 → Sub ID 1`），未映射参数提示去 Parameters。
- 不改变链接生成算法；编辑器不跨对象读 Source（摘要由已加载的 Source 数据在链接组件内生成）。

### 6.2 批次 B2：共享 Flow 模型与生命周期

#### 6.2.1 数据模型

新增 `campaign_flows`（expand-only）：

| 列 | 类型 | 语义 |
|---|---|---|
| `campaign_id` | TEXT NOT NULL | Campaign 引用 |
| `flow_id` | TEXT NOT NULL | 共享 Flow |
| `weight` | INTEGER NOT NULL DEFAULT 100 | **per-campaign** 轮换权重 |
| `position` | INTEGER NOT NULL DEFAULT 0 | **per-campaign** 排序位 |
| `is_default` | INTEGER NOT NULL DEFAULT 0 | 0 Regular / 1 Default / 2 Forced（**per-campaign** 唯一） |
| `state` | TEXT NOT NULL DEFAULT 'active' | per-campaign 启用/停用 |
| `collect_clicks` | INTEGER NOT NULL DEFAULT 1 | per-campaign 采集开关 |
| `created_at` / `updated_at` | TEXT | 审计 |

- 主键 `(campaign_id, flow_id)`；索引 `(flow_id)` 供失效与影响面查询。
- 部分唯一索引保证每个 Campaign 最多一个 Default、一个 Forced。
- `flows.campaign_id` **保留但废弃**：存量回填到 `campaign_flows` 后不再作为运行时来源；新 Flow 写 NULL。回滚期旧读路径仍可用。

**字段归属**

- Flow 级（共享）：name、filters、landing_offer_mode、schema_type、offer_selection、direct_url/action、schema rows、landing/offer pools、custom_bot_ua_patterns、monitoring tasks、notes、archived_at、全局 `state`（总开关）。
- 关联级（per campaign）：weight、position、is_default、state、collect_clicks。
- 生效判定：`flow.state='active' AND association.state='active'`；任一不满足则不参与该 Campaign 的点击决策。

**新建/挂载/归档**

- 新建 Flow 不要求 Campaign；可在无引用状态保存为共享对象。
- 挂载 = 插入关联行，默认 `weight=100 / position=next / Regular / active / collect=1`；一个请求可批量挂多个 Campaign。
- 归档 Flow 若仍有关联：默认 **409 + 引用 Campaign 列表**；需显式“全部解除并归档”后执行，操作写 admin log。
- 解除挂载只删关联行，不删 Flow。

#### 6.2.2 迁移

1. 创建 `campaign_flows` 与索引。
2. 回填：`INSERT ... SELECT campaign_id, id, weight, position, is_default, state, collect_clicks FROM flows WHERE campaign_id IS NOT NULL`。
3. 冲突处理：同一 Campaign 多个 Default/Forced 时保留最新 `updated_at`，其余降为 Regular，并写迁移日志（不静默）。
4. 运行时双读过渡：快照构建优先读关联表；若 Flow 无任何关联但 `campaign_id` 非空，回退旧列（只对回填前的短窗口有效）。
5. 回滚：代码回退到 `campaign_id` 路径；存量行为不变。**回滚会丢失共享模型下新建（campaign_id=NULL）Flow 的路由**；回滚前必须冻结共享创建或把每个共享 Flow 指定一个主 Campaign。

#### 6.2.3 运行时与缓存

- 快照构建（`writeCampaignFlowSnapshot`）：`campaign_flows cf JOIN flows f`，用关联字段覆盖 `weight/position/is_default/state/collect_clicks`；`FlowConfig.campaignId` 取快照的 Campaign。
- 实时回退（无 KV）：`live-config-cache` 的 D1 查询同样改 JOIN。
- 发布队列复用 `flow_campaign_publications`：
  - `flows` 的 insert/revision/delete 与子表（rows/pools）变更 → 入队**所有引用 Campaign**；
  - `campaign_flows` 的 insert/update/delete → 入队该 Campaign。
  - 触发器用 `INSERT ... SELECT campaign_id FROM campaign_flows WHERE flow_id=NEW.id ON CONFLICT DO UPDATE generation+1` 实现；旧 `flow_publication_*` 触发器按回滚期兼容保留 `NEW.campaign_id` 分支。
- 保存 Flow 时同步发布发起方 Campaign（若已挂载）并展示“将影响 N 个 Campaign”；其余引用由队列在 Cron/下一次写入时推进，失败可重试。
- `flow_cap` 保持 campaign 分片 + flowId 计数，语义不变。
- `prepareSourceCampaignRoutes` 等“按 Campaign 生成路由”的副作用必须对每个引用 Campaign 执行；设计上作为发布队列的一部分，不阻塞保存响应。

#### 6.2.4 管理端 UI

- 侧边栏新增 **Flows** 一级菜单（共享对象需要全局入口；与 Keitaro 的差异来自模型差异）。
- Flows 页：全局列表 + 新建（不要求 Campaign）+ 编辑 + 归档（引用保护）+ 每行显示“Used by N campaigns”。
- Campaign 编辑器右栏：
  - **Attach Flow**：搜索/多选已有 Flow（含 Favourite 快捷区）；
  - **Create & attach**：全局创建后立即挂载当前 Campaign；
  - 关联行内编辑 per-campaign 的 weight/position/type/state/collect clicks；
  - Detach 仅解除引用。
- 从 Campaign 点 Edit：以**全功能弹层**打开共享 Flow 编辑器（复用全局编辑器的同一组件，含 Schema 导入导出、Monitoring、进度、Favourite），保存/关闭回到当前 Campaign；保存前显示影响面确认。
- `/flows/:id` 深链保留为全局编辑页；`/flows/new` 创建全局 Flow；不再从 Campaign 跳整页。
- Favourite 变为“Attach 选择器的书签”，不再承担共用语义；Clone 生成独立副本。

### 6.3 批次 B3：AE v7 —— Sub ID 6–10 可报表

**问题**：AE SQL 不能解析 `blob20` 内的 `subIds[5..9]`；要支持报表分组/筛选，必须写入独立 blob。

**候选槽位重排（B3 设计评审定稿）**

| 槽位 | 现状 | 候选 v7 | 代价 |
|---|---|---|---|
| b10 | isBot | sub6 | isBot 移到 `double4`，查询按 `double8>=7` 版本门控 |
| b12 | 精确 ts | sub7 | 明细改用 AE `timestamp`（秒级）；毫秒精度移入 JSON |
| b13 | legacy subId | sub8 | legacy 过滤/列改读 b14（与写端同源，已验证等价） |
| b19 | requestContext JSON | sub9 | 合并进 b20 JSON；SQL 本就不能查 JSON |
| b20 | context JSON | sub10 + 合并 JSON | 受 16 KB 总预算约束 |
| b11 | referrer | referrer（保留） | 保留筛选；代价是 5 个槽位已满，无额外余量 |

备选：牺牲 referrer 的 SQL 筛选换槽位；或第二 AE 数据集存明细（写放大）。B3 设计必须显式选择并给出回滚。

**兼容**：`schemaVersion` 双读；旧行不回填；写端版本开关可回 v6；读端双版本至少保留 7 天；报表新增 subId6..10；D1 rollup 不扩。

## 7. 接口与数据变更

- `campaigns.inbound_parameters`：格式不变；新建 Campaign 默认 `cost_auto=1`。
- 新增 `campaign_flows` 表与索引；`flows.campaign_id` 废弃但保留。
- Flow API：
  - `POST /api/admin/flows` 不要求 `campaign_id`；
  - 新增 `POST /api/admin/flows/:id/attach`（body: campaign_ids[]，默认关联参数）与 `DELETE /api/admin/flows/:id/attach/:campaignId`；
  - 新增 `PATCH /api/admin/flows/:id/attach/:campaignId`（weight/position/is_default/state/collect_clicks）；
  - `GET /api/admin/flows?campaign_id=` 改为关联查询；
  - 归档 Flow 被引用 → 409 列表，除非显式 detach-all。
- 前端路由：`/flows` 一级菜单；`/flows/:id` 全局编辑；`/flows/new` 全局创建；Campaign 内使用全功能弹层。
- B3：AE schemaVersion 7；点击明细/报表/筛选读模型双版本。

## 8. 验收与度量

**B1**

- 单测：`parseInboundAliases` 接受 `{"sub_id_1":["t1"],…}`；新建 Campaign 默认 `cost_auto=1`；点击日志默认列包含 `subId1`、`cost`；localStorage v2→v3 迁移保留旧列并追加新列。
- 生产/本地远程：映射后 `t1..t10&cost=…` 点击 → AE 十项 Sub ID 全有值、`double2=cost`；Click log 默认视图可见。
- 回归：lint/typecheck/全量单测绿；postback 不受影响。

**B2**

- 迁移：每个存量 Flow 恰好一条关联，点击路由决策与迁移前逐项一致（golden corpus）。
- 共享生效：Flow A 挂 Campaign 1/2；改 Flow A 的过滤/动作并保存 → 两个 Campaign 的快照都更新，下一次点击按新逻辑；只改 Campaign 1 的 weight/state → Campaign 2 不受影响。
- 唯一性：同一 Campaign 不能有两个 Default/Forced（迁移冲突按规则降级并留日志）。
- 归档：被引用时 409 并列出 Campaign；detach-all 后归档成功。
- 点击热路径：快照读取路径无额外 RPC；p95 不劣化。
- E2E：Campaign 内 Edit 打开全功能弹层，保存/关闭回 Campaign；`/flows` 菜单可用；Attach/Detach/Clone/Favourite 全链路。
- 回滚演练：切回 `campaign_id` 路径，存量 Flow 路由不变；共享新建 Flow 的处置按 runbook 执行。

**B3**

- 新点击写 v7；报表按 Sub ID 6–10 分组/筛选与明细一致；v6 旧行口径不变；bots/唯一性/成本回归；混合版本报表一致；点击 p95 不劣化。

**通用门槛**：每批独立 review（APPROVED）与发布；`node ops/run.mjs deploy prod --yes`；禁止裸 `wrangler deploy`。

## 9. 里程碑与回滚

| 批次 | 交付物 | 继续/终止判据 |
|---|---|---|
| B1 | 参数映射 UX、Cost AUTO 默认、默认列 | 生产十项 Sub ID + 成本可见；无回归 |
| B2a | `campaign_flows`、迁移、运行时 JOIN、发布触发器、Attach API | 迁移 parity 通过；双 Campaign 共享生效；可回滚 |
| B2b | Flows 一级页、Attach/Detach UI、全功能弹层、影响面提示/审计 | E2E 全绿；无“无 Campaign 新建”歧义 |
| B3 | AE v7 + 报表 6–10 | 混合版本报表一致；p95 不劣化；否则回滚写端 |

回滚：B1/B2b 代码回退；B2a 回退到 `campaign_id` 读路径（共享新建 Flow 需 runbook 处置）；B3 写端开关回 v6，读端双版本。

## 10. 留给实施者

- B2a 迁移冲突的具体 SQL 与日志格式。
- 发布队列 fan-out 的批大小、Cron 频率与重试策略（复用现有 drain）。
- 全功能弹层是抽共享组件还是复用 `EntityEditor` 的 Flow 表单（取决于状态耦合）。
- B3 槽位取舍在 B3 设计评审定稿。
- 文案/i18n key 命名。