# W-E8 · Reports·Exported 导出报表 i18n + 命名/保留（Batch-9 · #497 P2/P3）

- 分支：`module/w-e8-exports`
- 基础 HEAD：`ff6bf3ea`（docs(ledger): Batch-8 merges #776/#777 + close #468/#465）
- 本任务提交：`566fc52f2e48179cdde60a557512e8f44253342b`

---

## 1. 任务范围

对照 `D:/suyee/affiliate/track/.superpowers/sdd/8mod/we8-brief.md` 的三项目标：

1. **[P2] i18n**：ExportedReports 页全部可见文案进 zh/en，不硬编码可见字符串。
2. **[P3] 导出命名跟随报表**：核对现有自动名 `clicks-log-24h.csv` 等；本任务在有/无保存报表关联时接线或文档化 follow-up。
3. **[P3] 保留策略**：只读核验现有 exports 记录清理/上限机制，给出建议（不改 migration/cron）。

## 2. i18n 落地清单（P2）

### 现状核查
进入本分支时，`report.exported.*` 大部分翻译键已在 `web/src/locales/zh-CN.json` / `en-US.json` 中成对存在（此前的双向导出页 CI 已经接线），且 `ExportedReports.tsx` 主体已通过 `useTranslation` 引用。**唯一残留的可见硬编码字符串**在删除确认对话框：

- `ConfirmDialog title="Delete export"`（英文硬编码）
- `ConfirmDialog confirmLabel="Delete"`（英文硬编码）

`ExportedReports.tsx` 顶部注释也明确提示「#497：整页双语（report.exported.*）」，说明此前批次已部分落地，本任务收尾补齐。

### 本次改动
1. `web/src/locales/zh-CN.json` 新增键 `report.exported.deleteDialogTitle = "删除导出"`。
2. `web/src/locales/en-US.json` 新增键 `report.exported.deleteDialogTitle = "Delete export"`。
3. `web/src/pages/reports/ExportedReports.tsx` 将删除对话框的 `title` / `confirmLabel` 改为引用 i18n：
   - `title={t("report.exported.deleteDialogTitle")}`
   - `confirmLabel={t("report.exported.delete")}`（复用已有 `report.exported.delete` = 删除/Delete）

修改后页面上所有表头、按钮、空态、分页、占位符、aria-label、删除确认文案均走 i18n，**不再硬编码可见字符串**。

> 说明：页面级标题（h1）本就在双语键 `report.exported.heading` 中（zh「导出的报表」/ en「Exported reports」），浏览标签页标题由 `web/src/lib/page-title.ts` 的 `titleRoutes` 映射保持中文，二者均符合「标题保留中文」要求，无需改动。

## 3. 导出命名跟随报表（P3）

### 现状（只读核对）
- 后端 `src/routes/exports.ts` 记录的是**前端上报的文件名**：`POST /api/admin/exports` 校验 `fileName`（≤255 字符、含 `/` 或 `\` 即拒绝），无任何「改名/跟随报表名」逻辑——它只是一条档案记录。
- 前端各导出点自行生成文件名：
  - `web/src/pages/ClickLog.tsx` → `clicks-log-${dateRange.kind === "preset" ? dateRange.key : "custom"}.csv`（如 `clicks-log-24h.csv`）
  - `web/src/pages/CreateReport.tsx` → `report-${(activeApplied?.dims ?? []).join("-") || "none"}.csv`
  - `web/src/pages/ConversionLog.tsx` / `Trends.tsx` / `web/src/components/MantineEntityList.tsx` 各有本地命名
  - 落库/下载共用 `web/src/lib/exports.ts` 的 `downloadRowsCsvAndRecord` / `recordExport`。
- **「保存报表」功能（#492）尚未交付**：`web/src/pages/CreateReport.tsx` 中面板显示 `report.create.savedReportsNotAvailable`（"已保存报表暂不可用"），`docs/reviews/2026-11-28-uncommitted-and-issue-audit.md` 亦确认 #492 的「保存报表」未完成。

### 结论：接线暂不成立 → 记录 follow-up（不硬拼）
由于尚不存在「保存报表 → 导出名 = 报表名」的关联，本任务遵循 brief 要求**不硬拼**，留作 follow-up：

> **Follow-up（待 #492）：** 保存报表功能落地并提供「报表名」后，应让导出点以保存报表名为文件名（`exportFileName = {reportName}.csv`），再经 `recordExport` 记入 `exported_reports`。当前各导出点文件名由调用方（ClickLog/CreateReport/ConversionLog/Trends/MantineEntityList）自行构造，接口 `downloadRowsCsvAndRecord(filename, ...)` 与后端 `POST /api/admin/exports { fileName }` 已预留命名入参，届时只需由「保存的报表」上下文传入，无需改动存储结构。

## 4. 保留策略只读核验与建议（P3）

### 现状（只读核对，未做任何 migration/cron 改动）
1. **存储**：`exported_reports` 建于 `migrations/0015_exported_reports.sql`，内容 `content TEXT` 直接存 D1（管理用途，非点击热路径）；后续 0020/0022 仅做 int-id 迁移，无清理逻辑。
2. **写入上限**：后端 `src/routes/exports.ts` 单条内容硬上限 `EXPORT_MAX_CONTENT_BYTES = 1_900_000`（`shared/export-limits.ts`），超限 413 拒绝，防 D1 行膨胀；`exports.test.ts` 还断言 `EXPORT_MAX_CONTENT_BYTES <= D1_MAX_ROW_BYTES - 100_000`。
3. **删除**：仅提供 `DELETE /api/admin/exports/:id`（按 id 单条删除，前端 Exported reports 页可用）。无批量清理、无自动过期。
4. **Cron**：`wrangler.jsonc triggers.crons = ["* * * * *"]`，唯一 Cron 落点是 `src/cron.ts` 的 `scheduled`；对 `exported_reports` **无任何清理/归档/purge 引用**（已 grep 核对，cron 链仅覆盖 AE 汇总、Flow 监控、对账、ipdb、域名健康探测等）。
5. **TTL/保留审计**：`src/lib/retention.ts`（#663 C3 只读 dry-run 审计）白名单仅含 `admin_logs / conversion_click_context / conversion_status_history / click_stats_hourly`，**未含 exported_reports**。

### 结论
`exported_reports` 当前**无任何保留期/行数上限策略**：只有写入大小上限 + 单条手动删除 + 分页（`GET /` 默认 limit 100、max 200）。行数会随用户导出单调增长（除非手动删除）。

### 建议（供 lead 决策，本任务未实施）
- **D1 行数软上限（推荐，最贴合现有 dry-run 模式）**：将 `exported_reports` 纳入 `src/lib/retention.ts` 的白名单（`DEFAULT_RETENTION_DAYS` + `RETENTION_TABLE_DATE_COL`，日期列 `created_at`），保留默认天数（如 30 或 90），由现有只读审计先行统计过期行数；待用户批准后再由 Cron 落点执行清理——与当前「只读统计、删除须批准」约定一致。纯只读审计阶段不动 migration/cron。
- **可选 R2 生命周期**：若希望内容不占 D1，可将大内容迁 R2 + 生命周期规则（生产已用 R2），但 `content` 现直接入 D1，属于新方案，需单独设计迁移与读取路径。
- **不做**：不建议在本任务加 migration/cron——brief 明确 P3 只读核验 + 给建议，且任何自动删除须先取得用户批准。

## 5. 验证结果（全绿）

| 检查 | 命令 | 结果 |
|---|---|---|
| 相关单测 | `npx vitest run src/routes/exports.test.ts src/routes/exports-pagination.test.ts src/lib/do-entry-exports.test.ts web/src/lib/exports.test.ts web/src/lib/report-coverage.test.ts` | 5 files / 52 tests 全过 |
| ESLint | `npx eslint .` | **0 error**（302 warning，全部为既有 max-lines-per-function/complexity，非本任务引入） |
| 主 typecheck | `npx tsc -p tsconfig.json --noEmit` | exit 0 |
| Web typecheck | `npx tsc -p tsconfig.web.json --noEmit` | exit 0 |
| Prettier | `npx prettier --write`（3 个改动文件） | 全部 unchanged（已合规） |

> 说明：暂无 `ExportedReports` 前端组件单测（`web/src/**/*.test.tsx` 为空），i18n 键引用改动面小。若后续补前端测试，可加一条「组件删除对话框 title/confirmLabel 渲染 zh/en 键」的用例；现有 `report-coverage.test.ts` 已覆盖双语文案锁定模式可参照。

## 6. 改动文件

- `web/src/pages/reports/ExportedReports.tsx`
- `web/src/locales/zh-CN.json`
- `web/src/locales/en-US.json`
- `docs/../.sdd-task-reports/we8-report.md`（本报告）

未触碰 `migrations/`、`wrangler.jsonc`、`worker-configuration.d.ts`（禁区）。

## 7. Commit

- 分支：`module/w-e8-exports`
- commit hash：`566fc52f2e48179cdde60a557512e8f44253342b`