# Phase 3 最小化性能、缓存与 Workers 额度实测证据（2026-12-12）

> **基线 commit / 部署版本**：`gh-fef7f0969e6b6338aecd34e8a1011b65b2128575`（DB `1.69.0`，生产域名 `https://p.isuyee.com`）
> **核对日期**：2026-12-12（UTC `12:53–12:57` / Asia/Shanghai `20:53–20:57`）
> **测试靶场**：`https://p.isuyee.com/c/59`（专门测试 Campaign 59，Flow 85 为 302 Direct URL 跳转 `https://www.bing.com/?subid={subid}`）
> **观测口径**：① 海外无代理客户端首跳（GitHub Actions `ubuntu-latest` US runner，`redirect: "manual"`，Run `48976673619`）；② 本机 Clash Verge 多国节点代理抽测（仅用于验证跨地区边缘 Worker 内部耗时与缓存命中，不将国内代理多跳 RTT 充当客户端延迟）；③ Cloudflare GraphQL Analytics 真实账单窗口核对。

---

## 1. 海外无代理客户端实测（GitHub Actions `overseas-perf-probe` Run `48976673619`）

- **样本量与冷热分组**：`Cold n=5`、`Warm-Fresh n=100`、`Warm-Returning n=0`（生产尚未注入 `VISITOR_COOKIE_SECRET`，未下发 `__trk_vh`，待后续补测）。

| 分组 | n | 302 成功 | 客户端 P50 | 客户端 P95 | 客户端 P99 | Worker P95 | 缓存命中率 | 缓存来源 `cfg-src` | D1 读 | KV 读 |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| Cold（预热） | 5 | 5 | 51.44 ms | 773.7 ms | 773.7 ms | 198 ms | 100% | `kv:1, l1:1, memo:3` | 0 | 1 |
| **Warm-Fresh** | **100** | **100** | **14.06 ms** | **42.66 ms** | **80.35 ms** | **0 ms** | **100%** | **`memo:100`** | **0** | **0** |
| Overall | 105 | 105 | 14.12 ms | 47.86 ms | 443.53 ms | 0 ms | 100% | `kv:1, l1:1, memo:103` | 0 | 1 |

- **对照硬阈值**：
  - 客户端 302 首跳 P95：**`42.66 ms` < `150 ms`**（同时优于 `120 ms` 挑战目标）→ ✅ 通过（Warm-Fresh 口径）
  - 热路径缓存命中率：**`100%` > `98%`**（0 D1 / 0 KV）→ ✅ 通过

---

## 2. Cloudflare GraphQL Analytics 真实账单核对

- **查询窗口**：`2026-12-12T12:51:00Z` – `2026-12-12T12:55:00Z`（4 分钟静默窗口，覆盖 Run `48976673619` 的 `N_sent = 105` 次点击，含同期零星后台/Cron 请求）
- **数据源**：Cloudflare GraphQL API `workersInvocationsAdaptive` + `durableObjectsInvocationsAdaptiveGroups`（`scriptName: "keitaro-benchmark-cf"`）

| 账单指标 | 窗口总量 | 按 `N_sent = 105` 折算 | 目标阈值 | 结论 |
|---|---:|---:|---:|---|
| Workers `requests` | 161（`errors: 0`） | **1.53 req/click**（未扣除同期后台/Cron 的保守上界） | `≤ 2 req/click` | ✅ 通过 |
| Durable Objects `requests` | 99 | **0.94 DO/click** | `≤ 1 DO/click` | ✅ 通过 |

---

## 3. 本机 Clash Verge 多国节点跨区边缘核验（辅助证据）

- **口径声明**：本组请求经国内本机 Clash Verge（`mixed-port: 7897`）转发，客户端 RTT 含国内多跳代理延迟，**仅用于核验各地区 Cloudflare 边缘 Worker 内部耗时与热缓存命中率**（每组 `Warm-Fresh n=10`）。

| 地区 | 302 成功 | 热缓存命中率 | Worker P95 | 估算 Worker / DO | 备注 |
|---|---:|---:|---:|---|---|
| US | 10 / 10 | 100% | 0 ms | 1 / 0 | 代理 P50 242 ms |
| JP | 10 / 10 | 100% | 6 ms | 1 / 0 | 代理 P50 247 ms |
| GB | 10 / 10 | 100% | 0 ms | 1 / 0 | 代理 P50 253 ms |
| DE | 10 / 10 | 100% | 5 ms | 1 / 0 | 代理 P50 263 ms |
| HK | 10 / 10 | 100% | 5 ms | 1 / 0 | 代理 P50 261 ms |

---

## 4. `gh-22b6e657` 单键冷读上线后复测与 `__trk_vh` 回访闭环（2026-12-12 UTC `14:03–14:09`）

### 4.1 海外无代理正式复测（Run `48983182350` · 基线 `gh-22b6e657`）

- **样本量与分组**：`Cold n=5`、`Warm-Fresh n=20`、`Warm-Returning n=20`（共享 `VISITOR_COOKIE_SECRET` 已同步三平面 Worker，`__trk_vh, uc` 正常下发并回放）。

| 分组 | n | 302 成功 | 客户端 P50 | 客户端 P95 | Worker P95 | 缓存命中率 | 缓存来源 `cfg-src` |
|---|---:|---:|---:|---:|---:|---:|---|
| Cold（预热） | 5 | 4 | 61.62 ms | **465.03 ms**（原 777.95 ms） | **118 ms**（原 307 ms，**↓ 61.6%**） | 80% | `l1:1, kv:2, memo:2` |
| **Warm-Fresh** | **20** | **20** | **40.64 ms** | **46.52 ms** | **0 ms** | **100%** | **`memo:20`** |
| **Warm-Returning (`__trk_vh`)** | **20** | **20** | **30.84 ms** | **54.67 ms** | **0 ms** | **100%** | **`memo:20`** |

### 4.2 真实可见 Edge 浏览器（CDP）5 国 × 3 次冷/热对比（`https://p.isuyee.com/c/59`）

- **口径声明**：每次使用独立无痕 Context + 禁用浏览器缓存 + Clash `global` 模式真实海外出口 IP。

| 国家 | 真实海外 IP | CF Colo | 上线前冷击 (`kv`) | 上线后单键冷击 (`#2 kv`) | 热启动 (`#3 l1`) | 冷击降幅 |
|---|---|---|---:|---:|---:|---:|
| JP | `144.48.80.163` | NRT | 811 ms | **313 ms** | **10 ms** | ↓ 61.4% |
| GB | `82.38.223.137` | LHR | 38 ms | **54 ms** | **15 ms** | — |
| DE | `85.234.100.16` | FRA | 67 ms | **19 ms** | **14 ms** | ↓ 71.6% |
| HK | `61.18.128.11` | HKG | 1155 ms | **463 ms** | **20 ms** | ↓ 59.9% |
| US | `92.118.204.231` | PHX | 285 ms | **75 ms** | **5 ms** | ↓ 73.7% |

---

## 5. 尚未闭环项（诚实披露）

1. **三平面端到端 `/api/v1/*` + EmDash `/go` 并发零串号**：Tracker `/api/health`（200, DB `1.69.0`）、Agent Hub `/health`（200）、4 把最小权限 `service_api_keys` 与共享 `VISITOR_COOKIE_SECRET` 均已就位，且 `affiliate-cloudflare-stack` PR #74 已合入 `main`；待补齐 `cloudflare-agent-feishu` 历史 DO migration `v6` 声明并部署 Agent Hub / EmDash 最新 `main` 后执行 `ops/scripts/ci/three-plane-smoke.mjs` 全量验证。
