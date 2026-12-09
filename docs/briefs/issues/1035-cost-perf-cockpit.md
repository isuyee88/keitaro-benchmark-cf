# Task Brief（2026-12-08 · DEEP）· #1035 [p1] 成本/性能驾驶舱：每 Campaign 状态成本、命中率、302 P95、预算告警

> 本 brief 按「深度版 + 四元问题」对 1035 重构：每张票先回答四个元问题，再落标准 brief 结构。实现前先读 issue 最新评论与「关键现状」指向代码。

## 权威对齐
依赖 N1(#1033)、#974(计数快照)、#933/#929(命中率/告警)；复用 app_meta 不新增表；数字与 cf-usage-baseline 同口径。

## 四元问题（深度版）
### Q1 顶尖从业者会做哪些「没在 issue 里写」的事
顶尖从业者会先定“数字可信”再定“列表好看”：驾驶舱每格标 估/实、读失败显示不可用而非 0、P95 worker_ms 与 cache_hit 直接取自 CACHE_AE/Server-Timing；预算阈值存 app_meta、超限 1h 内告警。
### Q2 他们会从哪些最原始材料入手
从 CACHE_AE 命中率、click workerMs 分布、D1 meta 聚合、cf-usage-baseline.mjs 输出、每 Campaign 档位(clicks/est ops)入手。
### Q3 他们会用哪些具体方法与工具
/api/admin/diagnostics/cost（30-60s 缓存）、Cost.tsx 新页、AppShell 入口、cron 预算比对+飞书。
### Q4 除你我之外，什么能证明正确
全局与 cf-usage-baseline --days 7 差异 ≤1%；档位切换后数字更新；页面 P95<1s；自身不引入写放大；超限 1h 告警。

## 关键现状（先读核验，勿跳过）
无产品内成本/命中/P95 视图；仅有 ops 脚本（cf-usage-baseline）与离散文档。

## 本票交付（深度版，有界）
按 issue 步骤 1-5。

## 验证（必须绿）
见 q4。

## 交付/回传
- 每个子步一个 PR + PR 描述含 before/after 测量；evidence 落 docs/evidence/2026-12-<id>.md（命令/退出码/数字/repro）。
- 发布走 node ops/run.mjs deploy prod --yes（strict，禁裸 deploy）；issue 写入待 GitHub 令牌恢复后由协调器执行。
