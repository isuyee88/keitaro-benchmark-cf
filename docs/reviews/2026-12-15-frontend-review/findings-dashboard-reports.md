# Dashboard 与报表页面前端评审发现

> 角色：只读前端评审员（Dashboard / Trends / CreateReport / ExportedReports）  
> 基线：`keitaro-dense-toolbar` worktree `HEAD=3eafaa49`，tree 与已合并 `origin/main` `1602dc26` 完全一致（`git diff --name-only HEAD 1602dc26` 为 0，tree 均为 `a01f8510...`；含已合并 PR #1534）  
> 评审日期：2026-12-15  
> 证据口径：逐行阅读当前源码 + 现有 `e2e/` 与 `web/src/lib/**/*.test.ts`；未启动浏览器、未连接远端。凡涉及实际渲染尺寸、主题对比、设备行为而代码只能证明风险的，均显式标 `[需运行时验证]`/`[未验证]`。  
> 参考规范：`gstack-design-review` / `impeccable-critique` 技能清单、`docs/acceptance-contract.md` §3、`docs/mobile-checklist.md`、`docs/industry-benchmark.md`、`ops/scripts/dev/check-ux-gates.mjs`（触控下限 36px、视口 375px、字号下限 13px）、`docs/industry-benchmark.md`（WCAG 2.2 AA）、AGENTS.md §7.1（清理不得丢失功能）。

## 一、总览

### 1. 覆盖范围

- 页面：`web/src/pages/Dashboard.tsx`、`web/src/pages/Trends.tsx`、`web/src/pages/CreateReport.tsx`、`web/src/pages/reports/ExportedReports.tsx`。
- 相关组件：`DashboardChart.tsx`、`KpiCards.tsx`、`DashboardPreferences.tsx`、`DateRange.tsx`、`SavedReportsPopover.tsx`、`ReportGrid.tsx`、`TrendsQuickFilters.tsx`、`ColumnPicker.tsx`、`MetricCell.tsx`、`StatusBadge.tsx`、`ToneValue.tsx`，以及共享的 `Modal.tsx`、`ConfirmDialog.tsx`、`MantinePager.tsx`、`FilterDialog.tsx`、`ReportRowActions.tsx`、`TcDataTable.tsx`、`QueryErrorNotice.tsx`、`use-remote-entity-options.ts`、`dashboard-state.ts`、`report-url-state.ts`、`column-order.ts`、`use-table-column-order.ts`、`column-auto-width.ts`、`chart-model.ts`、`chart-palette.ts`、`calendar.ts`、`exports.ts`、`styles.css`、`mantine-theme.ts`、`TcMantineProvider.tsx`。
- 已阅读的测试/e2e：`dashboard-state.spec.ts`、`dashboard-clock.spec.ts`、`create-report-page-state.spec.ts`、`export-history-pagination.spec.ts`、`chart-tooltip.spec.ts`、`column-order.spec.ts`、`column-picker-responsive.spec.ts`、`column-visibility-order.spec.ts`、`trends-toolbar.spec.ts`、`trends-report-state.spec.ts`、`report-url-state.spec.ts`、`reports.spec.ts`、`a11y.spec.ts`、`a11y-contrast.spec.ts`、`design-system-audit.spec.ts`、`audit-frontend.spec.ts`、`mobile.spec.ts`、`keyboard.spec.ts` 的相关用例。
- 静态门禁：执行 `node ops/scripts/dev/check-ux-gates.mjs --base origin/main` → `[ux-gates] PASS`，存量 WARN 29 处；其中本次范围内文件命中 8 处（`ColumnPicker.tsx:144` 10px、`KpiCards.tsx:92/105` 11px、`CreateReport.tsx:751` 10px、`ReportGrid.tsx:159` `overflow-x-auto`、`Dashboard.tsx:732` `overflow-x-auto`、`ExportedReports.tsx:178/181` 30px）。

### 2. 确定结论（摘要）

- **P1 × 9**：DateRange 弹层移动端回归（680px + 非 Portal）、DateRange 自定义精确时间能力丢失、ReportGrid 只排序当前页、Trends CSV 的 Profit/ROI 输出 `[object Object]`、CreateReport 自定义日期显示 UTC 偏移一天、CreateReport 批量选择跨查询残留、已保存报表应用丢失时间分组维度、Trends 刷新不推进滚动时间窗、核心触控目标低于 36px/44px 规范。
- **P2 × 13**：CreateReport 自动运行快照导致后退无法回空白、ColumnPicker 浮层无法外点/Esc 关闭、10–11px 低对比度文本、Dashboard 错误恢复缺口、图表键盘/触屏/ARIA 缺失、图表 tooltip 窄屏溢出风险、Dashboard 面板 Σ 仅为前 8 行合计、KPI 在移动端强制造 640px 内滚动、SavedReports 输入无无障碍标签、Trends 快捷筛选错误被吞、Trends 分组图表按显示名合并序列、CreateReport chip 与 FilterDialog Apply 语义不一致、ReportGrid 键盘调列宽破坏其他列宽。
- **P3 × 5**：Dashboard 刷新无 loading/禁用反馈、Dashboard 面板加载后标题丢失、DateRange/FilterDialog/Trends 的 aria-label 语言错配、ExportedReports 创建时间使用浏览器时区、CreateReport 禁用按钮原因仅 `title` 不可达。
- 与旧 issue 关系：ExportedReports 30px 已见 #1535（P0，断言本身属实）；本报告补充 #1535 未覆盖的其他触控项，并**纠正** #1535 中「`ReportGrid` 缺少 `scope="col"` / `aria-sort`」的过时断言——当前 `ReportGrid.tsx:180-185` 已显式实现二者。#1535 对 111 个 Playwright spec「CI 空转」的描述基于 2026-12-10 事实，2026-12-15 已改为独立异步 `e2e-report.yml`（非阻塞参考，见 AGENTS.md §4/§9），引用时需按新口径表述。#1535「DashboardPreferences 改 Drawer」属于设计建议而非当前缺陷（当前 Modal 已具备移动端宽度/滚动/焦点行为，见下「已核实达标项」），不在本报告重复列为缺陷。

### 3. 逐页检查矩阵（简表）

| 页面 | 已检查元素 | 结论摘要 |
|---|---|---|
| Dashboard | h1/标题工具栏、Campaign 选择、DateRange、Compare/CompareFactor、Refresh、Settings、KPI 卡与 delta、多币种提示、Chart/Tooltip/Legend、Top Blocks 面板、Recent Clicks、Preferences Modal、空/错/加载态 | DateRange 移动端、KPI 移动端内滚动、图表 a11y/tooltip、面板合计口径、错误无重试、刷新无反馈、来源错误文案直出 |
| Trends | h1/粒度/日期/Filters/Refresh/ColumnPicker、Group by/对比指标/Time basis/QuickFilters、FilterDialog、Chart、表格/排序/列序/列宽、分页/Export、通栏提示、空/错/加载态 | CSV 损坏、刷新窗口陈旧、快捷筛选错误无反馈、分组图重名合并、ColumnPicker 关闭语义 |
| CreateReport | h1/Create/SavedReports/Refresh/ColumnPicker、过滤 Chips、DateRange、日志链接、Filter 摘要、5 级分组、Time basis、FilterDialog、提示条、Bulk Block Bar、表格/排序/选择/合计/Action 列、分页/Export | 日期显示偏移、选择残留、保存预设丢时间维度、自动运行回退语义、chip 与 FilterDialog 不一致、禁用原因不可达 |
| ExportedReports | h1/Search/Refresh、错误/加载/空态、Mantine 表格、分页/页大小、删除确认、下载、下载/删除错误、URL 分页/snapshot、移动端 | 30px 触控（重复 #1535）、创建时间时区、下载后立刻 revoke 风险 `[未验证]`、移动端表格 `[需运行时验证]` |

---

## 二、Findings

### F-DASH-01（P1）DateRange 弹层在窄屏回归：固定 680px、非 Portal、双月日历

- **页面/组件**：`DateRange`（Dashboard/Trends/CreateReport 及 FilterDialog 共用）
- **类别**：已确认缺陷（响应式回归）
- **代码证据**：
  - `web/src/components/DateRange.tsx:124-134`：`<Popover ... width={680} position="bottom-end" withinPortal={false} trapFocus ...>`。
  - `web/src/components/DateRange.tsx:159-163`：`<DatePicker ... numberOfColumns={2} ...>`。
  - `web/src/components/DateRange.tsx:81-108`：用它测量触发按钮并写死定位锚 `position: fixed`。
  - 调用点：`web/src/pages/Dashboard.tsx:619-626`、`web/src/pages/Trends.tsx:436-442`、`web/src/pages/CreateReport.tsx:832-841`。
  - 回归对照：提交 `74513027` 之前 `74513027^:web/src/components/DateRange.tsx:103` 有 `Math.min(680, window.innerWidth - 24)`，`:213` 有 `numberOfColumns={isMobile ? 1 : 2}`，`:297-300` 在移动端使用 `fixed inset-0` 遮罩 + 全宽居中；当前实现全部移除。
- **当前行为**：无论视口宽度，下拉层宽度固定 680px；`withinPortal=false` 时渲染在原 `relative` 容器内，Mantine Popover 只有 flip/shift（不能缩小宽度）；窄屏还会显示双月日历。
- **违背的标准/规范**：`gstack-design-review` 布局/响应式与 375/390 视口零横向溢出；`docs/acceptance-contract.md` §3「固定桌面与窄屏…无非预期横滚」；WCAG 2.2 1.4.10 Reflow；项目 `check-ux-gates.mjs:26-27` 以 375px 为溢出判定视口。
- **用户影响**：390×844 / 375×812 打开日期筛选会撑出视口或把日历/预设按钮推到屏幕外；无遮罩时页面可被误触，焦点陷阱和视觉层级都弱于旧实现；移动端基本无法可靠选择日期。
- **建议修复**：恢复响应式宽度与移动端单列；改为 Portal（或在移动端使用 Mantine Drawer/Modal），保留桌面 680px。
- **原子化实施步骤**：
  1. 在 `DateRange.tsx` 把 Popover `width={680}` 改为响应式宽度（如 `width="min(680px, calc(100vw - 16px))"` 或按 `useMediaQuery` 切换），并把 `withinPortal` 改为 `true`，保留 `middlewares={{ flip: true, shift: { padding: 12 } }}`。
  2. 用 `useMediaQuery("(max-width: 48em)")` 在窄屏把 `numberOfColumns` 设为 1；窄屏可改为全宽底部抽屉/居中遮罩，固定底部 Cancel。
  3. 保留 `triggerSelector` 兼容，但改 Portal 后把测量锚的引用显式传给 Popover target，不依赖 DOM 搜索。
  4. 在 `Trends.tsx:437`、`CreateReport.tsx:833`、`Dashboard.tsx:620` 补 `ariaLabel`（见 F-DASH-25）并核对 dialog 可访问名。
  5. 新增/扩展 Playwright：390/375 打开 DateRange，断言 `document.documentElement.scrollWidth <= innerWidth + 1`、dialog boundingBox 完全落在视口内、日期单元格可点；1280/1440 回归双列/680 宽度。
- **验收标准/测试建议**：390×844、375×812、320×844 与 1280×800、1440×900 打开日期弹层无页面横滚，日历与预设按钮全部可点；dark/soft/dark-hc 主题截图不溢出。
- **关联 issue/去重**：未见已有 issue；与 #881 Phase2 将 DateRange 迁到 Mantine 有关，属于迁移回归。与 #1535 中 DateRange 条目（若提及）不重复——#1535 未给出当前固定 680px 证据。
- **置信度**：高（代码与旧实现对照确定）；具体溢出像素 `[需运行时验证]`。

### F-DASH-02（P1）DateRange 丢失自定义精确时间范围与校验能力

- **页面/组件**：`DateRange`、日历/URL 契约相关（Dashboard/Trends/CreateReport/FilterDialog 共用）
- **类别**：已确认缺陷（功能回退，违反 AGENTS §7.1）
- **代码证据**：
  - 当前 `web/src/components/DateRange.tsx:158-180` 只有 `DatePicker type="range"`（按天）与预设按钮；`applyPick`（`:111-122`）只接受日期字符串并固定 `until = end+1 天 00:00`。
  - 旧实现 `74513027^:web/src/components/DateRange.tsx:151-158` 有 `applyCustom()`，`:239-267` 有 `datetime-local` 的 Start/End（UTC+8）输入框与 Apply 按钮；旧校验分支 `:155` 等会显示「Enter a valid start and end time; the end must be later.」
  - URL/解析层仍支持精确 ISO：`web/src/lib/calendar.ts:79-90` 的 `customRangeFromQueryValues` 接受精确 ISO（非 `YYYY-MM-DD` 时保留时分秒），说明只有 UI 创建能力被删除。
- **当前行为**：用户只能选择整天范围，无法再从界面创建/修改带时分秒的自定义区间；旧的时间校验（结束早于开始、结束晚于当前时间）随 UI 一并消失。
- **违背的标准/规范**：AGENTS.md §7.1「清理代码时不得丢失功能、不得降级能力」；`gstack-design-review` 交互完整性；`docs/acceptance-contract.md` §3 交互效率与关键任务成功率。
- **用户影响**：依赖分钟级窗口排查异常（例如「今天 10:00–12:00 的转化异常」）的运营/分析师无法通过页面创建范围；既有可分享的精确 ISO 链接能打开但无法在 UI 中可视化或调整。
- **建议修复**：若不打算回退产品能力，应在 DatePicker 下方恢复 UTC+8 的 `datetime-local` 起止输入与 Apply/校验，或在 URL/API 契约和文档中明确声明产品放弃该能力并获批准（不能静默删除）。
- **原子化实施步骤**：
  1. 与产品确认是否仍承诺自定义时间范围；确认保留后在 `DateRange.tsx` 增加 Start/End `datetime-local` 输入（UTC+8，`dateTimeLocalToIso` 已有：`web/src/lib/calendar.ts`）。
  2. 恢复校验：非法格式、since≥until、until>now 时显示 `role="alert"` 错误，禁止提交。
  3. 保留按天选择作为快捷路径，按天选择仍写 UTC+8 日界；两个入口都通过同一 `onChange({kind:"custom",...})` 输出。
  4. 补单测覆盖精确时间往返（URL ↔ DateRangeValue ↔ 显示文案），并在 `docs/mobile-checklist.md`/产品说明记录口径。
  5. 若不保留，则走明确的变更审批并同步更新 `docs/` 与相关 e2e，不得只删代码。
- **验收标准/测试建议**：可在 DateRange 选 10:30–12:15，URL 保存精确 ISO，刷新/分享后恢复并正确请求；无效输入显示错误且不关闭。
- **关联 issue/去重**：未见 issue；`#881` 的 Phase2 迁移只写「接口不变」，本项是迁移导致的可见能力丢失，应与 #881 分开跟踪。
- **置信度**：高（旧实现与当前实现直接对照）。

### F-DASH-03（P1）ReportGrid 排序只作用于当前页，而报表数据是客户端分页

- **页面/组件**：`ReportGrid`、`Trends`、`CreateReport`（Dashboard 面板同组件）
- **类别**：已确认缺陷（数据排序正确性/误导）
- **代码证据**：
  - `web/src/components/ReportGrid.tsx:47-53` `sortedRowsBy` 只对传入 `rows` 排序；`:116-124` 排序状态作用于 `rows`；`:275` 使用 `sortedRows`。
  - `web/src/pages/Trends.tsx:268-270, 603-612`：全量 `data` 已加载，但传给 ReportGrid 的是 `pageRows = data.slice(safePage*pageSize, ...)`。
  - `web/src/pages/CreateReport.tsx:499-502, 998-1011`：同样传 `pageRows`。
  - `web/src/pages/Dashboard.tsx:143-163` 面板只传 `rows.slice(0, 8)`，排序也只能作用于这 8 行。
  - `ReportGrid.tsx:180-185` 现在有 `aria-sort`，屏幕阅读器会断言这是整表排序；`:25` 注释写明「客户端对当前页排序」。
- **当前行为**：在第 1 页点击列头排序，只重排当前 25 行；翻到第 2 页时排序状态保留，但第 2 页按另一套当前页重排；同一列在跨页后没有全局次序。合计尾行不随排序变化。
- **违背的标准/规范**：`impeccable-critique` Operate 表面数据可扫描/可预测；WCAG/APG 数据表 `aria-sort` 语义预期；Keitaro 报表排序预期；`docs/acceptance-contract.md` §3.2 报表筛选/关键任务成功率。
- **用户影响**：用户按 Revenue/ROI 排序后看到的第一行并非全量最大/最小，可能据此做出关停 Campaign、调整出价等错误决策；跨页比较完全失效。
- **建议修复**：在调用页对全量数据排序后再分页（或把全量 rows + pagination 交给 ReportGrid），并让排序状态在页间共享；如果只排当前页，必须在 UI 明示「仅当前页排序」且不得用全局看起来的排序 affordance。
- **原子化实施步骤**：
  1. 将 `sort` 状态提升到 Trends/CreateReport（或让 ReportGrid 接收完整 rows 与分页切片参数），排序对完整 `data`/`rows` 执行后再 `slice`。
  2. 保留合计尾行按全量数据聚合（CreateReport 已用全量 `rows`，但需确保排序后 total 不漂移）。
  3. Dashboard 面板若只展示 Top 8，排序也应先对完整 API 返回集排序再取 Top 8，或在标题标注「Top 8」。
  4. 为 `sortedRowsBy` 增加跨页场景的单元/Playwright 用例：第 1 页与第 2 页联合排序结果一致、翻页保持排序、无重复/遗漏。
  5. 明确 Excel/CSV 导出顺序与表格当前排序是否一致；若不一致在导出提示中说明。
- **验收标准/测试建议**：构造 60 行、25 行/页的数据，按数值列降序后第 1 页含全局最大值、第 2 页含剩余，合计不变；键盘操作排序按钮后 `aria-sort` 与视觉一致。
- **关联 issue/去重**：#1535 曾断言 `ReportGrid` 缺少 `aria-sort`/`scope`，当前已不成立（见「已核实达标项」）；本项是该表排序语义的新发现，不与 #1535 重复。
- **置信度**：高（调用参数与数据流可直接证明）。

### F-DASH-04（P1）Trends 导出 CSV 的 Profit/Loss 与 ROI 列为 `[object Object]`

- **页面/组件**：`web/src/pages/Trends.tsx`（导出逻辑）
- **类别**：已确认缺陷（导出数据损坏）
- **代码证据**：
  - `Trends.tsx:72-83`：`profit` 与 `roi` 列的 `render` 返回 `<ToneValue ... />`（React 元素）。
  - `Trends.tsx:335-339`：仅 `cost`/`revenue` 特判为 `String(row.cost)`/`String(row.revenue)`；其余列（包括 profit/roi）直接使用 `m.render(row)`。
  - `Trends.tsx:355`：`csvCell(String(column.render(row)))` 对 React 元素做 `String()`，结果就是 `[object Object]`。
  - 现有 e2e `trends-report-state.spec.ts` 只断言 Cost 列导出值，未覆盖 profit/roi。
- **当前行为**：Trends 点击 Export 生成的 CSV 中，Profit/Loss (all) 和 ROI (all) 两列每行写入 `[object Object]`，而不是数值。
- **违背的标准/规范**：`docs/acceptance-contract.md` §3 关键任务成功率与报表导出正确性；`impeccable-critique` 错误/数据完整性；CSV 导出应可审计。
- **用户影响**：导出的趋势报表无法用于财务/投放分析，且在 Excel 中表现为明显坏列；若用户未打开检查会污染下游报表。
- **建议修复**：与 `CreateReport` 的 `MetricColumn.text` 一致，为 Trends 的每个指标同时提供纯文本 `text`，CSV 只使用 `text`，颜色/图标只用于 `render`。
- **原子化实施步骤**：
  1. 在 `Trends.tsx:63-89` 的 `METRICS` 中为 profit/roi（以及所有指标）增加纯文本输出函数（如 `text: (r) => fmtMetricMoney(r.profit,"profit")`、`fmtPct(r.roi)`）。
  2. 修改 `exportCsv`（`:318-340`）让 catalog 使用 `text` 且特判只保留 raw 数值需求；不要对 ReactNode 做 `String()`。
  3. 在 `csvCell` 前对 null/undefined 输出空或 `—`，避免 `String(undefined)`。
  4. 增加单元测试/Playwright 下载 CSV，断言表头与 Profit/Loss、ROI 行值可解析、无 `[object Object]`。
  5. 核对 `CreateReport toCsv` 已使用 `text`（当前正确），可把该模式抽成共享工具防止两处再次分叉。
- **验收标准/测试建议**：固定夹具含正负 profit/roi，下载 CSV 后逐列断言 `$1.90`/`19.00%` 等格式；无控制台错误。
- **关联 issue/去重**：未见 issue；与 #1195 的报表可靠性相关但非重复。
- **置信度**：高（代码级确定）。

### F-DASH-05（P1）CreateReport 自定义日期范围文案按 UTC 截断，UTC+8 下显示错一天

- **页面/组件**：`web/src/pages/CreateReport.tsx`（日期按钮）、`DateRange` 输出
- **类别**：已确认缺陷（显示口径错误）
- **代码证据**：
  - `CreateReport.tsx:813-816`：自定义日期文案为 `` `${dateRange.range.sinceIso.slice(0,10)} → ${dateRange.range.untilIso.slice(0,10)}` ``。
  - `DateRange.tsx:111-122`：`applyPick` 把 UTC+8 的日期 00:00 转成 ISO，`sinceIso` 实际为前一日 `16:00:00Z`（`untilIso` 为结束日次日 16:00Z）。
  - `DateRange.tsx:138-143` 与 `calendar.ts:44-49` 已有 `isoToDateTimeLocal`（UTC+8）可正确显示；Dashboard/Trends 已使用它（`Dashboard.tsx:605`、`Trends.tsx:422`）。
- **当前行为**：选择「2026-12-01 至 2026-12-05」后，按钮显示 `2026-11-30 → 2026-12-06`（两端各错/偏移，且未说明 end-exclusive）。
- **违背的标准/规范**：`docs/acceptance-contract.md` §3 报表筛选可复核；界面显示与查询时间范围必须一致；AGENTS §7.1 往返契约。
- **用户影响**：用户会以为报表统计了错误日期，复制/口头传达日期也会错；跨时区/月边界尤其明显。
- **建议修复**：复用 `isoToDateTimeLocal` 或 `formatCustomRange`（`calendar.ts:51-53`，明确 UTC+8 + end exclusive），不要在 ISO 字符串上 `slice`。
- **原子化实施步骤**：
  1. 在 `CreateReport.tsx` 引入 `isoToDateTimeLocal`/`formatCustomRange`。
  2. 把 `:815` 改为按 UTC+8 显示，并给出 end-exclusive 说明（或显示 inclusive 结束日计算）。
  3. 对预设仍显示 `RANGES.find` label；未知 range 回退策略保持一致。
  4. 增加单测/Playwright：选择跨月日期范围、刷新/分享 URL 后按钮文案与选择的日期一致。
  5. 同步检查 Dashboard/Trends 自定义文案是否一致采用同一格式（Dashboard/Trends 已用 `isoToDateTimeLocal`）。
- **验收标准/测试建议**：在 UTC+8 环境选 `2026-12-01`–`2026-12-05` 显示 `2026-12-01 00:00 → 2026-12-06 00:00`（或产品约定的 inclusive 文案），无 UTC 偏移。
- **关联 issue/去重**：未见 issue；属于当前代码确定缺陷。
- **置信度**：高。

### F-DASH-06（P1）CreateReport 批量选择未随查询变化清空，可能把旧查询的维度值加入黑名单

- **页面/组件**：`web/src/pages/CreateReport.tsx` + `ReportRowActions.tsx`
- **类别**：已确认缺陷（破坏性操作数据安全）
- **代码证据**：
  - `CreateReport.tsx:598`：`selectedRows` 仅初始化为 `{}`。
  - `CreateReport.tsx:993-997`：批量条只在 `onClear` / `onBlocked` 清空；没有随 `activeApplied`/URL 签名变化清空。
  - `CreateReport.tsx:386-420` 查询签名同步只重置 page/filters/groups/date，不触碰 selectedRows；保存预设应用（`:649-682`）也不清空。
  - `CreateReport.tsx:1043-1071` 行键为 `values.join("|")`，选中项保存 `{campaignId, ruleType, value}`；`ReportRowActions.tsx:27-43` 直接把这些旧项 POST 到 `/api/admin/campaigns/:id/blacklist-rule`。
- **当前行为**：用户在旧报表勾选 subId/Country 后，改分组维度、改筛选、应用保存报表或切换日期，批量条仍显示旧计数，点击批量 Block 会对旧行对应的值（以及旧 Campaign）执行黑名单写入。
- **违背的标准/规范**：`impeccable-critique` 破坏性流程显式确认/上下文一致；`docs/acceptance-contract.md` §3 关键任务成功率与安全边界；AGENTS.md 不得静默越权写入。
- **用户影响**：可能误封与当前视图无关的流量/国家/子渠道，且界面看不出选中项已过期；恢复成本高。
- **建议修复**：选择的唯一作用域绑定到当前 applied 查询签名；查询改变时清空或明确丢弃，并在批量条展示当前作用域。
- **原子化实施步骤**：
  1. 计算 `appliedScopeKey`（dims + filters + date + timeBasis），在渲染期或用 `useEffect` 检测变化时 `setSelectedRows({})`、`setSelectedRows` 之外的确认态也清空。
  2. 为每个 `BulkBlockItem` 携带 scopeKey；`ReportBulkBlockBar` 提交前校验 scope 与当前一致，不一致时禁用/清空。
  3. 在 `onApply`（保存预设）和 FilterDialog Apply 的同一路径触发清空（建议统一放进 scope 变化处理，避免遗漏）。
  4. 增加 e2e：勾选第 1 个查询行→改 dims→批量条消失/计数归零；旧 POST 不发生。
  5. 批量 Block 的 ConfirmDialog 中列出将操作的值与 Campaign，避免用户看不到。
- **验收标准/测试建议**：任何查询/日期/预设变更后选中数为 0，批量 Block 按钮不可用；同一查询翻页仍可保留跨页选择（如产品需要）。
- **关联 issue/去重**：未见 issue；与 #935 的「发现→动作」关联但属于新缺陷。
- **置信度**：高。

### F-DASH-07（P1）应用已保存报表时只按 DIMS 过滤分组维度，静默丢失时间分组维度

- **页面/组件**：`CreateReport.tsx` 的 `SavedReportsPopover onApply`；`report.ts` 分组维度定义
- **类别**：已确认缺陷（功能/数据视图错误）
- **代码证据**：
  - `CreateReport.tsx:639-648` 保存的 `currentConfig.dims` 类型为 `GroupingDim[]`，可以包含 `year/month/week/weekday/day/hour`（`:345-347` 也允许 5 个分组槽位）。
  - `CreateReport.tsx:650`：`preset.dims.filter((d): d is GroupingDim => DIMS.includes(d as Dim))`；只保留实体维度，丢弃所有时间维度。
  - `web/src/lib/report.ts:80-82`：`TIME_DIMS` 与 `GROUPING_DIMS = [...DIMS, ...TIME_DIMS]`；`CreateReport.tsx:48` 已导入 `GROUPING_DIMS` 却未在这里使用。
  - 应用后 `createReportQueryParams`（`CreateReport.tsx:666-681`）写入丢弃后的 dims。
- **当前行为**：保存「Offer + Day」报表预设后再点应用，实际变为只按 Offer 分组；界面/URL 不提示维度被删。
- **违背的标准/规范**：`docs/acceptance-contract.md` §3 报表视图可恢复；AGENTS.md §7.1 不得丢失功能；#141 保存/恢复同视图承诺。
- **用户影响**：保存的常用时间分组报表每次加载都得到不同结果（少时间维度），用户可能误读汇总/平均而不知道维度丢失。
- **建议修复**：使用 `GROUPING_DIMS`/`isGroupingDim` 白名单过滤 dims；同时校验保存列中的时间维度 key。
- **原子化实施步骤**：
  1. 把 `CreateReport.tsx:650` 改为按 `GROUPING_DIMS.includes(d as GroupingDim)`（或 `isGroupingDim(d)`）过滤并去重、截断到 5 个。
  2. 检查 `filter` 参数仍只允许 DIMS（时间维度不能作 filter），保持 `:653` 不变。
  3. 统一 `reads`/`writes` 的维度校验：可复用 `parseCreateReportQuery` 的规则，避免 UI 白名单分叉。
  4. 新增单元/e2e：保存 dims=`["offerId","day"]` 的 preset，应用后 URL 含 `dims=offerId,day` 且发请求携带 day。
  5. 对旧预设中已丢失的时间维度无法自动恢复，需在文档/迁移说明中告知。
- **验收标准/测试建议**：保存并应用任何含时间维度的报表，分组控件 5 槽位与 URL、请求参数、表头完全一致。
- **关联 issue/去重**：未见 issue；#141 关注 applied URL，本项是保存预设的维度白名单错误，不重复。
- **置信度**：高。

### F-DASH-08（P1）Trends 刷新按钮不推进相对时间窗，rolling range 会停留在首次渲染时刻

- **页面/组件**：`web/src/pages/Trends.tsx`
- **类别**：已确认缺陷（数据新鲜度）
- **代码证据**：
  - `Trends.tsx:165`：`const { since, until } = useMemo(() => rangeBounds(dateValue), [dateValue]);`，`now` 默认 `Date.now()` 仅在 dateValue 引用变化时重算。
  - `Trends.tsx:224-260`：query key/queryFn 使用上述 `since`/`until` 闭包。
  - `Trends.tsx:449`：刷新按钮只调用 `refetch()`，不会改变 `since`/`until`，也不会触发 `dateValue` 变化。
  - 对比 Dashboard 有 `manualClock` 刷新时钟（`Dashboard.tsx:279,323-326,561-570`），CreateReport 在 `queryFn` 内每次取 `Date.now()`（`CreateReport.tsx:482`）。
- **当前行为**：页面打开后经过一段时间（例如 30 分钟）点击 Refresh，请求仍带首次渲染时的 `since_iso`/`until_iso`；「Last 24 hours/Last 30 days」等相对窗口不会前移。缓存键也相同，可能直接复用同一缓存层结果。
- **违背的标准/规范**：`impeccable-critique` 加载/刷新状态可恢复；`docs/acceptance-contract.md` §2.2 管理端读己之写/时效；报表刷新语义。
- **用户影响**：用户以为刷新拿到最新数据，实际窗口滞后；跨缓存 TTL 后可能仍请求旧窗口，导致漏掉最新点击/转化或误判趋势。
- **建议修复**：刷新时按当前时间重算 bounds 并改变查询键（像 Dashboard 的 clock），而不是只 `refetch()` 旧键；或像 CreateReport 在 queryFn 内计算 now 并用明确的刷新版本号使缓存键更新。
- **原子化实施步骤**：
  1. 在 Trends 增加 `clockNow`/`refreshVersion` 状态；刷新按钮点击时更新 `clockNow=Date.now()`。
  2. 把 `rangeBounds(dateValue, clockNow)` 纳入 `useMemo` 依赖，并让 queryKey 含稳定的 bucket 时间（5 分钟粒度）或 `refreshVersion` 以失效旧缓存。
  3. 保持筛选/日期变更后的签名重置逻辑（`:167-181`）不因刷新版本变化错误重置用户合法页码；刷新应保留当前筛选/页码或按产品约定回首页，需测试固定。
  4. 增加单测/Playwright：mock 时钟前进后点 Refresh，断言新请求的 `since_iso`/`until_iso` 前移而非复用旧值。
  5. 同步检查 `FilterDialog` Apply、QuickFilters 变化等其他触发 refetch 的路径是否共享新时钟。
- **验收标准/测试建议**：固定时间 10:00 打开 30d 视图，时钟前进 1 小时后点击 Refresh，请求 since/until 各自前移；页面显示最新窗口。
- **关联 issue/去重**：未见 issue；Dashboard 已有时钟测试（`dashboard-clock.spec.ts`），Trends 缺口是新发现。
- **置信度**：高（代码流与 Dashboard 对照确定）。

### F-DASH-09（P1/P2）触控目标低于项目 36px 下限与移动 44px 建议值

- **页面/组件**：ExportedReports、DateRange、TrendsQuickFilters、MantinePager、SavedReportsPopover、ReportGrid、ColumnPicker、CreateReport
- **类别**：已确认规范违背（部分与 #1535 重复）
- **代码证据**：
  - `web/src/pages/reports/ExportedReports.tsx:178`（搜索输入 `h-[30px]`）、`:181`（搜索按钮 `h-[30px]`）；`check-ux-gates` 实测 WARN。
  - `web/src/components/DateRange.tsx:144-156` 预设 `Button size="xs"`、`:185` Cancel `size="xs"`（Mantine xs ≈30px）。
  - `web/src/components/TrendsQuickFilters.tsx:27,44` 两个 `Select size="xs"`（≈30px）。
  - `web/src/components/MantinePager.tsx:140` 页大小 `Select size="xs"`、`:149` Export `Button size="xs"`。
  - `web/src/components/SavedReportsPopover.tsx:64-73` 删除 `ActionIcon size="sm"`（≈30px），`:137/147` TextInput/Button `size="xs"`。
  - `web/src/components/ReportGrid.tsx:198-207` 排序按钮 `text-xs` 无最小命中区，`:220-231` 拖拽手柄，`:237-267` resize 分隔条 `width:6px`。
  - `web/src/styles.css:395-405` `.tc-seg > button { min-height: 34.8px }`。
  - `web/src/pages/CreateReport.tsx:1053-1073` 行选择 checkbox 仅默认尺寸。
  - 项目口径：`ops/scripts/dev/check-ux-gates.mjs:24-27` TOUCH_MIN_PX=36、VIEWPORT=375；`docs/mobile-checklist.md:53-56` 触摸目标/拖拽要求；技能要求 44×44 或 ≥36 并说明。
- **当前行为**：上述控件在移动端命中区普遍为 30px 或更小；ReportGrid/ColumnPicker 拖拽手柄只有图标大小。
- **违背的标准/规范**：`check-ux-gates.mjs` 36px 项目口径；`mobile-checklist.md` ≥40px；`gstack-design-review` 移动触控；WCAG 2.2 2.5.8 最低 24px（本项目更严）。
- **用户影响**：移动端误触排序/列设置/翻页，日期预设和筛选器点击困难；拖拽列宽/列序在触屏上几乎不可用。
- **建议修复**：桌面保留紧凑尺寸，移动端用 `h-11`/`min-h-11`、Mantine `size="md"` 或扩展透明命中区（padding/pseudo-element）；增加 touch-specific e2e 断言。
- **原子化实施步骤**：
  1. 为 ExportedReports 输入/按钮加 `h-11 sm:h-[30px]`（与 #1535 修复方向一致），保持桌面密度。
  2. 为 DateRange 预设/Cancel 在窄屏提升到 `size="md"` 或 minimum 44px，保留桌面 `xs`。
  3. 为 MantinePager 页大小/Export、TrendsQuickFilters、SavedReportsPopover 的 xs/sm 控件提供移动端尺寸或外层命中区。
  4. 为 ReportGrid 排序/拖拽/resize、ColumnPicker 复选框行与手柄设置最小 36px（移动 44px）命中区，或提供按钮替代拖拽。
  5. 在 Playwright 375/390 视口断言主操作 boundingBox 高度/宽度阈值，避免回归。
- **验收标准/测试建议**：375×812 与 390×844 下本列表页所有主交互控件 height/width（或等效命中区）≥36，移动建议 44；check-ux-gates 无新增 WARN/ERROR。
- **关联 issue/去重**：**ExportedReports 30px 重复 #1535 P0**（其断言本身正确）；#1535 未逐一覆盖 DateRange/QuickFilters/MantinePager/ReportGrid/ColumnPicker 的 30px 与拖拽手柄，本报告作补充；#1535 对触控的总体判定可保留，但需修正该 issue 中已过时的其他断言（见总览）。
- **置信度**：高（源码 + 门禁脚本直接确认）。

### F-DASH-10（P2）CreateReport 自动运行快照永久存活，后退到空白 URL 仍显示旧报表

- **页面/组件**：`web/src/pages/CreateReport.tsx`
- **类别**：已确认缺陷（URL/历史状态）
- **代码证据**：
  - `CreateReport.tsx:422-446`：`autoRunHandled` 仅运行一次，`autoApplied` 设置后不再清空；`:446` `activeApplied = applied ?? autoApplied`。
  - `:397-420` 的 URL 同步 effect 只处理 `urlState` 分支，不处理 URL 回到空白。
  - 现有 e2e `create-report-page-state.spec.ts` 只测首次自动运行及普通（非自动）后退，未覆盖「自动运行 → Create → Back」。
- **当前行为**：打开空白 `/reports/create` 时恢复上次本地配置；若用户点击 Create 后按浏览器后退回到无 `dims` 的 URL，`applied` 为 null 但 `autoApplied` 仍存在，页面继续显示旧报表数据，而不是 `report.create.selectGroupingHint` 空白提示；用户也无法通过清空分组回到空白（Create 按钮 disabled，旧表格仍在）。
- **违背的标准/规范**：`impeccable-critique` URL/历史状态一致性；#141「后退回到 Create 前的空白报表」语义；`docs/mobile-checklist.md` 无直接条目。
- **用户影响**：用户以为已退出报表，实际仍在看旧查询；刷新/分享链接与屏幕不一致，容易误读结果。
- **建议修复**：把 autoApplied 视为「仅首屏未应用时的一次性恢复」；当 URL 出现 applied 或用户主动 Create 后清除 autoApplied；或让空白 URL 始终表示空白而把自动恢复限制为初始进入的默认视图。
- **原子化实施步骤**：
  1. 在 `CreateReport.tsx` 增加 effect/渲染期逻辑：当 `applied` 从 null 变为非 null（Create/保存预设/URL 直达）时 `setAutoApplied(null)`。
  2. 用户通过浏览器后退到无 `dims` 时，确保 `activeApplied` 为 null 并显示 `selectGroupingHint`；保留 `autoRan` 提示仅在首次回填时显示。
  3. 若产品仍希望后退后自动恢复，应把快照写入 URL 或明确确认提示，而不是隐式展示。
  4. 增加 e2e：预置 localStorage → 打开页面自动运行 → Create → Back，断言空白提示与 URL 无 dims。
  5. 检查自动运行与 `groups/filters/dateRange` 草稿的同步，避免 Back 后草稿与表格不一致。
- **验收标准/测试建议**：上述序列 Back 后 URL 和界面均为空白配置态；不发送 `/api/report/group` 新请求。
- **关联 issue/去重**：未见 issue；与 #141 相关但属于其未覆盖的 auto-run 分支。
- **置信度**：高。

### F-DASH-11（P2）ColumnPicker 浮层不能外点/Esc 关闭，且未 Portal、内部文案硬编码

- **页面/组件**：`web/src/components/ColumnPicker.tsx`
- **类别**：已确认缺陷 + 设计改进
- **代码证据**：
  - `ColumnPicker.tsx:71-78`：`<details open={open} onToggle={...}>` 是唯一开关逻辑；没有 document click/Escape 处理。
  - `ColumnPicker.tsx:86-91`：面板 `absolute ... w-80 max-w-[calc(100vw-2rem)]`，未使用 Portal；依赖 `useLayoutEffect` 手动 `left` 定位。
  - `ColumnPicker.tsx:95/101/123/127`：`Reset`、`Search columns`、`Select All`、`No matching columns` 硬编码英文；`label` 默认 `"列设置"`（`:22`）中文。
  - 现有 e2e `column-picker-responsive.spec.ts` 仅验证 resize 后几何位置与点击 checkbox，不验证外点/Esc 关闭。
- **当前行为**：打开列选择器后，点击页面其他区域或按 Esc 面板不会关闭；移动端面板覆盖表格后需要再次点击齿轮；面板不在 Portal，若未来放进 `overflow: hidden` 容器会被裁剪。
- **违背的标准/规范**：`impeccable-critique` 浮层/Portal/裁剪 + 键盘 Esc；`gstack-design-review` 浮层定位；#881 浮层收敛。
- **用户影响**：面板遮挡表格且自动收起预期落空，降低操作效率；英文用户看到中文 aria-label 与混杂文案。
- **建议修复**：改用 Mantine Popover（withinPortal、middlewares、closeOnClickOutside、closeOnEscape、focus trap 可选），或为 details 增加 document mousedown/Escape 关闭；文案统一 i18n。
- **原子化实施步骤**：
  1. 以 `Popover` 替换 `details/summary`（保留 `data-testid="column-picker"`/`column-picker-panel` 契约），开启 `withinPortal`、`closeOnClickOutside`、`closeOnEscape`，使用 `aria-expanded` 于触发按钮。
  2. 保留内部搜索、全选、拖拽排序逻辑；把 `t("ui.column.*")` 等键补齐中英 locale。
  3. 面板关闭后焦点返回触发按钮（`returnFocus`）；测试键盘 Tab/Enter/Escape 路径。
  4. 删除手写定位/ResizeObserver 逻辑（若 Popover 原生 middlewares 足够），或保留仅 Portal 下的 fallback。
  5. 增加 e2e：打开→点击外部→关闭；打开→Esc→关闭；320/390 几何不溢出。
- **验收标准/测试建议**：浮层不被祖先裁剪、轻点外部/Esc 关闭、焦点返回；英文界面无中文 aria-label，中文界面无硬编码英文标题。
- **关联 issue/去重**：未见同组件 issue；#881 Phase4 的浮层收敛是背景，不重复 #1535 的 `MantineEntityList` 列面板（不同组件）。
- **置信度**：高。

### F-DASH-12（P2）低字号与低对比度文本：ColumnPicker「not captured」仅 1.88:1

- **页面/组件**：`ColumnPicker.tsx`、`KpiCards.tsx`（CreateReport 装饰箭头仅属字号告警）
- **类别**：已确认规范违背（WCAG 对比度/项目可读性下限）
- **代码证据**：
  - `ColumnPicker.tsx:144`：`<span className="text-[10px] text-[var(--tc-text-faint)]">not captured</span>`。
  - 颜色 token：`web/src/styles.css:98` light `--tc-text-faint: var(--base-gray-400)`（#bdbdbd），`:148` dark `#6e7276`。手工 WCAG 计算：#bdbdbd on #ffffff = **1.88:1**；#6e7276 on #232326 = **3.23:1**，均低于普通文本 4.5:1。
  - `KpiCards.tsx:92,105`：delta/多币种提示 `text-[11px]`；`CreateReport.tsx:751` 10px 箭头；`check-ux-gates` 已报 WARN（字号 <13px）。
  - `styles.css:79-80` 注释也把 `--tc-text-faint` 定义为「占位」用途。
- **当前行为**：列选择器中「not captured」说明在浅色几乎不可见，深色也仅 3.23:1；字号 10px。KPI 差值仅 11px，可读性弱于项目 13px 门禁。
- **违背的标准/规范**：WCAG 2.2 1.4.3（4.5:1 普通文本）与 1.4.4 文本缩放；`check-ux-gates.mjs:29-31` FONT_MIN_PX=13；`gstack-design-review` 视觉层级/对比度。
- **用户影响**：低视力/移动端用户看不清哪些列未被采集；KPI 对比差值（变化趋势关键信息）阅读困难。
- **建议修复**：把状态说明改为 `--tc-text-muted` 且 ≥12–13px；KPI delta 提升至 12–13px（必要时用更强 token）；补充对比度单测。
- **原子化实施步骤**：
  1. `ColumnPicker.tsx:144` 改用 `--tc-text-muted`（若要用更弱色，需选满足 4.5:1 的 token），字号提升到 `text-xs`/13px。
  2. `KpiCards.tsx:92,105` 改为 `text-xs` 或 `--tc-fs-sm`，重新核对卡片高度不溢出。
  3. 在 token/contrast 单测中新增 `faint` 用途限制或新语义 token；避免未来直接用 faint 承载信息。
  4. 用 axe `color-contrast` 扫描打开 ColumnPicker 的页面（现有 axe 未打开面板）。
  5. 视觉回归检查 light/soft/dark/dark-hc 四主题。
- **验收标准/测试建议**：信息性文本对比度 ≥4.5:1、字号 ≥13px（或项目允许的 12px 并记录例外）；axe 无 serious。
- **关联 issue/去重**：#1195 记录全局 i18n/可读性问题，但未指出该具体 1.88:1 文本；属新证据。
- **置信度**：高（颜色值可计算）。

### F-DASH-13（P2）Dashboard 错误恢复缺口：Recent Clicks/面板/对比错误无 Retry，原始错误文案直出

- **页面/组件**：`web/src/pages/Dashboard.tsx`
- **类别**：已确认缺陷 + 设计改进
- **代码证据**：
  - `Dashboard.tsx:820-823`：Recent Clicks 错误只显示 `Recent clicks failed: ...`，无重试按钮（对比 Summary/Chart 有 Retry：`:706-726`、`:745-765`）。
  - `Dashboard.tsx:215-228`：面板错误 `title failed: errorMessage`，无局部 Retry（仅依赖 Summary/Chart 的 bootstrap 重试路径）。
  - `Dashboard.tsx:738-742`、`:785-789`：Comparison summary/series 错误提示无 Retry。
  - `Dashboard.tsx:222/708/740/787` 直接拼接 `error.message`；而 Trends/CreateReport/ExportedReports 使用 `QueryErrorNotice` 明确不暴露上游文本（`QueryErrorNotice.tsx:7`）。
- **当前行为**：局部失败时用户只能靠页面顶部 Refresh 或全量刷新；若只隐藏了 Summary 指标，Recent Clicks 错误无操作可恢复；错误文案可能含上游/内部信息。
- **违背的标准/规范**：`impeccable-critique` 错误态可恢复重试；`docs/acceptance-contract.md` §3 关键任务；安全一致性（QueryErrorNotice 的脱敏约定）。
- **用户影响**：临时性故障难以恢复，尤其 compare/Recent Clicks 分区；错误提示不统一且可能泄露内部文本。
- **建议修复**：复用 `QueryErrorNotice` 或统一错误组件，为每个可独立重试区块提供 `Retry`（带 loading/disabled）；对错误信息脱敏并按状态码映射文案。
- **原子化实施步骤**：
  1. 为 Dashboard 定义 `RetryButton`/错误块（可复用 `QueryErrorNotice scope="report"`），在 Recent Clicks、Panel、Compare summary/series 处接入。
  2. 通过 `retryFlags`/`refetch` 明确每个区块的重试动作；保留当前图表/表格可见数据（不要在重试时清空）。
  3. 用 `ApiError.status` 映射脱敏文案，去掉直接 `error.message` 展示（或仅在开发模式保留）。
  4. 增加 e2e：分别让 bootstrap 内 recent/compare 返回 503，断言有 Retry 且重试后数据恢复、错误隐藏。
  5. 统一 `role="alert"` 与 `aria-live`，避免多个错误同时刷屏。
- **验收标准/测试建议**：每个失败区块均可独立重试且保留其他成功区块；错误文案不含上游原始响应。
- **关联 issue/去重**：未见 issue；与 #1195 的 UX 可靠性主题相关但不重复。
- **置信度**：高。

### F-DASH-14（P2）DashboardChart 仅鼠标 hover，无键盘、触屏与图表 ARIA 语义

- **页面/组件**：`web/src/components/DashboardChart.tsx`
- **类别**：已确认缺陷（无障碍/移动交互）
- **代码证据**：
  - `DashboardChart.tsx:320-338` 仅定义 `handleMouseMove`；`:355-356` 只在 `<svg>` 绑定 `onMouseMove`/`onMouseLeave`。
  - `DashboardChart.tsx:351-357`：`<svg>` 无 `role="img"`/`aria-label`/`tabIndex`/键盘事件；`:347` 容器 `select-none`。
  - 图例 `ChartLegend` 的色块 `aria-hidden`（`:221-225`），文字只用 `--tc-text`；`ChartTooltip` 仅由鼠标移动产生（`:406-416`）。
  - 现有 `chart-tooltip.spec.ts` 只验证鼠标 hover，未验证键盘/触屏。
- **当前行为**：键盘用户无法查看任意桶的值；触屏无法 hover 触发 tooltip；屏幕阅读器无法获得趋势数据摘要。图表旁无数据表/文本替代（Dashboard 有 KPI 与 Recent Clicks，但 Trends 页表格替代是趋势表除外）。
- **违背的标准/规范**：`impeccable-critique` 桌面键盘导航/ARIA；WCAG 2.2 1.1.1/2.1.1/4.1.2；`docs/mobile-checklist.md` 触摸交互；`gstack-design-review` 风格/可访问性。
- **用户影响**：无障碍用户与移动端用户无法读取图表具体值；键盘用户只能看到静态曲线。
- **建议修复**：给 SVG `role="img"` + 动态可访问摘要（标题/范围/关键值），或 `<figure>` + `<figcaption>`；容器可聚焦，ArrowLeft/Right/Home/End 切换 activeIndex，Escape 清除；用 pointer/touch 事件支持触摸；tooltip 以 `aria-live="polite"` 或可切换表格呈现。
- **原子化实施步骤**：
  1. 在 `DashboardChart` 添加 `tabIndex={0}` 容器与 `onKeyDown`；维护 `activeIndex`，方向键移动、Home/End 到首尾、Escape 清除，并保证焦点环可见。
  2. 给 `<svg>` 加 `role="img"` + `aria-label`（含指标、时间范围、buckets 数），或提供 visually-hidden 数据摘要。
  3. 用 `onPointerMove`/`onPointerDown` 替代或补足 mouse 事件，触屏点击显示 tooltip；`touch-action` 不阻断页面滚动（tap/长按策略需测试）。
  4. 在 `ChartTooltip` 加 `role="status"`/aria-live 或与键盘 active 行关联（注意避免每次 hover 太吵）。
  5. 新增 Playwright：键盘聚焦图表→ArrowRight 显示 tooltip；390 touch tap 显示 tooltip；axe 扫描 Chart 区域无 critical。
- **验收标准/测试建议**：完全不用鼠标可读取每个桶的关键序列值；触屏可用；屏幕阅读器能听到图表摘要与当前值。
- **关联 issue/去重**：未见 issue；#1195 a11y 范围未具体到图表键盘交互。
- **置信度**：高。

### F-DASH-15（P2）DashboardChart tooltip 在窄屏中段可能溢出图表容器 [需运行时验证]

- **页面/组件**：`web/src/components/DashboardChart.tsx`
- **类别**：需运行时验证（代码层确认风险）
- **代码证据**：
  - `DashboardChart.tsx:170-171`：`alignRight = activeX > svgWidth * 0.55`；否则 `left: Math.max(4, activeX + 12)`。
  - `DashboardChart.tsx:179`：`maxWidth: Math.min(280, Math.max(180, containerWidth - 16))`。
  - 例：容器内容宽 343px（390 视口减主区 padding）且 tooltip 实际宽 280px 时，`activeX=100` → `left=112` → 右边界 392 > 343；只有 `activeX>188.65` 才切换到右对齐。中段 index 会越出容器。
  - 现有 `dashboard-state.spec.ts:495-552` 只在 tooltip 隐藏时采样 `scrollWidth`，之后在曲线起点 hover 但未断言 tooltip boundingBox 不越界。
- **当前行为**：在手机/窄窗口上，hover/触摸图表中段可能让 tooltip 超出图表甚至页面右边界，产生横向滚动或内容被截断（tooltip `pointer-events-none` 不会自身可滚动）。
- **违背的标准/规范**：`gstack-design-review` 浮层裁剪/375 零横滚；`impeccable-critique` overlay/portal/clipping。
- **用户影响**：窄屏查看 tooltip 时数字被截断/页面抖动；触摸用户无法可靠读取指标。
- **建议修复**：用实际 tooltip 宽度和容器边界计算 `left = clamp(4, activeX+12, containerWidth - tooltipWidth - 4)`，或复用 Mantine Floating UI/Portal；测试多个桶位置。
- **原子化实施步骤**：
  1. 用 `ref` 测量 tooltip 实际宽度（或先按 `containerWidth` 计算）并将位置夹在 `[4, containerWidth - width - 4]`；保留当前 X 的垂直位置。
  2. 或把 tooltip 放到 Portal/Floating UI，使用 shift/flip middleware 自动收敛。
  3. 在 343/375/390 内容宽模拟多个 `activeIndex`（首/中/尾/55% 临界点）断言 tooltip `getBoundingClientRect()` 完全位于图表容器内。
  4. 结合 F-DASH-14 的触摸/键盘交互，确保新的位置计算同样生效。
  5. 运行实际浏览器截图/宽度采样（Playwright）验证文档无横滚。
- **验收标准/测试建议**：390×844、375×812 任意桶的 tooltip 不越出视口/容器；不产生 `scrollWidth > innerWidth`。
- **关联 issue/去重**：未见 issue；`dashboard-state.spec.ts` 已有"hidden tooltip does not overflow"用例但未覆盖 tooltip 显示后的边界，本项补充该缺口。
- **置信度**：中（布局公式可推导，实际宽度受字体/内容影响需运行时确认）。

### F-DASH-16（P2）Dashboard 面板合计 Σ 只汇总前 8 行，未标注部分合计

- **页面/组件**：`web/src/pages/Dashboard.tsx` 的 `PanelTable`
- **类别**：设计改进/数据口径
- **代码证据**：
  - `Dashboard.tsx:143-148`：`rows={rows.slice(0, 8)}`。
  - `Dashboard.tsx:151-162`：totalsRow 的 `values` 同样取 `rows.slice(0, 8)` 求和，首单元格固定 `"Σ"`。
  - 对比 `CreateReport.tsx:1017-1023` 在截断时显示 `totalsPartial`「Σ (partial)」。
- **当前行为**：面板表格标题/尾行看起来是全量合计，实际是最多 8 个维度的合计；若有更多维度被 API 返回或展示被卡到 8 行，用户会误把部分当全量。
- **违背的标准/规范**：`impeccable-critique` 数据可预测/状态透明；`docs/acceptance-contract.md` §3 报表统计可解释；Keitaro 对标数据一致性。
- **用户影响**：可能低估或高估维度总量，影响预算和优化判断。
- **建议修复**：在首列标注「Σ (Top 8)」/「Partial」，或合计改为全量聚合值并明确展示 Top 8 行；或让 API 返回 total 字段。
- **原子化实施步骤**：
  1. 与产品确认面板合计定义：全量维度合计 vs 当前 8 行展示合计。
  2. 若保留展示合计，把首单元格改「Σ (Top 8)」并加 `title` 说明；若需要全量，让 `fetchDimensionReport`/bootstrap 返回或计算全量合计。
  3. 统一 Dashboard 与 CreateReport 的部分合计视觉语义（`totalsPartial`）。
  4. 增加单元/e2e：返回 10 行时面板只显示 8 行，且标签明确部分；全量合计值正确。
  5. 检查面板行排序/筛选后合计口径与标签一致。
- **验收标准/测试建议**：用户能从表格本身区分「展示行合计」与「全量合计」，且截断位置/标签在桌面与移动一致。
- **关联 issue/去重**：未见 issue；#463 注释记录「只汇总当前展示前 8 行」，本报告认为标签未同步是遗留 UX 风险。
- **置信度**：高。

### F-DASH-17（P2）Dashboard KPI 行在移动端被强制 640px 内滚动，部分 KPI 默认不可见

- **页面/组件**：`Dashboard.tsx` + `KpiCards.tsx`
- **类别**：设计改进（移动布局）
- **代码证据**：
  - `Dashboard.tsx:732-736`：外层 `overflow-x-auto`，内层 `style={{ minWidth: Math.min(preferences.metrics.length * 92, 640) }}`；7 个默认指标时最小宽 640px。
  - `KpiCards.tsx:63-73`：卡片 `flex flex-wrap gap-2`，每卡 `min-w-[136px] flex-1`。
  - 390 视口主区内容宽约 358px（主容器 `px-4`，`AppShell.tsx:550-553`）。
- **当前行为**：KPI 行内部被撑到 640px 后横向滚动（4+3 布局在 640 内换行），手机首屏只能看到前几项，剩余 KPI 需左右滑动且无滚动提示；页面本身没有横滚（外层 overflow-x-auto 吸收）。
- **违背的标准/规范**：`docs/mobile-checklist.md` 移动端响应式/不意外遮挡；`gstack-design-review` 断点布局/触控扫读；`impeccable-critique` 移动端无意外横向拖拽冲突。
- **用户影响**：Dashboard 核心 KPI 在移动端首先看不全，扫描效率低；用户可能不知道可横滑。
- **建议修复**：移动端去掉 640px 最小宽，让卡片按 `grid-cols-2`/`flex-wrap` 在视口内换行；桌面保持一行密度；如保留横滑，提供 fade/scroll-snap 与可访问说明。
- **原子化实施步骤**：
  1. 将外层 `style.minWidth` 仅在 `sm`/`lg` 以上应用（用 CSS media class 或 `useMediaQuery`），移动端让 `flex-wrap` 在 358px 内重排（每卡 136px 可容纳 2 列）。
  2. 调整卡片 `min-w` 为移动端 `min-w-[calc(50%-...)]` 或使用 grid，确保 7 卡不隐藏。
  3. 检查 delta 11px 字号（F-DASH-12）在 2 列卡片内不换行溢出。
  4. 增加 375/390 Playwright 断言所有 KPI 卡在视口内可见/可滚到且无页面横滚。
  5. 若产品要求横滑，增加 `role="region" aria-label` + 滚动提示与 keyboard scroll。
- **验收标准/测试建议**：375×812/390×844 下 7 个 KPI 不靠隐藏横滑即可读到（或明确可访问横滑）；卡片文字不重叠。
- **关联 issue/去重**：未见 issue；与 F-DASH-09 触控/响应式关联但本项是布局密度，不重复。
- **置信度**：高（DOM/CSS 直接）。

### F-DASH-18（P2）SavedReportsPopover 名称输入无 label，确认弹窗与删除标签硬编码英文

- **页面/组件**：`SavedReportsPopover.tsx`
- **类别**：已确认缺陷（无障碍/i18n）
- **代码证据**：
  - `SavedReportsPopover.tsx:136-145`：`TextInput` 只有 `placeholder={t("common.name", { defaultValue: "Report name" })}`，无 `label`/`aria-label`/`aria-labelledby`；`:144` `maxLength=80`。
  - `:247-261`：`ConfirmDialog title="Delete saved report" message=... confirmLabel="Delete"` 硬编码英文；`:68` `aria-label={`Delete ${preset.name}`}` 硬编码英文；`:101` 删除失败默认英文 `"Delete failed"`。
  - `:36` 列表加载只显示 `...`，无 `role="status"`/`aria-busy`。
- **当前行为**：屏幕阅读器聚焦名称输入框时没有可访问名称；中文界面删除确认仍是英文；列表加载对辅助技术无状态通知。
- **违背的标准/规范**：WCAG 2.2 3.3.2/4.1.2/1.3.1；`docs/acceptance-contract.md` §3 键盘与语义验证；#1195 i18n 主题。
- **用户影响**：依赖辅助技术的用户不知道输入框用途；语言切换后出现中英混杂，非英文用户可能误操作删除。
- **建议修复**：为输入加 `label`/`aria-label={t("report.create.savedReportName")}`（补 locale 键）；把确认弹窗/删除标签/错误默认文案全部走 i18n；加载态加 `role="status"`/`aria-busy`。
- **原子化实施步骤**：
  1. 在 `en-US.json`/`zh-CN.json` 增加 saved report 的 name/delete/confirm/loading/error 键。
  2. `SavedReportsPopover.tsx` 的 `TextInput` 添加可见 label 或 `aria-label`；`ConfirmDialog` 传入翻译后的 title/message/confirmLabel。
  3. 删除按钮 `aria-label={t("...", { name })}`；加载态替换 `...` 为带 `role="status"` 的文案/骨架。
  4. 运行 `reports-bilingual.spec.ts` 或新增测试，切换中英文打开 popover 并删除确认。
  5. axe 扫描打开 SavedReportsPopover 的 CreateReport（现有 a11y 未打开该浮层）。
- **验收标准/测试建议**：名称输入有唯一可访问名；中英文环境所有可见/aria 文本一致；axe `label` 规则通过。
- **关联 issue/去重**：i18n 全局条目归并 #1195；输入 label 缺失是本次新发现。
- **置信度**：高。

### F-DASH-19（P2）Trends 快捷筛选的远程实体错误被吞，无错误态/重试

- **页面/组件**：`TrendsQuickFilters.tsx` + `use-remote-entity-options.ts`
- **类别**：已确认缺陷（错误状态未覆盖）
- **代码证据**：
  - `use-remote-entity-options.ts:25-48` 发起 `listQuery`/`selectedQuery`，但 `:50-56` 返回对象只有 `options/search/setSearch/isFetching/isLoading`，没有 `error` 或 `refetch`。
  - `TrendsQuickFilters.tsx:22-42` 只把 `campaigns.options`、`search`、`isFetching` 传给 Mantine `Select`；`:43-55` 国家为本地静态列表，无远程问题。
  - `Trends.tsx:530-536` 将 `filters` 接入 `TrendsQuickFilters`。
- **当前行为**：`/api/admin/campaigns` 失败时，Select 只呈现空的「All Campaigns」，无错误提示、无重试入口；用户以为是「没有 Campaign」；已选值的 label 请求失败也静默。
- **违背的标准/规范**：`impeccable-critique` 交互状态 default/loading/empty/error 全覆蓋；`docs/acceptance-contract.md` §3 关键任务成功率。
- **用户影响**：临时 API 故障被误判为无数据，用户无法恢复；可能错误地继续用无 Campaign 筛选的分析。
- **建议修复**：让 hook 返回 `error/refetch/selectedError`；在 Select 旁/下方显示 `role="alert"` 错误和 Retry；失败时保留已选值并禁用不合适操作。
- **原子化实施步骤**：
  1. 扩展 `useRemoteEntityOptions` 返回 `error`（listQuery 与 selectedQuery）及 `refetch`。
  2. `TrendsQuickFilters` 在错误时渲染内联错误行 + Retry 按钮（复用 `QueryErrorNotice` 样式）；Select `data` 为空时 placeholder 改为错误状态/保留当前值。
  3. 对已选 `filters.campaignId` 的 selectedQuery 失败显示 fallback ID，而不是丢失值。
  4. 增加 Playwright：mock campaigns 503 → 看到错误与 Retry → 恢复 200 后可重新选择。
  5. 同步检查其他使用 `useRemoteEntityOptions` 的页面是否需要同样契约。
- **验收标准/测试建议**：API 失败时错误可见、可重试、当前 URL/filters 不丢失。
- **关联 issue/去重**：未见 issue；#1148 改为远程搜索时引入此缺口。
- **置信度**：高。

### F-DASH-20（P2）Trends 分组图表按显示名合并维度序列，重名实体被合并

- **页面/组件**：`web/src/pages/Trends.tsx` 的 `groupSeries`
- **类别**：已确认缺陷（图表数据正确性）
- **代码证据**：
  - `Trends.tsx:279-307`：`const byName = new Map<string, TimeSeriesPoint[]>();`、`name = trendDimensionLabel(groupDim, row.dimValue, labels)`、`byName.set(name, list)`、`:306` `{ id: name, name, points }`。
  - `report-dimension.ts:63-65`：`trendDimensionLabel` 返回实体名称或原始值，实体名称不保证唯一。
  - 表格 `getKey`（`Trends.tsx:606`）按 `dimValue`，图表按 `name`，两者行/序列身份不一致。
- **当前行为**：若两个 Campaign/Offer 同名（或无 label 时值相同），图表把它们的数据点合并为一条序列并叠加/覆盖；图例只剩一个名字。表格仍显示两行，用户对不上图表与表格。
- **违背的标准/规范**：`docs/acceptance-contract.md` §3 图表/表格口径一致；`impeccable-critique` 数据可预测性。
- **用户影响**：同比/分组趋势分析错误，无法发现重名对象；基于图表做预算决策有风险。
- **建议修复**：以 `dimValue` 作为 series id/map key，`name` 仅作为显示 label；重名时为图例追加 ID/短后缀以避免视觉歧义。
- **原子化实施步骤**：
  1. 把 `groupSeries` 的 `byName` 改为 `byValueKey`（`row.dimValue`），输出 `{ id: row.dimValue, name: trendDimensionLabel(...), points }`。
  2. 在 `DashboardChart` 的 group mode 中确认 `series.key` 使用唯一 id、`label` 用 name；tooltip/legend 显示 name（若重名则附加短 id）。
  3. 检查 `Trends.tsx:571-584` 的 `groupSeries` 传递与图表图例测试。
  4. 增加单测/e2e：两个同名 Campaign 返回两组行，图表有两条序列/两个数据点集合，与表格行对应。
  5. 若无 label 的维度值就是 ID，保持原显示逻辑。
- **验收标准/测试建议**：分组图表序列数量与表格不同 dimValue 数量一致；重名实体不丢数据。
- **关联 issue/去重**：未见 issue；#498 分组功能的新边界缺陷。
- **置信度**：高（代码按 name 做 key）。

### F-DASH-21（P2）CreateReport 过滤 chip 只改草稿，而 FilterDialog Apply 会即时更新已生效查询

- **页面/组件**：`CreateReport.tsx`
- **类别**：已确认缺陷（交互语义不一致/URL 状态）
- **代码证据**：
  - `CreateReport.tsx:552-596`：`toggleChip`/`commitChip` 只更新 `filters` 局部 state，不调用 `setParams`；`:913-926` 的 FilterDialog `onApply` 则在已有 `applied` 时更新 URL。
  - `CreateReport.tsx:479-496`：实际查询使用 `activeApplied.filters`（优先 URL），不用 `filters` 草稿。
  - `CreateReport.tsx:854-860`：`Filters: ...` 摘要显示的是草稿 `filters`，未区分已应用/未应用。
  - e2e `create-report-page-state.spec.ts` 验证 Apply 保留草稿分组/日期但未验证 chip 与筛选摘要语义。
- **当前行为**：已应用报表后，用户点某个 chip 输入过滤条件并 Apply，URL 不变、请求不重发、表格不变，但下方「Filters: ...」摘要显示了新条件；刷新后该 chip 过滤消失。用 FilterDialog 做同样操作则会立刻改变结果。
- **违背的标准/规范**：`impeccable-critique` URL/状态一致 + 操作可预测；`docs/acceptance-contract.md` §3 交互效率。
- **用户影响**：用户误以为筛选已生效而读取旧结果；两个筛选入口行为不一致，增加学习成本与误操作风险。
- **建议修复**：明确并统一 Apply 语义：要么 chip Apply 也走「已 applied 则更新 URL+查询，否则只更新草稿」；要么所有草稿变更明确标注「需要点 Create 才会应用」，摘要标注 Draft/Applied。
- **原子化实施步骤**：
  1. 与产品确定 chip Apply 是否等同 FilterDialog Apply（推荐统一即时生效，保持 URL 可恢复）。
  2. 若统一：在 `commitChip`/清零分支复用 FilterDialog 的 URL 更新逻辑；若无 `applied` 则只改草稿并保持 Create 语义。
  3. 把 `Filters:` 摘要拆成「Applied filters」与「Draft changes」或在未应用时显示提示，避免误读。
  4. 增加 e2e：已应用报表→chip Apply→请求携带新 filter、URL 更新、刷新恢复；无 applied→chip Apply→不请求、点 Create 才生效。
  5. 同步检查日期片段草稿是否遵循同一语义。
- **验收标准/测试建议**：同一筛选操作在 chip 与 FilterDialog 产生一致的状态/请求/URL；摘要文案与实际生效过滤一致。
- **关联 issue/去重**：#141/C04 测试覆盖 FilterDialog Apply 保留草稿分组/日期，但未解决 chip 的语义不一致；本项补充，不重复。
- **置信度**：高。

### F-DASH-22（P2）ReportGrid 键盘调列宽未冻结其他列实际宽度，会导致其他列跳到 120px

- **页面/组件**：`web/src/components/ReportGrid.tsx`
- **类别**：已确认缺陷（键盘交互/布局）
- **代码证据**：
  - `ReportGrid.tsx:111-113`：`widths` 初始 `{}`；`colWidth` fallback `c.width ?? DEFAULT_COL_WIDTH(120)`（`:61-63`）。
  - `ReportGrid.tsx:132-156`：指针拖动 `startResize` 会先以 `getBoundingClientRect()` 冻结所有列宽度到 `seeded`。
  - `ReportGrid.tsx:256-266`：键盘 ArrowLeft/Right 直接 `applyWidths({ ...widths, [c.key]: next })`，没有冻结其他列。
  - `ReportGrid.tsx:112`：一旦 `widths` 非空 `hasExplicitWidths=true`，`:161-167` 渲染 `colgroup`，其他列取 `DEFAULT_COL_WIDTH`/显式 width；`:244` `aria-valuenow={widths[c.key] ?? DEFAULT_COL_WIDTH}` 与实际自动宽度/列 `width` 不一致（例如 CreateReport 的 checkbox 列 `width:34`，`:1042`）。
- **当前行为**：键盘用户在表格头 resize 手柄按一次箭头，目标列变宽/窄，但所有其他自动布局列被切换为固定 120px（或列声明的 width），表宽与列分布突变；屏幕阅读器读出的 `aria-valuenow` 也可能与当前实际宽度不符。
- **违背的标准/规范**：`impeccable-critique` 键盘可达与可预测；WCAG 2.2 4.1.2 状态值；`gstack-design-review` 表格布局。
- **用户影响**：键盘调列宽后表格瞬间出现大量横滚/列宽突变，难以恢复；窄屏上更严重；辅助技术报告错误宽度。
- **建议修复**：键盘路径复用指针路径的宽度冻结/测量逻辑；`aria-valuenow` 取实际渲染宽度；初始 `aria-valuetext` 明确单位；允许重置（double click/Escape）。
- **原子化实施步骤**：
  1. 抽取 `seedColumnWidths()`（读取所有 th 的 `getBoundingClientRect`），在键盘 resize 第一次使用时调用。
  2. `onKeyDown` 基于冻结后的目标列实际宽度计算 next，并 `applyWidths` 写全量 `widths`。
  3. 为键盘 resize 维护当前列 `aria-valuenow`（使用冻结/渲染宽度），必要时加 `aria-valuetext`；双击/键盘 Home/0 重置宽度的可发现方式。
  4. 增加组件/e2e：键盘调宽后其他列 boundingBox 不变；`aria-valuenow` 与实际宽度误差 ≤1px。
  5. 确认 `colgroup`/固定表格布局下移动端横滚容器正常工作。
- **验收标准/测试建议**：仅目标列宽度变化，其他列不动；无障碍属性与实际尺寸一致。
- **关联 issue/去重**：未见 issue；#64 注释记录拖拽口径，键盘路径遗漏。
- **置信度**：高。

### F-DASH-23（P3）Dashboard Refresh 无 loading/禁用反馈

- **页面/组件**：`Dashboard.tsx`
- **类别**：设计改进（交互状态）
- **代码证据**：`Dashboard.tsx:654-661` Refresh 按钮无 `disabled`/spinner/aria-busy；`refresh()`（`:561-571`）直接 invalidate/refetch；对比 Trends `:449-455` 有 `animate-spin`，CreateReport `:684-695` disabled/isFetching，ExportedReports `:184-196` 有 spin/disabled。
- **当前行为**：用户点击刷新后看不到请求进行中，可能重复点击；在慢网络下不确定是否生效。
- **违背的标准/规范**：`impeccable-critique` loading 状态；`gstack-design-review` 交互反馈。
- **建议修复**：基于 bootstrap/standalone queries 的 `isFetching` 显示 spin + `disabled`/`aria-busy`，并禁用重复触发。
- **原子化实施步骤**：1) 汇总 `bootstrapQuery.isFetching || summaryQuery.isFetching || ...`；2) 按钮加 `disabled`、`aria-busy`、spin icon 类；3) 保留刷新后错误重试提示；4) 加 e2e mock 延迟断言按钮禁用/旋转；5) 检查移动端尺寸不退化。
- **验收标准/测试建议**：刷新过程中按钮有可见状态且不可重复触发；完成后恢复。
- **关联 issue/去重**：未见 issue。
- **置信度**：高。

### F-DASH-24（P3）Dashboard 面板加载完成后 h2 标题消失，Section 无稳定可访问名

- **页面/组件**：`Dashboard.tsx` `DashboardPanel` / `PanelTable`
- **类别**：设计改进（语义/层级）
- **代码证据**：`Dashboard.tsx:215-233` 仅在 `selectedColumns.length===0 || isPending || errorMessage` 时渲染 `<h2>`；加载成功走 `PanelTable`（`:143-164`）只渲染 `ReportGrid`，无 `h2`/aria-labelledby；`<section data-testid=panel-...>`（`:214`）无标题。
- **当前行为**：加载时标题在 h2，数据到达后变成表格第一列表头，页面地标/键盘标题跳转不稳定；屏幕阅读器 section 无名。
- **违背的标准/规范**：`gstack-design-review` 视觉层级；WCAG 1.3.1/2.4.6 标题结构。
- **建议修复**：始终渲染面板 h2 标题（可带折叠/计数）并用 `aria-labelledby` 关联 section；表格首列标题另取「维度」或保持当前维度名（避免重复）。
- **原子化实施步骤**：1) 在 `DashboardPanel` 外层固定输出 h2 + id；2) `PanelTable` 的维度列 label 改成 `Dimension`/当前标题的辅助；3) section 加 `aria-labelledby`；4) e2e 断言加载前后 h2 名称稳定；5) dark/light 标题对比保持。
- **验收标准/测试建议**：加载前后面板地标与标题顺序不变；键盘 heading 导航能定位每个面板。
- **关联 issue/去重**：未见 issue。
- **置信度**：高。

### F-DASH-25（P3）DateRange/FilterDialog/Trends 的 aria-label 与月份按钮语言错配

- **页面/组件**：`DateRange.tsx`、`FilterDialog.tsx`、`Trends.tsx`
- **类别**：已确认规范违背（i18n/无障碍）
- **代码证据**：
  - `DateRange.tsx:63` 默认 `ariaLabel = "时间范围"`；`:177-178` `previousLabel="上一月"`/`nextLabel="下一月"` 硬编码中文。
  - `Trends.tsx:426-441` 不向 DateRange 传 `ariaLabel`；触发按钮 aria-label 用 `t("_3")`（英文 "Time Range" / 中文 "时间范围"）。`DateRange.tsx:76` 的 `triggerSelector` 依赖 `aria-label^="${ariaLabel}"`，英文下匹配不到触发按钮，退回到 `parentElement` 测量。
  - `FilterDialog.tsx:235,245` 硬编码 `aria-label="Date range"`，中文界面用英文名；且 `FilterDialog` 在该处只有日期时传入 DateRange 的 ariaLabel 为英文。
  - `Dashboard.tsx:611,621` 与 `CreateReport.tsx:821,834` 正确传入翻译后的 label，可作修复参照。
- **当前行为**：英文界面 Trends 的日期 dialog 被读成「时间范围」/月份按钮中文；中文界面 FilterDialog 的日期按钮/对话框为英文「Date range」「上一月/下一月」混杂；非英文下日期弹层定位依赖 fallback。
- **违背的标准/规范**：WCAG 3.1.1 语言；`docs/acceptance-contract.md` §3 中英状态一致性；#1195 i18n。
- **建议修复**：DateRange 通过 props 接收 `previousLabel/nextLabel`（或内部 `useTranslation`），Trends 传 `ariaLabel={t("_3")}`，FilterDialog 用 `t(...)`；为所有页面统一测试中英可访问名。
- **原子化实施步骤**：1) 给 DateRange 增加可翻译 prop 并替换硬编码；2) Trends/FilterDialog 传对应 t 值；3) 修正 `triggerSelector` 使用显式 data 属性/ref 而非 aria-label 前缀；4) 双语 e2e 断言 dialog 名称与月份按钮；5) 检查其他 DateRange 调用方（Dashboard/CreateReport/FilterDialog）统一。
- **验收标准/测试建议**：en-US/zh-CN 下触发按钮、dialog、日历翻月按钮语言一致，键盘/E2E 可定位。
- **关联 issue/去重**：**#1195 已记录全局 i18n 覆盖缺口**；本项补充到 DateRange 的具体 a11y 定位问题，可归并 #1195。
- **置信度**：高。

### F-DASH-26（P3）ExportedReports 创建时间按浏览器 locale/timeZone 显示，与报表时区设置不一致

- **页面/组件**：`web/src/pages/reports/ExportedReports.tsx`
- **类别**：设计改进（时间口径一致）
- **代码证据**：`ExportedReports.tsx:18-21` `when()` 使用 `new Date(iso).toLocaleString()`（默认 locale/timeZone，未传 options）；`:120-125` 列渲染 `when(row.created_at)`。项目其他报表时间使用 `fmtDateTime(v, getDisplayTimezone())`（`web/src/lib/report.ts`），`DashboardChart` 使用 `useDisplayTimezone()`，且 Settings→Main 有 reportTimezone 设置。
- **当前行为**：导出历史页显示本机时区/语言，其他页面显示设置中的报表时区；同一记录在不同页面看起来差小时。
- **违背的标准/规范**：`docs/acceptance-contract.md` §3 时间口径一致；`docs/industry-benchmark.md` 交互效率/可复核。
- **建议修复**：使用统一的 `getDisplayTimezone`/`fmtDateTime` 或 i18n formatter，并传 locale；必要时显示时区缩写。
- **原子化实施步骤**：1) 在 ExportedReports 引入 `useDisplayTimezone`/`getDisplayTimezone`；2) 用 `fmtDateTime`/统一格式替换 `toLocaleString`；3) 显示时区提示/表头说明；4) 增加单测固定时区（Asia/Shanghai vs UTC）；5) 视觉回归暗色/长格式。
- **验收标准/测试建议**：与报表日志/设置页同一记录时间一致；切换报表时区后刷新更新。
- **关联 issue/去重**：未见 issue；#1195 时间格式/i18n 相关但本条具体。
- **置信度**：高。

### F-DASH-27（P3）CreateReport 禁用 chip/Create 的原因只靠 `title`，键盘与触屏不可达

- **页面/组件**：`CreateReport.tsx`
- **类别**：设计改进（禁用态说明/无障碍）
- **代码证据**：`CreateReport.tsx:714-723`：`disabled` 的 chip 按钮 `title={t("report.chip.notCaptured", ...)}`；`:627-633` Create 按钮 `disabled={dims.length === 0}` + `title={titleForCreate}`。原生 disabled 按钮不在 Tab 顺序，`title` 在触屏/键盘不保证可发现。
- **当前行为**：用户不知道 Connection/IP/Params 为何不可用，也不知道 Create 为何 disabled；屏幕阅读器无法聚焦获取原因。
- **违背的标准/规范**：WCAG 2.2 1.3.1/3.3.2；`impeccable-critique` disabled 状态可解释。
- **建议修复**：对禁用 chip 用 `aria-disabled` + 可聚焦包装/Tooltip，或在页面上提供可见说明「以下维度当前未采集」；Create 按钮旁显示 `Select at least one grouping` 可见提示（不仅 title）。
- **原子化实施步骤**：1) 为 disabled chips 加 `aria-disabled="true"`/可聚焦容器及 `aria-describedby` 指向说明；2) 把 Create 的 disabled 原因以页面可见 hint 或 `aria-describedby` 暴露；3) 针对移动端提供点击可切换的 Tooltip/Popover（非 hover-only title）；4) e2e/axe 断言原因可访问；5) 检查其他 disabled 控件统一模式。
- **验收标准/测试建议**：键盘能聚焦/读出禁用原因；触屏点击提示可用；Create 禁用提示可见。
- **关联 issue/去重**：未见 issue；与 F-DASH-11 的 disabled/浮层主题相关。
- **置信度**：高。

### F-DASH-28（P3）共享 `.tc-seg` 窄屏折行时行间边框缺失，视觉按钮组不闭合

- **页面/组件**：`styles.css` + Trends 粒度/分组指标/Time basis + CreateReport Time basis
- **类别**：设计改进（视觉一致性；与 #1526 既有条目归并）
- **代码证据**：`styles.css:388-411` `.tc-seg { display:inline-flex; flex-wrap:wrap; overflow:hidden; border... }`，按钮仅 `border-right` 与 `:last-child { border-right:0 }`；Trends `:402` `max-sm:flex-wrap`，分组指标 `.tc-seg` 也可折行；CreateReport `:898` Time basis。
- **当前行为**：按钮折成两行时，上行最后一个按钮无右/下边线、下行按钮无上边线，边框断裂；焦点/选中块视觉不完整（#1526 已在 GeoDbs/EntityEditor 提及 `.tc-seg` 同类）。
- **违背的标准/规范**：`gstack-design-review` 视觉层级/对齐；#881 资产收敛。
- **建议修复**：改用 Mantine `SegmentedControl`（已有主题默认）或为折行场景加 `gap:1px; background:var(--tc-border)`/行间边线。
- **原子化实施步骤**：1) 在 Trends/CreateReport 用 Mantine SegmentedControl（含 `aria-pressed`/键盘语义）替代 `.tc-seg`；2) 若保留 tc-seg，加 `gap`/背景方案并处理首尾圆角；3) 检查 320/390 折行截图；4) e2e 回归粒度按钮可点/无裁剪；5) 清理旧 CSS（不新增 `.tc-*`，符合 design-gates）。
- **验收标准/测试建议**：窄屏折行时按钮组边框连续、无裁剪；键盘可操作。
- **关联 issue/去重**：**重复 #1526 第 7 条（`.tc-seg` 移动端折行边框断裂）**，本项仅记录 Trend/CreateReport 的受影响调用点，不另开重复缺陷。
- **置信度**：高。

---

## 三、已核实达标项（避免后续重复评审）

1. **ReportGrid 表格语义已补齐**：`ReportGrid.tsx:180-185` 已对 `<th>` 设置 `scope="col"`、`aria-label={c.label}`、`aria-sort`（sortable 列 none/ascending/descending），`ReportGrid.tsx:197-218` 排序按钮有中英 aria-label。**纠正 #1535 评审表中「缺少 aria-sort/scope」的过时断言**。
2. **图表图例文本已用语义文本色**：`DashboardChart.tsx:221-227` 色块 `aria-hidden`，标签 `style={{color:"var(--tc-text)"}}`。此前 `e2e/a11y.spec.ts:10-23` 与 `a11y-contrast.spec.ts:28-34` 注释中的「图例文字用系列色导致 7 条 <4.5:1」描述已过期（代码已修，注释/测试注记需清理）。
3. **Dashboard/ Trends / CreateReport 的 URL 查询状态主路径**：
   - Dashboard `dashboard-state.ts:16-45` 自有一组参数解析/序列化，`Dashboard.tsx:277-296` 以 URL 为源规范化非法自有参数，`Dashboard.tsx:323-326,561-570` 用一次性时钟快照避免渲染漂移；`dashboard-clock.spec.ts` 覆盖时钟。
   - Trends `report-url-state.ts:48-69` 覆盖 segment/filter/dim/timeBasis；`Trends.tsx:131-218` 以 URL 为源、push 用户操作、replace 规范化、等价筛选键序不重置页码；`trends-report-state.spec.ts`/`report-url-state.spec.ts` 有覆盖。
   - CreateReport `report-url-state.ts:78-108` 覆盖 dims/filter/timeBasis；`CreateReport.tsx:329-420` 以 URL 派生 applied、保证刷新/分享恢复；`create-report-page-state.spec.ts` 覆盖后退/前进/刷新/0 行/筛选 Apply。
4. **ExportedReports 分页/冻结窗口/删除确认/错误重试**：`ExportedReports.tsx:27-69` 把 page/size/q/snapshot 放入 URL，snapshot 固化窗口；`QueryErrorNotice`（`:212`）保留 page 重试；`ConfirmDialog` 删除二次确认（`:267-279`）；`export-history-pagination.spec.ts` 覆盖 13+ 场景，含 121 行分页、错误页重试、搜索、删除取消/失败、snapshot 冻结、刷新纳入新记录。
5. **Modal 底座已修复 PR #1528/#1526 的主要缺陷**：`Modal.tsx:18-31` 内容区 `maxHeight:100dvh - 11rem` + `overflowY:auto` + `overscrollBehavior:contain`；`:56-67` `lockScroll`（depth===1）、`closeOnEscape`、`trapFocus`、`returnFocus`；`DashboardPreferences.tsx:62-84` 已使用 footer 插槽（#1526 第 4 项已解决）。**#1535 建议的 Drawer 属于设计改进，不是当前功能缺陷**；`dashboard-state.spec.ts:467-490` 验证 390 宽下设置 Modal 宽度不越界。
6. **CreateReport 筛选 Chip 已迁入 Portal Popover**：`CreateReport.tsx:725-760` 使用 Mantine `Popover`（`withinPortal`、`middlewares flip/shift padding 12`、`zIndex 350`、`maxWidth calc(100vw - 24px)`），PR #1528 已解决 #1526 第 3 项旧的手写 `fixed` 越界/脱节问题。
7. **CreateReport 空/错/加载/截断/导出保护**：`CreateReport.tsx:950-992` 用 `QueryErrorNotice`、`truncated`、`coverageTruncated`、`rangeSource` 明示；`exportDisabled`（`:1169`）在 fetching/error/truncated 时禁用；`audit-frontend.spec.ts` 有 20k 截断测试。
8. **Trends/CreateReport 表格/CSV 基础精度**：`Trends.tsx:334-339` 明确 CSV 保留 cost/revenue 原始精度（但 profit/roi 见 F-DASH-04）；`CreateReport.tsx:212-242` 使用 metric `text` 输出；`audit-frontend.spec.ts` 验证截断部分合计禁用导出。
9. **ExportedReports 服务端分页列不可客户端排序**：`ExportedReports.tsx:92-131` 所有列显式 `sortable:false`，避免误导当前页排序；与 Trends/CreateReport 的 F-DASH-03 形成正确对照。
10. **导出记录与下载基本链路**：`exports.ts:38-42` 使用 `downloadText` 与 `downloadRowsCsvAndRecord` 的 BOM/限额/记录失败提示；`export-history-pagination.spec.ts:208-236` 验证重新下载原始字节和失败错误提示；`QueryErrorNotice.tsx:7` 明确不暴露上游响应文本（Dashboard 见 F-DASH-13 反例）。
11. **焦点与减少动效**：`styles.css:293-296` 全局 `:focus-visible` 轮廓；`:715-724` `prefers-reduced-motion` 兜底；`DateRange.tsx:132`、`Modal.tsx:65` 均有 `trapFocus`。
12. **Token/主题基础**：`TcMantineProvider.tsx:45-70` 将 `--mantine-*` 桥接 `--tc-*`；`chart-palette.ts` 的 light/dark 系列色与 `chart-palette.test.ts` 的 3:1/4.5:1 断言存在；`conditional-format.test.ts` 覆盖 pos/neg 对比度。

---

## 四、审查缺口 / 需运行时验证项

以下项目无法仅靠静态代码给出最终结论，需真实浏览器（优先 1440×900、1280×800、390×844、375×812；light/soft/dark/dark-hc）或远端数据验证：

1. **DateRange 实际溢出/布局**（F-DASH-01）：对 `/`、`/trends`、`/reports/create`、FilterDialog 打开日期弹层，记录 `document.documentElement.scrollWidth`、dialog boundingBox 相对视口左右边界、截图（含双月日历在窄屏是否被裁）。验收命令建议：Playwright `page.setViewportSize` + `page.getByRole('dialog', {name:...})`。
2. **Chart tooltip 边界**（F-DASH-15）：在 390 宽 chart 上悬停/触摸 25%、50%、75% 横坐标，断言 `.tc-chart-tooltip` boundingBox 完全位于容器且不增加 `scrollWidth`；验证多系列（含 Comparison）tooltip 实际宽度。
3. **移动端 ExportedReports 表格**：375/390 下 `exports-table` 的 Mantine `scroll-area-viewport` 是否可横向滚动、页面是否零横滚、分页/下载/删除按钮触控尺寸；现有 `column-picker-responsive`/`design-system-audit` 未覆盖 `/reports/exported`。
4. **下载与立即 revoke**：`ExportedReports.tsx:79-88` 在 `a.click()` 后立刻 `URL.revokeObjectURL(url)`；Chromium e2e 通过（`export-history-pagination.spec.ts`），但 Safari/Firefox/部分移动浏览器可能在下载开始前失效；需真机/多浏览器确认，若失败改为延迟 revoke/移除节点后 revoke。
5. **暗色/soft/dark-hc 对比度实测**：现有 `a11y-contrast.spec.ts` 仅覆盖 Dashboard/Campaigns/Offers/Clicks/Main Settings，且注释声称的 DashboardChart 图例缺陷已过时；需对 Trends、CreateReport、ExportedReports 及打开的 ColumnPicker/SavedReportsPopover/DateRange 做 axe `color-contrast` + 截图，特别验证 F-DASH-12 的 `--tc-text-faint` 实际渲染。
6. **键盘完整旅程**：Tab 从侧栏到 Dashboard 工具栏→DateRange→Preferences Modal→Tab 焦点陷阱/返回；Trends ColumnPicker/FilterDialog；CreateReport chips/SavedReportsPopover/筛选/表格排序/列宽；ExportedReports 搜索/分页/删除确认。当前仅 `keyboard.spec.ts` 验证侧栏；趋势/创建页的键盘 resize（F-DASH-22）与图表键盘（F-DASH-14）无自动化。
7. **主题切换与 `useChartTheme` 实时响应**：切换主题时 DashboardChart 系列色/轴 tick 重渲染（`TcMantineProvider` MutationObserver → `useChartTheme`），需实测无闪烁/残留旧色；`chart-palette.test.ts` 只测静态对比。
8. **200% 字体缩放/横屏**：`docs/mobile-checklist.md` 第 3/4 项（200% 字体不破坏、iPad 横屏图表适配）无自动化；需手工 Chrome DevTools 检查 DateRange、Kpi、Toolbar、ColumnPicker。
9. **真实远端数据/大报表**：需要模拟生产或远端大分组报表验证：20k 行截断导出、超大数字 KPI 文案是否被 `overflow-hidden` 裁切（`KpiCards.tsx:73`）、重名实体分组图表（F-DASH-20）、多币种提示与小屏换行。
10. **既有 e2e 运行状态**：本次未执行 Playwright（只读评审）；按 AGENTS.md §4 当前 e2e 在独立异步 `e2e-report.yml`（非阻塞参考），建议针对 F-DASH-01/02/03/04/06/07/08/21 新增或扩展用例并在可用的本地/CI 浏览器槽执行，记录实际退出码。

---

## 五、与旧 issue 的去重/归并建议

| 本报告项 | 旧 issue | 建议 |
|---|---|---|
| F-DASH-09（ExportedReports 30px） | #1535 P0 | 保留 #1535 该项，本报告仅补充其他控件；不要重复新开 ExportedReports 单项 |
| F-DASH-25（DateRange/FilterDialog i18n） | #1195（i18n 覆盖）+ #1535（残留硬编码中文） | 归并 #1195 的 i18n 清单，附 DateRange 具体行号与 `triggerSelector` 影响 |
| F-DASH-28（`.tc-seg` 折行边框） | #1526 第 7 条 | 重复，归并 #1526；本报告只标 Trends/CreateReport 受影响调用点 |
| DashboardPreferences 改 Drawer | #1535 P1 / #1526 第 4 项 | 设计建议，不作为当前缺陷；当前 Modal 已满足移动宽度/滚动/焦点（PR #1528） |
| ReportGrid aria-sort/scope | #1535 P2 表格行 | **#1535 断言已过时**，当前代码已实现（`ReportGrid.tsx:180-185`）；后续跟踪 F-DASH-03 的排序范围而非补 aria 属性 |
| e2e「CI 不执行」 | #1195 F1 | 2026-12-15 已迁移至独立异步 `e2e-report.yml`（非阻塞参考）；#1195 中“完全没有执行载体”建议按新状态更新，不再引用旧事实 |
| 图表图例对比度注释 | `e2e/a11y.spec.ts:10-23` / `a11y-contrast.spec.ts:28-34` | 代码已修（`DashboardChart.tsx:221-227` 使用 `--tc-text`），应清理过期测试注记，避免后续评审误判 |

