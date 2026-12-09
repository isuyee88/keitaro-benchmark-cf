# Task Brief（2026-12-08 · DEEP）· #1034 [p1] Rollup 新鲜度 SLO：水位线、>3h 回填、页面新鲜度

> 本 brief 按「深度版 + 四元问题」对 1034 重构：每张票先回答四个元问题，再落标准 brief 结构。实现前先读 issue 最新评论与「关键现状」指向代码。

## 权威对齐
依赖 #975/#977；写集 cron.ts/rollup.ts/system-status.ts/stats-range.ts/reconciliation.ts + 0071 迁移（expand-only）。

## 四元问题（深度版）
### Q1 顶尖从业者会做哪些「没在 issue 里写」的事
顶尖从业者会把“滞后当故障告警而非重算兜底”：水位线 watermark + lag 告警、小时重算只做 H-1、每日回填 24h、页面显示 as of；不伪造成功（max(timestamp)<H-1 必须标 lag）。
### Q2 他们会从哪些最原始材料入手
从 AE max(timestamp) 原始查询、rollup_runs 成功/行数、Cron 每分钟触发但第 7 分才 rollup 的执行日志入手。
### Q3 他们会用哪些具体方法与工具
expand-only 加 watermark 列、按水位补跑、幂等重算、event=rollup 观测、对账 I3 保留。
### Q4 除你我之外，什么能证明正确
构造 2h/5h 迟到样本验证回填/告警且不重复计数；7 天 99% 小时 ≤10 分钟；UI as of 与 D1/AE 一致。

## 关键现状（先读核验，勿跳过）
ROLLUP_LOOKBACK_HOURS=3 每次重算 3 小时（3× 写放大）；>3h 迟到不回填；无水位/告警。

## 本票交付（深度版，有界）
按 issue 步骤 1-6。

## 验证（必须绿）
见 q4 + 幂等/跨日时区单测。

## 交付/回传
- 每个子步一个 PR + PR 描述含 before/after 测量；evidence 落 docs/evidence/2026-12-<id>.md（命令/退出码/数字/repro）。
- 发布走 node ops/run.mjs deploy prod --yes（strict，禁裸 deploy）；issue 写入待 GitHub 令牌恢复后由协调器执行。
