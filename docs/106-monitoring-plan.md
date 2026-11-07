# #106 Flow Monitoring 任务引擎规划（S1 任务 CRUD + 手动 Run / S2 Cron 消费）

日期：2026-11-07｜状态：规划中（待 S1 实施）｜Issue：#106（P2，area/click-path + area/parity）
依据：issue #106 正文（对标 docs.keitaro.io flow-monitoring + 截图 Monitoring tab）、0016 `flows.monitoring` 骨架、#50 Cron+手动双入口先例、`src/cron.ts` 现网调度

## 需求澄清（§11 结合子 + 自问自答）

**结合子命中**：技术轴 = 后端（新表 + 条件求值 + action 执行 + Cron 调度）+ 前端（Monitoring tab 任务行 CRUD）+ 平台基建（**Cron 触发频率红线**）；业务轴 = Offer/投流（落地页宕机自动停 flow、换 URL——直接影响投放止损）。
**为什么现在提**：#73 关闭时 Monitoring tab 以空态骨架挂账；#104 三期（S1/S2/S3）已把 flow schema 补齐，Monitoring 的 action 目标（Disable flow / Replace direct_url）现在**才有落点**——S2 的 `Replace to` 依赖 #104-S2 的 `direct_url` 列，S3 已合并具备前提。

自答澄清（歧义 → 结论）：

| # | 歧义 | 结论 |
|---|---|---|
| 1 | **interval ≥1 分钟 vs 现网 cron 每小时**（`crons: ["7 * * * *"]`）？ | **本期最关键约束**。免费档 Cron 唯一落点原则（#50 已确立）不允许随意加第二条高频 crons。S1 只做**手动 Run**（不依赖调度频率，立即可交付且有完整价值）；S2 的自动巡检需先决策频率方案（见下「待用户确认」）。**不得**未经确认就把 crons 改成 `* * * * *`——那会同时把 rollup 与 domain-check 拖到每分钟执行，成本与语义都变。 |
| 2 | 任务与 flow 的关系？ | 一 flow 多任务（`monitoring_tasks.flow_id`），随 flow 归档级联失效；快照不带 tasks（点击热路径不感知监控） |
| 3 | `flows.monitoring` 标量布尔怎么办？ | 保留为「该 flow 是否启用监控」总开关（UI 语义），任务表挂在它下面；不迁移、不删除（避免无谓 expand-only 风险） |
| 4 | Target「Landing pages / Offers」如何取 URL？ | 存 `target_type` + `target_id`，运行时按 id 解析出 URL（landing→其域名/路径、offer→`offers.url`）；避免存快照 URL 导致源对象改 URL 后监控失效 |
| 5 | Condition 求值口径？ | `url_is_down` = fetch 异常或 5xx；`contains` / `not_contains` = 响应体（截断上限内）文本包含判定；`always` = 恒真（用于纯 webhook 触发） |
| 6 | Action `Replace to` 改什么？ | 改 flow 的 `direct_url`（#104-S2 列）——**这是 #104 前置的意义**；若 flow 无 direct_url 则记 last_result 失败并留日志（不静默改 offer） |
| 7 | Action `Disable flow` 的可见性？ | 落 `flows.state='inactive'` 后**必须重建 KV 快照**（复用 `syncCampaignFlows`），否则点击侧仍参与分流——对齐验收标准「即时不参与」 |
| 8 | 手动 Run 与 Cron 的关系？ | 同一执行函数 `runMonitoringTask(env, task)`，两个入口（#50 同款双入口模式）：手动 route 与 S2 cron 各自调用 |
| 9 | 运行历史存哪？ | 任务表带 `last_run_at`/`last_result`（S1 最小）；**历史明细**（多条记录）是否要独立表，取决于「运行历史指示器」的深度要求 → 见「待用户确认」 |

## 分期与验收（验收口径直接引 issue #106）

### S1 任务 CRUD + 手动 Run（可独立交付）

- 迁移 0028（expand-only）：`monitoring_tasks(id INTEGER PK AI, flow_id INTEGER NOT NULL, target_type TEXT NOT NULL, target_id TEXT, condition_type TEXT NOT NULL, condition_value TEXT, action_type TEXT NOT NULL, action_value TEXT, interval_minutes INTEGER NOT NULL DEFAULT 15, state TEXT NOT NULL DEFAULT 'active', last_run_at TEXT, last_result TEXT, created_at, updated_at)`；索引 `idx_mt_flow(flow_id)`、`idx_mt_due(state, last_run_at)`（S2 用）
- 后端：entities.ts 任务 schema（enum 校验四要素）；admin.ts 任务子路由 CRUD（挂在 flow 下或独立 `monitoring_tasks` 对象——实现时定，倾向前者以贴合 flow 归属语义）；`src/lib/monitoring.ts` 执行器 + 条件求值（单测覆盖三条件 × fetch 桩）
- 前端：Monitoring tab 任务行 CRUD + 「Run now」按钮 + last_result 指示器（替换现空态）
- **验收**：任务 CRUD e2e；手动 Run 在「目标 URL 200 / 超时 / 含关键词」三场景各自产出正确 `last_result`（单测 + route 测试）

### S2 Cron 消费（依赖 S1 + 频率决策）

- 到期任务筛选（`state='active' AND (last_run_at IS NULL OR last_run_at + interval_minutes <= now)`）+ 执行 + 落库
- Action 三类执行：Disable flow（state + 快照重建）、Replace to（direct_url + 快照重建）、Webhook POST
- **验收**：cron 实测 interval 到期自动执行；Disable flow 后点击侧立即不参与（KV 快照同步，e2e 断言）

## 验收与度量（§12）

| 指标 | 阈值 | 测试脚本/命令 | 测量方法 |
|---|---|---|---|
| 三条件求值正确性 | 100% 用例通过 | `npx vitest run src/lib/monitoring.test.ts` | fetch 桩构造 200/超时/含词/不含词四类响应 |
| Disable flow 即时生效 | 快照无该 flow 且点击 302 到备选 | `npx vitest run src/routes/click.test.ts -t monitoring` | 执行 action 后读 `flows:<campaignId>` 快照断言 |
| 任务 CRUD 闭环 | e2e 绿 | `npx playwright test e2e/object-flows.spec.ts --grep 106` | 建任务 → 刷新回读 → 删除 |
| 到期筛选正确 | 单测绿 | `npx vitest run src/lib/monitoring.test.ts -t due` | 构造 last_run_at 边界（未到期/刚好到期/超期） |

## 待用户确认问题清单（§11：自答不了的不靠猜）

1. **S2 自动巡检频率方案**（阻塞 S2，不阻塞 S1）：
   - A) 维持每小时 cron：把到期任务以「小时」粒度批量执行，`interval_minutes` 语义降级为「≥60 分钟生效」——**低成本、无红线风险**，但与 Keitaro「≥1 分钟」有差距
   - B) 新增每分钟 cron：`* * * * *` 并让 rollup/domain-check 内部按小时自守卫（成本上升、需重估）——对齐 Keitaro 但触碰 #50 唯一落点原则
   - C) 引入 Durable Object / Queues 承载高频调度（`wrangler.jsonc` 加 DO 绑定）——最贴近生产级，工作量最大
   - **倾向 A**（S2 先交付可用价值），B/C 另立 Issue 评估；但需用户确认降级是否可接受
2. **运行历史深度**：仅 `last_run_at`/`last_result` 单条（S1 最小），还是需要独立历史表 + 列表 UI（对齐「运行历史指示器」）？
3. **Target 类型范围**：issue 列了 URL/Landing/Offer/Alternative URL 四类，本期是否全做，还是先做 URL + Offer（覆盖主要止损场景）？

## 风险与依赖

- **前置已满足**：`direct_url`（#104-S2，已上生产）、`flows.state`、`syncCampaignFlows` 快照重建、#50 双入口模式
- **风险**：S2 频率决策未定 → 先交付 S1，S2 待确认；监控 fetch 会对目标站点产生周期性请求（第三方可见性），需在文档注明行为
- **红线**：不得未经评估改动 `crons`（影响 rollup 与 domain-check）；执行器失败不得抛断 cron 主流程（沿 #50「探测失败不抛」）
