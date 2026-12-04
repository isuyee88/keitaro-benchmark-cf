# 架构审计报告：DB / 缓存 / OPS（2026-12-04）

> 用户指令：核查 Cloudflare 模块稽查的鉴权来源；统一 DB 读写为单一模块；统一 KV/DO 缓存管理；
> 抽查 OPS 下最大的 3–5 份测试脚本（运行记录 / 功能 / 是否被替代）；**深挖后再清理**。

---

## 一、Cloudflare 模块稽查：token 从哪来？（已核实）

**答案：仓库已配置 `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` 两个 GitHub secrets。**

证据（`.github/workflows/ci.yml` 的 `cloudflare` job）：

```yaml
- run: npm run audit:cf                                  # 离线配置/绑定审计（无需 token）
- name: Cloudflare remote read-only probe (non-blocking)
  env:
    CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
    CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
  run: |
    node ops/scripts/ci/cf-bindings-audit.mjs --remote --non-blocking --out cf-audit.json
    node ops/scripts/dev/d1-drift-check.mjs
- uses: actions/upload-artifact@v4                        # 产物 cf-audit.json 保留 14 天
```

`module-toolbox.yml` 同样注入这两个 secret（第 58/59、113/114 行）。

### 本地实跑结果（用用户级 token）

```
## Cloudflare Modules Audit
- Offline Config & Bindings Audit: PASS
- D1 Migrations: 67 files | Cache Engine: memo-api (TTL=3600s)

| Module | Status | Detail |
| worker-health        | PASS | status=ok db=1.60.0 version=gh-71a117c2... |
| d1-remote            | PASS | name=keitaro-benchmark-db num_tables=58 |
| kv-DOMAIN_CONFIG_CACHE | PASS | reachable (sampleKeys=10) |
| kv-LANDING_PAGE_CACHE  | PASS | reachable (sampleKeys=0) |
| kv-IP_DB_CACHE         | PASS | reachable (sampleKeys=1) |
| analytics-engine-sql   | PASS | HTTP 200 (keitaro_click_events) |
```

> ⚠️ **重要运维后果**：既然 secrets 已存在，我上一轮加的 `.github/workflows/deploy.yml`
> **会在 main 每次 CI 变绿后真的自动部署**。请先在 Settings → Environments 建 `production`
> 并配置 Required reviewers，否则等于「merge 即上线」。

---

## 二、DB 读写的分散程度（用户判断被数据证实）

| 指标 | 实测 |
|---|---|
| 含 `.prepare(` 的非测试文件 | **93 个** |
| `.prepare(` 调用总数 | **427 次** |

Top 12：

```
42  src/routes/admin.ts              20  src/routes/users.ts
17  src/lib/campaign-flows.ts        14  src/routes/archive.ts
13  src/lib/progression-rollup-store.ts   13  src/lib/flow-config.ts
12  src/lib/live-click-config.ts     11  src/lib/flow-drafts.ts
11  src/lib/flow-runtime-mutation.ts 10  src/lib/flow-favourite-insert.ts
 9  src/lib/flow-click-ledger-store.ts  9  src/lib/progression-capture.ts
```

**结论：确实每个功能模块都自己写一套 D1 访问。** #719 规划的 `src/infra/db/` 单一入口目前**不存在**。

---

## 三、缓存管理的分散程度（并存 3 套以上，且有一个「统一引擎」是死的）

### 3.1 缓存模块清单

| 文件 | 行数 | 状态 |
|---|---|---|
| `live-config-cache.ts` | **890** | **实际主力**（点击热路径配置） |
| `offer-capacity-cache.ts` | 307 | 在用 |
| `host-policy.ts` | 261 | 在用 |
| `capacity-cache-writeback.ts` | 106 | 在用 |
| **`tiered-cache.ts`** | **106** | **🔴 生产零引用（只有自己的 test 引用）** |
| `edge-cache.ts` | 94 | 在用（报表） |
| `cache-telemetry.ts` | 91 | 在用 |
| `runtime-version-cache.ts` | 70 | 在用 |
| `livecfg-cache-store.ts` | 29 | 在用 |
| `cache.ts` | 29 | 仅 TTL 常量单一真源 + 类型别名（合理） |
| `edge-cache-double.ts` | 11 | 小工具 |
| `report-cache-key.ts` | 9 | 键构造 |

### 3.2 原始 KV 直接访问（绕过任何缓存抽象）

| 命名空间 | 出现次数 | 涉及文件 |
|---|---|---|
| `DOMAIN_CONFIG_CACHE` | **100** | 25 |
| `LANDING_PAGE_CACHE` | 17 | 7 |
| `IP_DB_CACHE` | 29 | 5 |

合计 **146 处 / 约 37 个文件**直接操作 KV。

### 3.3 必须承认的问题

**`tiered-cache.ts` 是我在早前轮次交付、并向你汇报为「#753 Phase 1 分级缓存引擎 ✅」的东西 —— 但它从未接入任何生产调用点。**

也就是说：
- 「统一缓存引擎」只存在于纸面；
- 真实实现仍是 `live-config-cache.ts`(890) + `offer-capacity-cache.ts`(307) + `host-policy.ts`(261) 等各自为政；
- 这正是你说的「同时存在两套或三套方案」的实证。

---

## 四、OPS 深挖（按你要求抽查最大的几个，并推翻我自己的初判）

### 4.1 先纠正两次误判（证明「必须先深挖」）

| 我的初判 | 实际 | 原因 |
|---|---|---|
| 「74 个 ops 测试没被任何 runner 执行 → 疑似死代码」 | **错**。`do-lifecycle.mjs:31-42` 内部**自带测试清单**，发布时执行 | 只查了 package.json + CI，漏了脚本内部清单 |
| 「`landing-qa-release-adapter.test.mjs` 是孤儿（被测模块不存在）」 | **错**。它 import 的是 `./landing-qa-release.mjs`（存在） | 文件名与被测模块名不同 |

**82 个 ops 测试的本地 import 目标全部存在 —— 零孤儿。**

### 4.2 最大 5 份测试的核查结论

| 文件 | 行数 | 创建 | 最近改动 | 引用 | 判定 |
|---|---|---|---|---|---|
| `ci/do-lifecycle.test.mjs` | 992 | 11-25 | 11-25 | **exec=1**（do-lifecycle 内部清单） | ✅ **现役**（发布门禁自测） |
| `dev/local-deploy.test.mjs` | 961 | 11-28 | 11-28 | **exec=4** | ✅ **现役** |
| `dev/landing-qa-confirm.test.mjs` | 932 | 11-15 | **11-15（19 天未动）** | 0 | ⚠️ **未接线**，但被测的 Landing QA 路径仍现役（`npm run deploy:qa`）→ 应接线而非删除 |
| `dev/local-upload-confirmation-adapter.test.mjs` | 879 | **12-03** | **12-03（昨天）** | 0 | ✅ 最近仍在改 → 人工按需运行，**绝非过时** |
| `dev/landing-qa-release-adapter.test.mjs` | 687 | 11-14 | 11-15 | exec=1 | ✅ 现役 |

### 4.3 结论：ops 测试**没有可安全删除的对象**

- 82 个测试 / 19,231 行，本地 import 目标全部存在，无孤儿。
- 45 个「零仓库内引用」的文件，其被测脚本**全部仍存在于发布/阶段链路**（`ops/run.mjs deploy`、
  `deploy:qa`、`stage-verify`、`reader-floor`、`local-upload-confirmation` …）。
- 真正的问题不是「测试多余」，而是「**发布门禁的自测没接进 CI**」—— 这是**安全缺口**，不是冗余。

**建议动作：把发布门禁测试接进 CI（新增 `npm run test:ops` 并联入 ci.yml），而不是删除。**
删除它们等于拆掉发布前唯一的安全网，与 2026-12-04《清理硬约束》直接冲突。

---

## 五、据此提出的统一化方案（供裁决）

### 5.1 `src/infra/db/` —— D1 单一入口（对应 427 处 `.prepare`）

```
src/infra/db/
  index.ts      # 唯一出口：query / queryOne / execute / batch / withSession
  guard.ts      # bind 数量上限、慢查询阈值、禁止裸 SQL 拼接入参
  session.ts    # D1 Session bookmark 统一（#665 协同）
```
迁移策略（**expand-only、零行为变更**）：
1. 先建门面，**不强制改造调用方**；新代码一律走门面。
2. 按 Top 文件逐个迁移（admin.ts 42 → users.ts 20 → campaign-flows.ts 17 …），每迁一个文件跑全量测试。
3. eslint 加规则：`src/**` 禁止直接出现 `.prepare(`（存量棘轮白名单，与 #761 体量门禁同机制）。

### 5.2 `src/infra/cache/` —— KV / Cache API / DO 三端口各自唯一

```
src/infra/cache/
  kv.ts         # KV 端口（namespace 由调用方传入常量），统一 TTL 与键前缀
  edge.ts       # Cache API 端口（现 edge-cache.ts 收敛）
  memory.ts     # L0 进程内 LRU + SWR + Singleflight（现 tiered-cache.ts 的**真实接入点**）
```
关键决策：**先决定 `tiered-cache.ts` 是「接入」还是「删除」。**
- 若接入：把 `live-config-cache` 的 L0/回填改走 `TieredCache`，才能真正实现 #753 的 99.5% 命中目标。
- 若删除：必须删除其 test 并如实标注 #753 Phase 1 未达成（不能保留一个永不使用的「统一引擎」当成果）。

### 5.3 顺序建议

1. **先把 ops 门禁测试接进 CI**（安全缺口，收益立刻、风险≈0）。
2. 再决定 `tiered-cache` 接入/删除（消除「假成果」）。
3. 然后 `src/infra/db/` 门面 + 逐文件迁移（427 处是最大冗余源）。
4. 最后 `src/infra/cache/` 收敛 KV/Cache/DO 三端口（146 处直连）。

每步都遵守《清理硬约束》：先证三问、带回归测试、不删用户可见能力。
