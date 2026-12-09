# Task Brief（2026-12-08 · DEEP）· #1091 workerMs(d7) 间歇空白：产线观测定位

> 现象：a4542465(#1089) 部署后 Clicks log「Worker ms」缺失率 10%→46% 上升；缺失行= cfg/cap 全 memo，仅 double7=0（其余槽位正常），workerVersion=当前版。
> 本地已排除同步写 / 异步 IPDB 延迟写 / 快速 memo+cookie 路径（workerd 三套复现均保 d7）→ 下一步 **产线观测**钉死写路径，禁止盲改补 0。

## 四元问题
### Q1 顶尖从业者多做之事
先加「异常打标」而非修展示：在 AE 写盘唯一汇点（writeClick）对 collectClicks 且 bridgeTimeMs 非正的行打 `click_d7_zero` 标（含 clickId/campId/outboundAction/httpStatus/cfgSrc/capSrc/bridgeTimeMs/ipReputationSettled/hasExecutionCtx），采样口径按 #665；一次部署即可区分「写前 0 / undefined / 数据面丢」。
### Q2 最原始材料
本次产线 200 击原始行、Server-Timing worker;dur 与 d7 同源断言、workerVersion 列、Workers Logs（5% head 采样）里该行相位。
### Q3 方法工具
纯函数 d7ZeroSignal 单测 + workerd 复现（已建）+ autopilot 提交 + Console 打标上线 + Workers Logs 查询/告警。
### Q4 正确性证据
正常路径零打标（单测断言）；d7=0 行在 Workers Logs 留痕且与同击 Server-Timing 可对；修复后缺失率回落。

## 关键现状
- 写汇点：src/routes/click.ts writeClick（436-462，deferred/sync 两分支均保 ...row）。
- d7 计算在各分支：主302 workerMs302 / v2 workerMsV2 / direct workerMsDirect / action workerMsAction。
- mapClickRows：d7<=0 → workerMs undefined → 展示 “—”。

## 本票交付
1. 新增纯函数 `d7ZeroSignal(row, ctx)`（outboundAction 存在且 bridgeTimeMs 非正时返回标；blocked/parent/无 outboundAction 返回 null）。
2. writeClick 入口对非 dryRun 行打 `console.warn(d7ZeroSignal(...))`（仅异常行，不放大成本）。
3. 单测：正常>0→null；=0+redirect→signal；undefined+无 outboundAct→null；dryRun 不打。
4. 部署后对照 Workers Logs 定位写路径；据此修根因（后续票）。

## 验证
tsc/eslint/prettier；单测红→绿；autopilot CI 绿；产线观测 24h 出打标分布。
