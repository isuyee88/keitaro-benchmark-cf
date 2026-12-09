# Task Brief（2026-12-08 · DEEP）· #753 架构评审与极限优化方案（V2）

> 本 brief 按「深度版 + 四元问题」对 #753 收敛：不按「大而全瘦身」立项，而是作为总纲路线图（PROGRAM），把可度量、可独立回滚的深度切片拆给子票（#974 / #976 / #977 / #978 / #1033 / #1034 / #1035 / #720）。

## 权威对齐
- 关联 #719（架构规范）、#720（性能验收门禁：302 P95<200ms、缓存命中率>=99.5%、Lighthouse>90）。
- 清理硬约束（AGENTS.md）：不缩减任何业务功能、不丢失参数别名、不降级交互体验。

## 四元问题（深度版）
### Q1 顶尖从业者会做哪些「没在 issue 里写」的事
顶尖从业者不会一次性发起「代码瘦身 40%」的大重构；他们会先建立阻塞式 CI 性能门禁（#720）和 Cloudflare 用量基线（DO/KV/D1/AE），然后用可独立回滚的小切片逐一消除瓶颈（L1 边缘快照、Content KV 长 TTL、点击状态分档、D1 复合索引、DO 单写），每片用 A/B 或 before/after 数据证明收益，绝不靠“重构感觉”删代码。

### Q2 他们会从哪些最原始材料入手
从 Cloudflare 账户 7 天 GraphQL 真实用量基线（`docs/evidence/2026-12-cf-baseline.md`）、生产 302 响应的 `Server-Timing`（`cfg-src` / `cap-src` / `worker;dur`）、AE `double7` 原始分布、以及 `wrangler.jsonc` / `src/lib/env-tuning.ts` 的真实变量与绑定入手。

### Q3 他们会用哪些具体方法与工具
- Cloudflare Workers Versions + `CF_VERSION_METADATA` 渐进式灰度 A/B（v1/v2/v3 TTL 变体实测）；
- 分层缓存（L0 Isolate Memo + L1 PoP Cache API 快照 + L2 KV 长 TTL + Cron 预热）与 `ops/scripts/ci/perf-telemetry.mjs --strict` 门禁；
- `io-attribution.mjs`（`x-d1-usage`）与 `ops/scripts/dev/module-deliver.mjs autopilot` 零等待闭环。

### Q4 除你我之外，什么能证明结果正确
- CI `perf-telemetry --strict` 门禁（302 P95 < 200ms 且稳态缓存命中率 >= 99.5%）；
- 生产 `/api/admin/clicks` `workerMs` P50/P95 与 `d7Zero` 指标；
- 子票（#974/#976/#977/#978/#1033）各自独立的 PR、单测、审查 `APPROVED` 与台账证据。

## 终态判定
**PROGRAM（路线图总纲）**：不直接关闭，保持跟踪其子票累计完成度；所有具体优化均通过子票独立交付与验收。
