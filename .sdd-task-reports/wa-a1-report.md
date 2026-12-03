# W-A A1 报告：tiered-cache 单一入口骨架 + L0 SWR + Singleflight

- 分支：`module/w-a-tiered-cache`（基于 `origin/main` 280eea8b）
- 状态：DONE
- 日期：2026-12-03

## 改了什么

仅新增两个文件，未改动 `migrations/`、`wrangler.jsonc`、`worker-configuration.d.ts`，未迁移既有 five 套缓存实现。

### `src/lib/tiered-cache.ts`（新建）
`TieredCache<K = string, V = unknown>` 类，热路径缓存唯一入口的最新骨架，只落地 L0 与 Singleflight：

- **构造** `constructor(opts: { ttlMs: number; swrMs?: number; maxEntries?: number; now?: () => number })`：
  - `ttlMs` 必填（新值有效期）；`swrMs` 默认 `0`（关闭 SWR 内后台刷新窗口则等于无 SWR）；`maxEntries` 默认 `512`。
  - `now` 可注入时间源，默认 `performance.now()`，供测试用固定时钟。
- **`get(key, loader)`**：
  - L0 命中（`now < insertedAt + ttlMs`）→ 直接返回，并提升 LRU 访问次序。
  - SWR（`now` 落在 `[insertedAt+ttlMs, insertedAt+ttlMs+swrMs)`）→ 同步返回旧值，`void #load(...).catch(()=>{})` 后台 fire-and-forget 刷新，吞错不覆盖旧值。
  - miss（无缓存 / 超 SWR 窗口）→ 先移除过期条目，再走 Singleflight。
- **Singleflight `#load`**：`pending: Map<K, Promise<V>>`，同 key 并发共享同一进行中的 loader Promise，loader 只调用一次；`finally` 无条件从 pending 移除，**不缓存错误**（loader 抛错时所有等待者收到同一错误，下次 get 重新调用 loader）。
- **`set` / `invalidate` / `invalidateAll`**：写 L0（更新时间戳 + 提升 LRU 次序）供 Push-on-Write 使用；失效清 Entry。
- **LRU**：用 `Map` 插入序实现（末尾=最新），访问时 `delete+set` 提升；写/插入超出 `maxEntries` 时淘汰最旧（最近最少使用）。
- 严格模式、`#` private、零依赖、无 `any`。

### `src/lib/tiered-cache.test.ts`（新建）
8 个单测用例，覆盖 brief 要求的全部场景：

1. L0 命中（未过期）直接返回且不再调用 loader。
2. miss 时回填 L0，后续命中不回源。
3. SWR 期内返回旧值 + 后台刷新，刷新完成后读到新值、不回源。
4. 超过 SWR 窗口视作 miss，重新同步加载（不返回旧值）。
5. Singleflight：≥5 并发同 key 只调用一次 loader，全部拿到同一结果。
6. Singleflight：loader 抛错 → 所有并发等待者收到同错误，且不缓存错误（下次重试重新调用 loader）。
7. invalidate / invalidateAll 移除 L0 条目后重走 loader。
8. LRU 按 `maxEntries` 淘汰最近最少使用。

## 单测结果

命令：`npx vitest run src/lib/tiered-cache.test.ts`

```
Test Files  1 passed (1)
     Tests  8 passed (8)
```

## tsc 结果

命令：`npx tsc --noEmit`（全仓类型检查）

```
EXIT=0 （无输出，类型检查全绿）
```

## 偏离 / concern

- 无功能偏离。brief 中 `swrMs?` 未给默认值，实现默认 `0`（未配置即视为无 SWR 窗口）；`maxEntries` 默认按 brief 取 `512`。
- `now` 可注入是唯一未在签名中列出的扩展：不影响 brief 要求的公开签名（`get/set/invalidate/invalidateAll` 与构造参数均在），仅为让时间语义可测。若 lead 不想保留该可选注入，可一行移除且行为不变。
- Singleflight `finally` 采用无条件删除（无 promise 自引用）；已加注释说明单线程 isolate 下不会误删同 key 新任务。SWR 内出现同 key 并发时，后台刷新与主 miss 走同一条 `#load` 去重，不会重复回源。
- 未触碰任何既有缓存实现，符合"只搭骨架"范围。

## commit hash

`46dc0977a7442ba2f39c558ada0d78d214be1091`