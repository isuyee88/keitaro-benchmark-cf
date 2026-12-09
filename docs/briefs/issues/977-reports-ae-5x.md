# Task Brief（2026-12-08 · DEEP）· #977 报表查询 5x：rollup 优先+缓存键稳定+SWR（AE SQL -5x）

> 本 brief 按「深度版 + 四元问题」对 977 重构：每张票先回答四个元问题，再落标准 brief 结构。实现前先读 issue 最新评论与「关键现状」指向代码。

## 权威对齐
承诺 #720；与 #974（计数快照）、#1034（rollup 新鲜度）互为依赖；写集 report.ts/stats-range.ts/edge-cache.ts/report-cache-key.ts。

## 四元问题（深度版）
### Q1 顶尖从业者会做哪些「没在 issue 里写」的事
顶尖从业者会先做“查询画像”（一周内管理端真实查询 Top20、重复率）再改缓存键；会把“已完成小时”与“当前小时”拆缓存键（已完成小时长 TTL），而不是整体 5 分钟失效；会给 AE 查询加扫描量/超时护栏。
### Q2 他们会从哪些最原始材料入手
从原始 AE SQL 查询日志/耗时（本次实测 /api/admin/clicks 单页 0.9–2.3s）、CACHE_AE 命中、click_stats_hourly 覆盖小时数、真实报表请求分布入手。
### Q3 他们会用哪些具体方法与工具
rollup 优先读 D1 小时表、缓存键按小时桶稳定化 + SWR（tiered-cache.ts，现零生产引用需先接入并验证）、AE 查询扫描上限/超时、io-attribution 归因。
### Q4 除你我之外，什么能证明正确
Top20 重复查询 P95 -5×且可复跑、重复查询 AE 调用 -5×、小时边界后仍命中缓存（单测）、报表数值前后一致（差异可解释）、对账口径零漂移。

## 关键现状（先读核验，勿跳过）
report/clicks 每请求拼 AE SQL；窗口按 5 分钟桶归一，跨桶整体失效；rollup 已建未优先；明细页本身也是 AE 查询（秒级）。

## 本票交付（深度版，有界）
按 issue 步骤 1-6：画像→rollup 优先→键稳定→SWR→AE 有界化→观测；报表标注 d1|ae|mixed。

## 验证（必须绿）
见 q4 + e2e(reports/trends/dimension) 全绿 + P95 -5× evidence。

## 交付/回传
- 每个子步一个 PR + PR 描述含 before/after 测量；evidence 落 docs/evidence/2026-12-<id>.md（命令/退出码/数字/repro）。
- 发布走 node ops/run.mjs deploy prod --yes（strict，禁裸 deploy）；issue 写入待 GitHub 令牌恢复后由协调器执行。
