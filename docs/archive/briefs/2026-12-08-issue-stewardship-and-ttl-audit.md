# Issue 治理清单 + 缓存 TTL 环境变量化审计（2026-12-08，深度版前置）

> 📦 **已归档**：历史快照，保留原文与当时证据，不再维护、不再作为当前事实来源。归档策略与旧→新映射见 [archive/README.md](../README.md)。

> 状态：**分析完成、待 GitHub 写令牌恢复后由协调器执行**（本机 gh/wrangler OAuth 均已过期，hosts.yml 无 token）。
> 原则：本批只做「深度优先」的重排、实证更新与低风险合并；广度票一律拆批不整体立项；关闭/舍弃须满足清理三问（全仓引用/存量数据/文档Issue承诺），本批无满足者，故统一转化为 MERGE/DEFER 指令。

## A. 37 个开放 issue 治理总表（verdict 判定：KEEP / UPDATE / MERGE / DEFER）

| # | 标题（截） | 现优先级 | 判定 | 理由/动作 |
|---|---|---:|---|---|
| 1033 | 点击状态分档与零 I/O 契约 | P0 | **KEEP+UPDATE** | 与 #976 同源契约；追加 12-07 生产实证（热路径仍有同步 KV/D1）；作为 #976 验收锚点 |
| 976 | 点击热路径零同步 KV/D1 I/O | P1 | **KEEP+UPDATE** | 未达标：#1085 后 P50 一度 37–90ms，#1084+#1087+当前 #1089 又回弹 P50≈208–241ms、P90 539ms、45/100>200ms；写集在正文 |
| 977 | 报表查询 5x | P1 | **KEEP+UPDATE** | 未达标；实测 /api/admin/clicks（AE SQL）单页 0.9–2.3s；rollup 优先未落地 |
| 974 | 管理端读放大（消灭全表 COUNT）| P0 | KEEP | 紧邻报表/对象性能；保持 P0 |
| 978 | DO 双写改单写 + alarm 合并 | P1 | KEEP | #1089 已部分兑现（flow-cap memo）；保留 DO 治理主线 |
| 1034 | Rollup 新鲜度 SLO 水位线 | P1 | KEEP | 与 #977 rollup 优先互为前提 |
| 1035 | 成本/性能驾驶舱（302 P95 等）| P1 | KEEP | 观测层，为 #976/#977 提供收据 |
| 1036 | 运营预算本地埋点 | P1 | **MERGE→#1035** | 同为成本/性能观测；并入 #1035 作二阶埋点，避免两个半成品 |
| 720 | 性能验收门禁 P95<200ms | P1 | **KEEP+UPDATE** | 作 #976/#977 共同验收（CI 断言，非文档）|
| 719 | 架构与规范规划 | P2 | KEEP | 引用基线，不作新承诺 |
| 753 | 架构极限优化 V2（瘦身40%）| P2 | **DEFER(广度)** | “更大版本”；拆成 #976/D-A 深度批次，不整体立项 |
| 941 | epic：Keitaro 基线+自动化差异化 | P1 | **KEEP(路线图)** | epic 保持；子项按深度排序，breadth 子项独立批次 |
| 940 | E2E 选择器契约 | P2 | KEEP | 与 UI 对标小修配套 |
| 881 | 十大交互与布局设计理念全仓审查 | - | **KEEP(对标一致性)** | 只做对标差距小修，不做大改 |
| 874 | 全站 Mantine 9 官方化 | - | KEEP | 与 #881 同批，UI 演进摩擦治理 |
| 989 | AR 外部执行器 | P1 | DEFER(batch-2) | 外部执行器独立批次，不占热路径 |
| 988 | Campaign 创建最小闭环 | P2 | DEFER(batch-2) | 广度 |
| 987 | 优化引擎 P0（只提案） | P1 | DEFER(batch-1) | 依赖 #985 审批通道 |
| 985 | 提案表+飞书交互审批 | P1 | DEFER(batch-1) | 依赖 sync_jobs/#984 |
| 984 | sync_jobs 注册表整合骨架 | P1 | DEFER(batch-1) | 基础设施骨架 |
| 980 | 交互下拉化 P0 选项注册表 | P0 | KEEP | UI 一致性高频；入 #881 批次 |
| 952 | 成本口径点击维度+来源标注 | P1 | DEFER(batch-2) | 依赖适配器 #951/#950 |
| 951/950/949 | 成本只读适配器（AR/Trillion/探活）| P0 | DEFER(batch-2) | 外部适配器独立批次 |
| 928 | 流量源成本自动同步 | P0 | DEFER(batch-2) | 外部适配器批次 |
| 936 | 成本模型 CPV/多币种汇率 | P2 | DEFER(batch-2) | 与 #952 绑定 |
| 935 | 报表发现→动作闭环 | P1 | DEFER(batch-1) | 依赖报表性能 #977 基本盘 |
| 931 | 报表维度扩展 ISP/城市等 | P2 | DEFER(广度) | 扩大维度=更大；等 #977 落地后评估 |
| 927 | MaxConv 迁移导入器 | P1 | DEFER(batch-2) | 外部导入批次 |
| 926 | 联盟 Connector 产品化 | P1 | DEFER(batch-2) | vault 已动(#1084)，UI+定时同步留批 |
| 670 | 发布与验证工具链精简 | P1 | KEEP | 流程项；配合 sprint 收尾 |
| NEW | S2S 出站宏缺 {external_id}/sub_id_N | (新增) | **新建(P0)** | 本次实测 PropellerAds 400；见 B |

## B. 建议新建 issue 文案（P0，S2S 出站宏补齐）
标题：[p0][S2] S2S 出站宏缺 {external_id}/{sub_id_N}：PropellerAds 回传 400
正文要点：
- 现象（2026-12-07 生产实证）：source 1（PropellerAds-pr）S2S 模板 visitor_id={external_id} → outbox 13 条里 6 failed，最近 4 条 GET ad.propellerads.com 400 http_error（延迟约 460–480ms，attempts=1，400 不在重试集合 → 终态 failed）。
- 根因：src/lib/postback-outbound.ts 的 MACRO_PATTERN 仅 8 基础宏 + {unix_timestamp}/{conversion_time}；{external_id}/{sub_id_1..10} 缺失 → 模板字面量 {external_id} 原样入 URL；用仓库真实代码复现最终 URL，单发探针 400 复现。
- 佐证：其中两转化点击其实已采集 externalId（$1153683374880331661 等）→ 是宏缺失非数据缺失；EntityEditor 仍提供 {external_id} 候选占位符（web/src/pages/EntityEditor.tsx:230）；docs/keitaro-semantic-diff #26 早标 inconsistent。
- 范围：宏补齐（external_id 读点击上下文 + sub_id_N）+ 未知大括号宏显式告警（防再次静默失效）+ 往返测试（模板→发射→解析闭环，含缺失/超长/编码/全角 NFKC 教训）。
- 验收：PropellerAds 模板回传 200；回归门禁；写集 src/lib/postback-outbound.ts + tests + docs。

## C. 缓存 TTL / 超时 硬编码审计 → 环境变量化（承接 #1084；env-tuning.ts 单一事实源）

判定：A=建议提升为 env var；B=模块内部常量（阈值/退避/超时组，可酌情收敛）；C=业务语义（不得改默认）。

| 常量 | 文件:行 | 现值 | 判定 | 建议 env（默认/min/max） |
|---|---|---|---|---|
| EDGE_L0_TTL_MS | lib/edge-cache.ts:25 | 15000 | A 缓存 L0 TTL | EDGE_L0_TTL_MS (15s, 1s..300s) |
| L0_TTL_MS | lib/runtime-version-cache.ts:23 | 600000 | A 版本 L0 TTL | VERSION_L0_TTL_MS (600s, 30s..3600s) |
| CACHE_AGE_MS | lib/flow-click-counts.ts:15 | 5000 | A 计数缓存 | FLOW_CLICK_COUNT_TTL_MS (5s,1s..60s) |
| SUMMARY_CACHE_TTL_MS | lib/postback-log.ts:16 | 30000 | A S2S 汇总缓存 | S2S_LOG_SUMMARY_TTL_MS (30s,5s..300s) |
| GENERATION_TTL_MS / ASN_MISSING_TTL_MS | lib/ip-reputation-lookup.ts:17-18 | 60000/15000 | A SWR 桶 TTL | IPDB_GENERATION_TTL_MS / IPDB_ASN_MISSING_TTL_MS |
| SLOW_REQUEST_MS | lib/request-log.ts:7 | 1000 | A 观测阈值 | SLOW_REQUEST_LOG_MS (1000,100..10000) |
| DEFAULT_TIMEOUT_MS | lib/postback-outbox.ts:43 | 5000 | B 投递超时 | 复用 s2sTimeoutSeconds，不外扩 |
| AE_QUERY_TIMEOUT_MS | lib/cache-hitrate-query.ts:18 | 2500 | B 查询超时组 | 归 *_QUERY_TIMEOUT_MS 组 |
| PRIMARY_READ_TIMEOUT_MS | lib/cta-visitor-binding.ts:11 等 | 1000 | B 读取超时组 | 归读取超时组 |
| PROGRESSION_*_QUERY_TIMEOUT_MS ×5 | lib/progression-*.ts | 4000 | B 查询超时组 | 收敛为 PROGRESSION_QUERY_TIMEOUT_MS |
| MIN_ROLLUP_WINDOW_MS | lib/rollup.ts:141 | 1000 | B 内部 | — |
| DEFAULT_UNIQUE_KEY_TTL_MS / MAX | lib/uniqueness.ts:10-11 | 24h/365d | C 业务语义 | 不得改默认 |
| ATTRIBUTION_LOOKUP_RECOVERY_MS | routes/postback.ts:39-40 | 5000/250 | B 恢复退避 | 保持 |

- 写集（本批未执行，需授权）：src/lib/env-tuning.ts + wrangler.jsonc vars + 消费点 + env-tuning 单测 + 文档单一事实源表；每项按 #1084 模式（parseEnvInt min/max/fallback + 管理端可覆盖）。

## D. 执行者前置
- 恢复 GitHub 写令牌（gh auth login 或 GH_TOKEN）后，由授权协调器按 A/B 文案批量：UPDATE #976/#977/#1033/#720，MERGE #1036→#1035，NEW S2S 宏 issue，DEFER 打标广度票。
- C 组写集配套单测与 dev:remote 联调后才允许 deploy（strict 门禁，禁裸 deploy）。
