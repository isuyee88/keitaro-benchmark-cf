# W-C 交付报告 · cron 轻量门控 + system-status 去全表 COUNT/SUM

- 分支：`module/w-c-durable-cron`（基于 `origin/main eb9d0524`）
- 工作树：`D:\suyee\affiliate\track-wc`
- 需求来源：`wc-c-brief.md`（Batch-2 · W-C，对齐权威 #753 子系统 C，落地高级别名 C3 与 C4）
- 状态：DONE
- Commit：`9f4b80fe`（`module/w-c-durable-cron`）

## 禁区遵守
未触碰 `migrations/`、`wrangler.jsonc`、`worker-configuration.d.ts`。commit 变更面仅 4 个文件：
`src/cron.ts`、`src/cron.test.ts`、`src/routes/system-status.ts`、`src/routes/system-status.test.ts`。

---

## C3：`src/cron.ts` 轻量索引探测前置门控

新增导出的纯辅助函数 `queueHasLiveWork(db, sql, ...params)`：
- 执行 `SELECT 1 … LIMIT 1`（命中即停，不读全表）；返回是否有活行。
- 空表 / 无匹配 → `false` → 调用方**直接跳过**主任务（0 全表扫描）。
- DB 缺失 / `prepare` 缺失 / 探测抛错 → **fail-open 返回 `true`**（仍执行主任务），保证既有任务语义与出错兜底不变。

在 `scheduled()` 中对三类「低频/队列类」任务加前置门控：
1. **conversion context 排空**：`conversion_context_jobs.state='pending'`。空 → 跳过 `drainConversionContexts`。
2. **postback outbox 排空**：`postback_outbox.state IN ('pending','in_flight')`。空 → 跳过 `drainPostbackOutbox`。
3. **rollup 回填**：近 7 天无失败小时（`rollup_runs ok=0 AND hour_utc>=?`）→ 跳过 `failedRollupHours`（不遍历找失败），`failedHours` 直接取 `[]`；`recentCompleteHours + runRollup` 语义不受影响。

未加门控的理由（保持语义优先）：
- `drainFlowRuntimePublications` 同时排空 `flow_runtime_mutations` 与 KV 侧 `drainCampaignFlowPublications`，单一探针无法覆盖全部活源，门控可能误跳 → 不改。
- `repairRuntimeSnapshots`（快照巡检）已按 `LIMIT 10` + 游标分页、逐页轮转，单页为索引背书的有限读，非全表扫描，且必须推进游标才能轮换 kind → 不加门控。
- 本仓无 cron 内的「保留审计」任务（保留期在 Archive 路由打开时清理、审计在写路径），无对应点可加。

## C4：`src/routes/system-status.ts` 去全表 COUNT/SUM

用现有 Cache API 封装 `edgeCache()`（`src/lib/edge-cache.ts`，命名缓存 `edge-cache-v1`）对状态聚合做**读穿缓存（60s TTL）**：

- 新增 `loadStatusAggregation(env)`：把原本 Promise.all 里的全表聚合一次性装入 `StatusAggregation` 快照——
  `conversions` 的 `COUNT/SUM/MAX`、`rollup_runs` 的 `COUNT/SUM/MAX`、7 张实体表的 `COUNT(*)`、`click_stats_hourly` 的 `SUM(clicks/uniques)`（经 `readClicksRolled`），以及最近失败 `rollup_runs` 错误。
- 键 `status:aggregation:v1:<environment>`，TTL `CACHE_TTL.statsKv` = 60s。
- **命中缓存 → 直接返回**（0 回源全表查询）；miss → 执行 D1 聚合并回填。
- 无 Cache API（离线单测环境）或缓存读写失败 → 直接回源计算，缓存绝不挡路由。
- HTTP 响应本身仍不缓存（`noStore` 兜底语义不变），不给访问授权；仅内部聚合复用。
- 未使用增量汇总表（按 brief 约定此事交由 lead/migration）。

## 验证结果
- `npx tsc --noEmit`：**通过**（无输出）。
- `npx vitest run src/cron.test.ts src/routes/system-status.test.ts`：**2 files / 22 tests 全绿**。
  - 新增 cron 门控测试：`queueHasLiveWork` 命中/空表/绑定透传/fail-open；队列空 → 跳过 drain 而 rollup/domain 仍跑；队列有活 → 仍执行 drain。
  - 新增 system-status 缓存测试：miss 回填 → 命中缓存（源表新增数据后聚合仍来自缓存，未回源全表查询）。
- 运行期 stderr 的 `runtime settings read failed` 告警为既有行为（`drainConversionContexts` 在空 `DOMAIN_CONFIG_CACHE` 桩上读取运行设置），非本次引入，测试不受影响。

## 偏离 / Concern
- C4 使用 `src/lib/edge-cache.ts`（本仓真正的 Cache API 读穿封装）；brief 措辞为「`src/lib/cache.ts` 的 Cache API 封装」，而 `cache.ts` 仅含 TTL/noStore 常量与 HTTP 兜底、无 Cache API wrapper，故以 `edgeCache()` 实现，TTL 复用 `CACHE_TTL.statsKv`(60s)。
- `admin.ts` 状态聚合部分经检视无额外全表 `COUNT/SUM`（其为 CRUD + 有 WHERE 的 GROUP BY 计数，非病理扫描），故 C4 聚合缓存集中于 `system-status.ts` 一处，未在 admin.ts 重复实现。
- 队列空时跳过排空 = 等价于原 `attempted:0` 空跑；无行为面变更，仅省去 DB 遍历。

## Commit
`9f4b80fe` — `feat(#753-C): cron light-index queue gating + system-status Cache API aggregation`（branch `module/w-c-durable-cron`）