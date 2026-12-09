# Smart Placement 启用工具包（2026-12-09 · 待你在有写权限环境执行）

> 前置：《[cloudflare-smart-placement-eval-2026-12-09.md](../cloudflare-smart-placement-eval-2026-12-09.md)》的结论 —— 受控实验可做，预期收益≈0、风险聚焦点击热路径被误转发；判据：AE `d7` P95（hot/cold/按 colo）+ `cf-placement` 分布。
> 本会话沙箱无法跑 wrangler（spawn EPERM）、无 Cloudflare API token、`.git` 写入被拒，故启用须在本机/CI 执行。本文件给出可直接应用的改动与步骤；本地 main 落后远端 46 个提交，请务必从**精确 origin/main** 建分支。

## 1. 改动 A：`wrangler.jsonc` 顶层加 placement（一行 + 注释）

在顶层 `version_metadata` 之后插入（保持 JSONC 合法；本仓 wrangler 4.164.0 schema 支持 `placement.mode ∈ {off, smart}`，`previews` 默认继承）：

```jsonc
  // Smart Placement 受控实验（2026-12-09 评估 §6）：per-worker，只作用于 fetch handler。
  // 预期低流量下判 INSUFFICIENT_INVOCATIONS / local-only；若出现 remote-* 转发且暖击
  // P95 恶化 → 回滚 mode:"off"，K1 严格 P95<200ms（latency-probe-evidence.mjs）把关。
  "placement": { "mode": "smart" },
```

不影响 `src/lib/do-entry-exports.test.ts`（只匹配 class_name）、`assets-routing-config.test.ts` / `progression-config.test.ts`（只做 JSONC 解析）。

## 2. 改动 B：`ops/scripts/dev/latency-probe.mjs` 增采 `cf-placement`

目标：启用后能直接看出「这一击有没有被转发、转到哪个 colo」。在采样循环里加：

```js
  const t = sampleTemperature(timing);
  const placement = headers.get("cf-placement");            // local-X | remote-Y | null
  byTemperature[t].push(ttfb);
  samples.push({ ttfb, workerMs: duration, source: configSource(timing), temperature: t, placement });
```

并在输出结构里加一个聚合字段（新数组 `samples` 收集后汇总）：

```jsonc
"cf_placement": {
  "local": 0, "remote": 0, "absent": 0,
  "by_location": { "<LOC>": 0 }        // 从 local-AMS / remote-SJC 里的 3 字母机场码归类
}
```

配套在 `latency-probe.test.mjs` 加断言：无头 → `absent` 计数正确；伪造 `cf-placement: remote-LHR` → `remote`/`by_location` 归入正确组。此改动独立于启用，随时可并入。

## 3. PR（建议把 A、B 合并为一个 PR，便于一处评审/回滚）

标题：`feat(perf): 启用 Smart Placement 受控实验 + latency-probe 增采 cf-placement`
正文要点：
1. 目的：按 12-09 steering brief「Smart Placement：管理端读路径」做有界实验；评估结论见 `docs/cloudflare-smart-placement-eval-2026-12-09.md`。
2. 改动：wrangler 一行 placement（schema-valid）+ 探针增采 cf-placement（含单测）。
3. 预期/风险：低流量大概率 `INSUFFICIENT_INVOCATIONS`/local-only；若 `remote-*` 且 click hot P95 恶化即回滚 `mode:"off"`。
4. 回滚路径：`mode:"off"` 再发一版，或 versions 回退。

提交 → CI 全量矩阵 → 合并 → `deploy.yml` 在 GH Actions 用仓库凭据跑 `node ops/run.mjs deploy prod --yes`（placement 随 worker 配置/版本发布）。

## 4. 上线后观测（≥1 天，流量≈6 击/h 需给分析窗口）

| 检查 | 期望 |
|---|---|
| `GET /api/health` 响应头 | 出现 `cf-placement`（`local-*` 或 `remote-*`） |
| placement API 状态 | `GET /accounts/{a}/workers/services/keitaro-benchmark-cf` → `SUCCESS` / `INSUFFICIENT_INVOCATIONS` / `UNSUPPORTED_APPLICATION` |
| AE `d7` P95 | 按 hot/cold/colo 对比启用前；暖击 `remote-*` 或 P95 恶化 → 回滚 |
| `latency-probe.mjs` | `cf_placement` 分布 + worker_ms 汇总 |

启用前基线（本次已取证）：在线 tag=`gh-1a2dcbdd15b067f5b7beb9ef961186ee4f168721`（== 远端 main）；`cf-placement` 头缺失（未启用）；本机入站 colo=AMS；文档基线：D1 单次往返≈160ms（WNAM）、点击热路径稳态零 D1、严格 P95<200ms。

## 5. 回滚

- `placement.mode` → `"off"`（等价现状）再发一版；或 versions 回退到上一版本。
- 该配置不落业务数据，不回滚 D1/DO/cron/资产。