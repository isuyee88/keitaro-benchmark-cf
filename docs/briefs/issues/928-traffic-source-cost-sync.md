# Task Brief（2026-12-08 · DEEP）· #928 [p0][Q2] 流量源成本自动同步：TrafficSourceConnector + Trillion / ActiveRevenue

> 判定：DEFER(batch-2)。本 brief 按「深度版 + 四元问题」重构：先答四问再落范围。实现前先读 issue 最新评论与相关代码。

## 四元问题（深度版）
### Q1 顶尖从业者会多做之事
顶尖者会把“成本同步”做成连接器统一形态（#926）而非逐源散写：TrafficSourceConnector + 适配器 + 定时，失败可重放。
### Q2 最原始材料
从 #926 connector 骨架与 #1086 vault 现状入手。
### Q3 方法与工具
连接器 + 只读适配器(Trillion/AR) + sync_jobs + 对账。
### Q4 正确性证据（除你我之外）
幂等/失败重放单测 + 与后台对照误差验收。

## 范围/深度边界
batch-2 主票。
