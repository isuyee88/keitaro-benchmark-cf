# Task Brief（2026-12-08 · DEEP）· #949 [p0] Q2.0 外部数据源只读探活：Trillion / ActiveRevenue / Impact / MyLead / PartnerBoost / MaxConv / Zeropark / Google Ads

> 判定：DEFER(batch-2)。本 brief 按「深度版 + 四元问题」重构：先答四问再落范围。实现前先读 issue 最新评论与相关代码。

## 四元问题（深度版）
### Q1 顶尖从业者会多做之事
顶尖者会用“一次性探活矩阵”统一外部源可用性：7 个源的只读探针同一 schema、同一调度、统一存活指标，先于业务适配器。
### Q2 最原始材料
7 个流量平台公开 API 文档与现有 ops/connector 探针入手。
### Q3 方法与工具
只读探针矩阵 + 超时/重试/告警 + CI 定时。
### Q4 正确性证据（除你我之外）
每源一次真实只读调用留痕（成功/404/鉴权错）；无写操作断言。

## 范围/深度边界
batch-2。
