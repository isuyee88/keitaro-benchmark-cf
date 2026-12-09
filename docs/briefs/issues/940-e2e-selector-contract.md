# Task Brief（2026-12-08 · DEEP）· #940 [p2] E2E 选择器契约（data-testid + page object）降低 UI 演进摩擦

> 判定：KEEP。本 brief 按「深度版 + 四元问题」重构：先答四问再落范围。实现前先读 issue 最新评论与相关代码。

## 四元问题（深度版）
### Q1 顶尖从业者会多做之事
顶尖者会把“选择器契约”做成强制而非约定：核心交互必须 data-testid，page object 单点引用，UI 演进自动红而非静默碎。
### Q2 最原始材料
现有 e2e/parity fixtures 的选择器用法与 #874 Mantine 迁移面入手。
### Q3 方法与工具
选择器清单 + eslint 规则/puppeteer 断言 + page object 化。
### Q4 正确性证据（除你我之外）
e2e 全绿 + “改选择器即红”的负向测试。

## 范围/深度边界
与 #874/#881 同批，降低 UI 演进摩擦。
