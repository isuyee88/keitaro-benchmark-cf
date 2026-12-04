# Task Report — W-E4 #552：Groups 补 Count 列 + 删除占用提示 + 批量分配类型标注

## 状态
**DONE** — 按 lead 的 **Ruling（保留全局单表）** 落地 #552 的「可行性确定部分」：Group 列表 Count 列（含按类型分解）已核对为 `origin/main` 既有并验证通过；本次新增**行删除占用提示（Mantine ConfirmDialog）**与**批量分配下拉的 per-type 标注**，补齐 i18n。未拆分 entity_type、未新增迁移。

## 工作树/分支
- 工作目录：`D:\suyee\affiliate\track-we4`（分支 `module/w-e4-groups`，HEAD = merge of latest origin/main）。
- 禁区遵守：**未触碰** `migrations/`、`wrangler.jsonc`、`worker-configuration.d.ts`。

## 范围判定（重要）
brief 三项目标经核对后，其中「Count 列」在 `origin/main` **已实现并合入**（后端 `src/routes/admin.ts` 的 `occupancy` 随行下发 + 前端 `MantineEntityList.tsx` 的 `groupsCountColumn`，含 `src/routes/admin.test.ts` #552 单测与 `e2e/mantine-entities.spec.ts` 用例）。故本次**真实差距**集中在 Ruling 剩余两项前端能力 + 辅助函数抽象：
1. **行删除占用提示**：Groups 行此前无删除动作；现补行级 Delete（Mantine ConfirmDialog，禁用 `window.confirm`），有占用时展示影响面。
2. **批量分配 per-type 标注**：批量分配分组下拉此前仅列组名；现标注每组当前被哪些对象类型引用。
3. **i18n**：删除确认文案进 zh/en；Count/Delete/Archive 复用既有键。

后端占用计数口径本身无需改动：按 `GROUP_REF_TABLES = [campaigns, offers, landings, domains, sources, networks]` 各表 `group_name` COUNT（`archived_at IS NULL`）。`flows` 无 `group_name`、不参与分组（bulk-group 亦拒绝 flows），已在集合层面明确排除——**未改**。

## 本次改动
### 新增共享辅助 `web/src/lib/groups-occupancy.ts`（+ 单测 `groups-occupancy.test.ts`）
- `GroupOccupancy` 类型、`occupiedEntities`（非零引用、固定顺序 campaigns→networks，含防御性未知键）、`occupancyTotal`、`groupOccupancyDetail`（per-type 文案）、`groupOptionLabel`（下拉标注）。
- 抽成纯函数以与 Count 列 / 删除确认 / 批量下拉共用同一口径，便于单测。

### 前端 `web/src/components/MantineEntityList.tsx`
- **Count 列接线**：`groupsCountColumn` 改为复用 `groupOccupancyDetail` / `occupancyTotal`（渲染/`data-testid`/title 保持原样，e2e 兼容）。
- **行删除（占用提示）**：新增 `row-delete-<id>` 动作（仅 `groups && writable`），点按走既有 `ConfirmDialog`（danger 色调、confirmLabel=「归档/Archive」、**禁用 window.confirm**）：
  - 有占用：`groups.deleteInUse` 显示「被 N 个对象引用（per-type 明细）+ 在用组无法归档需先移除/改派」；
  - 无占用：`groups.deleteEmpty` 标准归档确认。
  - 确认后 `DELETE /api/admin/groups/:id`；后端对仍被引用组返回 **409 + references** 时如实展示错误（不冒充成功），并提供行内 busy 状态（`row-delete` loading）。
  - 编辑保留（名称链接 `/groups/:id` 未动）。
- **批量分配标注**：`<name>-bulk-assign-group` 下拉 label 用 `groupOptionLabel` 标注该组当前被哪些对象类型引用（`occupancy.byEntity` 非零项），`value` 仍为组名（API 契约不变）。
- 新增 `groupDeleteBusyId` / `groupDeleteError` 状态与 `<name>-delete-error` 告警。

### 图标 `web/src/components/icons.tsx`
- 新增 `trash` 图标（24px 线性、stroke=currentColor 同既有风格），并加入 `IconName` 联合类型。

### i18n `web/src/locales/{en-US,zh-CN}.json`
- 新增 `groups.deleteInUse`、`groups.deleteEmpty`（zh/en 成对）；无硬编码可见文案。

## 作用域 Ruling 落地
保留全局单表拆分模型：**未**拆分 entity_type、**未**新增 groups 表迁移。Count 与删除提示所需的「按类型分解」来自既有 `occupancy.byEntity`（跨表 `group_name` COUNT），与单一 groups 表共存，不需改 schema。批量分配仍按组名全局作用（任一组可分配任意对象类型），仅以下拉标注呈现当前各类型占用情况，未引入类型作用域差异。

## 验证（全部绿）
1. `npx vitest run web/src/lib/groups-occupancy.test.ts src/lib/entities.test.ts src/routes/admin-counts.test.ts` → **47 passed**（含 groups-occupancy 6 新测试）。
2. `npx vitest run src/routes/admin.test.ts` → **84 passed**（含 #552 occupancy 计数、删除在用组 409 references）。
3. `npx eslint .` → **0 errors**（301 warnings 均为棘轮白名单既有；改动文件单独 lint EXIT 0）。
4. `npx tsc --noEmit` → exit 0。
5. `npx prettier --write` 改动文件 → 全部 formatted/unchanged。
6. locale JSON `JSON.parse` 校验通过。

## 测试摘要（一行）
Groups Count 列核对为既有并保持 green；新增 行删除占用 ConfirmDialog（Mantine）+ per-type 批量下拉标注 + 共享占用辅助（6 新单测），vitest 131 passed、eslint 0 error、tsc 0 error。

## Commit
`<COMMIT_SHA>`（代码+测试+报告）。分支 `module/w-e4-groups`。

## Concerns
1. **在用组删除是硬 409**：后端 `archiveEntityObject` 对仍被引用的组直接返回 409（`references`），因此行删除确认对在用组只是「影响面披露」，确认后删除必被后端拒绝并于行内展示错误——这与既有后端契约一致，且避免绕过保护。若 lead 希望「确认即强制解引用再删除」，需单独立项（涉及对象数据变更，超出本批前端范围）。
2. **批量下拉标注仅提示不筛选**：Ruling 保留全局单表，任一组成可作用于任意类型，故 per-type 采用「标注当前占用」而非硬过滤，避免误导（未用某类型的组仍可合法分配）。
3. e2e（Playwright）未本地运行（CI 的 GitHub Actions 承担）；对既有 Count 列用例仅在静态层确认 testid/title 未变。新增行删除/标注的行为覆盖由共享辅助单测承担。