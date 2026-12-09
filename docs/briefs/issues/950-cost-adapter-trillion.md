# Task Brief（2026-12-08 · DEEP）· #950 [p0] Q2.1 成本只读适配器：Trillion（campaign / traffic-source 维度日花费）

> 判定：DEFER(batch-2)。本 brief 按「深度版 + 四元问题」重构：先答四问再落范围。实现前先读 issue 最新评论与相关代码。

## 四元问题（深度版）
### Q1 顶尖从业者会多做之事
同 #951：只读+幂等，Trillion campaign/traffic-source 维度日花费作为独立维度入账，不污染点击归因。
### Q2 最原始材料
Trillion API report 格式与 trillion-ops 技能手册入手。
### Q3 方法与工具
只读适配器 + 每日拉取 + 回写对账。
### Q4 正确性证据（除你我之外）
后台对照误差 ≤x%；幂等（重复拉取不重复计）。

## 范围/深度边界
#928 的组成块。
