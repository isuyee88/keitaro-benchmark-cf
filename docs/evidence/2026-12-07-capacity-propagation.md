# 容量缓存传播实测（2026-12-07，#932 决策依据）

> 问题（用户）：如果「DB 更新 → 边缘缓存生效」能稳定 ≤10s，就可以不为容量单独设 TTL，沿用统一 60 分钟。请重新实测。
> 结论：**管理端更新路径已达标（0.29–0.46s）；转化写入路径不达标（120s 内 0% 生效）**。两者机制不同，必须分开处理。

## 1. 复跑命令

```bash
# A) 管理端配置更新路径（既有探针，目标 ≤2s）
ADMIN_USERNAME=… ADMIN_PASSWORD=… \
  node ops/scripts/dev/verify-cache-refresh.mjs --base https://p.isuyee.com --iterations 60 --conc 5

# B) 转化写入 → 容量判定路径（本次新增探针）
ADMIN_USERNAME=… ADMIN_PASSWORD=… POSTBACK_KEY=… \
  node ops/scripts/dev/verify-capacity-propagation.mjs \
    --base https://p.isuyee.com --poll-max-ms 120000 --poll-interval-ms 200 \
    --json tmp/capacity-propagation.json
```

两条都是**只读探针 + 专用探针实体**（`cache-probe-reusable-*` / `cap-probe-reusable-*`），不改真实投放数据、不删除数据。

## 2. 实测数字（production，2026-12-06 22:4x–22:5x UTC）

### A. 管理端更新 → 边缘生效（version / epoch bump 路径）

| 场景 | 管理端 API 耗时 | API 返回后缓存生效 | 判定 |
|---|---:|---:|---|
| 修改 Flow 指向新 Offer | 6449ms | **464ms** | ✅ ≤2s |
| 修改 Offer 自身 URL | 2213ms | **353ms** | ✅ ≤2s |

热路径同轮压测：64/64 = 302；Worker P50 0.0ms / P95 31ms / P99 41ms；`cfg-src` 命中 100%（memo 58 / cache 6），`cap-src` 命中 100%（memo 58 / cache 6）。

> 注意：上表口径是「API 返回后」。管理端 API 自身耗时 2.2–6.4s（失效计算 + epoch bump + 预热），其中 D1 提交发生在 API 内部；**「D1 提交 → epoch bump 完成」这段窗口未单独计时**，最坏情况接近 API 耗时（仍 < 10s，但需要一次带并发轮询的复测确认）。

### B. 转化写入 D1 → 容量判定生效（write-through 路径）

| 指标 | 实测 |
|---|---|
| postback 写入 | 200 OK，`inserted=true`，耗时 1065ms |
| D1 计数 | `total_used` 0 → 1，`exhausted=true`（`total_cap=1`） |
| 首次观察到「不再放行 offerA」 | **未观察到**（120s 内） |
| 仍放行 offerA 的比例 | 10s：21/21=100%；30s：64/64=100%；60s：129/129=100%；**120s：260/260=100%** |
| `cap-src` 分布 | `memo` 260/260 |
| colo 分布 | `AMS` 260/260（**本机单 vantage，未覆盖多 colo**） |
| Worker 耗时 | P50 10ms / P95 15ms / max 171ms |
| 对照：管理端调高 cap → 恢复放行 | **288ms** |

**结论：转化触顶后，边缘在 120 秒内一次都没有停止放行。** 传播不是「慢」，而是**没有失效通道**——只能等 TTL（当前统一 `CLICK_CONFIG_CACHE_TTL=3600s`）。

## 3. 根因（代码事实）

1. **读顺序**：`offer-capacity-cache.ts` 为 `isolate memo → Cache API → KV → D1`，命中 memo/Cache API 即返回，不再看 KV。
2. **写回只覆盖 KV + 写入方 colo 的 Cache API**：`capacity-cache-writeback.ts` 不写其它 isolate 的 memo，也不改 epoch；其它 colo 的 Cache API 条目自带 `at`，在 TTL 内一直「新鲜」。
3. **无 epoch 变更**：转化写入不会 bump `offer epoch`，因此所有层的键都不变 → 任何已预热的读路径都继续命中旧值。
4. **写回载荷形状不匹配（本次新发现的缺陷）**：写回写入 `{at, value:{total_used, day_used, exhausted, version}}`，而读路径 `isCapacityOffer()` 要求 `value` 含 `offerId` / `url` / `capacity`。因此写回**不是**「写入可服务快照」，而是让该键在读路径判定为 miss → 读方回落到 D1（值正确但付一次跨区往返），并且会 `cache.delete()` 掉本 colo 的 Cache API 条目。

## 4. 由此得出的可选方案（需拍板）

| 方案 | 做法 | 触顶生效 | 代价 | 是否需要独立容量 TTL |
|---|---|---|---|---|
| **A（推荐）** | 转化写入时若 `exhausted` 发生跃迁（false→true / true→false）：先把新快照写到**新 epoch 键**，再 bump offer epoch；并修好写回载荷形状；读路径把 `capacity.day.localDate` 与当天不一致的条目视为 stale | ≈ epoch memo 1.5s + KV 可见性（预期 1–3s） | 每次跃迁 1 次 KV 写（极低频） | **不需要**，沿用统一 60 分钟 |
| B | 容量独立短 TTL（10s） | ≤10s（含计数与触顶） | 每 colo 每 offer 每 10s 一次 KV 读；D1 仅 KV miss | 需要（与用户意愿相反） |
| C | 容量读顺序改 KV 优先 | ≤ KV 可见性 | 每击多一次 KV 读（可加 1.5s memo 缓解） | 不需要 |

方案 A 的边界（必须写进验收）：

- **计数数值**（used/limit）在缓存里仍可能陈旧到 TTL，但路由只消费 `exhausted`；管理端 UI 直接读 D1，不受影响。
- **跨日重置**：靠「`capacity.day.localDate` 不等于当天即视为 stale」消除，不依赖 TTL。
- **多 colo 未实测**：本机只命中 AMS。方案 A 依赖「KV 写入的全局可见性 + 每 isolate 1.5s epoch memo」，需要至少两个 vantage（或边缘侧自测）确认 ≤10s 后才能宣称达标。

## 5. 待办

1. 用户拍板 A / B / C。
2. 选定后实现 + 单测（模拟「另一 isolate / 另一 colo」：空 memo + 独立 Cache API 桩，断言跃迁后读到新值；以及跃迁只 bump 一次）。
3. 用本文件第 1 节的两条命令复测，把数字写回本文件与 #932。
4. 补一次「D1 提交 → epoch bump 完成」窗口的并发轮询复测（管理端路径）。
