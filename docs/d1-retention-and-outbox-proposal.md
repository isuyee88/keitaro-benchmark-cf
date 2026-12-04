# D1 高增长表保留策略与出站队列演进方案（#663 C3 / C6）

本文档落地 `#663` 两个长期治理要求：**C3（高增长 D1 表保留策略与 dry-run 审计口径）** 与 **C6（轮询型出站队列改用 Cloudflare Queues 替代方案报告）**。

---

## 一、高增长 D1 表保留策略（#663 C3）

代码唯一真源：[src/lib/retention.ts](../src/lib/retention.ts)（`DEFAULT_RETENTION_DAYS` / `RETENTION_TABLE_DATE_COL` / `auditRetentionDryRun()`）。

| D1 表名 | 时间基准列 | 默认保留天数 | 用途说明 | 清理前置约束 |
|---|---|---:|---|---|
| `admin_logs` | `created_at` | 30 天 | 管理员操作、postback 出站与 Cron 对账审计日志 | 仅限运维批准后按时间窗口分批清理 |
| `conversion_click_context` | `captured_at` | 90 天 | 转化归因点击上下文快照 | 须晚于最长回传归因窗口 |
| `conversion_status_history` | `observed_at` | 180 天 | 转化状态变迁历史 | 保留 6 个月供财务/联盟对账 |
| `click_stats_hourly` | `hour_utc` | 365 天 | 小时级物化报表汇总（永久报表基座） | 保留满 1 个自然年 |

### 只读 Dry-Run 审计（已实现，零删除风险）
- `auditRetentionDryRun(db, { nowMs, retentionDays })` 仅执行 `SELECT COUNT(*) AS expired FROM <table> WHERE <dateColumn> < ?`，输出各表待清理行数与 `cutoffISO`。
- **强约束（`AGENTS.md`）**：任何自动 `DELETE` / `purge` 生产数据的调度逻辑，在未取得用户明确书面批准前均**不得**自动运行。

---

## 二、轮询型队列改用 Cloudflare Queues 替代方案（#663 C6，待用户批准执行）

### 1. 现状（旧方案）
- 入口：[src/cron.ts](../src/cron.ts) 每分钟触发一次，通过 `queueHasLiveWork(env.DB, ...)` 探测 `postback_outbox`（`pending`/`in_flight`）与 `conversion_context_jobs`（`pending`）后调用 `drainPostbackOutbox()` / `drainConversionContexts()`。
- 局限：空队列已通过 `LIMIT 1` 索引探测短路；但有活时端到端延迟受 **1 分钟 Cron 粒度**约束（平均 30s、最坏 60s）。

### 2. 目标方案（新方案：Cloudflare Queues）
- 在 `wrangler.jsonc` 增加 `queues.producers`（`POSTBACK_QUEUE`）与 `queues.consumers`（`max_batch_size=10`、`max_retries=5`、`dead_letter_queue`）。
- 转化入库事务成功后，保留 `postback_outbox` 作为 D1 幂等账本，同时 `env.POSTBACK_QUEUE.send({ outboxId })`（投递延迟从分钟级降至 **秒级**）；Cron 保留低频兜底对账扫描（每 5 分钟扫漏单）。

### 3. 迁移与回滚路径
- **前置条件**：用户明确批准修改 `wrangler.jsonc` 及在 Cloudflare Paid Plan 开通对应 Queue 资源。
- **灰度切换**：通过环境变量开关（如 `OUTBOX_DISPATCH_MODE=cron|queue`）控制写路径是否入队；消费者严格按 `outboxId` 在 D1 原子抢占 `in_flight` 租约，重复消费 100% 幂等。
- **一键回滚**：若 Queue 异常，只需将开关切回 `cron`（或移除 producer 调用），所有 `pending` 行仍留在 D1 `postback_outbox`，分钟级 Cron 无缝接管零丢单。
