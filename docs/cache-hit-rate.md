# 缓存命中率口径（#933）

> 依据：#720 门禁（命中率 > 95%，#753 权威口径 ≥99.5%）；#933 落地「先可测量、再按时段聚合、再告警」。

## 1. 命中率公式
- 每层命中率 = `hits / (hits + misses)`。
- 整体命中率 = `Σhits / (Σhits + Σmisses)`（只计 hit/miss；`bypass`（开关关闭/无 DB）不计入分母，另有 `bypasses` 独立计数，避免把刻意旁路当 miss）。
- 来源层（`sources`）细分：`memo / cache / kv / d1`，用于定位「哪层在兜底」。

## 2. 统计范围（诚实声明）
- **当前已落地（可即时观测）**：`recordCacheOutcome` 在划分层出口打点，按**本 isolate 进程内**累计，`GET /api/admin/metrics/cache-hit` 返回当前快照（`scope=isolate-lifetime`）。
  - 局限：isolate 冷启动清零、不跨 colo 累加。它回答「这个实例现在的命中率"看得到吗"」，是 #933 的**第一步、可测量**。
- **下一步（时序聚合）**：把这些计数写入 Cloudflare **AE**（非阻塞 `waitUntil`，字段 layer/outcome/cohort），再按小时 `GROUP BY layer, hour` 查询出**可回滚的命中心率曲线**，管理端可查。此为「按时段聚合」阶段（对齐 #720 门禁验收：连续 7 天可查曲线）。

## 3. 冷启动豁免（杜绝「缩窗刷高」）
- 命中率只在 `hits + misses > 0` 时给出；=0 时返回 `null`（采样不足，不计为达标/不达标）。
- 分阶段目标不一次性承诺：**40% → 70% → 95%（#753 口径 ≥99.5%）**，每个阶段以「连续 7 天可查的小时曲线」为证据。
- 统计窗口按自然小时；不得缩小窗口刷虚高。

## 4. 阈值告警（依赖 #929 告警通道）
- 指标：整体命中率跌破阶段阈值、或 `cap-src:d1` 回源占比异常 → 触发通知。在 #929 落地前，本端点为观测口。

## 5. 相关
- 热路径判定来源打点：`offer-capacity-cache.ts`（memo/cache/kv/d1）、live-config 缓存。
- CI 遥测：`ops/scripts/ci/perf-telemetry.mjs`（#922）已从 302 `Server-Timing` 采 cfg/cap 命中扎堆，可与管理端快照交叉印证。