# SDD 委托计划 · 跟踪平台 8 模块并行推进（权威：#753/#720/#719）

> 计划归属：`docs/sdd-plan-8modules-2026-12-03.md`（本文件即 plan）
> 权威裁决与分类依据见 `docs/authority-triage-2026-12-03.md`（#753 最新优先）。
> 本计划把 8 个类别展开为可派发的具体任务，按「写集互斥」分批做**同步并行**，交由子智能体推进。
> 执行纪律：每任务一个 implementer 子代理 + 任务 reviewer；发布/合并/关闭由 lead（root）统一收口。

## 全局约束（所有任务必须遵守）
1. **权威优先**：#753（最新）> #720 > #719。任何与三份冲突的实现以 #753 口径为准（缓存 99.5%、提速子目标、行数计数）。
2. **写集互斥**：同一批次最多并行 2 个写集不相交模块；共享资源（`migrations/`、`worker-configuration.d.ts`、`wrangler.jsonc` 的 crons、`package-lock.json`）由 lead 串行收口，禁止子代理并行改。
3. **DB 变更**必须走 `d1-migrations` expand-only，且由 lead 审阅；禁止子代理直接部署。
4. **验证**：每任务至少 `npm run typecheck` + 相关 vitest 绿；改动匹配验证。禁止伪造验收证据。
5. **红线**：不缩减业务能力（Keitaro 对标）、不降交互/美观（#753 硬性红线）。
6. **安全/敏感（G 类）**：实现后须 QA + lead 把关方可发布；禁止子代理直接合入。

## 交付节奏（每任务闭环）
`worktree/branch创建（不在 main） → 实现 → 本地验证 → git commit → push 分支 → lead 派 reviewer → 通过后 lead 合并/开 PR → 触发 CI（GitHub Actions）→ 受控发布 → 关 Issue`。

---

## 模块 → 任务拆解（8 类 → N 个可派发任务）

### W-A 分级缓存引擎与平台底座（#753 A + #665）｜写集：`src/lib/ cache层`, `src/infra/cache`
- **A1** `src/lib/tiered-cache.ts` 单一入口骨架 + L0 SWR（合并 live-config-cache/offer-capacity-cache/runtime-version-cache/edge-cache/host-policy 五套的 L0 层）＋ Singleflight。
- **A2** L1 Cache API 回填（KV/D1 命中回填 L0+L1）＋ immutable v2 内容寻址缓存。
- **A3** Push-on-Write 双层预热（管理端保存实体/发布版本时预热 KV+Cache API）。
- **A4** #665: KV 版本号 / 限流 / 日志采样 接线。
- **A5** #622/#630 缓存失效正确性（完整空依赖 vs 部分查询失败）＋ 单测。
- **A6** #623 快照巡检按页复用 D1 投影；#628 S2S 翻页有界复用。
- 依赖顺序：A1→A2→A3 串行；A4/A5/A6 可在 A1 后并行（写集内分开文件）。

### W-B 点击 302 热路径性能（#753 B + #720 + #664）｜写集：`src/routes/click.ts`, `src/hotpath`
- **B1** 无判重 Campaign DO 异步化（waitUntil 后台），回归测试（参考 demo #736 已做的 GLOBAL_UNIQUE 异步，补齐本地 unique 分支）。
- **B2** 需判重时 Promise.all 并发（uc Cookie HMAC / isUniqueBatch / ipdb / capacity / landingHtml）。
- **B3** `finalizeAndRespond` 统一 click 分发管线（合并 direct-url/action/v2/legacy 四分支，参考 #753 子系统 B）。
- **B4** #545 点击上下文 TTL / 归因窗口核对。
- **B5** #584 Sub ID 30-slot parity e2e 核对。
- ⚠️ B 依赖 W-A 的缓存底座；若 W-A 未合入，B1/B2 先以现有 `live-config-cache` 底座实施并标注待 rebase。

### W-C Cloudflare额度与Cron压降（#753 C + #663 + #682）｜写集：`src/durable/`, `src/cron.ts`, `src/routes/system-status.ts`
- **C1** `UniqueSqlCore` 抽取（UniqueShard + GlobalUniqueShard 共享），`seen_keys` 索引表（expand-only 迁移，lead 把关）。
- **C2** `SEEN_CLEANUP_INTERVAL_MS` 60s→4h、空表不调度 Alarm。
- **C3** cron.ts 轻量索引门控（`SELECT 1 LIMIT 1` 或时间槽节流），空队列 0 全表扫描。
- **C4** system-status/admin 去全表 COUNT/SUM 接入 Cache API(60s) 或增量汇总。
- **C5** #681 图标瘦身续（参考 #744 已压 41 面，核验剩余）。
- ⚠️ C1/C2 的 `seen_keys` 迁移由 lead 用 d1-migrations 收口。

### W-D 代码瘦身与前端 Mantine 统一（#753 D + #719 + #668/#676/#669）｜写集：`web/src/`, `src/routes/click.ts`, `src/routes/admin.ts`, `src/lib/entities.ts`
- **D1** ESLint 体量红线（max-lines/max-lines-per-function/complexity）+ 存量棘轮白名单（#719 Phase1）。
- **D2** 前端 `TcDataTable` 统一原语 + Mantine 全局化（#676）；查 #752 已下线 ObjectList 残留引用。
- **D3** `EntityEditor.tsx`(3208行) 拆分至 `web/src/features/<domain>/`（#668）；`CreateReport`(912) 收敛。
- **D4** 后端巨型文件：`click.ts`(2066) 收拢 4 分支 → hotpath；`entities.ts`(1319)/`admin.ts`(1501) EntitySpec 表驱动（与 W-B B3 协同，避免双改同一 click.ts → 错批）。
- **D5** #669 死代码/零引用/坏链清理 + `check-bundle.mjs` 按 chunk 预算。
- ⚠️ D4 与 B3 同改 `click.ts`，两者必须错批（不同 batch）或作为同一任务合并派发。

### W-E 对标能力补齐（#753 红线 + #684 + parity）｜写集：`web/src/features/`, `src/modules/`
- **E1** #544 Offer CSV 批量导入。
- **E2** #543 Landing ZIP 解包托管。
- **E3** #538 批量动作 Delete/Clone/Enable/Disable/Report。
- **E4** #552 Groups 按对象类型分组 + Count（作用域裁决）。
- **E5** 各模块对标汇总：#500(Bots)、#497/#492(Reports)、#491(Sources)、#486(Networks)、#468(Users)、#465(Landings)、#530(DeleteStats)。
- **E6** 表格体验 epic：#537/#555/#554（归并到 W-D 前端表格若重叠）。
- ⚠️ E 与 W-D 在 `web/src/features` 部分重叠 → 错批或按域分割。

### W-F 一致性/可靠性缺陷（#632/#633/#640/#616/#614/#617）｜写集：`src/modules/offers/`, `src/modules/conversions/`, `src/lib/`
- **F1** #632 Offer 容量日对账覆盖并发回传计数。
- **F2** #633 迟到回传回滚 Offer 民事日计数。
- **F3** #640 转化导入同步领取无关回传任务。
- **F4** #616 转化分片导入断点续。
- **F5** #614 Offer 工作台按读写权限呈现可用操作。
- **F6** #617 Domains 手动复检并刷新单个域名状态。
- ⚠️ F 与 W-C 共享 Offer 容量概念，避免并发改同一区域。

### W-G 安全鉴权加固（#719 安全 + #666 + #703 + #680）｜写集：`src/app.ts`, `src/lib/auth.ts`, `src/routes/admin.ts`；⚑ lead+QA 把关
- **G1** #666: 原生 `crypto.subtle` / 按 Network 密钥 / JWT 吊销 / 限流分桶（#737 已部分交付，核验剩余）。
- **G2** #703 Admin JWT 回归：登录后首次静默续期检查误登出（auth 单测已绿，补齐验收场景）。
- **G3** #680 会话静默续期（与 #666 吊销正交）— web/src/lib/session-renewer 已实现，验收补全。
- ⚠️ 高敏感：不经审查禁合并；#605/#606 T3 交接由 lead 协调。

### W-H 报表口径与对账（#662 + #546）｜写集：`src/lib/report*`, `src/routes/report*`, `web/src/features/reports`
- **H1** #662: I1 口径 / 90 天截断 / range Top200 / 时区 / 时间口径 / 多币种 / 金额位数（#750/#751 已交付 timeBasis/货币披露，核验剩余）。
- **H2** #546：AE 采样加权 + 14KiB 超限丢弃披露 merge 到对账口径。

### 治理/协调（I）｜lead 直接负责，不需子代理
- #684 六维度总路由（已被 #753/#719/#720 收口）；#589 交付总账（跨会话接续）。

---

## 并行批次安排（同步推进，写集互斥 ≤2）

| 批次 | 并行任务（写集不相交） | 说明 |
|---|---|---|
| **Batch 1** | W-A(A1) + W-G(G1/G2) | 后端缓存底座(src/lib cache) + 安全鉴权(src/app,auth)——不相交 |
| **Batch 2**（待 Batch1 收口） | W-C(C1/C2/C3) + W-H(H1) | durable+cron + 报表口径——不相交 |
| **Batch 3** | W-B(B1/B2) + W-F(F1) | 依赖 W-A 底座；click 热路径 + Offer 容量一致性 |
| **Batch 4** | W-D(D1/D2) + W-E(E1) | 前端体量红线+表格统一 + Offer CSV 导入（按域分开） |
| **Batch 5** | W-D(D4) + W-F(F2/F3) | 后端巨型文件拆分(错批避开 W-B B3) + 迟来回传 |
| **Batch 6** | 前批全部收口后 | 全盘验收、发布、关 Issue、清理 obsolete |

> 注：每批 2 个任务并发 = 两个 implementer 子代理；同步推进节奏 = 各批内对齐并行、批间依赖串行。
> 实际可并行上限受制于 `@ts workflow`/subagent 调度能力与写集冲突风险，故保守 2 并发/批。

## Ledger
`docs/sdd-session-ledger.md`（会话记忆不跨 compaction，此文件是恢复地图）。