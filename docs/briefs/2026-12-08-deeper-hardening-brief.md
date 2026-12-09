# Task Brief（2026-12-08 · DEEP-1）：点击热路径深度硬化 + S2S 出站宏补齐 + 配置 env-var 收口 + issue 治理

> 本文件 = 对原始需求「评审项目与开放 issue、定优先级/更新/关闭/舍弃；配置 TTL 入 Workers env var；要更深不要更大；先答四问再按 brief 改写」的**改写产物**。
> 后续一切实现以本 brief 为准；实现前先读 `docs/briefs/` 下更早的 `task-brief-wc8.md` 与本轮关联 issue 最新评论确认范围未变。

## 0. 改写后的题目（一句话）

**在不扩大功能面、不新增外部适配器、不动 D1 迁移语义的前提下，把跟踪平台做到「行业对标水平」的深度硬化：**
(1) 302 点击热路径剩余的同步 KV/D1 读与判重 Durable Object 往返全部改为「302 前不等待」（SWR / stale-if-error / 先响应后刷新），并复核高水位容量缓存引入的 D1 回源（承接 #976，达成热路径同步 I/O = 0）；
(2) 修复 S2S 出站宏缺口（`{external_id}` / `{sub_id_N}`），使 PropellerAds 回传从 400 恢复 200，并补往返测试；
(3) 把所有缓存 TTL / 超时等可调参数收敛到 **Workers 环境变量单一事实源**（env-tuning.ts + wrangler.jsonc vars），审计并消除残留硬编码；
(4) 按「深度优先」治理开放 issue：更新 #976/#977 生产实证、登记宏缺口、落实 #720 门禁、关闭/合并已消化项、广度票（#941/#753）拆批；
(5) 每个改动以**可复现测量 + 独立评审 + 往返/回归测试 + 生产对账**为正确性证据。

## 1. 为什么这是「更深」而不是「更大」（评审定调）

- **一个用户可感的目标被从代码与数据两个方向打到根**（302 P95 / 稳定 / 对标一致），而不是 10 个半成品堆叠。
- 广度票（#753 代码瘦身 40%、#941 战略 epic、#927/#928 外部适配器、#931 报表维度扩展）**本批不整体立项**，只做深度前置、可拆的最后一块。
- 红线：不改 UI 大改（#881/#874 只做对标一致性小修）、不改对账/归因口径、迁移 keep expand-only、禁止裸 wrangler deploy。

## 2. 四个元问题（顶尖从业者视角，直接回答）

### (1) 这个领域的顶尖从业者会做哪些「你没要求」的事
- **先立可复现测量摊子再谈优化**：多点 302 延迟探针、Server-Timing 分相、D1 rows_read 归因、AE 查询计时、CACHE_AE 命中率——没有 red-capable 的测量 loop 就不进入改代码（诊断纪律）。
- **每个改动挂可回滚开关**：env var + kill switch，单变量实验（先只翻一个仪表，回滚到旧值）再合入。
- **把性能回归守卫生成 CI 门禁**（P95 阈值、命中率、rows_read），无人为豁免（#720 的延续，不只是写文档）。
- **优化不得破坏往返契约与归因**：写入宽松/读取严格的不对称校验、reconciliation 全绿、Keitaro 口径一致（#976 的「热路径同步 I/O=0」必须同时带「对账不漂移」断言）。
- **用差分循环验证**：同一流量在旧版 vs 新版回测，而不是只报新数字。

### (2) 他们会从哪些「最原始的材料」入手（不是我整理好的）
- 生产 AE 明细**原始行**（workerMs/double7、schemaVersion、requestContext、httpStatus/bot/outbound）与 D1 conversions / postback_outbox / admin_logs 原文——本次诊断已落盘的 `tmp/diag-20261207/latest100.json`、`prod-clicks-paged.json`、`prod-raw.json` 即为样例；
- **wrangler 环境变量 / secrets 现值**（TTL 真相）+ Cloudflare deployment version 时间线（`/api/health` cloudflareVersion.id/tag/timestamp）；
- Cloudflare 用量/成本基线（cf-usage-baseline）、S0/S4 基线文档（docs/click-302-p95-2026-11-26.md、docs/evidence/2026-12-cf-baseline.md）、CI 门禁日志；
- 原始响应头 `Server-Timing: total;dur=.., worker;dur=..`（对 302 逐击采集）；
- Keitaro 线上真实行为的**黑盒观察**（对真流量/真转化采样），而不是读我们的总结；
- GitHub 开放 issue **全文**与相关 PR diff（#976/#977/#978/#1033/#1084/#1085/#1087/#1089/#720/#753/#881/#874/#941）。

### (3) 他们会使用哪些具体方法和工具
- 测量先行：`ops/scripts/dev/latency-probe.mjs`（多探测点）、`CLICK_TIMING_LOG` 分相日志（config/capacity/unique/ipdb/d1-side-effects/flow-version/paired 各相耗时）、`io-attribution.mjs`（x-d1-usage 归因）、CACHE_AE 命中率、AE SQL 计时；
- 单变量 A/B：环境变量逐项翻转（#1089 高水位 TTL、判重 DO 前置、配置/容量 SWR）并回测 P95，记录 before/after；
- 代码纪律：#976 方向（waitUntil / 单飞 / SWR / 先响应后刷新）造在 hot path 之外；S2S 宏用**往返测试**（写入端输入、读取端必须可解析，含中文全角逗号之类的 NFKC 归一教训）；
- 门禁：ci.yml  阻塞（quality/ops/unit/qa/cloudflare）+ 性能回归守护（P95/命中率/行读）；独立 reviewer（Codex module-engineer 汇总、deployment-reviewer 只读验收）APPROVED。

### (4) 除了你和我，什么能证明结果正确
- **自动化测量输出**（命令 + 退出码 + 数字）写入 evidence 文档（如 docs/evidence/2026-12-xx-*.md），任何人可复跑；
- **三个独立评审方 APPROVED**（按仓库验收契约 `docs/acceptance-contract.md`；原文所指三角色文档已于 2026-12-10 删除）；
- **生产对账全绿**：AE clicks == D1 clicks、S2S delivered/failed、postback 200、reconciliation violation=0；
- **回归测试改前红/改后绿**（正确性 + 性能双向），往返测试通过；
- 发布门禁收据（preflight / local-preflight / release.json evidenceMode=strict）、`/api/health` 版本核验、GitHub PR 状态。

## 3. 关键现状（先读核验，勿跳过）

- 热路径同步源（当前 main=a4542465）：
  `click.ts:535` d1-live-config（选择器 memo 5s expire → KV）、`:1115` d1-side-effects（D1 ≈170ms，#664 遗留）、`:1193/1206` unique DO 往返（isUnique=1 即走了它，冷 shard >150ms 代码自述）、`:1800` flow-version（D1）、`:1992` paired（D1）、`:2279` resolveCapacityOfferCached（memo→Cache→KV→D1，#1089 高水位在用量≥90% 时把 TTL 收到 15s → 近 cap campaign 高频 D1 回源）。
- 生产实证（2026-12-07）：最新 100 点击 workerMs P50 223 / P90 539 / max 2300，45 条>200ms，集群于 campaign PR_PH_4c19f1(PropellerAds PH) + SIN/CGY/MNL colo + 302 + isUnique=1；上一部署版本（356e5511=#1085）批次 P50 59ms → 中位恶化 2.8×，与 #1084+#1087+#1089 部署时间线吻合。
- S2S 宏缺口（实测根因）：`postback-outbound.ts` MACRO_PATTERN 仅支持 8 基础宏 + {unix_timestamp}/{conversion_time}，**`{external_id}` / `{sub_id_N}` 缺失**；源 1 模板 `visitor_id={external_id}` 原样发出 → PropellerAds 400（已复现：字面量 URL 单发返回 400）。转化数据本身已入库（approved / revenue 0.2），只漏 PA 侧归因。
- env-var 化现状：#1084 已把 REPORT/STATS/RANGE/ROLLUP/CRON/CONFIG_SELECTOR 等 TTL 收敛到 `src/lib/env-tuning.ts` + wrangler.jsonc vars（parseEnvInt 统一 min/max/fallback）；**需审计残留硬编码 TTL/限制**并纳入同一事实源。
- Issue 治理基线：37 个开放；p0×7 / p1×17 / p2×5。深度核心：#976、#977、#974、#1033、#978、#720、#719；广度/拆批候选：#941(epic)、#753、#927/#928/#949/#950/#951（外部适配器，独立批次）。

## 4. 本票交付（深度版，可拆 4 个子交付按序）

### D-A. 点击热路径零同步（承接 #976，目标无超时）
- 把配置/容量/判重/遗留 D1 的同步等待改为 302 前不阻塞：stale-if-error 返回上一份快照 + 后台刷新（live-config-cache 已有 SWR 雏形，#1089 已加读 OfferEpoch defer）扩展至容量与判重；
- 复核 #1089 高水位 TTL：对「接近容量」campaign 的 D1 回源频率与 P95 收益做单变量回测，必要时把高水位阈值/TTL 也做成 env var；
- 给每相加 Server-Timing 与 rows_read 归因（`collectClickSpan` 复用），交付「热路径同步 I/O = 0」断言（代理测试：暖路径不得 `DB.prepare`/同步 `KV.get`/`DO.idFromName`）。

### D-B. S2S 出站宏补齐：{external_id} / {sub_id_N}
- 在 MACRO_PATTERN 增加 `external_id`（读点击上下文，缺失置空并在日志标 `macro_absent`）与 `sub_id_1..10`；
- 补**往返测试**：模板→发射 URL→解析的生成/解析闭环，含缺失值、超长、URL 编码、全角字符（NFKC 教训）；
- 验收：PropellerAds 模板回传返回 200；把「任意未被识别的大括号宏」改为显式告警（`click_ae_projection_skipped` 同级别的 console.warn 或 admin_logs），避免再次静默失效。寄存器到新 issue 或并入 #976 相邻号（主题不同，建议单开 P0）。

### D-C. 配置参数 env-var 化收口
- 审计 src/lib 下残留硬编码 TTL/预算/限制（cap 上限、超时、memo 容量），并入 env-tuning.ts + wrangler.jsonc vars（parseEnvInt 带 min/max/fallback + 文档）；
- 输出「可调参数 → 环境变量 → 默认值 → 边界」单一事实源表（docs 一处维护）。

### D-D. Issue 治理与实证回写
- #976/#977/#978/#1033 追加 2026-12-07 生产实证备注（本次诊断数据 + timing-relevant 代码行号）并保持 open（均未达标）；
- 新开/登记 S2S 宏缺口 P0 issue（内容见 D-B）；
- 落实 #720 性能验收门禁（P95/命中率/行读 CI 断言）；
- 关闭/合并已消化项清单（附证据，须满足清理三问：全仓引用、存量数据依赖、测试/文档/Issue 承诺）；
- 广度票拆批说明（#941/#753/#927/#928 等）。

## 5. 验证（必须绿）
- `node ops/scripts/dev/latency-probe.mjs` 多点回测：302 worker 侧 P95 < 200ms（热/冷分列），相对改前不劣化；
- 热路径同步 I/O = 0 断言 + CACHE_AE 命中率 > 95% + D1 行读不增（io-attribution）；
- S2S 回传（PropellerAds 模板）200 + 宏往返测试全绿；
- `tsc` / `eslint` / `prettier` 0 error；新增单测红→绿；
- reconciliation（AE clicks == D1 clicks、delivered/failed 计数、S2S 200）全绿；
- 独立 reviewer APPROVED；发布走 `node ops/run.mjs deploy prod --yes`（strict，禁裸 deploy）。

## 6. 交付（回传）
- 本 brief 为题目改写产物；实施按 D-A→D-D 依序贪心小步合入（每步一个 PR + PR 描述含 before/after 测量）；
- 每个子交付提交 `docs/evidence/2026-12-<date>-<id>.md`（命令、退出码、数字、repro）；
- **本会话能力边界**：无 subagent spawn 工具（评审由 lead 本职执行）、无 GitHub 写令牌（issue 的 update/close 以「建议清单 + 文案」交付，待 `gh`/token 授权后由协调器执行）；UI 大改（#881/#874）不在本批。
