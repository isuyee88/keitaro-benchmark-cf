# 海外单地域 400 样本 302 首跳 P95 实测证据（2026-12-17）

> **基线 commit / 部署版本**：GitHub Actions 运行于 `main` @ `5bd4cb8e72c8cf765d3ed77e4451864d4860b44a`（run `49950994089`，`workflow_dispatch`）；生产部署 tag `gh-0508b506`（commit `0508b506`，DB `1.71.0`）
> **核对日期**：2026-12-17（UTC `01:29:12`–`01:29:36` / Asia/Shanghai `09:29`）
> **观测口径**：**客户端首跳**（GitHub Actions `ubuntu-latest` 托管 **US** runner，无代理，`redirect: "manual"`，不跟随 302）；单地域、单探测点；Worker 内部耗时单列，不替代客户端口径。
> **样本量 / 冷热分组**：Cold n=5（预热）· Warm-Fresh n=200（无 Cookie 新访客）· Warm-Returning n=200（回放 `__trk_vh, uc` 回访）· Warm 合计 n=400；逐样本共 405 条。
> **目标 URL / 靶场**：`https://p.isuyee.com/c/59`（测试 Campaign 59，Flow 302 Direct URL → `https://www.bing.com/?subid={subid}`）；405/405 返回 302。
> **归档产物**：`D:\suyee\cloudflare\keitaro-benchmark-cf\.agents\evidence\probe-49950994089\`（`perf-quota-report.json` 含 405 条逐样本、`three-plane-smoke.json`；主仓本地 `.agents/evidence/` 归档，未纳入本次分支提交）。GitHub run：<https://github.com/isuyee88/keitaro-benchmark-cf/actions/runs/49950994089>。

## 1. 运行与配置

- **工作流**：`.github/workflows/overseas-perf-probe.yml`（`workflow_dispatch`，`runs-on: ubuntu-latest`，`timeout-minutes: 10`）。
- **输入**：`click_url=https://p.isuyee.com/c/59`、`iterations=400`、`warmup=5`（run 日志确认传入 `--warmup "5" --iterations "400"`；探针把 400 均分为 Warm-Fresh 200 / Warm-Returning 200；报告 `config.iterations=400`、`warmFreshCount=200`、`warmReturningCount=200`、`warmup=5`、`strict=false`）。
- **命令**：`node ops/scripts/ci/perf-quota-probe.mjs --url https://p.isuyee.com/c/59 --warmup 5 --iterations 400 --out perf-quota-report.json`，随后运行 `three-plane-smoke.mjs` 并上传产物 `overseas-perf-probe-49950994089`（保留 14 天）。
- **Run 元数据**（`gh run view 49950994089`）：`event=workflow_dispatch`、`headBranch=main`、`headSha=5bd4cb8e72c8cf765d3ed77e4451864d4860b44a`、`createdAt=2026-12-17T01:29:12Z`、`updatedAt=2026-12-17T01:29:36Z`、`conclusion=success`、`displayTitle=overseas-perf-probe`。
- **探针报告时间戳**：`2026-12-17T01:29:31.261Z`；`cookieReplayed=true`（`cookieNames=["__trk_vh","uc"]`，Warm-Returning 回放成功）。
- **线上健康（同 run 的 three-plane smoke）**：`trackerHealth ok=true, status=200, db=1.71.0`；`agentHealth ok=true, status=200, service=agent-feishu-hub`；`trackerCapabilities` 与 `emdashGoIsolation` 均 `skipped`（`no_read_key` / `no_go_path`）→ **不构成**能力面或跨平面隔离证据。
- **探针阈值**（`evaluation.thresholds`）：302 首跳 P95 `< 150ms`（challenge 目标 `< 120ms`）；热路径缓存命中率 `> 98%`；估算 Worker ingress `≤ 2 req/click`。

> ⚠️ **`conclusion=success` 不等于验收通过**：workflow 未给探针加 `--strict`，探针在 `strict=false` 时即使 `verdict.allPassed=false` 也 exit 0。本 run 的探针 verdict 为 **`allPassed=false`**（原因见 §3）。

## 2. 分组结果

| 分组 | n | 302 成功 | 客户端 P50 | 客户端 P95 | 客户端 P99 | Worker 内部 P95 | 缓存命中 | `cfg-src` | D1 / KV 读 | 估算 ingress/click |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|
| Cold（预热/冷启动） | 5 | 5 | 45.37 ms | **1232.88 ms** | 1232.88 ms | 598 ms | 100% | `kv:1, l1:1, memo:3` | 0 / 1 | 1 |
| Warm-Fresh（无 Cookie 新访客） | 200 | 200 | 18.12 ms | **44.80 ms** | 48.03 ms | 0 ms | 100% | `memo:198, l1:2` | 0 / 0 | 1 |
| Warm-Returning（回放 `__trk_vh, uc`） | 200 | 200 | 17.85 ms | **26.17 ms** | 221.41 ms | 0 ms | 100% | `memo:196, l1:4` | 0 / 0 | 1 |
| **Warm 合计（门禁口径）** | **400** | **400** | **17.99 ms** | **41.38 ms** | 48.03 ms | 0 ms | **100%** | `memo:394, l1:6` | 0 / 0 | 1 |
| Overall（全量，仅参考） | 405 | 405 | 18.00 ms | 42.47 ms | 221.41 ms | 0 ms | 100% | `kv:1, l1:7, memo:397` | 0 / 1 | 1 |

- Cold 的 `latencyMs` 分布：avg 344.96 / min 39.99 / P50 45.37 / P95 1232.88 / max 1232.88 ms；`workerDurMs` P95 598 ms、max 598 ms。Cold 的 5 个样本即 `--warmup 5` 的预热请求，仅作冷启动参考。
- Warm-Fresh：avg 22.61 / min 14.85 / max 238.92 ms；Warm-Returning：avg 20.88 / min 15.31 / max 273.94 ms。两者 P95 均低于 150ms，但尾部分布存在 >200ms 离群样本（P99 分别为 48.03 / 221.41ms）。
- 缓存来源：Warm 的 `cfg-src` 全部为 `memo`（394）或 `l1`（6），`cap-src` 为空；D1 读 0、KV 读 0（仅 Cold 有 1 次 KV 读）。
- 逐样本 `status` 只有 `302`（405/405）；`location` 均指向 `https://www.bing.com/?subid=...`。

## 3. 判定与验收解读

**探针 verdict（报告原文）**：

| 门禁 | 阈值 | 结果 | 判定 |
|---|---|---|---|
| 302 首跳 P95 | `< 150 ms`（Warm-Fresh 与 Warm-Returning 各自满足） | Warm-Fresh 44.80ms / Warm-Returning 26.17ms / Warm 合计 41.38ms | ✅ `p95Passed=true` |
| 热路径缓存命中率 | `> 98%` | Warm 100%（memo/l1，0 D1 / 0 KV） | ✅ `cachePassed=true` |
| Workers 配额（估算） | `≤ 2 req/click` | Server-Timing 估算 1 req/click，**非账单对账** | ⚠️ `quotaPassed=null`（unverified） |
| 总判定 | 三项全过 | — | ❌ `allPassed=false`；`reasons=["Workers quota unverified: Server-Timing is estimated, not reconciled billing data."]` |

**验收契约 2.1 对照（只主张有证据的部分）**：

- ✅ **单地域 warm 首跳达标**：US 托管 runner、单探测点、客户端首跳口径，Warm-Fresh 与 Warm-Returning 各 n=200（满足「每个声称达标的场景至少 200 个请求」）、Warm 合计 n=400；P95 41.38ms < 200ms（硬目标）且 < 150ms（探针阈值）；405/405 返回 302、无超时 / 非 302 / 错目标；冷热分组分开报告；缓存命中 100%（Warm 0 D1 / 0 KV）。
- ⚠️ **Cold 不构成验收**：n=5 远低于 200 的样本量要求，且 P95 1232.88ms > 200ms；只能作为「冷启动仍显著慢于热路径」的参考观测，不能声称冷启动达标，也不能用 Warm 稀释 Cold。
- ⚠️ **Workers 配额未核验**：`quotaPassed=null`，`evidence="estimated"`；需用 GraphQL 账单窗口对账（方法见 [`2026-12-12-phase3-perf-quota-baseline.md`](2026-12-12-phase3-perf-quota-baseline.md) §2）后才能声称配额达标。
- ⚠️ **多地域未测、未达标**：本 run 只覆盖 US 托管 runner 一个探测点；JP / GB / DE / HK 等多地域与真实用户分布未测，**不得声称多地域验收已达标**。
- ⚠️ **`allPassed=false` 且 workflow 非 strict**：run `conclusion=success` 只代表 workflow 执行完成，不代表验收通过。

**结论一句话**：本次 run 证明了「**单地域（US GitHub runner）warm 客户端 302 首跳 P95 达标**（41.38ms，n=400；405/405 302；缓存 100%）」；**多地域验收、冷启动达标、Workers 配额对账仍未完成**，缺口继续由 [#1187](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1187) 跟踪。状态表已同步到 [`docs/acceptance-contract.md`](../acceptance-contract.md)。

## 4. 失败与异常

- **HTTP 层失败 = 0**：405/405 返回 302；无超时、无 5xx、无错目标；Warm-Fresh / Warm-Returning 分别 200/200、200/200。
- **门禁失败**：`allPassed=false`，唯一 reason 为 `Workers quota unverified: Server-Timing is estimated, not reconciled billing data.`（`quotaPassed=null` 是探针的硬编码未验证，不是配额超限）。
- **Cold 延迟异常**：Cold n=5 中最大 1232.88ms（P95=P99=max），Worker 内部 P95 598ms，为冷启动/首次取配置路径；样本量不足以估计可靠分位数。
- **尾部离群**：Warm-Fresh max 238.92ms、Warm-Returning P99 221.41ms / max 273.94ms，高于 200ms 硬目标但未影响 P95；已原样披露，不剔除。
- **未验证项**：three-plane smoke 的 `trackerCapabilities`（`skipped: no_read_key`）与 `emdashGoIsolation`（`skipped: no_go_path`）未执行，不主张能力面或隔离结论。

## 5. 口径、局限与待办

1. **单地域、单探测点**：GitHub Actions 托管 `ubuntu-latest`（US）无代理；结果只代表该 runner 所在网络到 Cloudflare 边缘的客户端首跳，不代表其他地区/运营商/真实用户；多地域验收需各地区各 ≥200 样本。
2. **Cold n=5 不足**：Cold 仅预热 5 次；不足以满足「每场景 ≥200」的验收样本量，也不足以给出可靠冷启动 P95；需要专门的冷启动样本策略（不 purge、不额外加流量凑样本，沿用 acceptance-contract 2.1 纪律）。
3. **Warm 场景边界**：Warm-Fresh 与 Warm-Returning 都是配置已热（`memo`/`l1`）场景；未覆盖 D1 回源、配置冷读、DO 去重冷路径等；与 302 首跳主目标相关的热路径结论成立，但不能外推到冷读/回源。
4. **配额仅估算**：`workersQuota.evidence="estimated"`，来自 `Server-Timing` 估算（avg 1 req/click、0 DO/click、0 D1、0 KV on warm），**不是** GraphQL/账单对账；需要独立账单窗口核验（参考 `2026-12-12-phase3-perf-quota-baseline.md` §2 的做法）。
5. **Worker 内部耗时单列**：warm 时 `worker;dur` P95 0ms（分辨率/四舍五入），仅作内部参考；验收只用客户端口径。
6. **多地域待办（待决策）**：需要多地域探测基础设施（例如多地域 self-hosted runner / 多 VPS 探针 / 不同云区域 runner），以及每个地域 ≥200 样本的采集与归档计划；在此之前**不声称多地域达标**。
7. **生产侧基线**：目标 Campaign 59 / Flow 302 Direct URL → Bing；DB `1.71.0`；prod tag `gh-0508b506`；目标与归档时间见页首。若线上版本或靶场变更，本证据失效需重测。

## 6. 复现

```bash
# 触发同款 workflow（等价于本次 run 的输入；注意：workflow 未传 --strict，run success ≠ 验收通过）
gh workflow run overseas-perf-probe.yml \
  -f click_url=https://p.isuyee.com/c/59 -f iterations=400 -f warmup=5

# 本地严格探针（需要非中国大陆 vantage；--strict 在任一 gate 失败/未验证时 exit 1；
# 注意 quota 当前恒为 unverified，因此 --strict 会 exit 1，直到接入账单对账）
node ops/scripts/ci/perf-quota-probe.mjs \
  --url https://p.isuyee.com/c/59 --warmup 5 --iterations 400 --strict --out perf-quota-report.json
```

- 产物：`perf-quota-report.json`（`url`、`timestamp`、`config`、`cookieReplayed`、`cookieNames`、`evaluation`、`samples`）与 `three-plane-smoke.json`；GitHub artifact 保留 14 天，长期证据请归档到 `.agents/evidence/probe-<run_id>/`。
- 对账配额时：在探针静默窗口导出 Cloudflare GraphQL `workersInvocationsAdaptive` / `durableObjectsInvocationsAdaptiveGroups` 并换算 req/click（方法见 [`2026-12-12-phase3-perf-quota-baseline.md`](2026-12-12-phase3-perf-quota-baseline.md) §2），与 `perf-quota-report.json` 的 `N_sent=405` 对齐；本次 run 未做该对账。
- 历史对照：`2026-12-12-phase3-perf-quota-baseline.md`（Run `48976673619` / `48983182350`，Warm-Fresh n=100/20）与本次（Run `49950994089`，Warm n=400）。

关联：父 Issue [#1185](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1185)；首跳缺口 [#1187](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1187)；验收口径 [`docs/acceptance-contract.md`](../acceptance-contract.md) §2.1。
