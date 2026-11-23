# 0057 users 对账计划（2026-11-23）

## 实测 [M]
- `d1-drift-check.mjs` exit 0：远端已登记 57 条（最新 0056），待执行 0057–0061。
- `expand-only-guard.mjs` exit 1：0057 未登记但 `users` 已存在。
- 远端 `sqlite_master` 中 `users` 的 `CREATE TABLE` 文本与 `migrations/0057_users_roles.sql` 逐字一致；有 1 行数据；唯一索引 `sqlite_autoindex_users_1` 存在。
- 0057 除建表外只把 `schema_version` 设为 `1.33.0`；0061 最终设为 `1.59.0`。

## 方案（推荐 A）
**A. 让 0057 幂等**：`CREATE TABLE users` → `CREATE TABLE IF NOT EXISTS users`；expand-only 守卫在「0057 待执行 + 已存在对象」时，比对 `sqlite_master.sql` 与迁移文本归一化后完全一致则放行，不一致仍 exit 1。之后照常走 `ops/run.mjs deploy prod`，由 wrangler 正常执行 0057–0061 并登记。
- 不删表、不改现有行、不手填 `d1_migrations`。
- 风险：已在其他环境执行过 0057 的库（本地/测试）也重放安全，因 IF NOT EXISTS。

B. 手工往 `d1_migrations` 插入 0057 记录：项目文档明确禁止在独立审查前手填，且绕过守卫，不推荐。

## 验收
1. 守卫单测：定义一致放行、定义不一致拦截、对象不存在正常执行。
2. 本地全量迁移链 `npm test` 退出 0。
3. 部署后只读核验：`d1_migrations` 含 0057–0061；`users` 仍 1 行；`schema_version = 1.59.0`；`/api/health` ok。
4. 部署前结构快照存档（评审 P2 增补）：`docs/evidence/2026-11-23-prod-schema-pre-0057.json`——远端 `sqlite_master` 全量只读导出；部署后以此为基线比对，出现预期外差异立即停并转人工。

## 回滚
0059–0061 为纯加可空列。0058 除加可空列外还 `DROP INDEX IF EXISTS idx_offers_url_int`：放宽 offers.url 唯一约束，属**约束收缩**而非纯加列（评审 P3 更正，migrations/0058_offers_url_not_unique.sql:6）；不动行数据，守卫禁改清单（DROP TABLE/COLUMN、RENAME、ALTER..DROP）不含 DROP INDEX。Worker 回滚走 runbook 的版本回滚，数据库不回滚（0058 索引不自动恢复，如需恢复另立迁移）。

## 实施记录（2026-11-23 迭代，方案 A 已落地）

- `migrations/0057_users_roles.sql` 改为 `CREATE TABLE IF NOT EXISTS`；`expand-only-guard.mjs` 在同一只读查询中加取 `sqlite_schema.sql`，对「0057 未登记 + users 对象已存在」做归一化比对（去注释、去 `IF NOT EXISTS`、折叠空白、去尾分号）：一致放行，不一致/不可得 exit 1。
- 验收①：`node ops/scripts/dev/expand-only-guard.test.mjs` → **12 passed, 0 failed（exit 0）**，新增用例：同定义放行 0、定义不一致 1、无取证 fail-closed 1、对象不存在正常执行 0。
- 真实远端只读复验：`node ops/scripts/dev/expand-only-guard.mjs` → **exit 0**，输出「0057 未登记，但已存在同名 users 表且定义一致 → 放行自动迁移」「5 条待 apply 全部 expand-only」。
- 验收②：全量 `npm test` 在本分支最终 HEAD 复跑，证据见 PR。
- 验收③（部署后只读核验）：合并后在干净且等于远端 main 的 checkout 执行 `ops/run.mjs deploy prod --yes`，核验 `d1_migrations` 含 0057–0061、`users` 仍 1 行、`schema_version = 1.59.0`、`/api/health` ok。
- 评审增补落地（2026-11-23）：回滚说明更正（0058 = 约束收缩）；部署前全库结构快照只读导出存档至 `docs/evidence/`（验收④）。
