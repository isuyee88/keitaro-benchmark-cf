# #104 Flow Schema 三类规划（S1 多行 rotation / S2 Direct URL / S3 Action）

日期：2026-11-07｜状态：已定案，按 S1→S2→S3 串行实施
依据：issue #104 正文（对标 docs.keitaro.io streams.html「Schema」节）+ 0024 表结构 + click.ts 决策链现状

## 需求澄清（§11 结合子 + 自问自答）

**结合子命中**：技术轴 = 后端（迁移/点击热路径/KV 快照）+ 前端（EntityEditor rotation_panel）+ 平台基建（expand-only 迁移守卫）；业务轴 = Offer 归因（多行分流改变 offer 绑定语义）。
**为什么现在提**：#73 关闭时 rotation_panel 以 disabled 骨架挂账；#101/#103/#107 已把 flow 决策链补齐，Flow 面板（#105）与 Monitoring（#106）都依赖 #104 先行，是 Flow 线的最后一块主路径缺口。

自答澄清（歧义 → 结论）：

| # | 歧义 | 结论 |
|---|---|---|
| 1 | S1 新表 vs flows JSON 列？ | 按 issue 定案用新表 `flow_schema_rows`（可索引、行级演进不挤 flows 列）；KV 快照把 rows 内嵌进 FlowConfig |
| 2 | S1 行缺 offer_id 时？ | 行级 offer 优先，缺省回退 flow.offer_id，再回退 payload.offerId（与 2.2 现链一致） |
| 3 | S1 Before/After Click 差异？ | Before Click = 点击时按行 offer 直接 302（本期实现）；After Click = 回传后再归因 offer，需 postback 循环，超出 S1 → 挂账到 S1 issue 评论，不在本期实现 |
| 4 | S2 direct_url 与 offer 绑定优先级？ | direct_url 完全取代 offer 决策（Keitaro 语义：Direct URL schema 不走 offers）；direct_url 与 rows 互斥（编辑器+校验层拦） |
| 5 | S3 与存量 schema_type 列关系？ | schema_type(redirect/preload/action) 是死列（存而不用），不动它；S3 用新列 `action_type`/`action_payload`，语义冲突留 #108 统一收编 |
| 6 | S3 各 action 写不写 AE？ | show_text / show_html → 写 AE 后 200 返回内容；show_404 / do_nothing → 不写 AE（与现有 404 不计数口径一致） |
| 7 | S2 非 https 拒存在哪层？ | zod refine（entities.ts direct_url 仅 https、非本域）+ 点击侧防御性校验（不合规回退 offer 链） |

## 分期与验收（验收口径直接引 issue #104）

### S1 多行 rotation（迁移 0025，expand-only，schema_version 1.23.0）
- `flow_schema_rows(id INTEGER PK AI, flow_id INTEGER NOT NULL, landing_id TEXT, offer_id TEXT, weight INTEGER NOT NULL DEFAULT 100, position INTEGER NOT NULL DEFAULT 0, created_at, updated_at)`；索引 `idx_fsr_flow(flow_id)`；无 RENAME → CI 自动通道可 apply
- 后端：entities.ts `flowRowsSchema`（行数组校验，循 jsonRows 模式）；admin.ts flows PUT 事务内 delete+insert 行；flow-config.ts FlowConfig 增 `rows?`（快照内嵌，syncCampaignFlows 二查 join）；click.ts selectedFlow 确定后二级加权抽行（复用 hash32 相对权重；weight 全 0 → 跳过行级回退 flow 默认）
- 前端：EntityEditor rotation_panel 实装——行增删、行内 landing/offer 下拉、weight 数字输入；互斥面板切换（rows / Direct URL / Action）
- 验收：编辑器可增删行；权重和≠100 允许；vitest 两行 50/50 十次 1k 采样（合计 10k）偏差 <5%；e2e 双行 flow 点击二级分流；存量单 offer flow 回归不变

### S2 Direct URL（迁移 0026，加列，expand-only）
- `ALTER TABLE flows ADD COLUMN direct_url TEXT`；zod：仅 https、非本域、可与 rows 互斥
- 点击侧：selectedFlow.directUrl 命中 → `buildOfferRedirectUrl(directUrl, clickToken)` 302（带 token）；写 AE 沿用 collectClicks 判定；防御性校验失败回退 offer 链
- 验收：Direct URL flow 302 到该 URL 且带 clickToken；vitest 非 https 拒存；e2e 同步

### S3 Action（迁移 0027，加列，expand-only）
- `ALTER TABLE flows ADD COLUMN action_type TEXT`（show_text|show_html|show_404|do_nothing）、`action_payload TEXT`
- 点击侧分支（在 offer 决策前）：show_text/show_html → 写 AE + 200 返回 payload；show_404 → 404（不写 AE）；do_nothing → 200 空体（不写 AE、不跳转）
- 验收：Show text/HTML 200 与内容；Do Nothing 200 空体不写 AE；404 复用现有路径；回归

## 涉及文件（S1 全量清单）
migrations/0025_flow_schema_rows.sql（新）；src/lib/entities.ts、src/routes/admin.ts、src/lib/flow-config.ts、src/routes/click.ts、web/src/pages/EntityEditor.tsx；测试：flow-config.test.ts、click.test.ts、e2e/object-fields.spec.ts（#73 断言更新）+ e2e 新例

## 验收与度量
- 命令：`npx vitest run`（553+ 全绿）、`npm run build && npm run check:bundle`、`npx playwright test e2e/object-fields.spec.ts`（或本地 playwright 全量，排除 prod-review）
- KPI：新增 vitest 例全绿；e2e 双行分流例绿；bundle 预算不越界（#81 红线）；回归例（单 offer flow）绿
- 每期独立 PR → CI 全绿 → squash merge → 关闭对应子 Issue 带证据评论

## 里程碑
子 Issue #1 = S1、#2 = S2、#3 = S3（挂 Milestone「Flow/对标能力补齐」）；继续判据 = 每期验收全过；调整判据 = S1 分布偏差>5% 连续 3 次（抽签算法疑缺陷，回设计）；终止判据 = 无。
