# 前台快路径预取对齐模式（frontend-perf-pattern.md）

> 主题：#899 前台快路径引擎（`web/src/lib/prefetch.ts`）的「悬停预取 → 点击命中」快模式，
> 以及 Dashboard / 日志页为何慢、如何对齐到该模式。
> 本文是**机制/设计文档**，不做性能达标断言（性能口径见 [`acceptance-contract.md`](acceptance-contract.md)）。

## 1. 快模式原理

管理端 SPA 用路由级懒加载控制首屏预算。为消除「导航 → 点击 → 拉 chunk → 拉数据」的串行等待，
`prefetch.ts` 在导航悬停时预热两件东西：

1. **0ms chunk 预载**（`preloadRouteChunk`）：悬停立即 `import()` 目标页 chunk，点击后 Router
   直接取缓存好的模块，跳过 chunk 网络往返。
2. **80ms 防抖数据预取**（`prefetchRouteData`）：悬停 80ms 后对目标页首屏的 TanStack Query
   数据做 `queryClient.prefetchQuery(...)`，写入全局缓存。点击后页面 `useQuery` 立刻命中缓存，
   不再等首屏 API。

移动端用 `pointerdown`（无防抖）直接并行预载 + 预取，逻辑相同。

**命中前提是「key 逐字一致」**：TanStack Query 的 `useQuery` 按 `queryKey` **精确匹配**
读取缓存。预取写成别的 key，即使 URL 一样也不会命中，预取白做甚至成为孤儿缓存条目。
所以快模式只对「页面 queryKey 在悬停时可静态复现」的页面成立。

| 机制 | 时序 | 命中条件 |
|---|---|---|
| chunk 预载 | 悬停 0ms | 路由 → chunk loader 映射命中（路径匹配） |
| 数据预取 | 悬停 80ms 防抖 | 预取 key 与页面 `useQuery` key 精确相等 |
| staleTime | 预取 25s | 点击后 25s 内命中即用缓存，不重发 |

## 2. 页面 queryKey 与预取 key 的对齐表

「页面 key」为页面 `useQuery` 的首屏默认值推导，「预取 key」为 `prefetchRouteData` 写入的 key。

| 路由 | 页面 useQuery key（首屏默认） | 预取 key | 命中 |
|---|---|---|---|
| `/` Dashboard | `["dash","campaigns"]`（无参数） | 同左 | ✅ 完全确定性 |
| `/` Dashboard | `["dash","summary",since,until,""]`、`["dash","recent",since,until,""]` | 同左（同 5 分钟桶） | ✅ 默认 24h 窗口桶化，悬停/点击落同桶即命中 |
| `/reports/clicks` | `["clicks",since,until,[],25,undefined,0,null,revision]` | `["clicks",since,until,[],25,undefined,0,null]` | 🟡 确定性前缀逐字一致；尾部 `revision` 为每挂载随机值，无法预知 |
| `/reports/conversions` | `["conversions",since,until,[],25,undefined,0,null,ctxSnapshot,revision]` | `["conversions",since,until,[],25,undefined,0,null]` | 🟡 同上（还含 `contextSnapshotIso`） |
| `/maintenance/logs` | `["rollup-status","maintenance",revision,0,undefined,"",""]` 等 | 同形（随机 revision 占位） | 🟡 预热 API；revision 中段嵌入无法命中缓存 |
| `/maintenance/s2s-logs` | `["s2s-logs","queue",{空筛选},null]` | 同左 | ✅ 完全确定性 |
| `/trends` | `["trends","day",since,undefined,{}]` | 同左 | ✅ |
| `/campaigns|offers|…` | `["entities",name,"mantine",{…运行时状态}]` | `["prefetch-entity-list",entity]` | ⛔ 保持原样（见 §3） |

> `since/until` 的取值函数必须与页面一致，否则连确定性前缀都对不上：
> - 日志页（clicks/conversions）走 [`use-log-query.ts`](../web/src/lib/use-log-query.ts) 的
>   `logRangeBounds`（**非桶化**，毫秒精度）。
> - Dashboard 走 [`DateRange.tsx`](../web/src/components/DateRange.tsx) 的 `rangeBounds`
>   （小时窗口**桶化到 5 分钟**）。
> - 预取实现集中在 `prefetch.ts` 的 `*DefaultQueryKey*` 纯函数，页面与测试共用，防止失配回归。

## 3. Dashboard / 日志为什么慢，和这次的清理

### 对齐前的问题（#899 根因已核实）

- **`/reports/clicks`**：旧预取 key `["clicks",sinceIso,undefined,[],25,undefined,0,null]`
  （8 元）与页面 9 元 key 逐位错位（`until` 被当成了 `since` 之后的占位、缺 `page`/`revision`），
  且 `since` 用 `rangeSinceIso`（桶化）与页面 `logRangeBounds`（非桶化）不一致 → 预取永远不命中。
- **`/` Dashboard**：只有 chunk 预载、无数据预取；挂载即发 ~6 个并行 query。
  其中 `["dash","campaigns"]` 完全确定、本可预取以让 bootstrap 跳过一次子请求。
- **`/maintenance/logs`**：`prefetch.ts` 无此路径，无 chunk 也无数据预取；Logs.tsx 内含
  rollup / system-admin-logs / conversions / clicks 四组查询。
- **`/reports/conversions`**：旧 8 元 key 与页面 10 元 key 错位（缺 `contextSnapshotIso`、`revision`），
  范围也用错成 24h（页面默认 7d）。

### 本次对齐（不改页面取数逻辑）

- 收敛 `*DefaultQueryKey*` 纯函数并让 `prefetchRouteData` 与测试共用，逐位对齐到页面默认首屏 key。
- 补齐 Dashboard 数据预取：`["dash","campaigns"]`（确定性命中，让 bootstrap 跳过 campaigns 子请求）、
  `["dash","summary",…]`、`["dash","recent",…]`（5 分钟桶内命中）。
- 补齐 `/maintenance/logs` 与 `/maintenance/s2s-logs` 的 chunk loader 条目 + prefetchRouteData 分支。
- 测试新增「聚类 key 匹配断言」：页面 key 的确定性前缀 === 预取 key。

### 已知边界（诚实的不可命中项）

日志类（clicks/conversions/maintenance System）queryKey 尾部含 **每挂载随机** 的 `revision`
（以及 conversions 的 `contextSnapshotIso`、maintenance 的 `window.revision`）。
这些值在悬停时无法预知，**不改页面取数逻辑**的前提下无法让预取精确命中同一缓存条目——
预取对它们的作用退化为「提前触发 API、缩短进入后的首字等待」，确定性前缀的逐字对齐
保证一旦 key 语义简化即可立即命中。这是有意的取舍，不是遗留缺口。

## 4. 实体列表（offers 等）为何维持原预取

`MantineEntityList` 的 `listQueryKey`（`["entities",name,"mantine",{…}]`）深度依赖
URL 筛选、默认排序/方向、`sortOptions.sinceIso/untilIso` 与 `listIdentity`（offer/campaign 会话级）
等运行时状态，悬停时无法静态复现 → 强对齐会变成「写入一个页面永远不会读的孤儿 key」
甚至预取到错的筛选结果。Offer 等列表当前数据量小、响应快（用户确认够快），故：
- 保留原 `["prefetch-entity-list",entity]` 预取（不删预取能力）；
- 不做与 `listQueryKey` 的强对齐，等后续把列表默认首屏 key 的推导下沉为共享纯函数后再统一。

## 5. 相关文件

- 引擎与对齐：`web/src/lib/prefetch.ts`（`prefetchRouteData` / `*DefaultQueryKey*`）
- 聚类 key 测试：`web/src/lib/prefetch.test.ts`
- 页面侧取值范围：`web/src/lib/use-log-query.ts` · `web/src/lib/log-query.ts` · `web/src/components/DateRange.tsx`