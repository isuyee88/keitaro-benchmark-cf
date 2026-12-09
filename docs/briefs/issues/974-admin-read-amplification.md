# Task Brief（2026-12-08 · DEEP）· #974 [p0][S1] 管理端读放大：消灭全表 COUNT（D1 行读 -5x）

> 本 brief 按「深度版 + 四元问题」对 974 重构：每张票先回答四个元问题，再落标准 brief 结构。实现前先读 issue 最新评论与「关键现状」指向代码。

## 权威对齐
承诺 M0 基线（D1 900 行/点击主要来自管理端）、#720；写集 system-status.ts/entities.ts/admin.ts/reconciliation.ts/retention.ts/postback-log.ts（expand-only 索引）。

## 四元问题（深度版）
### Q1 顶尖从业者会做哪些「没在 issue 里写」的事
顶尖从业者会先“量化归因 + EXPLAIN QUERY PLAN”确认全表扫描，再决定索引 vs 预计算；给每个列表总数改读快照+短 TTL Cache API 并保留“数据时间”；把对账/保留的全表分组改为索引分段。
### Q2 他们会从哪些最原始材料入手
从 S0 逐端点 d1RowsRead 探针、D1 EXPLAIN 输出、M0 用量基线（docs/evidence/2026-12-cf-baseline.md §2/3.5）入手。
### Q3 他们会用哪些具体方法与工具
expand-only 复合索引迁移、EXPLAIN 断言不再 SCAN、计数预计算 cron + edge-cache 短 TTL、system-status 瘦身。
### Q4 除你我之外，什么能证明正确
管理端 p95/-5× 与 D1 行读 -5× 可复跑；EXPLAIN 不再 SCAN；数字与基线一致；回归测试覆盖各列表页。

## 关键现状（先读核验，勿跳过）
7×SELECT COUNT 子查询(system-status)、列表总数 COUNT(s)、admin 分组计数、reconciliation/retention 全表分组。

## 本票交付（深度版，有界）
按 issue 步骤：归因→索引→预计算→状态页瘦身→对账降频。

## 验证（必须绿）
行读 -5×、p95 -5×、EXPLAIN 断言、无数据漂移。

## 交付/回传
- 每个子步一个 PR + PR 描述含 before/after 测量；evidence 落 docs/evidence/2026-12-<id>.md（命令/退出码/数字/repro）。
- 发布走 node ops/run.mjs deploy prod --yes（strict，禁裸 deploy）；issue 写入待 GitHub 令牌恢复后由协调器执行。
