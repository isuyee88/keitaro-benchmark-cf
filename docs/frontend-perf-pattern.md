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
| `/` Dashboard | `["dash","bootstrap",since,until,"","hour",dims,needSummary,needRecent,null]` | 同左（共用 `dashboardBootstrapQueryKey`；是否带 campaigns 由缓存决定） | ✅ 完全确定性 |
| `/reports/clicks` | `queryKeys.logs.clicks({... , revision})` | 无数据预取（只预加载 chunk） | — 悬停无法预知挂载 revision；不得为凑命中删除 revision |
| `/reports/conversions` | `queryKeys.logs.conversions({... , contextSnapshotIso, revision})` | 无数据预取（只预加载 chunk） | — 同上 |
| `/maintenance/logs` | `queryKeys.logs.maintenance.*(window.revision, ...)` 等 | 无数据预取（只预加载 chunk） | — 每挂载随机 snapshot/revision 无法预知 |
| `/maintenance/s2s-logs` | `["s2s-logs","queue",{空筛选},null]` | 同左 | ✅ 完全确定性 |
| `/trends` | `["trends","day",since,undefined,{}]` | 同左 | ✅ |
| `/campaigns|offers|…` | `["entities",name,"mantine",{…状态}]`（`queryKeys.entities.list`） | 同左（默认首屏参数 + 当前会话身份 + 同一列可见性） | ✅ 无查询串的普通路径；带查询串深链只预加载 chunk（见 §4） |

> `since/until` 的取值函数必须与页面一致，否则连确定性前缀都对不上：
> - 日志页（clicks/conversions）走 [`use-log-query.ts`](../web/src/lib/use-log-query.ts) 的
>   `logRangeBounds`（**非桶化**，毫秒精度）。
> - Dashboard 走 [`DateRange.tsx`](../web/src/components/DateRange.tsx) 的 `rangeBounds`
>   （小时窗口**桶化到 5 分钟**）。
> - FE-P0a 已收口键（entities.list/detail、logs、maintenance、dashboard.bootstrap、session.me）统一从 [`query-keys.ts`](../web/src/lib/query-keys.ts) 工厂取得；其余页面键在 FE-P0b/P1 继续迁入。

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

- FE-P0a 已收口键收敛到 `query-keys.ts` 工厂，页面与 `prefetchRouteData` 共用同一构造规则。
- Dashboard 预取复用 bootstrap queryKey，由 bootstrap 的 `includeCampaigns` 决定是否补 campaigns。
- 日志类（clicks / conversions / maintenance）不再写无法命中的孤儿数据键，只预加载 chunk；s2s 保留确定性数据预取。
- 实体列表从 `["prefetch-entity-list", entity]` 改为与页面默认首屏完全一致的键（见 §4）。

### 已知边界（诚实的不可命中项）

日志类（clicks/conversions/maintenance System）的 queryKey 含 **每挂载随机** 的 `revision`
（以及 conversions 的 `contextSnapshotIso`、maintenance 的 `window.revision`）。
这些值在悬停时无法预知；为了不写入无人消费的孤儿键，悬停只做 chunk 预载，不做数据预取。
`revision` 保留，用于刷新时强制重新观察，不能用删除它来伪造命中率。

## 4. 实体列表默认首屏键对齐

`MantineEntityList` 的 `listQueryKey` 改由 `queryKeys.entities.list` 生成；悬停预取对无查询串的
普通路径使用 `defaultEntityListQueryParams`，与页面首屏默认值同源：空筛选、`created_at` desc、
第 0 页、`ENTITY_UI[name].defaultPageSize ?? 25`。Campaigns 的 `flowCounts` 与页面读取同一份
`localStorage` 列状态（`entity-columns.ts`），Offers/Campaigns 都携带当前 `sessionIdentity()`；
queryFn 也传同样的 `includeCapacity` / `includeFlowCounts` / sort / order，保证预取结果就是页面要的结果。

带查询串的深链（如 `/campaigns?state=active`）悬停时无法可靠复现页面筛选状态，只预加载 chunk，
不写错误筛选结果；原 `["prefetch-entity-list", entity]` 孤儿键已移除。

## 5. 相关文件

- 引擎与对齐：`web/src/lib/prefetch.ts`（`prefetchRouteData`）
- 键工厂：`web/src/lib/query-keys.ts`
- 实体列表默认键与列可见性：`web/src/lib/entity-list-query.ts` · `web/src/lib/entity-columns.ts`
- 聚类 key 测试：`web/src/lib/prefetch.test.ts`
- 页面侧取值范围：`web/src/lib/use-log-query.ts` · `web/src/lib/log-query.ts` · `web/src/components/DateRange.tsx`
