# Task Brief（2026-12-08 · DEEP）· #1098 部署管线“成功未生效”

> 判定：P1 修复中。PR #1099（上传后健康校验改有界轮询+字段级明细）已提交。

## 四元问题（深度版）
### Q1 顶尖从业者会多做之事
不会只盯着 run 结论：会把「部署是否真的把版本推上线并被线上健康读到」当硬断言（runtime truth > workflow conclusion），并为全局滚动引入有界重试，避免单发读取把竞态误判为失败。
### Q2 最原始材料
deploy.yml（catch-up/dispatch 逻辑）、ops/scripts/ci/do-lifecycle.mjs 的 verifyDeliveryProtocolHealth、ops/scripts/dev/local-deploy.mjs 的 verifyRemoteProtocol/readHealth、失败 run(#47896306426 成功-未部署 / #47898653251 上传后回滚) 的日志与 18:32 成功基线。
### Q3 方法与工具
git log -S 定位校验引入点；Runner 日志分步比对（uploaded lifecycle confirmed → recovery=rollback 间隔 ~2s=单发读指纹）；逐字段 similar 断言；修复为 90s/10s 有界轮询 + “字段级 actual vs want” 错误。
### Q4 正确性证据（除你我之外）
下一次真实部署的结论：要么 tag==gh-<sha> 上线（竞态修复成立），要么失败日志现字段级不匹配（真实协议问题可见）；do-lifecycle.test.mjs 100/100 + autopilot verify。

## 范围/深度边界
只修“部署后健康校验”一个环节；不回滚策略、不动 deploy.yml 主路径、不动发布权限；“Catch up when superseded 假成功噪音”列为子项待第二轮。