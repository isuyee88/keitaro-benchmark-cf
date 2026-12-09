# Task Brief（2026-12-08 · DEEP）· #1033 [p0] 点击状态分档与零 I/O 契约（edge/tracked/exact）

> 本 brief 按「深度版 + 四元问题」对 1033 重构：每张票先回答四个元问题，再落标准 brief 结构。实现前先读 issue 最新评论与「关键现状」指向代码。

## 权威对齐
与 #976/#978/#1035 组成“深度硬化主线”；auto 派生规则在 loadLiveClickConfig 生成快照时计算；功能不得降级（有 uniqueness/bindVisitors/flow cap/上下文者必须 exact）。

## 四元问题（深度版）
### Q1 顶尖从业者会做哪些「没在 issue 里写」的事
顶尖从业者不会一刀切关状态：会做“分档 + 自动派生 + 可视档位/成本 + 一键回滚”，把 fixed cost 从每击里拿掉（M0：DO 133,474 中 93% 是 alarm），并给每 Campaign 显示预计状态操作/点击。
### Q2 他们会从哪些最原始材料入手
从 M0 DO/KV/D1 用量、click.ts 各档实际走的路径、Campaign 配置分布（哪些真有 uniqueness/bindVisitors/limit_clicks）入手。
### Q3 他们会用哪些具体方法与工具
campaigns.state_policy 字段、快照 auto 派生、edge=签名 uc Cookie+边缘快照、exact=现有 DO 链、A/B 档位对比 P95 与用量。
### Q4 除你我之外，什么能证明正确
独立 reviewer 审“auto 派生规则”正确性；edge 档 0 同步 D1/DO 断言；exact 功能回归（判重/绑定/容量/上下文）全绿；成本页数字与 cf-usage-baseline 一致。

## 关键现状（先读核验，勿跳过）
现状无分档：全部点击走统一路径（判重/上下文/归因/flow cap DO 每击写）；M0 DO 每击 43.2 请求。

## 本票交付（深度版，有界）
按 issue 实施步骤：字段→auto 派生→三档执行→成本可见→切换与回滚。

## 验证（必须绿）
三档各自断言（edge 0 同步 IO）+ exact 全量回归 + 档位切换/回滚单测。

## 交付/回传
- 每个子步一个 PR + PR 描述含 before/after 测量；evidence 落 docs/evidence/2026-12-<id>.md（命令/退出码/数字/repro）。
- 发布走 node ops/run.mjs deploy prod --yes（strict，禁裸 deploy）；issue 写入待 GitHub 令牌恢复后由协调器执行。
