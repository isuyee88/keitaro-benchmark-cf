# Task Brief（2026-12-08 · DEEP）· #1099 上传后健康校验：有界轮询 + 字段级明细

> 判定：PR 在途（fix/ops：verifyRemoteProtocol 90s/10s 轮询）。

## 四元问题（深度版）
### Q1 顶尖从业者会多做之事
校验器本身要可解释：失败时打印每个断言字段的 actual vs want（versionId/tag/landingDeliveryProtocol/healthy），并区分“滚动未生效（重试可治）”与“协议真不一致（必须人审）”，不给模糊句子。
### Q2 最原始材料
local-deploy.mjs readHealth/verifyRemoteProtocol、do-lifecycle.mjs verifyDeliveryProtocolHealth、失败 run 日志逐行。
### Q3 方法与工具
有界轮询（deadline+interval）+ 保持原 verifyDeliveryProtocolHealth 权威校验 + 字段级 Error；node --check / eslint / prettier / do-lifecycle 单测。
### Q4 正确性证据
同一入口 100 单测绿 + 下一次部署 outcome 可判（上线 or 字段级报错）；不改变回滚授权语义（未放宽门禁）。

## 范围/深度边界
单文件、单函数改造；不改 deploy.yml 与发布权限；后续若确认真实协议不匹配再开独立 brief。