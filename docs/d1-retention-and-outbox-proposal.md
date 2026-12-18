# D1 高增长表保留策略与出站队列演进方案（#663 C3 / C6）

本文档落地 `#663` 两个长期治理要求：**C3（高增长 D1 表保留策略与 dry-run 审计口径）** 与 **C6（轮询型出站队列改用 Cloudflare Queues 替代方案报告）**。

---

## 一、高增长 D1 表保留策略（#663 C3）

代码唯一真源：[src/lib/retention.ts](../src/lib/retention.ts)（`DEFAULT_RETENTION_DAYS` / `RETENTION_TABLE_DATE_COL` / auditRetentionDryRun() / 清理门禁常量）与
[src/lib/retention-purge.ts](../src/lib/retention-purge.ts)（`purgeRetention()` / 分批删除 / `retention_runs` 审计）。

| D1 表名 | 时间基准列 | 默认保留天数 | 用途说明 | 清理前置约束 |
|---|---|---:|---|---|
| `admin_logs` | `created_at` | 30 天 | 管理员操作、postback 出站与 Cron 对账审计日志 | 仅限运维批准后按时间窗口分批清理 |
| `conversion_click_context` | `captured_at` | 90 天 | 转化归因点击上下文快照 | 须晚于最长回传归因窗口 |
| `conversion_status_history` | `observed_at` | 180 天 | 转化状态变迁历史 | 保留 6 个月供财务/联盟对账 |
| `click_stats_hourly` | `hour_utc` | 365 天 | 小时级物化报表汇总（永久报表基座） | 保留满 1 个自然年 |

### 只读 Dry-Run 审计（已实现，零删除风险）
- `auditRetentionDryRun(db, { nowMs, retentionDays })` 仅执行 `SELECT COUNT(*) AS expired FROM <table> WHERE <dateColumn> < ?`，输出各表待清理行数与 `cutoffISO`。
- 每日 UTC **04:15** cron 槽（`src/cron.ts`，`*/5` 可命中；旧 04:17 在 `*/5` 下永不触发，见 #1185）运行只读审计并写
  `admin_logs(category=cron, action=retention_dry_run)`；**cron 只读、绝不自动 DELETE**（即使 `RETENTION_PURGE_MODE=apply`）。
- `GET /api/admin/maintenance/retention` 提供同一只读审计（权威边界不变：`/delete-stats` 仍 404、`D1_CLEARABLE=[]`）。

### 受控物理清理（#1185，默认关闭，代码已就绪、prod 未执行）
- **默认安全**：`RETENTION_PURGE_MODE` 未配置即 `off`（`wrangler.jsonc` 不写该变量）；`off` 时 `POST /api/admin/maintenance/retention/purge` 一律 403。
- 开启后：`mode` 缺省为 `dry_run`（只读、零写入、零审计）；`mode:"apply"` 必须**同时**满足：
  `RETENTION_PURGE_MODE=apply` + **administrator 角色**（维护写成员也不行）+ 非空 `approvalRef` + `confirm:"PURGE"`。
  门禁在 `retention.ts` 库层强制，路由只是映射 HTTP 状态。
- 白名单表与各自 cutoff 同 dry-run 口径；批量删除为有界 `DELETE ... LIMIT` 语义（rowid 表用 `rowid IN (SELECT ... LIMIT ?)`；
  `click_stats_hourly` 为 `WITHOUT ROWID` 表，按完整主键行值 `IN (SELECT ... LIMIT ?)` 删除）；单次请求受
  `batchSize`（默认 100，上限 500）、`maxBatches`（默认 20，上限 100）、`maxDurationMs`（默认 5s，上限 20s）限制；
  触顶返回 `truncated: true`，可重复触发续删（cutoff 幂等）。
- 审计：每次 apply 先写 `retention_runs(running)`（`migrations/0093_retention_purge.sql`）再删除，结束更新
  `completed/partial/failed`；完成后追加 `admin_logs(category=maintenance, action=retention_purge)`。
  `retention_runs` 不在清理白名单内，审计行不会被本清理器删除；`admin_logs` 审计行在删除之后写入，不会被同次清理自删。
- **强约束（`AGENTS.md` §6）**：生产执行 `apply` 属于删除远端数据，须逐次明确批准；本仓只交付代码/测试，不自动执行任何生产清理。
  另见 `migrations/0093_retention_purge.sql`（`conversion_click_context(captured_at)` 索引 + `retention_runs`）。

---

## 二、轮询型队列改用 Cloudflare Queues 替代方案（#663 C6，待用户批准执行）

### 1. 现状（旧方案）
- 入口：[src/cron.ts](../src/cron.ts) 由 `wrangler.jsonc` 的 `*/5 * * * *` 每 5 分钟触发一次（旧文误写「每分钟」），通过 `queueHasLiveWork(env.DB, ...)` 探测 `postback_outbox`（`pending`/`in_flight`）与 `conversion_context_jobs`（`pending`）后调用 `drainPostbackOutbox()` / `drainConversionContexts()`。
- 局限：空队列已通过 `LIMIT 1` 索引探测短路；但有活时端到端延迟受 **5 分钟 Cron 粒度**约束（平均 2.5 分钟、最坏 5 分钟）。

### 2. 目标方案（新方案：Cloudflare Queues）
- 在 `wrangler.jsonc` 增加 `queues.producers`（`POSTBACK_QUEUE`）与 `queues.consumers`（`max_batch_size=10`、`max_retries=5`、`dead_letter_queue`）。
- 转化入库事务成功后，保留 `postback_outbox` 作为 D1 幂等账本，同时 `env.POSTBACK_QUEUE.send({ outboxId })`（投递延迟从分钟级降至 **秒级**）；Cron 保留低频兜底对账扫描（每 5 分钟扫漏单）。

### 3. 迁移与回滚路径
- **前置条件**：用户明确批准修改 `wrangler.jsonc` 及在 Cloudflare Paid Plan 开通对应 Queue 资源。
- **灰度切换**：通过环境变量开关（如 `OUTBOX_DISPATCH_MODE=cron|queue`）控制写路径是否入队；消费者严格按 `outboxId` 在 D1 原子抢占 `in_flight` 租约，重复消费 100% 幂等。
- **一键回滚**：若 Queue 异常，只需将开关切回 `cron`（或移除 producer 调用），所有 `pending` 行仍留在 D1 `postback_outbox`，分钟级 Cron 无缝接管零丢单。

---

## 三、D1 周期 R2 备份与恢复演练（#1185 D5 F3 / D12）

独立于 Worker 的每日备份与恢复演练方案见 [ops/runbook/backup-restore-drill.md](../ops/runbook/backup-restore-drill.md)：
`ops/scripts/prod/d1-backup.mjs` + `.github/workflows/backup.yml`（每日 02:30 UTC，导出→SQLite 基线快照→gzip→sha256→
私有 R2 桶 `keitaro-d1-backups`）、`ops/scripts/prod/d1-restore-drill.mjs`（只导入 SCRATCH D1 并比对 migrations/行数/收入，fail-closed）。
不新增 Worker R2 binding；桶/token R2 权限/lifecycle 为 owner 账户级待办（首次真实备份与演练尚未执行，不得以本地注入测试冒充证据）。
