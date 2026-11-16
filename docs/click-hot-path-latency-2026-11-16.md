# 点击热路径延迟诊断（2026-11-16）

## 结论先行

生产点击 `/c/:token` 的 p50 ≈ **950ms**（min 920ms）。实测排除两个常见嫌疑：

| 段 | 实测 | 结论 |
|---|---|---|
| DO 唯一性批处理 `unique-batch` | 7–21ms | 不是瓶颈 |
| global 唯一性 `global-unique` | 0–1ms | 不是瓶颈 |
| 主域 `/robots.txt`、`/assets/*` | 4–6ms | Worker 冷启动/中间件不是瓶颈 |

真正的瓶颈是 **D1 跨区延迟**：数据库 `running_in_region=WNAM`（美西），而请求来自亚洲边缘节点。单条 D1 查询实测 ≈ **170ms**（`/api/health` 只做 1 次 `app_meta` 查询，worker 耗时稳定 170–177ms）。点击路径包含多处 D1 读 + 至少 1 次 D1 写，累计到 ~900ms。

## 已做的处置

1. **启用 D1 读复制**（2026-11-16）：
   `PATCH /accounts/{a}/d1/database/{db}` body `{"read_replication":{"mode":"auto"}}` → 200，复查 `read_replication=auto`。
   注意：`PUT .../read_replication` 路由不存在（404），只有 PATCH 数据库对象可用。副本供给需要时间，短期内点击延迟仍有 D1 写主库的 ~170ms 下限。
2. **点击分阶段计时**（默认关闭）：`CLICK_TIMING_LOG=true` 时把 `unique-batch`/`unique-single`/`global-unique`/`click-context` 四段耗时写进 Workers 日志。常态开销只有两次 `performance.now()`。

## 复现命令

```bash
# 单次点击的 worker 侧耗时（Server-Timing）
curl -sS -D - -o NUL "https://t3.isuyee.com/c/<token>" | grep -i server-timing
# 分阶段（部署时把 CLICK_TIMING_LOG 设为 true，或本地 dev:remote + .dev.vars）
wrangler tail --format pretty
```

## 后续优化方向（下一轮）

1. **点击热路径去 D1 读**：campaign/flow/offer/landing 配置改走 KV（读 ~5ms）或 DO 缓存，admin 写时失效。目标：把读侧从 8–12 次 D1 降到 0。
2. **D1 写下限**：clicks 落库是主库写（~170ms）。评估改为 AE-only 热路径 + 异步批量落库（wr Either Queue/DO buffer），或接受一次性写。
3. 读复制生效后复测：读侧应显著改善；写侧仍需上述改造才能达标。
4. 目标：点击 p50 ≤ 150ms（Keitaro 同级或更优），并保证归因/唯一性/成本口径不变。
