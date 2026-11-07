# #168 批次 2 实施计划 — 点击热路径运行时集中（#138/#108/#142/#146/#104 残余）

> 派生：4 批次重组裁决（2026-11-07 用户批准「集中通盘修复」）。热路径 6 issue 全动 click.ts/求值器/编辑器共享面——集中定型，快照兼容判据写一份，全量回归每 PR 一次（非每 issue 一次）。
> 前置已满足：#135 PR-A（PR #167）已定型 CampaignConfig 快照模式；#104 S3 action 语义已上 main（a61321f/#159）。

## 需求澄清（§11）

- **结合子**：schema 半边已由 #139 epic + PR #166 集中收口（0029 19 列）；本批是其 runtime 半边 + 编辑器表达力半边。职能面：后端（求值器/输出/入站三层）+ 前端（过滤器面板）+ 业务投流（过滤策略表达、bot 止损）。
- **自答轮 1（schema 前提，已查证）**：`filter_or`/`offer_selection`/`limit_clicks` 在 migrations/ 与 shared/ **零命中** → #138 需迁移 0030 + zod 扩展。`redirect_type` 已有列（0016/0020）✓。filters 数据形态 = flow 行 JSON（#142 验收口径），per-rule `mode` 优先落 filters JSON；`offer_selection` 落列。
- **自答轮 2（语义交叉防重复）**：#108 的 offer_type=action / landing.type=action **必须复用** #104 S3 已定的 action 分支（show_text/show_html/show_404/do_nothing/send_to_campaign），禁止第二套 action 实现。#138 的 "Do Nothing 兜底" = 过滤 reject 后无 flow 可落时的行为，与 S3 do_nothing 同枚举不同触发位，PR-1 内定案。
- **已裁决（2026-11-07 用户确认，全按推荐）**：
  1. **#146 bot list → a) 实体 CRUD** + add/exclude + 引擎消费；官方库 Cron 同步后置叠加。
  2. **#138 triggers 家族 → 递归出批次 2**：独立 P3 issue（Cron 轮询架构）挂 #168 尾部。
  3. **#138 运营便利 → Equalize + Import-Export 并入 PR-1** 编辑器面；Favourite 独立 P3 递归。

## 拆分（3 PR，批内顺序 = epic 定序：求值器 → 输出 → 入站）

### PR-1 求值器层（#138 核心 + #142）
- **迁移 0030**（expand-only）：`flows.offer_selection TEXT NOT NULL DEFAULT 'before_click'`；`filter_or` 落列（BOOLEAN 默认 0=AND，列优于 JSON——查询可见、索引可加）。
- **zod/shared**：过滤器枚举统一 6+1 维（country/device/source/sub_id/keyword/limit_clicks 对齐引擎现有 6 维）；per-rule `mode: accept|reject`；flow 级 `filter_or`。
- **引擎 click.ts**：per-row mode 反转语义；filter 间 AND/OR（注意与既有同 filter 内 values OR——`f.mode==="OR"?some:every`——是两层，勿混同）；Limit clicks 计数（AE 聚合查询 or DO 计数器，PR 内按热路径成本定案）。
- **编辑器**：过滤器面板 3→6+1 维 + mode 下拉 + filter_or 切换；#142 Country 过滤器 "Insert from a list"（读 geo_profiles）+ 预置档案 6→14 条。
- **回退判据（存量兼容，写一份）**：filters JSON 无 mode → accept；flow 无 filter_or → AND；offer_selection 缺省 → before_click。存量 flow 匹配结果不变。
- 验收：枚举一致性单测；reject 路径 e2e；filter_or AND/OR 单测；geo 插入 e2e；存量 flow 回退回归。

### PR-2 输出层（#108）
- click.ts redirect 四分支：301/302（status code）/meta（200+meta refresh）/js（200+script location，referrer 隐藏场景）；clickToken 传递不丢。
- offer_type=local/redirect/preload/action 分支（action 复用 S3）；landings.type 同构分支。
- 回退判据：redirect_type 默认 '302' 行为不变（显式配置才生效——301 有缓存语义，禁默认）。
- 验收：301/302 状态码断言；meta/js 响应体含 token；302 回归。

### PR-3 入站层（#146 + #104 核销）
- **迁移 0031**（若裁决 a）：bot list 实体表 + add/exclude 增量语义；CRUD 路由。
- enableSpambotList 真联动（开=名单入 bot 判定链）；exclude 名单优先豁免（已知误杀可救）。
- #104 验收勾稽：S1 双行 flow e2e 分流断言补跑；S2/S3 已有测试链接核销后关 #104。
- 验收：名单 IP 判 bot 且不计 cost；exclude 豁免；开关关=零消费回归。

## 改动文件

| PR | 文件 |
|---|---|
| PR-1 | migrations/0030、shared/entities.ts、src/routes/click.ts、click.test.ts、web EntityEditor.tsx、src/lib/settings.ts（预置 14 条）、issue-checks entry 138/142 |
| PR-2 | src/routes/click.ts、LP 路由（landing.type）、click.test.ts、issue-checks entry 108 |
| PR-3 | migrations/0031、botlist 路由、src/lib/settings.ts、click.ts bot 链、e2e、issue-checks entry 146 + 104 勾稽 |

## 风险

- 中：求值器语义扩展改变匹配路径——三层默认值全部保持存量语义（accept/AND/before_click/302），回退判据集中定义集中评审。
- 中：301 缓存语义生产影响——仅显式配置生效。
- 低：迁移 0030/0031 均 ADD COLUMN 型（expand-only 守卫兼容）。
- AE d2 槽位契约：本批不改（#135 已定）；Limit clicks 若走 AE 聚合只读不写。

## 验收与度量（§12）

- KPI：每 PR `npx vitest run` 全绿（基线 607）+ tsc + check:bundle + e2e 全量一次/PR；preflight-push 镜像 CI 绿。
- 测试脚本：`npx vitest run`；`npx playwright test`（preview 环境）；issue-checks `node ops/scripts/ci/issue-checks.mjs`。
- 批次收口（#168 epic 清单）：成员原验收全过；兼容判据一份集中定义；CampaignConfig/FlowConfig 快照演进仅 PR-1 一次。
