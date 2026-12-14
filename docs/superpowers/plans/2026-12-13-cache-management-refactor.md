# 缓存管理重构（重规划）

> 定稿：2026-12-13 · 关联会话：`session-1d37000f-b528-4c51-b3f4-0579220eb044`（缓存管理模块化 / 统一接口 SSOT / 全面真 SWR）
> 最小 demo：`.agents/worktrees/ip-reputation-hotpath-opt/tmp/dsh-diag-2026-12-13/cache-swr-demo.test.ts`
> 依据：demo 实测 + 全仓 `eslint src/**/*.ts` 扫描 + AGENTS §3.2/§3.4 不变式。

## 0 · 问题陈述

1. 缓存读写「散落各处」：`live-config-cache.ts`（1424 行）、`livecfg-cache-store.ts`、`edge-cache.ts`、`offer-capacity-cache.ts`、`ip-reputation-generation.ts`、`capacity-cache-writeback.ts`、`kv-store.ts` 各自维护 memo / 回源 / 失效，接口与观察 telemetry 各写各的。
2. 配置「混乱」：TTL 分散在 `env-tuning.ts`（多组 getter）+ `live-config-cache.ts` 常量 + `edge-cache`/KV 参数；AGENTS §3.4 的「CLICK_CONFIG_CACHE_TTL 单一 TTL 真源」并未被全量执行。
3. 真 SWR 未全覆盖（demo 结论 + 代码核实）：

| 层 | 现状 | demo 判定 |
|---|---|---|
| A `TieredCache`（L0+SWR+Singleflight） | 完整 SWR（旧值 + 后台刷新 + 并发去重） | ✅ 真 SWR 对照组 |
| B `readLiveConfigVersion` 选择器 | 有过期 SWR 宽限期（有 `defer` 时 0ms 旧值 + 后台刷） | ✅ |
| E IPDB generation 指针 | 同 isolate SWR（`defer` 时 stale-while-refresh） | ✅ |
| C `readLiveClickConfigCached` 内容 memo | 过期即删 + 同步回源，**无 SWR 旧值** | ❌ `gotSameValue=false` 未见 SWR |
| D `readLandingHtmlCached` | 同上 | ❌ 过期后 loader 额外调用 >0 |
| F `resolveCapacityOfferCached`（offer-capacity） | memo 过期即回源 D1，**无 SWR 旧值** | ❌ 过期后往返增多 |

## 1 · 目标与不变量（对照 AGENTS §7.1，绝不丢功能）

- **单一入口**：热路径所有缓存读统一走一个 L0 原语（`TieredCache` 语义）与一个读 port；KV/Cache API 仍只经 `src/infra/cache/` 与 `edge-cache`/`livecfg-cache-store`。
- **真 SWR 全覆盖**：C/D/F 过期但在 SWR 窗口内 → 同步返回旧值 + 单飞后台刷新；超窗才同步回源。行为契约（键构造、epoch/version 分片、失效令牌、缺省回落）逐字保留。
- **SSOT**：TTL / 键命名 / 观察口径收敛到唯一出处（`env-tuning.ts` getter + 各层 key 函数已有 SSOT 不动），删除复制与「看起来独立」的 TTL。
- **原地重构**：不新建 `_v2` 并行实现；git 为安全网；每个逻辑簇一个 PR + 回归单测（含往返契约测试）。
- **hot path 零新增同步 I/O**：SWR 后台刷新一律 fire-and-forget / `waitUntil` / singleflight，不阻塞 302。

## 2 · 目标架构

```
                 ┌─────────────────────────────────────────────┐
 业务模块调用      │  统一读 port（热路径）                         │
 (click/路由) ──▶ │  readCached(key, { ttlMs, swrMs }, loader)   │
                 │   ├─ L0  TieredCache（memo + SWR + 单飞）      │
                 │   ├─ 观察  observeTier*（cache-telemetry）     │
                 └───┴─────────────────────────────────────────┘
                          │ miss / 后台刷
        ┌─────────────────┼───────────────────────┐
        ▼                 ▼                       ▼
  livecfg-cache-store  edge-cache(KV 型)   src/infra/cache  KV 封口
  (livecfg-v1 CacheApi)                    （唯一 KV 入口）
```

- L0（isolate memo）：统一 `TieredCache` 语义；键已含 version/epoch。
- L1/L2：维持现状（named Cache API `livecfg-v1` / `edge-cache` / KV），不改键与存储格式。
- 写端：保存/失效 → bump version/epoch + `invalidate` L0（已有键分片，不额外清理）。

## 3 · 分批实施（每批一个 PR + 回归，先红后绿）

### P1 · 内容 memo 真 SWR（C/D 同源，最小安全种子）
- 改 `live-config-cache.ts` 的 `memoGet`：返回 `{ status: "hit"|"stale", config }`，过期清理改为「SWR 窗口内保留旧值」，由调用方（`readLiveClickConfigCached` / `readLandingHtmlCached`）在窗口内直接返回旧值并通过既有 `inFlight` 单飞去后台刷新；超窗仍视为 miss。
- SWR 窗口 = 读取方现有 selector 宽限期或 `TieredCache` 化后的 `swrMs`；新增开关走 `env-tuning` SSOT getter，不新造硬编码。
- 回归：把 demo C/D 断言翻转为「过期后返回旧值 + loader 后台刷新 + 下一条 hit」；`live-config-cache.test.ts` 全量绿。

### P2 · offer-capacity memo 真 SWR（F）
- `offer-capacity-cache.ts` memo 过期同 P1 迁移到 TieredCache 语义；D1/edge/KV 顺序与容量守卫（counter 原子扣减）逐字保留，绝不带出非负校验之外的语义变化。

### P3 · 统一读 port + telemetry
- 收敛 `readCached(key,{ttlMs,swrMs},loader,observe)` 一个入口（内部 TieredCache + 现有单飞去重 + `cache-telemetry`），P1/P2 的 memo 层统一走它；删除各模块重复的 memo/inFlight 实现，键函数与 TTL getter 不动。

### P4 · TTL/键 SSOT 审计收敛
- 全仓 grep `CACHE_TTL` / cache TTL / `expirationTtl` / `max-age`：按 AGENTS §3.4 统一到 `CLICK_CONFIG_CACHE_TTL` 派生 getter；识别「看起来独立」TTL 并收敛；输出审计表到本计划。

### P5 · 写端失效闭环
- 保存失败/编辑 → bump epoch/version 已存在；补齐 L0 invalidate 在写路径的显式调用点；加「编辑即失效 + 新读命中」往返测试。

### 验证收尾
- 把 `cache-swr-demo.test.ts` 固化为 `src/lib/cache-swr-contract.test.ts`（A–F 全部断言为「真 SWR」基线）；`eslint messages=0`、`typecheck exit 0`、相关套件全绿；`--strict` 门禁 PASS。
- 生产 health 核验 + `Server-Timing` 命中率回读（不符即回滚）。

## 4 · 交付顺序（下轮起）
P1（内容 memo SWR，种子）→ P2 → P3 → P4 → P5 → 固化 demo 回归。每个逻辑簇独立 PR + 自动合入 + 计划回写。