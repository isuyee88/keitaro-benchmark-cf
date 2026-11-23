# 投入运营的 10 大阻塞（2026-11-23，迭代执行版）

> 排序口径：先看是否挡住「能发布、能真实联调、数据与钱正确」，再看影响面。
> `[M]` = 本会话实测（命令 + 真实输出 + 退出码）；`[A]` = 代码/文档取证，未实测复核。
> 迭代机制：逐项「验证 → 修复 → 验收（命令 + 退出码）→ 下一项」；每项完成即更新状态列并附证据。

| # | 阻塞 | 证据 | 归属 | 验收 | 状态 |
|---|---|---|---|---|---|
| 1 | 已验证交付物滞留工作树（55 文件改动 + 13 未跟踪），无法进入 main | `[M]` `npm run lint` exit 0；`npm test` 286 文件 4945 + 16 全绿 exit 0；`git diff origin/main --name-only` = 55 | DevOps+QA | 原子提交 → PR → 独立审查 APPROVED → merge | ✅ PR #449 合并（c7c28eb，2026-11-23 14:22）；独立评审 APPROVED（仅 2 条 P3）；合并前 head b9087b4 全量门禁独立复跑 lint 0 / typecheck 0 / 4945+16 全绿 |
| 2 | 生产部署锁：0057 未登记但 users 表已存在，迁移守卫拦截 | `[M]` 2026-11-23 早前 guard exit 1；docs/0057-users-reconcile-plan（57 条台账止于 0056） | DevOps | 方案 A：0057 幂等化 + 守卫同定义放行；单测 12/12 exit 0；真实远端 guard exit 0；部署后 `d1_migrations` 含 0057–0061、users 仍 1 行、schema_version=1.59.0 | ✅ 已上线：迁移 `ops/run.mjs d1 migrate prod` exit 0（台账 62，0057–0061 全登记）；Worker 版本 `3b670b99`（tag `gh-c7c28eb…`）；health ok / db 1.59.0 / users 1 行；域名对账重挂 t3.isuyee.com。**注意**：本次按用户指示越过发布证据门禁（#453），capture 资格已手工重建 |
| 3 | 真实联调链断：`dev:remote` `/api/health` = degraded/db=unreachable；点击 302 P95 无真实边缘实测 | `[M]` 根因定位：`<subdomain>.workers.dev` 的 edge-preview exchange 被 DNS 污染且不可达（122.248.226.57 + 伪 IPv6，直连 000；`api.cloudflare.com` IPv4 正常、edge-preview API 200）→ dev:remote 38–53s ready、D1 查询 42s 超时 | DevOps+后端 | 真实边缘 `click-302-perf` P95 < 300ms | ❌ 已实测：Worker 侧 p50 297 / **p95 355 / p99 1049ms**（60 样本，Server-Timing），未达标；主因唯一性 DO 往返。详见 #443 评论 |
| 4 | Limit clicks 名额泄漏：选定 Flow 即扣名额，转走/下游失败不退还 | `[M]` Issue #442（PR #441 独立审查 3 轮 P2 未关闭） | 后端 | Issue #442 验收：转走/失败不消耗名额的单测；并发 N 次对上限 K 恰好放行 K | ⬜ Issue #442 |
| 5 | 归因窗口不可配置；tid 回传去重规则不明 | `[A]` grep `src/routes/postback.ts` 无 attribution_window/window_minutes；docs/uniqueness-three-layer-design-2026-11-15.md | 后端 | 可配置归因窗口单测（窗口内外）+ 重复 tid 回传幂等单测 | ⬜ |
| 6 | 缓存全量失效：任一管理端保存 bump 全局版本，全部 Campaign 冷读 KV | `[A]` src/lib/live-config-cache.ts:395-399 注释自证「管理写路径已改用 bump 全局版本」 | 后端 | 单测：改 A 不影响 B 缓存命中；点击路径缓存热时 D1 读 0 次 | ⬜ |
| 7 | Bot 多信号判定只在影子期：只写证据不改判定 | `[M]` src/routes/click.ts:543-544 注释「#304 阶段1 影子期…只观察不改 isBot」 | 后端 | 带开关的强制模式 + 真实回放误杀率报告 | ⬜ |
| 8 | Lighthouse 自动化不可用（React 无法挂载），性能基线不可复测 | `[M]` Issue #440（bug,p0）；Phase0 报告 Performance 56 仅为单次匿名移动导航 | QA+前端 | 已登录桌面/移动 Lighthouse 各项 ≥90 可重复取证（同一固定任务） | ⬜ Issue #440 |
| 9 | e2e 基线红：15 文件套件 215/8 failed；object editor / grouped report filter / Offer options 根因未确认 | `[M]` docs/i18n-migration-tracking.md 2026-11-23 记录（goal-round4 基线 0/6 vs 候选 1/6） | QA | 全量 e2e exit 0；修不了的逐个开 Issue 定根因 | ⬜ |
| 10 | 满额备选 Offer / cost_pull 无运行时：满额流量直接浪费、成本不回写 | `[A]` grep cost_pull 仅 entities.ts:629（schema）与 admin.test.ts；click 路径无引用 | 后端 | e2e 证明满额切备选 Offer；或明确标「未实现」并开 Issue 决策 | ⬜ |

**在册但不进前十**（安全加固按用户偏好放后；对标差异不挡上线）：admin 无 CSP（branding.ts 有、admin 无）；Issue #437 `/settings/main` 偶发 Failed to fetch；Issue #436 域名管理字段对标差异；Issue #438 出站 Tracking Link URL+宏构建器缺失；i18n 迁移 233 文件（完成 0.4%）；Keitaro 262 项手工清单（docs/keitaro-core-business-manual-checklist.md）。

**本轮（PR + 合并后部署）处置 #1、#2；#3–#10 按序迭代，每项独立验证与验收。**

## 对标 Keitaro 差距排名（2026-11-23 增补，独立于上方运维阻塞）

> 口径：#135–#148 对标系列已全部凭生产证据关闭（2026-11-13 至 11-18；抽查核对代码：#70→PR #419-421 多用户权限、#290→PR #353 Offer 结算确已实装）。下列为关闭范围之外的核心差距，按「第一天真实投放」的影响从重到轻排序。安全加固按用户偏好不计入。`[A]` = 代码/文档取证，未实测复核。

| # | 差距（维度） | 证据 | 分类 | 验收 | 状态 |
|---|---|---|---|---|---|
| K1 | 广告平台转化回传无原生集成：FB CAPI / TikTok Events / Google 均未实装，无 Pixel/JS 注入，Integrations 页仅 6 张静态卡片 + mailto（流量平台/来源管理） | `[A]` web/src/pages/Integrations.tsx:5-48；grep pixel/fbq/ttq 全仓仅 settings.ts:181-184（trackingSnippet 注释自证存储未消费）；keitaro-core-business-manual-checklist.md:34-54 维度2 未验证 | 完全缺失（通用 S2S URL postback 已有） | 配置 FB CAPI（或 TikTok Events）目标后，真实转化 5 分钟内平台事件管理器出现带 click 参数事件，S2S 日志 200 | 🔄 设计文档编写中（分支 feat/k1-capi-plan） |
| K2 | Landing 仅单 HTML（local）与 redirect；ZIP 整站上传存 KV 不解包，无法托管多文件落地页（LP 承载） | `[A]` src/routes/admin.ts:332-333（注释「不做解压」）；src/lib/landing-delivery-runtime.ts:204（仅 local/redirect）；platform-capability-parity-plan §7 D′ | 有但弱于 Keitaro | ≤5MiB ZIP（index.html+css/js 子目录）经绑定域名可访问完整站点，CTA/Offer 宏替换生效 | ⬜ |
| K3 | 报表分组维度少于 Keitaro：无 City/Region/ISP/IP/Language/Connection/Keyword（Geo 仅国家级），城市/ASN/关键词已采集进 b19/b20 却不可分组 | `[A]` src/lib/report.ts:250-294（DIMS 白名单 15 维）；audit-remediation-results-2026-11-11.md:43-44；#141 关闭范围未含维度扩展 | 有但弱于 Keitaro | 按 City、ISP、Keyword 依次分组，样本点击返回非空且计数正确 | ⬜ 排队（feat/k3-report-dims 副本待启） |
| K4 | Offer 无批量 CSV 导入：全站唯一导入端点是转化导入，联盟 offer 列表只能逐条手建（Offer/联盟网络管理） | `[A]` src/routes/conversions.ts:37（唯一 /import）；web/src/pages/maintenance/ImportConversions.tsx | 完全缺失（导出已有） | 50 行 Offer CSV 按模板导入出现 50 条，重复导入幂等（外部 offer id 去重） | ⬜ 排队（feat/k4-offer-import 副本待启） |
| K5 | 原点击上下文硬上限 7 天 TTL（另每片 1024 条/共 26 万条偏斜更早满片）：迟到转化失联，「可配置归因窗口」物理上不可超 7 天（S2S 归因；与 #444 相邻但为存储层独立硬边界） | `[A]` shared/click-context.ts:3（TTL=7d）；platform-capability-parity-plan §3.2 | 有但弱于 Keitaro | 第 8 天到达的真实转化仍按 clickid 归因入对应 Campaign 报表（或明确 D1 兜底路径与缺失状态） | ⬜ 与 #444 一并设计 |
| K6 | 报表数字为 AE 采样加权估计，单条 blob 超 14KiB 软预算整条点击投影被丢弃且无采样/丢失披露：与联盟对账出现不可解释偏差 | `[A]` src/lib/report.ts:33-34；audit-remediation-results-2026-11-11.md:69-72 | 有但弱于 Keitaro | 注入超限样本+采样回放后，UI 显示采样率/丢弃条数，加权误差不超声明阈值 | ⬜ |
| K7 | 无全量异步导出：点击/转化/报表导出仅当前页或有界范围，大规模对账/结算不可行 | `[A]` audit-remediation-results-2026-11-11.md:22（R10） | 有但弱于 Keitaro | 任意大日期范围异步导出行数=D1 count(*)，可重试、可重复下载 | ⬜ |

**迭代顺序（合并两表）**：部署解锁（#1/#2 ✅）→ 真实边缘 P95（#3，实测 355ms 未达标，唯一性 DO 往返为主因）→ #442 名额退还（#4，实现中）→ K1 回传集成（设计 PR #452 已开）→ #444+K5 归因窗口+TTL 一并设计 → K3 报表维度 → K4/K7 导入导出 → K2 LP 整站 → K6 采样披露 → #6 缓存精准失效 → #7 Bot 强制模式 → #8 Lighthouse → #9 e2e 基线 → #10 备选 Offer/cost_pull。

**发布门禁偏差登记**：本次部署按用户明确指示越过发布证据门禁（preflight 状态 / stage 业务证据 / 自动回滚），迁移仍走 expand-only 守卫；记录与补做要求见 #453。下次发布默认不得沿用，须重新取得明确指示。
