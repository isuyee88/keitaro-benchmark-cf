# M0 Cloudflare 成本与延迟基线（2026-11-30）

计划：[docs/superpowers/plans/2026-11-30-cloudflare-storage-convergence.md](../superpowers/plans/2026-11-30-cloudflare-storage-convergence.md) Task 4。
代码基线：`origin/main@09c16cbf`。生产版本：执行时线上运行的版本（本报告不改动生产）。
所有数据均为只读采集。生产当前是**模拟流量**，不能代表真实流量下的业务结论。

## 1. 首跳 302 延迟

命令（本机直连、不经代理，先预热 10 次）：

```
NODE_USE_ENV_PROXY=0 node ops/scripts/dev/latency-probe.mjs https://p.isuyee.com/c/41 200 20000 https://example.com/audit-r2-offer
```

退出码 1（验收未通过，符合预期）。200/200 次均为 302，目标地址错误 0 次。

| 指标 | n | P50 | P95 | P99 |
|---|---|---|---|---|
| 客户端首跳（全部） | 200 | 595ms | **2825ms** | 3127ms |
| 热击（配置与容量都不来自 D1） | 133 | 578ms | 2831ms | 3127ms |
| 冷击（`cfg-src:d1` 或 `cap-src:d1`） | 67 | 627ms | 2825ms | 3239ms |
| Worker 侧 `worker;dur` | 200 | 217ms | **279ms** | 341ms |

配置来源分布：memo 68 / cache 9 / kv 123 / d1 0。容量快照有 67/200 次从 D1 回源（TTL 2s）。

**解读与局限**
- 只有一个探测点（本机，位于中国大陆、直连）。热击与冷击的客户端 P95 几乎相同，说明**客户端时延主要由网络往返决定**，不是代码路径。从这个探测点无法验证"客户端 P95 < 200ms"这一目标，需要在靠近 colo 的探测点（例如在 Worker 内部或海外 VPS）上补测，归入 #443。
- Worker 侧 P95 为 279ms，**高于** #455 当时记录的 120–154ms。M1 的非回退判据取本次 279ms 作为对照值。
- 冷击判定只统计了配置和容量两个来源，UniqueShard/GlobalUniqueShard 的冷启动没有计入。
- 计划原定"管理端保存一次后再测冷击"，实际改为依靠容量 2s TTL 自然产生的冷样本（见台账中的 Ruling）。冷样本 67 个，不足 200，因此冷击 P95 只作参考。

## 2. 用量与成本（7 天：2026-11-23 至 11-30 UTC）

命令：`node --use-env-proxy ops/scripts/dev/cf-usage-baseline.mjs --days 7`，退出码 0，`missing=[]`（Workers Logs 事件量无法通过 GraphQL 获取，记为 null）。

| 指标 | 7 天 | 每次点击 |
|---|---|---|
| 点击（AE `SUM(_sample_interval)`） | 3,093 | — |
| Worker 请求 | 46,969（其中 fetch 36,875，cron 10,094） | 15.2 |
| Worker CPU | 306,076ms（平均 6.5ms/请求） | 99ms |
| DO 请求 | **133,474**（其中 alarm 123,857，jsrpc 9,617） | 43.2 |
| DO 行读 / 写 | 401,068 / 58,549 | 130 / 18.9 |
| KV 读 / 写 | 181,056 / 30,483 | 58.5 / **9.9** |
| D1 行读 / 写 | 2,783,144 / 37,263 | 900 / 12 |
| AE 写入 | 3,095 | 1.0 |

- 按月折算：所有项目都在 Workers Paid 的免费额度内，**超额费用 $0**。
- 边际成本 $123.81/百万次点击。数值偏高是因为模拟流量下固定开销（每分钟 cron、DO alarm、管理端请求）占比过大，不能代表规模化之后的单价。

**DO 请求按 namespace 拆分（7 天）**

| 类 | 请求数 | 说明 |
|---|---|---|
| GlobalUniqueShard | 65,749 | 几乎全是 alarm |
| UniqueShard | 64,800 | 几乎全是 alarm |
| ClickContextShard | 2,925 | — |

**CPU 峰值（7 天）**：fetch 最大 456ms（P99 44.8ms）；cron 最大 491ms（P99 65.1ms）。

## 3. 由基线得出的结论（M0 门禁：继续）

1. **DO 成本的大头是与流量无关的 alarm 固定开销。** 两个判重 shard 平均每 4.6 秒触发一次清理 alarm（合计约 18.5k 次/天）。每次 alarm 都会计 1 次请求，外加 `setAlarm` 的 1 行写入和清理扫描的读写行。这一项应在 M4 首先处理（alarm 按天合并、改为 SQL 批量删除），比原计划的"单次 RPC"收益更直接。
2. **每次点击约 10 次 KV 写入**，主要来自报表缓存写入、ledger 游标写入和配置投影写入。M1 的 Task 9/10 去掉前两项；配置投影在 M2 处理。
3. **D1 平均每次点击读 900 行**，主要来自管理端、cron 和状态页的全表求和（#663 C4），不在点击路径上。
4. **容量快照 1/3 冷读**，印证了 #664 H1，归 M3 处理。
5. 账户中有 118 个 `keitaro-benchmark-cf` 的 DO namespace，大部分是历史 PR/CI 预览环境遗留（`pr-86`…`pr-187`、`ci*`、`main_*`）。7 天内无调用，不产生请求费用；如有残留数据会占存储。清理属于删除操作，**需要用户单独授权**，本计划不执行。

## 4. 原始数据

`tmp/m0/probe-200.json`、`tmp/m0/usage-7d.json`、`tmp/m0/split.json`（本地 worktree，不入库）。复现时使用上面的命令。
