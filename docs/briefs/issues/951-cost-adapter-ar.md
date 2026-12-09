# Task Brief（2026-12-08 · DEEP）· #951 [p0] Q2.2 成本只读适配器：ActiveRevenue（XmlClickReports + token 生命周期）

> 判定：DEFER(batch-2)。本 brief 按「深度版 + 四元问题」重构：先答四问再落范围。实现前先读 issue 最新评论与相关代码。

## 四元问题（深度版）
### Q1 顶尖从业者会多做之事
顶尖者会先做“只读适配器+token 生命周期”，XmlClickReports 拉取仅回写成本，不冒充归因。
### Q2 最原始材料
ActiveRevenue XmlClickReports 接口与现有 AR ops 脚本入手。
### Q3 方法与工具
只读适配器 + token 刷新 + 幂等回写 + 只读 API 测试。
### Q4 正确性证据（除你我之外）
与后台成本对照误差验收；只读边界断言。

## 范围/深度边界
#928 的组成块。
