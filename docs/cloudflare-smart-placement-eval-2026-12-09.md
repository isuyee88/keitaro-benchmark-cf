# 启用 Cloudflare Smart Placement 的影响评估（2026-12-09）

> [!NOTE]
> **实施状态更新（2026-12-25）**：本文 TL;DR §4 推荐的**「拆双 Worker：边缘点击 Worker 不开 Smart Placement + 后端控制面 Worker 开 Smart Placement」**已于 Issue #1899（PR #1901 / #1903）正式上线生产——`keitaro-benchmark-cf`（Worker A）保持边缘就近，`keitaro-benchmark-admin`（Worker B）启用 `placement: { mode: "smart" }`。现行拓扑与防错配规则见 [**`docs/dual-worker-hot-path-architecture.md`**](dual-worker-hot-path-architecture.md)。

> 需求原文：「如果启用 Cloudflare 对我们项目的影响，请评估？启用 Smart Placement 来查看 Cloudflare Smart Placement 决定的性能影响」。
> 结论：项目**已全量运行在 Cloudflare Workers**，本题实际要启用的是平台能力 **Smart Placement**（对应 2026-12-09 steering brief「Smart Placement：管理端读路径」）。
> 本文件给出官方语义、分路径影响、预期观测、启用/回滚手册与更优替代。引用数字均有出处；实测证据见 §7。

## 1. TL;DR

1. 本项目不是「要不要上 Cloudflare」，而是「要不要在该 Worker 上开 Smart Placement」。启用入口只有一行配置，成本低、可即时回滚，且 Cloudflare 自带 1% 基线对照与「变慢自动回退」护栏，**作为受控实验启用是安全的**。
2. **预期收益在当前架构/流量下 ≈ 0**：点击热路径早已 colo-local 化（稳态零 D1），子请求目标全是 Cloudflare 管控的服务（D1/KV/DO/AE），没有「远处第三方 origin」可搬近；生产流量约 6 击/小时，Smart Placement 大概率判 `INSUFFICIENT_INVOCATIONS`（不产生搬站决策）或保持 local-only。
3. **风险点**：placement 是 per-worker 的，一旦它决定把算力搬向 D1 主库所在地（现 `WNAM` 美西），APAC 用户**每一次点击**（含今天免费零 D1 的暖击）都要多付 2× 跨太平洋转发腿（≈130–200ms/way 量级），足以击穿点击 302 严格 P95<200ms 的 K1 门槛。主要靠官方「显著更快才转发」启发兜底——但 6 击/小时的采样下，1% 基线（≈1.4 击/天）和自动回退都不敏感。
4. **真正的大杠杆不是 Smart Placement**：把 D1 主库从 WNAM 移到 APAC 用户区（或确保读复制副本在 APAC 真正激活）读写都降腿；要让「管理端读路径」受益，官方推荐形态是**拆双 Worker**：边缘 Worker（鉴权/点击，不 placement）+ 后端 Worker（近 D1，开 placement/region hint）。
5. **实验设计**：启用 → 等 ≥15 分钟分析 + 积累流量 → 用 `cf-placement` 头（`local-X` vs `remote-Y`）看它把算力放哪 → 用 AE `d7` 按 colo 对比 hot/cold 的 P95 → 异常即回滚（`mode:"off"` 或 versions 回退）。

## 2. 背景：项目当前 Cloudflare 足迹

- 全仓即 Cloudflare 单栈：Workers（Hono）+ D1 + KV×3 + DO×3 + AE×3 + Workers Static Assets(SPA)。
- 生产入口 `p.isuyee.com` 是 Workers 自定义域（天然走 Cloudflare 代理），另有 workers.dev。在线版本 = 远端 main `gh-1a2dcbdd15b067f5b7beb9ef961186ee4f168721`（本节实测，§7）。
- 所以「启用 cloudflare」在本仓语境里不是二选一开关，而是「启用某项 Cloudflare 平台能力」；本次特指 Smart Placement。

## 3. Smart Placement 官方语义（developers.cloudflare.com/workers/configuration/placement/，页面更新 2026-10-12）

- 作用：按**请求 duration**（算力 + 子请求往返）与「转发附加的网络延迟」权衡，把 Worker 放在「离子请求目标更近」的位置，减少与后端（数据库/API）的往返。
- 模式：`mode:"smart"`（自动选，多后端/未知位置）；`region:"gcp:us-east4"`/`host`/`hostname`（显式 hint，单后端已知位置）。
- **per-Worker** 设置，且**只作用于 fetch event handler**（RPC/命名入口、cron 不受影响）。
- **只考虑已有流量的边缘位置**：Workers 从没在某个位置收到过流量，就不能被搬到那里。
- 启用后最长 ~15 分钟完成分析；要求**多位置、持续一致**的流量。
- 状态（API `GET /accounts/{a}/workers/services/{name}`）：`SUCCESS`（已优化）、`INSUFFICIENT_INVOCATIONS`（流量不足、没有决策）、`UNSUPPORTED_APPLICATION`（变慢被自动回退，<1%）。
- 用 **1% 请求不按 placement 转发**做天然基线对照。
- 响应头 `cf-placement`：`local-X`（就近运行）/ `remote-Y`（被转发到 Y 运行）。注意官方提醒该头可能在 beta 结束前移除。
- 静态资源（Static Assets）**始终**从离用户最近的边缘出；经 binding 取资源才跟随 Worker 位置。
- 官方对「边缘鉴权 + 后端数据」这类形态的推荐：把逻辑拆成**两个 Worker**，只给后端 Worker 开 placement。

## 4. 分路径影响分析（本 Worker）

### 4.1 点击热路径 `/c/:token`（302，用户可见，SLO 最硬）

现状（docs/click-302-p95-2026-11-26.md + wrangler.jsonc 注释）：

- 读侧已 colo-local 化：isolate memo → colo-local L1 快照（#perf-P0-A）→ Cache API → KV → D1；容量判定（offer-capacity-cache）同链。**稳态命中 = 零 D1**，worker_ms 亚毫秒~几毫秒；冷击付 ≈1 次 D1 往返（~160ms，主库 WNAM）。
- 写侧：唯一性/访客 DO 按**入口 colo** 分片（#455，留本地）；D1 写入走 WNAM 主库（同步下限）。
- 验收：客户端首跳 302 P95 严格 <200ms、≥200 样本（ops/scripts/dev/latency-probe-evidence.mjs）；真实用户口径 = AE `d7`（bridgeTimeMs）P95，分 hot/cold。

Smart Placement 会怎么算这道路径：

- 它衡量「搬到 X 省下的子请求时间 vs 搬过去要付的转发延迟」。子请求目标是 D1(WNAM)/KV/DO/AE，全部是 Cloudflare 管控服务，热路径上**已经**把配置搬到了点击所在 colo（L1 快照 = 手动版的「就近」）。
- 若它把算力搬去 WNAM 附近：APAC 用户**每击**多付 2×跨太平洋 RTT（转发落地 ≈130–200ms/way 量级）。暖击今天省下的是 0 条 D1，冷击只省 ~160ms——两档都**不净赚**。
- 基于官方「显著更快才转发」权衡，预期结论是 **local 更快 → 不搬**（即：启用后对点击路径**可观测影响≈0**）。
- 若它误判转发：暖击 TTFB 会被跨太平洋报价极大化，**直接威胁 K1 严格 P95**。护栏（1%、自动回退）在小流量下不敏感，这点作为主要风险如实记录。

### 4.2 管理端读路径（steering brief 的意图「Smart Placement：管理端读路径」）

- 报表/列表 = 多次 D1 查询（重读、多行），另有 AE/DO/KV。操作者是单一用户（本机经 TUN → AMS/LHR 入站，§7 实测 colo=AMS）。
- 对「多轮 D1 重查询」，把算力搬近 WNAM 可省 N×~160ms、只付 1 次转发腿 → **重查询大概率净赚**。
- **但 placement 是 per-worker**，开在唯一 Worker 上会**同时**作用于点击热路径——你没法只对管理端生效。这正是 §6 建议「拆 Worker」的原因。
- 收益主体是非用户可见的单 operator 路径，优先级低。

### 4.3 Cron / 连接器 / 其它

- Cron scheduled：非 fetch handler，不受 placement 影响（照常在所选边缘执行）。
- 外部 API 子请求（sources/nets 连接器 Trillion/ActiveRevenue/PropellerAds、域名编排/巡检调 Cloudflare API、IP 库下载）：是唯一的「真·第三方 origin」。但低频、非用户路径、超时宽松，对 placement 评分权重低；真要先优化这些，用 `region`/`hostname` hint 即可，不需要全域 smart。

## 5. 预期观测结果（启用后你该看到什么）

| 观测项 | 预期（当前流量下） | 说明 |
|---|---|---|
| `cf-placement` 头 | 大多 `local-X` 或短暂消失 | 出现在已启用 but ≤15min 分析期；`remote-Y` 出现才说明真的搬了 |
| placement API 状态 | `INSUFFICIENT_INVOCATIONS` 居多 | 6 击/h 且位置单一 → 无决策 |
| AE `d7` P95（hot） | 不变 | 无转发即无变化 |
| AE `d7` P95（cold） | 不变或微变 | 几何上净赚有限 |
| 1% 基线请求 | 天然对照组 | 小流量下 ≈1.4 击/天，不可作为统计对照，只能作定性参考 |

若出现「暖击 `remote-*` 转发 + hot P95 显著上升」→ 立即回滚（§6.4）。

## 6. 启用 / 观测 / 回滚手册

### 6.1 配置改动（一行）

在 `wrangler.jsonc` 顶层（`version_metadata` 旁）加：

```jsonc
// Smart Placement 受控实验（2026-12-09 评估）：per-worker，只作用于 fetch handler。
// 预期低流量下判 INSUFFICIENT_INVOCATIONS/local-only；若出现 remote-* 转发且暖点
// P95 恶化 → 回滚 mode:"off"（K1 严格 P95<200ms 把关）。
"placement": { "mode": "smart" },
```

本仓 wrangler 4.164.0 的 `config-schema.json` 顶层/env/previews 均支持 `placement.mode ∈ {"off","smart"}`（另有 targeted+region/hint 形式）；`previews` 默认继承。改到 `ops/scripts/dev/latency-probe.mjs` 不影响既有 wrangler.jsonc 断言测试（它们只做 JSONC 解析与 class_name/binding 匹配）。

### 6.2 观测增强（建议同 PR，小改动）

`ops/scripts/dev/latency-probe.mjs` 每样本增采 `cf-placement` 头，输出 `cf_placement`（local-X/remote-Y/absent）并进 JSON 汇总。该文件已有 `latency-probe.test.mjs`，加两条断言即可（absent=未启用、remote-* 存在时按位置分组）。

### 6.3 发布路径（遵守仓库门禁）

1. 在**等于远端 main** 的 checkout 建分支（distinct from 卡 46 的本地 main —— 当前本地落后 46 个提交）；
2. 合并上述两处改动，提交 → PR（CI 全量矩阵）→ 合并 → `deploy.yml` 在 GH Actions 用仓库 secrets 跑 `node ops/run.mjs deploy prod --yes`（placement 属 worker 配置/版本，随部署生效，不影响 D1/DO/cron/资产）；
3. 上线后按 §5 观测 ≥1 天（流量低，需给分析窗口）。

### 6.4 回滚

- 首选：`placement.mode` 改 `"off"` 再发一版（等于恢复现状）；或
- versions 滚动回退到上一版本（placement 随版本/deployment 配置）。

## 7. 本次实测证据（只读，2026-12-09）

- 在线生产 = 远端 main：`GET https://p.isuyee.com/api/health` 返回 `tag: gh-1a2dcbdd15b067f5b7beb9ef961186ee4f168721`，与 `git ls-remote origin HEAD`（`1a2dcbdd…`）一致 → 评估可对最新 main 说话。
- **当前未启用 Smart Placement**：5 次 `/api/health` 响应头均**无 `cf-placement`**。
- 本机入站 colo = `AMS`（cf-ray 后缀 `26-AMS`），与既有「本机经 TUN 到 AMS/LHR」事实一致 → 本机 wall-clock 仍不可作验收（沿用既有 AE `d7` 判据）。

## 8. 更优替代（若目标真是「降低管理端读路径 / 冷击延迟」）

1. **D1 主库迁移到 APAC 用户区**（读写都降腿，冷击 ~160ms → ~10-30ms）。这是比 Smart Placement 大得多的单一杠杆；需走 D1 迁移流程、评估写入一致性窗口。
2. **确认读复制副本在 APAC 激活**（`read_replication: auto` 已开但「副本不活跃回落主库」是 2026-11-26 就存在的回落路径，见 click-302-p95 文档）——把 APAC 冷读真正压到副本，而不是指望搬算力。
3. **拆双 Worker（官方推荐形态）**：边缘 Worker 承载点击/鉴权（不 placement，保用户侧就近）；后端 Worker 承载管理端重查询（开 `placement`，或更直接给 `region` hint 指 D1 所在云区域）。这正好实现 steering brief「Smart Placement：管理端读路径」的意图，且不触碰点击热路径。
4. 若只想验证平台能力而无意承担点击路径风险：在 Preview/隔离环境单独开 Smart Placement 做观测。

## 9. 结论

- **要不要启用**：可以启用，但请把它当**有界实验**而非「性能优化」——当前架构/流量下预期收益≈0、风险集中在点击热路径被误转发。
- **启用方式**：一行 `placement.mode:"smart"` + 探针增采 `cf-placement`，走 PR→CI→自动发布，配好回滚（`off`）。
- **判据**：AE `d7` P95（hot/cold/按 colo）+ `cf-placement` 分布；暖击 `remote-*` 或 hot P95 恶化即回滚。
- **要想真见效**：D1 主库迁徙（读写降腿）/ 读复制 APAC 激活 / 拆双 Worker，三者任一都比全域 Smart Placement 更能落地「管理端读路径」与「冷击」目标。