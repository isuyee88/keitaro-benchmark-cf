## 摘要

issue #1195（D9 F3-P1）：清理管理端残留硬编码文案——仅做 i18n 抽取，不改行为/布局/文案含义。

### 改动
- `ColumnPicker` / `MantineLogTable` / `ReportGrid` / `MantineEntityList`：硬编码中文 aria-label（「调整列序」「调整列宽」「按 X 排序」）改为 `t()`/`i18n.t()` 引用，语义不变。
- `AppShell`：硬编码英文 skip link（"Skip to main content"）改为 `t("shell.skip.title")`。
- `en-US.json` / `zh-CN.json`：补齐新增 key（`ui.column.*`、`shell.skip.title`），运行时文案与改前一致。

### 约束遵守
- 未改 worker 逻辑、组件结构/样式/布局；仅文案 i18n 抽取。
- 写集限 `web/src/**` 组件 + 语言包。

### 验证
- `npx tsc -p tsconfig.web.json --noEmit` → exit 0
- `npm run build` → exit 0
- `npm run typecheck` → exit 0
- `npm run lint` → exit 0（0 errors）
- vitest（trends-toolbar-layout / report-coverage）→ 15 passed