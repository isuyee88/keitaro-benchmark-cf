# Task Brief（2026-12-08 · DEEP）· #989 AR 外部执行器（ActiveRevenue 不进 Worker）

> 判定：DEFER(batch-2 外部执行器)。本 brief 按「深度版 + 四元问题」重构：先答四问再落范围。实现前先读 issue 最新评论与相关代码。

## 四元问题（深度版）
### Q1 顶尖从业者会多做之事
顶尖者会把 AR 的执行器做成“不进 Worker”的独立编排：只读探活+签名调用+幂等+结果回写，Worker 只留凭据 vault 与触发轨道；先划清“Worker 内算/外算”边界再做。
### Q2 最原始材料
从 ActiveRevenue 官方 API 文档、现有 maxconv/trillion ops 脚本的调用模式、凭据 vault(#1086) 现状入手。
### Q3 方法与工具
bl/pa/trillion-ops 类 REST 客户端 + 定时 sync_jobs(#984) + 幂等键 + 只读 phase；CI 只测适配层。
### Q4 正确性证据（除你我之外）
外部只读调用留痕（id/时间/参数哈希）+ 幂等单测 + 配套 token 生命周期失效路径。

## 范围/深度边界
批次 batch-2，不占点击热路径。
