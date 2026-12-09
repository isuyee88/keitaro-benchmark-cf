# Task Brief（2026-12-08 · DEEP）· #1094 [p2] CI: PR 触发 run 偶发整片红（multi-job infra flake，merge-run 全绿）

> 判定：KEEP(新，见 issue) 已出 #1095 缓解。本 brief 按「深度版 + 四元问题」重构：先答四问再落范围。实现前先读 issue 最新评论与相关代码。

## 四元问题（深度版）
### Q1 顶尖从业者会多做之事
顶尖者会区分“真回归”与“基础设施 flare”：merge-run 绿 + PR-run 多 job 同红即 flare；先加观测/retry 再谈改门禁。
### Q2 最原始材料
从失败 run 的多 job 相关性、抽样测试超时窗、runner 日志入手。
### Q3 方法与工具
超时放宽(#1095 已合) + e2e-ui retry-on-error + matrix 降 shard + 监控。
### Q4 正确性证据（除你我之外）
一周内 PR-run 全绿率作为指标；阻塞门禁保持严格。

## 范围/深度边界
CI 稳定性。
