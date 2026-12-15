# 管理端日志（Clicks / Conversions）前端评审发现

- 评审日期：2026-12-15（Asia/Shanghai）
- 评审角色：只读前端评审（未修改源码、未 commit/push、未创建 GitHub Issue；仅写入本文件）
- 工作区：`D:/suyee/affiliate/track/.agents/worktrees/keitaro-dense-toolbar`
- 基线核对：工作树 HEAD 为 `3eafaa4928b920ba7b025c6f360a384fcb2319c2`；`git diff 3eafaa49..1602dc269020f7fd260f8f7fb57db0b16778d223` 无差异，内容等于 `origin/main` `1602dc269020f7fd260f8f7fb57db0b16778d223`（PR #1534 合并树）。静态类型检查已执行：`npx tsc -p tsconfig.web.json --noEmit` 退出 0。
- 评审标准：`gstack-design-review`（1440×900 / 1280×800 / 390×844 / 375×812，明暗主题，布局/换行/溢出/对比度/表格密度/浮层裁剪）与 `impeccable-critique`（default/hover/focus/active/disabled/loading/empty/error、Portal/裁剪、URL 深链与刷新/前进后退、表单校验、桌面键盘与焦点、移动触控、滚动/抽屉、可点击语义）。
- 已读依据：`AGENTS.md`、`docs/acceptance-contract.md`、`docs/mobile-checklist.md`、`docs/industry-benchmark.md`、`ops/scripts/dev/check-design-gates.mjs`、`ops/scripts/dev/check-ux-gates.mjs`、`web/src/styles.css`、`web/src/components/TcMantineProvider.tsx`、本范围内页面/组件/lib，以及 `e2e/click-log.spec.ts`、`e2e/conversion-log.spec.ts`、`e2e/log-details.spec.ts`、`e2e/log-query-lifecycle.spec.ts`、`e2e/log-sort-url.spec.ts`、`e2e/column-order.spec.ts`、`e2e/column-picker-responsive.spec.ts`、`e2e/column-visibility-order.spec.ts`、`e2e/filter-builder.spec.ts`、`e2e/filter-cache.spec.ts`、`e2e/a11y.spec.ts`、`e2e/a11y-contrast.spec.ts`、`e2e/mobile.spec.ts`、`e2e/keyboard.spec.ts`、`e2e/audit-frontend.spec.ts`、`e2e/design-system-audit.spec.ts`，并查看了 `mantine-datatable@9.8.4` 安装产物源码。
- 观测口径：源码静态精读 + 已安装依赖源码 + e2e 契约核对；**本轮未启动本地服务、未跑 Playwright、未做浏览器截图，线上样本量 n = 0**。需要运行时确认的项标 `[未验证]`，不作为已达标证明。

---

## 总览

### 严重度计数

| 严重度 | 数量 | 编号与主题 |
|---|---|---|
| P0 | 0 | 未发现静态可证的 P0 阻断 |
| P1 | 4 | F-LOG-01 搜索不进 URL/不重置分页、F-LOG-02 导出忽略搜索、F-LOG-03 日期浮层移动端溢出/裁剪、F-LOG-04 触控热区（归并 #1535，补充样式层叠纠偏） |
| P2 | 9 | F-LOG-05 `aria-sort`/`scope` 未落到 DOM、F-LOG-06 列选择器不关闭/低对比小字、F-LOG-07 列宽/列序触控与指针清理、F-LOG-08 Reset filters 偷改日期、F-LOG-09 工具栏在 1280 换行、F-LOG-10 `(UTC)` 标签与展示时区矛盾、F-LOG-11 日志 i18n 缺口、F-LOG-12 首列包裹实体链接、F-LOG-13 空态无行动指引 |
| P3 | 1 | F-LOG-14 列序/列宽不随 URL 与两页列显示不一致 |
| 合计 | 14 | |

### 结论摘要

1. **Search 是 #1533/#1534 新引入的高风险交互**：输入框只存在组件本地 state，不进 URL，也不重置 `page/cursors/snapshot`。在后续页搜索会带着旧游标查询新条件；刷新/后退/分享会丢失搜索却保留分页 URL，展示的页码与真实结果集不一致（F-LOG-01）。同时客户端与 Server 导出都未携带 `q`（F-LOG-02），用户看到的筛选结果与导出的 CSV/HTML 不是同一集合。
2. **日志页日期浮层在窄屏上不可用**：`DateRange` 使用 `width={680}`、`withinPortal={false}`、固定两月日历；在 390/375 视口下必然超出视口，在 `FilterDialog` 的滚动 Modal body 内还会被裁剪/产生内部横向滚动，与 `docs/mobile-checklist.md:55` 的 DateRange 移动端可用要求冲突（F-LOG-03）。
3. **#1535 的 30px 断言需要按计算样式纠偏**：`ClickLog`/`ConversionLog`/`LogQuickFilterBar` 上的 `h-[30px]` 挂在 `.tc-btn`/`.tc-input`/`.tc-select` 上，而这些是 `styles.css` 中**非分层**样式，理论上会压过 Tailwind v4 `@layer utilities` 的 `h-[30px]`/`text-xs`，实际高度可能是 36.8px 而非 30px；Mantine `size="xs"` 控件与 `FilterDialog` 的 32px 日期触发按钮则更小。触控热区不足的问题成立，但“所有控件都是 30px”需要 [未验证] 计算样式确认（F-LOG-04，归并 #1535）。
4. **排序无障碍存在“代码写了但库没接”的问题**：`MantineLogTable.tsx:110-112` 试图把 `aria-sort` 放到列的 `customAttributes`，但 `mantine-datatable@9.8.4` 的 `DataTableColumn` 没有该字段，表头实现也不消费它；`.map()` 又绕过了 TypeScript 多余属性检查。因此 DOM `<th>` 上既没有 `aria-sort` 也没有 `scope="col"`，屏幕阅读器只能听到固定文案“按 X 排序”，听不到当前升/降序（F-LOG-05，纠偏 #1195 F10/#1535 的“已有 aria-sort”说法）。
5. **日志页的 i18n、列状态与首列可点击语义仍有系统缺口**：中文界面下只有标题/查询错误被翻译，主体工具栏、导出、详情、列选择器大多硬编码英文，而 `ColumnPicker` 默认 `aria-label="列设置"` 又反向污染英文界面（F-LOG-11）；可见列进了 URL，但列序/列宽只在 localStorage（F-LOG-14）；首列可重排为实体列后会出现 `<button><a>` 嵌套（F-LOG-12）。

### 与已知 Issue 的重复 / 归并 / 纠偏

| 现有结论 | 本次核实 | 处理 |
|---|---|---|
| #1535 P0“日志/列表工具栏全端写死 30px，移动端触控热区退化” | 触控热区不足成立；精确证据需区分：`ClickLog.tsx:301,313`、`ConversionLog.tsx:295,307`、`LogQuickFilterBar.tsx:128` 的 `h-[30px]` 与 `.tc-btn/.tc-input/.tc-select` 非分层 `height:36.8px` 冲突；Mantine `size="xs"`（`MantinePager.tsx:134-142` 等）约 30px；`FilterDialog.tsx:231-235` 日期按钮 `minHeight:32`；`DragHandle` 仅 8×12、`tc-col-resize` 仅 6px 宽。**不要引用“所有控件计算高度都是 30px”** | **归并**到 F-LOG-04；不再另开同类 issue；修正 #1535 的泛化断言，必要时同步其验收步骤 |
| #1535 P2 / #1195 F10“`MantineLogTable` 缺 `aria-sort`” | DOM 层面**仍然缺失**；但 `MantineLogTable.tsx:110-112` 已有源码尝试，只是 `customAttributes` 不被 `mantine-datatable@9.8.4` 接受/消费，且 `scope="col"` 仍无。`ReportGrid.tsx:180-185` 是正确写法（直接在 `<th>` 上设置） | **归并并纠偏**：F-LOG-05；不能把 `MantineLogTable.tsx:110-112` 的文字当成“已修复” |
| #1195 F10“TSX 零 aria-sort” | 部分过时：`ReportGrid.tsx:182,185` 与 `MantineLogTable.tsx:110-112` 均有源码尝试；但日志表仍无效 | 只在 F-LOG-05 保留日志表真实缺口，不重复全仓结论 |
| #1195 F3 i18n 覆盖不足 | 仍存在，日志页属于重灾区；`ColumnPicker.tsx:22` 是硬编码中文默认 `aria-label` 的反向污染实例；日志标题已 i18n，但主体英文 | **归并并扩大证据清单**：F-LOG-11 |
| #1195 F10 / #881 移动端表格策略未定 | 仍存在：日志表移动端 `pinFirst && !narrow` 禁用首列冻结、行高/拖拽热区、横滚策略仍只靠 ScrollArea；`docs/mobile-checklist.md:92` 的 ColumnPicker 拖拽 P2 未收口 | 归并到 F-LOG-04/07/14；不重复历史结论 |
| #1535 / #1526 弹窗与焦点管理 | `Modal.tsx:21,56-66` 已具备 maxHeight/overflowY、lockScroll、trapFocus、returnFocus、closeOnEscape；本轮日志详情抽屉/弹窗基本达标 | 不再报告旧“Modal 无焦点管理”项；F-LOG-03 只关注 `DateRange` 的 `withinPortal={false}` 裁剪问题 |
| #1195 F5 大表与导出 5k 行上限 | 服务端 `GET /api/admin/clicks/export?format=csv|html` 已支持最高 100k 行（`src/lib/clicks-export.ts:17`），客户端仍 5k（`web/src/lib/log-export.ts:11` + `web/src/lib/csv.ts:9`）；服务端导出也支持 `idSearch`（`src/lib/clicks-export.ts:38`），但前端没有传 | 不重复“无 100k 导出”的历史结论；F-LOG-02 只报告**搜索条件丢失与导出行为不一致** |
| #1535 / 部分 e2e 断言“部分断言有误” | 已定位：`e2e/click-log.spec.ts:531-534` 仍找旧版 DateRange 的 `Custom start time` / `Apply custom range` 输入，当前 `DateRange.tsx:159-180` 是 Mantine 日历 `DatePicker type="range"`；`e2e/click-log.spec.ts:163` 在默认 `zh-CN`（`playwright.config.ts` locale）下断言英文标题 `"Clicks log"`，与 `e2e/a11y.spec.ts:20-23`、`e2e/a11y-contrast.spec.ts:42-48` 的 zh 锚点矛盾 | 写入“审查缺口/未验证项”，不把失败/过期断言当实现或已达标证据；修复 F-LOG-01/02/03 时同步更新相关 e2e |
| #1533 统一单行紧凑工具栏 | 已合并；但 1280 宽度下日志页头仍因固定宽度子项换行（静态宽度估算见 F-LOG-09），且现有 e2e 无 1280 单行断言 | 新增 F-LOG-09 设计改进；需运行时测量确认 |

---

## Findings

> 证据格式：`文件:行号`。除特别标注外，置信度为“高（静态核实）”；标 `[未验证]` 的是需要浏览器/Axe/网络异常复现的运行时项。

### F-LOG-01 Search：不进 URL、不清分页游标/快照，跨页搜索与刷新/后退状态错乱

- **页面/组件**：`ClickLog.tsx` / `ConversionLog.tsx` + `use-log-query.ts` / `log-query.ts`
- **严重度**：P1
- **代码证据**：
  - `web/src/pages/ClickLog.tsx:108-113`：`searchInput`/`debouncedSearch` 仅为本地 `useState` + 250ms 定时器；`:118-136` 只把 `debouncedSearch` 追加进 queryKey 和 `fetchClicks` 的 `idSearch`；`:114-116`、`:243-254`（`next`）以及整个 header（`:297-347`）都没有把搜索写入 URL 或调用 `log.apply`/重置观察状态。
  - `web/src/pages/ConversionLog.tsx:111-116`、`:122-153`、`:243-256` 同型；搜索也不在 `parseConversionCursor`/URL 状态中。
  - `web/src/lib/log-query.ts:185-213`（`readLogQuery` 只读 `filters/range/since/until/size`）、`:216-228`（`writeLogQuery` 只写这些键）、`:160-164`（`resetLogObservation` 删除 `page/cursors/snapshot/context_snapshot`）。`useLogQuery` 没有“搜索条件变化时重置观察”的入口。
  - 搜索时 `prefetchNext` 的 queryKey/queryFn 也漏掉搜索：`web/src/pages/ClickLog.tsx:209-241`、`web/src/pages/ConversionLog.tsx:210-241` 没有把 `debouncedSearch`/`idSearch` 放入预取 key 与请求，导致预取落到另一个缓存键且请求了未过滤的下一页（结果永远不命中当前查询）。
  - 服务端契约明确支持 `q`：`web/src/lib/clicks.ts:101`、`web/src/lib/conversions.ts:119`；`src/routes/clicks.ts:61-81`、`src/routes/conversions.ts:323-358` 解析 `idSearch`。
- **当前行为**：在第 2 页（URL 带 `page=1&cursors=...`）输入 ID 搜索时，请求变成“旧游标 + 新 `q`”，返回的是旧游标之后且匹配 ID 的行，而不是匹配 ID 结果集的第 1 页；`page-range` 仍显示 `26–50`，行数可能远少于 25。刷新或从其他链接回到该 URL 时，搜索词丢失但游标还在；浏览器前进/后退无法恢复搜索；复制 URL 分享给他人也丢失搜索。`prefetchNext` 还在搜索时产生与当前查询键不一致的无效请求。
- **违背标准/共识/项目规范**：`docs/acceptance-contract.md` §3；`impeccable-critique` “Filters, tabs, pagination, sort order... preserve expected state across refresh, back/forward, and cross-page links”；项目既有 `log-query` 的“查询状态入 URL + 快照冻结”设计（`use-log-query.ts:19-61`）也要求任何改变结果集的条件进入同一契约。
- **用户影响**：排查某个 clickId / conversionId 时可能看到错误分页、漏掉早期匹配记录；刷新后 URL 与页面不一致，无法分享可复现的排障链接；导出/复制状态也可能继续偏离。这是日志排障主路径的信任问题。
- **建议修复**：
  - 将 `q` 作为日志查询选择的一部分（`LogQuerySelection` 或独立的受控 URL 键），由 `readLogQuery`/`writeLogQuery` 读取、校验、写入；搜索输入防抖后使用 `changeQuery`/导航（`replace: true` 或每次提交一次 history entry，按现有 filters 语义统一），自动删除 `page/cursors` 并设置新 `snapshot`，保证刷新/后退恢复。
  - 所有 preload/prefetch/export 请求统一从同一查询状态构造参数（包括 `q`）。
- **原子化实施步骤**：
  1. 在 `web/src/lib/log-query.ts` 的 `LogQuerySelection` 增加 `q`/`idSearch`（命名与 API `q` 对齐），`readLogQuery` 做长度/类型校验（与 `parseLogSearch`/`maxLength=128` 对齐），非法值沿用现有 fail-closed 策略；`writeLogQuery` 在 `q` 非空时写 `q`，空则删除。
  2. 在 `use-log-query.ts` 暴露 `applySearch`（或 `apply({q})`）：保留 filters/date/size/cols/sort，调用 `resetLogObservation` 删除 `page/cursors/snapshot/context_snapshot`，设置新 snapshot 后导航；确保 `previous/next` 仍保留当前 `q`（随 URL 自动保留）。
  3. 修改 `ClickLog.tsx`/`ConversionLog.tsx`：`searchInput` 仍本地即时输入，防抖后调用 `log.applySearch(trimmed)`；从 `log.q`/URL 初始化输入值；移除直接把 `debouncedSearch` 塞进 queryKey 而绕过 URL 的做法（或保留 key 作为显示层缓存键但查询参数必须来自 URL 状态）。`log.error`/Reset query 也要清空搜索输入。
  4. 修改 `prefetchNext`：从同一查询状态构建 key 与 `fetch*` 参数，加入 `idSearch`（并保留 snapshot/contextSnapshotIso）。
  5. 增加纯函数单测（`log-query.test.ts`：q 往返、q 重置 page/cursors、非法 q fail-closed）与 Playwright 用例：第 2 页输入搜索后回第 1 页/请求 `offset=0` 或清空游标、刷新/后退恢复搜索、分享 URL 保留搜索；搜索时 `next`/prefetch 请求带 `q`。
- **验收与测试建议**：`/reports/clicks?page=1&cursors=...` 打开后输入 `q=abc`：URL 出现 `q=abc`、`page/cursors` 被清除、首屏请求带 `q=abc` 且无 `before`；刷新与浏览器后退/前进均恢复；搜索后悬停 Next 的预取 key 与真实下一页 key 一致（可断言请求次数与参数）。`npm run lint`、`npx tsc -p tsconfig.web.json --noEmit`、相关 `log-query.test.ts`、`e2e/click-log.spec.ts`/`conversion-log.spec.ts` 新增用例通过。
- **关联 issue/去重**：新增；与 #1533/#1534 新增 Search 有关（补完其未覆盖的状态/分页契约）；补充 #1195 F10 的“状态跨刷新/历史恢复”在日志搜索上的缺口，不重复全站 e2e 空转项。
- **置信度**：高（静态核实；运行时错误行数需按实际数据验证）。

### F-LOG-02 “Export matching rows”与“Server CSV (100k)”都忽略当前搜索；两类导出行为不一致

- **页面/组件**：`ClickLog.tsx` / `ConversionLog.tsx` + `log-export.ts`
- **严重度**：P1
- **代码证据**：
  - `web/src/pages/ClickLog.tsx:171-193`：`exportCsv` 只传 `sinceIso/untilIso/filters/(sort)`，不传 `debouncedSearch`；`:194-206` 的 `exportServerStream` 只传 `sinceIso/untilIso/filters`。
  - `web/src/pages/ConversionLog.tsx:182-207` 同型，不传 `debouncedSearch`，服务端导出也不支持转换日志（`ConversionLog` 只有客户端导出，合理）。
  - `web/src/lib/log-export.ts:20-28` 的 `LogExportArgs` 没有 `idSearch`；`:30-52`、`:54-80` 的 `collect*ForExport` 也未传 `q`；`:83-101` 的 `downloadServerClicksExport` 只构造 `format/since_iso/until_iso/filters`，且不写导出历史（对比 `web/src/lib/exports.ts:72-92` 的 `recordExport`）。
  - 后端客户端/服务端能力都具备：`web/src/lib/clicks.ts:99-119` 的 `fetchClicks` 支持 `q`；`src/routes/clicks.ts:61-81` 的 `parseBaseClickFilters` 解析 `q`；`src/lib/clicks-export.ts:33-42,133-146` 的 `ClickExportQuery.idSearch` 会进入 AE 查询。
  - 按钮文案 `Export matching rows`（`ClickLog.tsx:397`、`MantinePager.tsx:149-151`）和 `Server CSV (100k)`/`Server HTML`（`ClickLog.tsx:408,417`）未说明服务端导出是固定 20 列、不按当前排序、且不计入导出历史。
- **当前行为**：页面显示按 ID 搜索后的 3 行，点击“Export matching rows”会导出该时间/筛选条件下**所有**行（搜索条件被丢弃）；`Server CSV`/`Server HTML` 同样忽略搜索、排序和当前可见列（服务端 `HEADERS` 固定 20 列，见 `src/lib/clicks-export.ts:37-60`），且不会出现在 `Exported reports` 历史记录中。用户拿到比屏幕更多的数据，或导出列与屏幕列不一致，且没有提示。
- **违背标准/共识/项目规范**：项目 #494 契约“导出覆盖当前检索条件下的全部匹配行”（`web/src/lib/log-export.ts:1-3`；`ClickLog.tsx:168`）明确包含搜索条件；`docs/acceptance-contract.md` 对数据与导出可信度要求；`impeccable-critique` 要求操作结果可预期、明确反馈。
- **用户影响**：排障/对账时导出的 CSV 与屏幕结果不一致，可能误将无关流量或缺失行带入分析；大导出与服务端导出缺少历史记录会让复核/审计断链；对“Export matching rows”这一标签形成错误信任。
- **建议修复**：
  - 把 `idSearch` 纳入 `LogExportArgs` 和 `collect*ForExport` 的每一页请求；`downloadServerClicksExport` 增加 `q` 参数并透传（后端已支持）。
  - 统一/说明导出范围：客户端导出使用当前可见列和排序；服务端导出明确标注“固定列/默认时间顺序/不在历史记录”，或按下发契约补齐排序、列选择与历史记录；至少按钮旁提供 Tooltip 说明。
  - 导出文件名、通知文案走 i18n，并在通知中说明是否包含搜索条件。
- **原子化实施步骤**：
  1. 在 `LogExportArgs` 增加 `idSearch?: string`，`collectClicksForExport`/`collectConversionsForExport` 每次 `fetch*` 传 `idSearch`；`ClickLog.tsx:176-180`、`ConversionLog.tsx:187-195` 传入 `debouncedSearch`。
  2. `downloadServerClicksExport` 增加并透传 `q`；`ClickLog.tsx:199` 传入当前搜索；如后端不支持则返回明确 400 并在 UI 禁用该按钮，不能静默扩大范围（当前后端已支持，需补路由测试确认）。
  3. 对服务端导出决定并记录产品契约：固定 20 列 vs 当前可见列、默认顺序 vs 当前排序；在按钮 title/aria-label 与导出完成通知中明确；若保留 `Exported reports` 历史承诺，则服务端下载也调用 `recordExport`（注意 2 MiB 存储上限）。
  4. 统一文件命名与反馈：包含 range、搜索/筛选摘要；导出中状态至少禁用所有导出按钮（当前已共享 `exporting`，但服务端导出错误文案/历史缺失需补齐）。
  5. 补测试：`log-export.test.ts` 断言 `q` 透传；Playwright 在 3 行搜索结果中点击 Export，断言导出请求传 `q`、CSV 行数=屏幕匹配行数；Server CSV/HTML 断言 URL 含 `q` 且按钮说明/历史行为符合契约。
- **验收与测试建议**：搜索后客户端导出 CSV 行数/内容只包含匹配行；Server CSV 请求 URL 含 `q`；导出历史是否出现与产品约定一致；错误/401/截断提示可见且 i18n。测试至少覆盖 clicks 与 conversions 两页。
- **关联 issue/去重**：新增；与 #1195 F5 的导出上限/大表项互补，但不重复 5k/100k 上限结论；与 F-LOG-01 共享搜索状态的前提，可同批修复。
- **置信度**：高（静态核实，后端 `idSearch` 链路已回源码确认）。

### F-LOG-03 DateRange 浮层固定 680px + `withinPortal={false}`：375/390 溢出，Modal 内被裁剪

- **页面/组件**：`DateRange.tsx`（被 `LogQuickFilterBar.tsx` 与 `FilterDialog.tsx` 使用）
- **严重度**：P1
- **代码证据**：
  - `web/src/components/DateRange.tsx:124-140`：`<Popover opened onChange={onClose} onClose={onClose} width={680} position="bottom-end" withinPortal={false} trapFocus shadow="lg">`；`:159-180` 的 `DatePicker` 固定 `numberOfColumns={2}`。
  - `web/src/components/LogQuickFilterBar.tsx:122-141`：日期按钮 `max-w-[200px]`，`DateRange` 直接渲染在按钮旁的 `div.relative` 内。
  - `web/src/components/FilterDialog.tsx:229-251`：日期按钮与 `DateRange` 位于 Modal body 的 `div.relative.mb-6` 内；`web/src/components/Modal.tsx:18-24` 的 body `<Box>` 设置 `maxHeight: calc(100dvh - 11rem); overflowY: auto`。
  - 日期 DOM 定位使用固定 `position: fixed` 的隐藏锚点 `DateRange.tsx:81-108`，`Popover.Target` 的 `span` 覆盖在触发按钮上方；在 Modal/窄屏滚动容器中还会受裁剪和定位上下文影响 `[未验证]`。
- **当前行为**：`width={680}` 的 Popover 在 390/375 视口下宽于可用内容区，超出右侧视口/触发横向页面滚动；两个月份日历并排在窄屏几乎无法操作。在 `FilterDialog` 内因为 `withinPortal={false}`，浮层属于滚动 Modal body 的后代，超出 body 的部分被裁剪或需要内部横向滚动，无法像顶层浮层一样完整查看/选择。打开状态还依赖隐藏的 fixed 锚点，触发按钮可能被锚点覆盖，点击按钮关闭的竞争行为 `[未验证]`。
- **违背标准/共识/项目规范**：`gstack-design-review` 明确“浮层裁剪/窄屏无横向溢出”；`impeccable-critique` “Overlays, Portals & Clipping：Dropdowns... inside overflow hidden/auto 容器必须 use portal/position fixed/<dialog>”；`docs/mobile-checklist.md:55` 明确“日期范围选择器（DateRange）在移动端可用”；`docs/acceptance-contract.md` §3 要求固定视口无控件遮挡/异常横滚。
- **用户影响**：移动端用户打开日期选择器后看不到完整日历或需要横滚，筛选弹窗内日期无法可靠选择；桌面窄窗口也出现裁剪。日期筛选是日志排查最常用入口之一，直接阻断移动端日期操作。
- **建议修复**：
  - 让 `Popover` 使用 `withinPortal`（默认 true）并设置 `zIndex` 高于 Modal（与 F-LOG-06 的 z-index 统一）；设置响应式宽度：桌面 `min(680px, calc(100vw - 24px))`，`<sm` 时 `width: calc(100vw - 16px)` 或 360px；`DatePicker` 在 `<sm` 时 `numberOfColumns={1}`。
  - `Popover.Target` 隐藏锚点加 `pointerEvents: "none"`（或改用真正的触发按钮作为 Popover.Target），避免覆盖触发按钮；明确关闭路径（触发按钮切换、Escape、点击外部、Cancel）。
  - 为 `DateRange` 增加窄屏布局测试和浮层边界断言。
- **原子化实施步骤**：
  1. `DateRange.tsx` 将 `withinPortal` 改为 `true`（或允许调用方传入），并传入合适的 `zIndex`（Modal 层级之上，参见 F-LOG-06 统一 z-index token）；确认 `FilterDialog` 的 Modal 焦点陷阱与 Popover `trapFocus` 的嵌套行为，必要时由 Modal 单一管理焦点/Esc。
  2. 用 `@mantine/hooks`/媒体查询或 CSS 计算 dropdown 宽度：`w = min(680, viewport - padding)`；小屏 `numberOfColumns={1}`，避免 680 固定宽度。
  3. 移除/禁用覆盖触发按钮的 fixed 隐藏锚点拦截点击：给 `anchorRef` span 设置 `pointerEvents: "none"` 或把真实触发按钮包进 `Popover.Target`；验证点击触发按钮可开可关。
  4. 调整 `FilterDialog.tsx:229-251` 的父容器（必要时用 Popover 定位而不是 relative 裁剪），并确保 date draft 与 Apply/Cancel 语义不变。
  5. 补 Playwright：375×812、390×844 下从筛选弹窗与快捷栏打开日期浮层，断言 dropdown boundingBox 在视口内、无 `documentElement.scrollWidth` 溢出、可选起止日期并 Apply 生效；桌面 1440/1280 回归布局。
- **验收与测试建议**：窄屏日期浮层完整可见且无横滚；筛选弹窗内浮层不被裁剪，Escape 只关闭日期浮层（不误关整个 Filters 或至少行为明确）；重新打开/再次点击触发按钮可关闭；Axe 无嵌套 dialog/focus 违规。
- **关联 issue/去重**：新增；与 #1526 的 CreateReport Chip 浮层裁剪问题同类但不同组件，不重复；与 F-LOG-06 可共享 Portal/z-index 规范。
- **置信度**：高（固定宽度/Portal/裁剪为静态可证；嵌套焦点与触发按钮竞争为 `[未验证]` 运行时项）。

### F-LOG-04 工具栏触控目标低于移动端标准；`h-[30px]` 可能被非分层 `.tc-*` 样式覆盖（归并 #1535）

- **页面/组件**：`ClickLog.tsx`、`ConversionLog.tsx`、`LogQuickFilterBar.tsx`、`FilterDialog.tsx`、`MantinePager.tsx`、`MantineLogTable.tsx`、`ColumnPicker.tsx`、`DragHandle.tsx`
- **严重度**：P1（已知问题，归并 #1535）
- **代码证据**：
  - `web/src/pages/ClickLog.tsx:299-317`：Filters 按钮 `className="tc-btn h-[30px] shrink-0 px-2.5 text-xs"`，Search 输入 `className="tc-input h-[30px] w-full text-xs sm:w-44"`；`ConversionLog.tsx:293-309` 同型。
  - `web/src/components/LogQuickFilterBar.tsx:128`：日期触发按钮 `className="tc-select flex h-[30px] max-w-[200px] ... text-xs"`；`:55-101` 的 Mantine `Select size="xs"` 约 30px 高（Mantine xs 默认）。
  - `web/src/styles.css:299-312`：`.tc-btn { height: 36.8px; font-size: var(--tc-font-sm) }`；`:375-384`：`.tc-input, .tc-select { height: 36.8px; font-size: var(--tc-font-sm) }`。这些规则**不在 `@layer` 内**，而 `web/src/styles.css:1` 使用 `@import "tailwindcss"` 的 utilities 层；按 CSS Cascade Layers，unlayered 规则优先于 `@layer utilities`，因此 `h-[30px]`/`text-xs` 很可能被覆盖为 36.8px/14px `[未验证]`。
  - `web/src/components/MantinePager.tsx:134-142`：每页条数 `Select size="xs"`，`:149-151` 导出 `Button size="xs"`；`ClickLog.tsx:400-419` 的 Server CSV/HTML `Button size="xs"`。`FilterDialog.tsx:231-242` 日期按钮 `style={{ height: "auto", minHeight: 32 }}`。
  - `web/src/components/MantineLogTable.tsx:132-176` 的拖拽/列宽手柄：`DragHandle.tsx:5-12` SVG 仅 `width=8 height=12`；`styles.css:511-520` `.tc-col-resize { width: 6px }`；`ColumnPicker.tsx:146-155` 同样 8×12 手柄。
- **当前行为**：移动端 Filters/Search 输入约 30px 或 36.8px 高，Mantine xs 下拉/导出按钮约 30px，拖拽手柄与列宽分隔条只有 6–12px 宽；均低于项目 checklist 的 40px 最小自动化口径和 44px 推荐触控热区。并且若层叠推断成立，设计上想压缩到 30px 的 `h-[30px]` 实际没有生效，导致桌面/移动端都无法得到预期的紧凑尺寸，后续按源码类名做验收会误判。
- **违背标准/共识/项目规范**：`docs/mobile-checklist.md:10`“触摸目标尺寸 ≥40px（接近 WCAG 48px 推荐）”、`:55-56` DateRange/ColumnPicker 移动端要求；`gstack-design-review` 提到移动端触控；`impeccable-critique` “mobile touch targets >=44×44px (or >=36px with spacing)”；`ops/scripts/dev/check-ux-gates.mjs:24-25` 明确 `TOUCH_MIN_PX = 36`、`VIEWPORT_PX = 375`，新增 diff 低于 36px 应为 ERROR（本次 PR #1533 的 `h-[30px]` 因基线/浅克隆门禁 fail-open 未拦下）。
- **用户影响**：移动端手指点按 Filters/Search/日期/下一页/导出/拖拽手柄容易误触或点不中；移动端日志排查是高频场景。拖拽列宽/列序几乎无法操作，可能误触排序/行点击。
- **建议修复**：
  - 桌面可保持紧凑但需保证实际生效；移动端（`<sm` 或 coarse pointer）统一为 ≥44px 高度/热区，使用 padding/`:before` 扩大命中区而不是缩小可见控件。
  - 不让 Tailwind 高度类直接与 unlayered `.tc-btn/.tc-input/.tc-select` 冲突：改用组件 token/内联 CSS 变量或把 `.tc-*` 放入与 Tailwind 统一的层，明确桌面/移动尺寸。
  - 拖拽手柄和 resize separator 提供至少 24–44px 的可点击区域（可见图形可以小），或移动端禁用指针拖拽改为列选择器按钮。
- **原子化实施步骤**：
  1. 先用 DevTools 在 1440/1280/390/375 实测 `.tc-btn/.tc-input/.tc-select` 及 Mantine xs 控件的 `getBoundingClientRect()`/`getComputedStyle().height`，确认 `h-[30px]` 是否被覆盖；把结果记录为基线（避免再次按类名误判）。
  2. 统一工具条控件高度策略：日志工具栏在 `base`（移动）用 44px，`sm:` 用紧凑高度；给 `.tc-select`/`.tc-input`/`.tc-btn` 加移动端 `min-height` 或使用 `min-h-11 sm:h-[30px]` 但修正层叠（必要时给 `@layer components` 或使用 CSS 变量）。
  3. 扩大所有小图标/拖拽命中区：`.tc-icon-btn`、日期按钮、`tc-drag-handle`、`.tc-col-resize` 用可点击 container/padding/伪元素，保证实际 bounding box ≥36（目标 44）；Mantine xs Select/Button 在日志页改为 `size="sm"`（移动）或加 min-height。
  4. 在 `ColumnPicker`/`MantineLogTable` 对 coarse pointer/窄屏降级拖拽手势，保留键盘 Alt+Arrow 与按钮式重排；确保不抢占页面纵向/横向滚动。
  5. 新增 Playwright 触控断言：375×812 与 390×844 下 Filters、Search、日期、刷新、Columns、分页 Select、Export、Server CSV/HTML、列选择器手柄/表头 resize 的 boundingBox 尺寸达标；更新 `docs/mobile-checklist.md` 对应勾选；同步修正 #1535 泛化描述。
- **验收与测试建议**：所有日志工具栏交互在 390/375 下高度 ≥44px、相邻间距足够；实际计算高度与设计 token 一致；窄屏无横向溢出；`npm run lint` 的 `check-ux-gates` 在非浅克隆环境不再有新增 ERROR。
- **关联 issue/去重**：**重复 #1535 P0**（用户触控热区），本条只做证据纠偏与日志页细分；与 #881 的组件 token/触控收敛同源；不另开重复 issue。
- **置信度**：触控不足高；`h-[30px]` 被覆盖为高置信静态推断，但需 `[未验证]` 计算样式测量。

### F-LOG-05 `aria-sort` 未落到 DOM，表头缺 `scope="col"`：排序状态对屏幕阅读器不可见

- **页面/组件**：`MantineLogTable.tsx`（日志表头）
- **严重度**：P2
- **代码证据**：
  - `web/src/components/MantineLogTable.tsx:105-112` 在列对象上设置 `customAttributes: { "aria-sort": ... }`；`:115-131` 自定义排序按钮只在 aria-label 写“按 X 排序”，方向标识 `▲/▼` 在 `span aria-hidden="true"`（`:123-127`）；`:182-183` 同时传 `sortable: false`，因此 `mantine-datatable` 自己的 `sortStatus`/排序 ARIA 不会启用。
  - `node_modules/mantine-datatable/dist/index.d.ts:5-180` 的 `DataTableColumn` 只有 `customCellAttributes`，没有 `customAttributes`；`node_modules/mantine-datatable/dist/index.mjs:1` 的表头单元格 `ht({...})` 解构参数里没有 `customAttributes`，也不把它 spread 到 `<th>`。由于 `dataColumns` 由 `columns.map(...)` 推断后赋给 `DataTableColumn<T>[]`，TypeScript 的多余属性检查未触发；`npx tsc` 通过并不能证明 DOM 有属性。
  - 正确对照：`web/src/components/ReportGrid.tsx:180-185` 直接在原生 `<th>` 上设置 `scope="col"` 与 `aria-sort`；`MantineLogTable.tsx` 渲染的 `<th>` 没有 `scope`。
- **当前行为**：浏览器 DOM 的日志表 `<th>` 既无 `aria-sort="ascending|descending|none"`，也无 `scope="col"`；读屏用户点击排序按钮后，按钮标签仍是固定“Sort by X”，听不到当前排序方向。视觉用户能看到 ▲/▼，但读屏与自动化无法获得状态。
- **违背标准/共识/项目规范**：WCAG 2.2 AA 4.1.2（名称/角色/状态可程序化判定）、1.3.1（表格结构/表头关系）；`docs/acceptance-contract.md` §3 WCAG 2.2 AA；#1195 F10 与 #1535 P2 均列出该问题（但部分证据把源码尝试误当成已修复）。
- **用户影响**：键盘/屏幕阅读器用户无法确认当前排序列及方向，可能反复切换回错误顺序；依赖 ARIA 的辅助技术无法呈现排序状态。
- **建议修复**：
  - 不要依赖不存在的 `customAttributes`。可选方案：使用 `mantine-datatable` 的原生 `sortStatus` + 可排序列（并让自定义标题按钮与库的排序回调合一），或在库外给 `thead th` 通过 ref/`useLayoutEffect` 设置属性（不推荐手改 DOM），或评估升级/补丁 `mantine-datatable` 支持表头属性；最稳的是渲染符合语义的表头（或在 `title`/列自定义渲染中提供可见且可访问的当前方向状态）。
  - 同时给 `<th>` 加 `scope="col"`，并让排序按钮的 `aria-label` 包含当前方向（如 `Sort by X, ascending`），视觉箭头保留 `aria-hidden` 但补充无障碍状态文本。
- **原子化实施步骤**：
  1. 选择实现路径：优先确认 `mantine-datatable` 是否支持 `sortStatus`/`onSortStatusChange` + `sortable`（避免双事件），用其内置 sort 语义并保留现有关闭/拖拽标题；如不能满足，增加一个受控的 `<th>` 包装或向库提交最小补丁/锁定版本说明。
  2. 在 `MantineLogTable.tsx` 移除无效 `customAttributes`（或替换为 TypeScript 能校验的受支持 API），为每个表头确保 `scope="col"` 与 `aria-sort`（非排序列可 `aria-sort` 省略或用 `none`，按 APG 表格排序规范）。
  3. 排序按钮的 `aria-label` 根据 `sort?.key === column.key` 包含 `ascending/descending` 状态与下一步动作；注意 i18n 文案（与 F-LOG-11 一并）。
  4. 更新 `MantineLogTable` 的单元/组件或 e2e 断言：实际查询 `th[aria-sort]`、`th[scope="col"]`，而不是只查 `data-col-key`/按钮文字。
  5. 对 `ClickLog`/`ConversionLog` 及共享报表页回归，确保视觉排序、列拖拽、列宽调整不被 DataTable 内置排序 UI 干扰；`npm run typecheck` 通过（并考虑为库补类型声明/测试防止回归）。
- **验收与测试建议**：Playwright 点击 Date and time 表头后，`th[aria-sort="ascending"]` 可见/属性变化；读屏/无障碍树能读出升/降序；`scope="col"` 存在于所有日志表头；`npm run lint`/typecheck/相关 e2e 通过。
- **关联 issue/去重**：**归并 #1195 F10 / #1535 P2**；纠正“`MantineLogTable.tsx:111` 已有 `aria-sort`”的源码即达标判断；与 F-LOG-11 的 i18n 标签一起修改。
- **置信度**：高（库源码与类型定义静态核实；实际浏览器 DOM 可用 Playwright 再确认 `[未验证]`）。

### F-LOG-06 `ColumnPicker` 面板不响应 Escape/外部点击，且“not captured”10px 文本低对比

- **页面/组件**：`ColumnPicker.tsx`（日志列选择器）
- **严重度**：P2
- **代码证据**：
  - `web/src/components/ColumnPicker.tsx:71-92`：`<details open={open} onToggle=...>` 受控面板，只有点击 `<summary>` 才能切换；没有 `keydown` Escape、没有 document pointerdown/click outside 关闭逻辑，没有关闭后的焦点归还。
  - `:95-107` 的 Reset/Search、`:108-125` 的 Select All、`:126-159` 的 checkbox/drag 列表都在 `<details>` 内；`:161` 仅靠 `<details>` 原生折叠，原生元素不会因 Escape 或点外部自动折叠。
  - `:144`：`<span className="text-[10px] text-[var(--tc-text-faint)]">not captured</span>`；`web/src/styles.css:98` `--tc-text-faint: #bdbdbd`（浅色白底约 1.9:1），暗色 `styles.css:148` `#6e7276` 在 `#232326` 上约 3.3:1；10px 字号也低于 `check-ux-gates` 13px 可读性口径。
  - `:22` 默认 `label = "列设置"` 在英文界面下仍作为 `summary` 的 aria-label；标题/按钮/占位文案 `:94,96,101,103,123,127,144,151` 未走 i18n（归 F-LOG-11）。
- **当前行为**：打开列选择器后，键盘按 Escape 不关闭面板；点击页面其他区域或表格也不关闭，面板继续悬浮遮挡表头/内容，直到再次点击齿轮或选择后手动关闭。面板中“not captured”状态文字在浅色/暗色主题下对比度不足且字号过小。
- **违背标准/共识/项目规范**：`impeccable-critique` “Overlays... 可取消关闭/焦点管理”；WAI-ARIA disclosure/popover 交互惯例（Escape 关闭、焦点返回触发器）；WCAG 2.2 AA 1.4.3 对比度；`docs/acceptance-contract.md` §3 主题下可读性；`docs/mobile-checklist.md` 列选择器要求。
- **用户影响**：桌面键盘用户打开面板后被浮层“粘住”，需要额外找齿轮关闭；移动端面板可能长时间遮挡表格；低视力用户难以读取缺失列状态，可能误以为这些列可选。
- **建议修复**：
  - 为 `<details>`/面板增加 document 外部点击关闭与 Escape 关闭，关闭时把焦点还给 trigger；或改用 Mantine `Popover`（`withinPortal`、`closeOnEscape`、`closeOnClickOutside`、focus trap/return 统一）。
  - 将 `not captured` 改为可读 token（≥13px、对比度 ≥4.5:1），并提供 `title`/aria 说明“该字段当前采集端未采集”。
  - 把标签与文案迁入 i18n（见 F-LOG-11）。
- **原子化实施步骤**：
  1. 在 `ColumnPicker` 增加 `useEffect`（open 时）监听 `keydown` Escape 与 `pointerdown`/`click` outside（判断 `panelRef`/`anchorRef` 之外），关闭时 `setOpen(false)` 并恢复 summary 焦点；或替换为 Mantine Popover，删除手写定位。
  2. 确认点击面板内复选框/拖拽/搜索不会触发外部关闭；点击 Reset 后面板保持打开（符合多选场景），Escape/点击外部关闭。
  3. 调整缺失列文本样式为 `text-xs` + `--tc-text-muted`（或专用 token），补上缺失原因 tooltip/aria-label；在暗色/浅色主题计算对比度。
  4. 修复 `summary` 可访问名称：日志页显式传翻译后的 label（不保留中文默认污染英文界面），同时保留 `data-testid="column-picker"`。
  5. 补 e2e：打开面板后 Escape 关闭并焦点回齿轮、点击外部关闭、点击内部不误关、缺失列文本对比度/字号断言；回归 `column-picker-responsive.spec.ts` 的面板边界用例。
- **验收与测试建议**：键盘可完全打开/关闭面板，焦点可预测；点击外部关闭；面板仍按原位置不越出 320/390 视口；`not captured` 在明暗主题均达 WCAG AA。
- **关联 issue/去重**：新增（列选择器关闭/对比）；与 #1535 的 MantineEntityList 列选择器浮层建议有关但作用于日志共享 `ColumnPicker`，不重复其 EntityList 面板条目；i18n 部分归并 #1195 F3。
- **置信度**：高（交互缺失与颜色对比为静态核实；键盘/焦点运行时行为可再用 Playwright 验证）。

### F-LOG-07 列宽/列序拖拽：缺 pointercancel 清理，触控手势与表格横滚冲突

- **页面/组件**：`MantineLogTable.tsx`、`use-column-reorder.ts`、`ColumnPicker.tsx`、`DragHandle.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/components/MantineLogTable.tsx:69-98`：`startResize` 只监听 `pointermove`/`pointerup`，没有 `pointercancel`，也没有组件卸载时移除 window listener 的 cleanup；`onMove` 使用闭包 `widths` 写回，若用户在拖拽中触发指针取消/卸载可能留下全局监听并继续改列宽。
  - `web/src/lib/use-column-reorder.ts:161-167`：每个表头 `style: { touchAction: "none", userSelect: "none" }`；`:165` 使整个表头 span（含排序按钮/拖拽手柄）在触屏上禁用默认触摸滚动。`:35-53` 在 pointerdown 后移动 5px 即开始拖动，`event.target` 只排除了 `input/select/textarea/[role=separator]`，未排除按钮/触控/粗指针。
  - `web/src/components/MantineLogTable.tsx:141-176` 的可 resize `role="separator"` 样式 `web/src/styles.css:511-520` 宽 6px、高 100%；拖拽手柄 `DragHandle.tsx:5-12` 8×12。`ColumnPicker.tsx:146-155` 同样小。
- **当前行为**：触屏用户在表头/列宽边缘滑动时，可能触发列重排或列宽调整而不是水平滚动；拖拽一旦被系统手势取消，window 上残留的 move/up 监听可能造成后续指针移动继续改列宽或状态不释放；6px/8×12 命中区难以精确操作。
- **违背标准/共识/项目规范**：`impeccable-critique` 移动端“无意外横向拖拽 vs 纵向滚动冲突”；`docs/mobile-checklist.md` ColumnPicker 拖拽移动端体验差/建议移动端点选；WAI-ARIA APG pointer/keyboard 双通道要求；项目 `useColumnReorder` 已实现键盘 Alt+方向键，移动端应降级而不是冒险拖拽。
- **用户影响**：移动端滚动表头时列顺序/列宽意外变化，用户需要重新调整并可能误触排序/打开详情；拖拽取消后可能持续改变列宽，造成表格布局抖动。
- **建议修复**：
  - `startResize` 增加 `pointercancel`/`lostpointercapture` 清理、unmount cleanup，并使用 `setPointerCapture`/ref 保存最新 widths；`useColumnReorder` 对 `pointerType === "touch"` 或窄屏禁用整块表头拖拽，改为仅拖拽手柄 + 长按/显式编辑按钮。
  - 给拖拽手柄/分隔条增加大命中区（透明 padding），或移动端隐藏 resize 并在列选择器提供宽度操作；保留 Alt+方向键。
  - 将表头拖拽的 `touchAction` 作用域缩小到手柄，不要放在整个表头容器。
- **原子化实施步骤**：
  1. 在 `startResize` 注册 `pointercancel` 与 `blur`/unmount cleanup，统一 `finish`；维护 raf 清理与最新 widths 引用，避免闭包旧值；补 `pointerId` 校验。
  2. 在 `useColumnReorder.onPointerDown` 判断 `event.pointerType`/`matchMedia("(pointer: coarse)")` 或宽度断点；触控/窄屏下只允许手柄触发，或改为点击/按钮式移动，禁止整块表头作为拖拽面。
  3. 将 `touchAction: "none"` 移到拖拽手柄/分隔条元素，表头其余区域恢复 `auto` 以允许滚动；确保排序按钮点击/回车仍工作。
  4. 扩大命中区：`.tc-drag-handle`/`.tc-col-resize` 通过伪元素或 padding 提供至少 24–44px；移动端可在列选择器提供左右移动/隐藏操作。
  5. 补 Playwright：触屏/窄屏在表头上横向滑动不改变列序/列宽；拖拽中 pointercancel 后表头恢复且不再随指针变化；键盘 Alt+←/→ 与列宽方向键仍工作；桌面鼠标拖拽回归。
- **验收与测试建议**：移动端表头横滚不误触列调整；取消拖拽无残留监听；桌面键盘与鼠标操作正常；`column-order.spec.ts`、`column-picker-responsive.spec.ts`、`click-log.spec.ts` 的 resize 用例通过。
- **关联 issue/去重**：新增（pointercancel/触控冲突），与 #881 `docs/mobile-checklist.md:92`“ColumnPicker 拖拽移动端”已知项相关，不重复其泛化描述；F-LOG-04 的触控尺寸与本条配合修复。
- **置信度**：高（静态代码；触控手势冲突需真机/DevTools `[未验证]`）。

### F-LOG-08 `FilterDialog` 的“Reset filters”会静默把日期改成 24h（转换日志默认应为 7d）

- **页面/组件**：`FilterDialog.tsx`（被 `ClickLog` 与 `ConversionLog` 共用）
- **严重度**：P2
- **代码证据**：
  - `web/src/components/FilterDialog.tsx:201-208`：Reset filters 点击处理里除了 `setRows([])`，还有 `if (dateRange) setDateDraft({ kind: "preset", key: "24h" })`。
  - `web/src/lib/log-query.ts:185-187`：点击日志默认范围 `"24h"`，转换日志默认范围 `"7d"`；`ConversionLog.tsx:301` 把当前 `dateRange` 传入 `LogQuickFilterBar`，`ConversionLog.tsx:401-408` 打开 `FilterDialog` 并传 `dateRange`。
  - `web/src/components/FilterDialog.tsx:219-221`：Apply 会把 `dateDraft` 一并回写，故“Reset filters”实际影响日期筛选。
- **当前行为**：在转换日志默认 7 天窗口内打开 Filters，点“Reset filters”再 Apply，会变成最近 24 小时；在点击日志里如果用户先选了自定义日期，点 Reset filters 也会被改成 24h。标签只写“Reset filters”，没有提示会重置日期；用户以为只是清空条件/条件关系，实际结果集日期窗口变了。
- **违背标准/共识/项目规范**：`impeccable-critique` 操作可预测性/表单校验/破坏性流程明确性；NN/g 系统状态可见性；`FilterDialog.tsx:162` 自身注释承诺“Close discards unapplied edits”，但 Reset 的范围未说明；`LogQuickFilterBar`/`FilterDialog` 的日期与 filters 共享状态设计。
- **用户影响**：转换排查默认 7 天数据，Reset 后只查 24 小时，可能误以为没有数据；自定义历史窗口被意外丢弃，造成对账/排查缺口。用户需重新选日期，增加误操作。
- **建议修复**：
  - 让 Reset filters 只清空 `rows`（保持 `dateDraft` 不变），或拆出独立的“Reset date”按钮；若产品希望同时重置日期，必须使用 `scope === "conversions" ? "7d" : "24h"` 默认值、按钮文案明确“Reset filters and date”，并提供二次说明/撤销。
  - 统一日期与 filters 的“默认”来源，避免 `24h` 硬编码散落在 FilterDialog。
- **原子化实施步骤**：
  1. 在 `FilterDialog` 把 Reset 行为改为只 `setRows([])`、`setDateOpen(false)`，保留 `dateDraft`；若设计决定重置日期，则按 `scope` 计算默认 key 并改文案。
  2. 将默认范围抽取为 `log-query.ts` 可导出的纯函数/常量（`defaultRangeForScope(scope)`），`readLogQuery` 与 `FilterDialog` 共用，避免 24h/7d 漂移。
  3. 更新 `FilterDialog` 关闭/Apply 语义注释与测试：重置 filters 后 dateDraft 仍为打开前的值；自定义日期不被改写；转换默认 7d。
  4. 检查 quick filter bar 的日期重置/Apply 交互是否一致（日期预设立即应用 vs 弹窗 Apply 草稿语义），必要时统一文案。
  5. 加 Playwright：转换日志选择自定义/7d 后在 Filters 点 Reset filters + Apply，断言请求 `range=7d` 或自定义 `since/until` 不变、仅 `filters` 清空；点击日志自定义日期同样不被改写。
- **验收与测试建议**：Reset 只清除 filters 的行，不影响日期草稿；若产品要重置日期，按钮文案和默认范围与 scope 一致；现有 `filter-builder.spec.ts` 的取消/Reset/Apply 用例更新后通过。
- **关联 issue/去重**：新增；与 #1526 表单状态一致性有关但非旧条目；与 F-LOG-01 的 URL 状态重构可同批做。
- **置信度**：高（静态）。

### F-LOG-09 日志页头在 1280/768 仍会换行，“单行高密度工具栏”目标未达（设计改进）

- **页面/组件**：`ClickLog.tsx` / `ConversionLog.tsx` 页头 + `LogQuickFilterBar.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/ClickLog.tsx:297-347`：`<header className="mb-3 flex flex-wrap items-center gap-2">` 串联标题、Filters、`LogQuickFilterBar`、全宽/固定宽 Search、右对齐 Refresh/ColumnPicker；`ConversionLog.tsx:291-341` 同型。
  - `web/src/components/LogQuickFilterBar.tsx:53-101`：桌面快捷 Select 固定宽度 `w={160}`、`w={160}`、`w={130}`，内部 `gap-2` 且无响应式缩小；`:121-142` 日期按钮 `max-w-[200px]`。
  - `web/src/components/AppShell.tsx:439` 侧栏固定 `w-[240px]`，`:548-553` 主内容 `px-4` 并在 `sidebarOpen` 时 `md:ml-[240px]`；1280 视口下单行可用宽度约 `1280 - 240 - 32 = 1008px`；工具栏最小宽度静态估算约 `h1 126 + Filters 65 + quick bar (date≤200 + 466 gap) + search 176 + right group 82 + header gaps 32 ≈ 1081px`（字体实际宽度随 i18n 变化）。
  - `web/src/styles.css:284-291` 标题流体字号在桌面最大 28px，进一步增加宽度压力。
- **当前行为**：`flex-wrap` 保证不横向溢出，但在 1280×800 下页头会折成两行（`ml-auto` 右侧组或快筛选条/搜索被推到下一行），1280 及 768–1024 更窄桌面/平板下折行更明显；搜索框在移动端 `w-full` 单独占行，页头占 3 行左右，表格首屏下移。`#1533/#1534` 追求的“标题同排 + 单行紧凑工具栏”在 1280 不能保证达成；当前没有针对性断言。
- **违背标准/共识/项目规范**：`docs/industry-benchmark.md` 交互效率/桌面密度基准；`gstack-design-review` “工具栏密度与对齐，无硬编码固定宽度破坏窄视口”；`#1533` 的已确认目标（标题同排/单行）；`impeccable-critique` desktop 1280+ 高密度可扫描。
- **用户影响**：投手在常见 1280 笔记本 / 平板上看到工具栏折行，表格可用行数减少；右对齐组掉到第二行产生视觉断裂和鼠标路径变长，削弱“高密度工具栏”改造收益。
- **建议修复**：
  - 给快捷筛选/搜索做响应式：`w={160}` 在 <1440 缩为可收缩 flex（`min-w-0 flex-1`）或把 3 个快捷 Select 收进 Filters/Drawer；Search 桌面 `w-44` 改为可收缩；在 `<xl` 隐藏或折叠次要快捷筛选。
  - 明确断点：`sm:` 移动堆叠、`md/lg:` 紧凑两行、`xl:` 单行；或将“更多筛选”按钮/Sheet 作为窄桌面入口。
  - 保留 `data-testid`/排序/列选择器布局，避免破坏 e2e 锚点。
- **原子化实施步骤**：
  1. 用 Playwright 在 1440×900、1280×800、1024×768、768×1024、390×844、375×812 测量 `header` 高度/子项 boundingBox 与表头是否出现意外折行，记录当前基线（本报告为静态估算，需 `[未验证]` 实测确认）。
  2. 改 `LogQuickFilterBar` 的快捷 Select 为可伸缩/断点折叠：例如 `<xl` 时只保留日期 + 一个“更多筛选”按钮或把 Campaign/Offer/Country 收入 FilterDialog/弹出层；给 `Select` 加 `miw={0}`/`w={{ base: "100%", sm: 140 }}` 等 Mantine 响应式 props。
  3. 调整页头布局：让搜索框在窄桌面可伸缩，`ml-auto` 右侧组使用 `flex-none` 并与标题保持同排条件；验证不出现横向滚动。
  4. 保持所有 `data-testid`、aria-label、键盘顺序；若改变 DOM/顺序，同步 e2e 定位。
  5. 加视觉/布局回归：至少断言 1440/1280 下 header 高度不超过目标行数、关键控件不溢出、390/375 文档无横滚；把截图/尺寸写入 e2e 输出便于评审。
- **验收与测试建议**：1440/1280 无横向溢出且页头不出现非预期折行（或按设计明确允许的两行）；390/375 搜索/日期/Filters 可触达；表格首屏密度提升；现有 `e2e/design-system-audit.spec.ts` 的零溢出与标题字号断言继续通过。
- **关联 issue/去重**：新增设计改进；针对 #1533 已合并工具栏重构的未覆盖视口，不重复其历史描述；与 F-LOG-04 的触控/尺寸调整一起验收。
- **置信度**：中（静态宽度估算）；实际折行行数/bbox 标 `[未验证]`，需浏览器测量。

### F-LOG-10 时间标签写 `(UTC)`，值却跟随展示时区；Year/Month/Day/Hour 又固定 UTC

- **页面/组件**：`ConversionLog.tsx` / `conversions.ts` / `log-columns.ts` / `log-details.ts`
- **严重度**：P2
- **代码证据**：
  - `web/src/lib/conversions.ts:213-217`：`createdAt` 标签“Date and time”，值 `fmtDateTime(r.createdAt)`；`:215` `Click date and time (UTC)` 的值却是 `fmtDateTime(r.clickDatetime)`；`:291` `Click captured at (UTC)` 的值 `fmtDateTime(r.contextCapturedAt)`。
  - `web/src/lib/report.ts:893-917` 的 `fmtDateTime(v, zone = getDisplayTimezone())` 默认使用 Settings → Main 的展示时区（非固定 UTC），且 `LogRecordDetails.tsx:97` 明确显示“Times are {display zone}”。
  - `web/src/lib/log-columns.ts:75-80` 的 `logDatePart` 固定按 UTC 切片 `year/month/day/hour`，在非 UTC 展示时区下与主时间列/`Click date and time` 在午夜附近可能相差一天/一小时；`e2e/log-details.spec.ts` 的时间测试注释也承认“Date and time（跟随时区）与 Year/Month/Day/Hour（按契约切 UTC）”，但现有断言通过固定 report timezone=UTC 避免暴露标签歧义。
  - `web/src/lib/log-details.ts` 的转换详情字段来自 `CONVERSION_COLUMNS`，同样复用 `Click date and time (UTC)`/`Click captured at (UTC)` 标签（详情页时间提示又说 Times are 展示时区）。
- **当前行为**：展示时区设为 Asia/Shanghai 时，列头写 UTC 的时间实际显示 +08:00 时间；同一条记录在详情弹窗中又明确按展示时区显示，用户无法判断哪一个是 UTC。Year/Month/Day/Hour 仍按 UTC 切分，导致同屏时间列与日期部件在午夜不一致。
- **违背标准/共识/项目规范**：WCAG/数据展示准确性；`docs/acceptance-contract.md` 数据口径/归因需一致；项目 `display-timezone` 契约（#1148 订阅展示时区）要求时间展示跟随设置；日期格式/时区显示不应自相矛盾。
- **用户影响**：跨午夜排障、转化归因核对、按日汇总时可能把事件归错日期；对账/客户沟通时“UTC”标签造成错误信任，影响数据决策。
- **建议修复**：
  - 二选一并统一：要么这两个聚合/点击时间字段固定按 UTC 格式化（显式传 `"UTC"`）并保留 `(UTC)` 标签；要么改为展示时区并移除 `(UTC)`，在列头/tooltip/详情中明确显示当前时区。
  - 决定 Year/Month/Day/Hour 是否也随展示时区（若必须保持 UTC，则列名/说明注明 UTC，或从默认列隐藏/改成展示时区部件）；同步 CSV 导出、详情、i18n 文案与测试。
- **原子化实施步骤**：
  1. 在 `conversions.ts`/`log-columns.ts` 明确时间字段契约：区分“事件原始时间（可指定时区）”与“展示时区时间”，定义 helper（如 `formatLogTime(value, {zone: "UTC"|"display"})`）。
  2. 修正 `Click date and time (UTC)`/`Click captured at (UTC)`：若保持 UTC 则 `fmtDateTime(value, "UTC")`；若改展示时区则改 label 为“Click date and time (display timezone)”并在详情/列 tooltip 显示时区标签；同样处理 CSV。
  3. 统一 `year/month/day/hour` 的时区口径：要么使用展示时区的日期部件（与时间列一致），要么在列名/说明中注明 `(UTC)`；详情弹窗同步。
  4. 更新 `e2e/log-details.spec.ts` 的三时区测试：在 UTC/Asia/Shanghai/America_Los_Angeles 下断言标签与实际格式化值一致、午夜边界行为符合选定契约；同步 `conversions-context.test.ts` 的 CSV header 断言。
  5. 补 i18n 文案（见 F-LOG-11）与文档（若保留 UTC date-part 契约需写入说明）。
- **验收与测试建议**：在非 UTC 展示时区下，列头标签、单元格、详情、CSV 对同一时间给出同一时区解释；午夜边界不会出现日期部件与时间列自相矛盾；Axe 无影响（仅文本）。
- **关联 issue/去重**：新增（具体日志时间语义）；与 #1195 F3 的日期格式 locale 项不同：本条是时区标签/口径矛盾；与 #1148 展示时区改造相关。
- **置信度**：高（静态）。

### F-LOG-11 日志页 i18n 覆盖缺口：主体英文硬编码 + 列选择器默认中文污染英文界面

- **页面/组件**：`ClickLog.tsx`、`ConversionLog.tsx`、`LogQuickFilterBar.tsx`、`LogRecordDetails.tsx`、`ColumnPicker.tsx`、`FilterDialog.tsx`、`MantinePager.tsx`、`DateRange.tsx`、`log-details.ts`
- **严重度**：P2（归并 #1195 F3）
- **代码证据**：
  - `ClickLog.tsx:299-346`：`Filters`、`Search ID…`、`aria-label="Search clicks by ID"`、`aria-label="Refresh"`；`:354` `Clicks failed`；`:379` `View click details`；`:397,408,417` `Export matching rows`/`Server CSV (100k)`/`Server HTML`；`:439` `Click details`。
  - `ConversionLog.tsx:293-340,348,373,376,391,412` 同型（`Conversion details` 等）。
  - `LogQuickFilterBar.tsx:62,78-79,94-96,126`：`All Campaigns`/`All Offers`/`All Countries`/`All Statuses`、`Date range:` aria-label；`dateButtonLabel` 回退 `Last 24 hours`（`:23-28`）；`RANGES` 标签英文。
  - `LogRecordDetails.tsx:34,83-89,97,106,111-120`：`Copy`/`Copied`、`Copied X.`、`Could not copy...`、`Details reflect...`、`No captured details`、`Missing fields`、缺失原因说明全英文。
  - `ColumnPicker.tsx:22` 默认 `label = "列设置"`（英文界面读出中文）；`:94,96,101,103,123,127,144,150-151` `Columns selector`/`Reset`/`Search...`/`Select All`/`No matching columns`/`not captured`/拖拽标题英文。
  - `FilterDialog.tsx:20-33` operator 标签、`:197` title Filters、`:210,212-213,224` Reset/Cancel/Apply、`:253` Match all conditions、`:273` Name、`:295` Operator、`:342` placeholders 等硬编码英文。
  - `MantinePager.tsx:119,122` `First page`/`Last page` 未走 `L`；`:150` `L(exportLabel)` 对 `Export matching rows` 等页面传入字面量，locale 无对应 `ui.Export matching rows` 键会回落英文；`DateRange.tsx:63` 默认 ariaLabel `"时间范围"`、`:154` RANGES 英文、`:183,186` 状态/Cancel 英文。
  - 现有 locale 仅覆盖页面标题、`queryError.*`、`ui.column.*`、`ui.Previous page/Next page/Items per page` 等少数键（`web/src/locales/{zh-CN,en-US}.json`）；e2e 的 `a11y.spec.ts:20-23` 已明确日志标题是中文，但日志主体并未抽取。
- **当前行为**：切换中文后，日志页标题是“点击日志/转化日志”，但工具栏、筛选弹窗、导出按钮、详情弹窗、列选择器仍显示英文；切换英文时列选择器 aria-label 仍是中文“列设置”。日期预设、运算符等也是英文。屏幕阅读器在中文页读英文动作名，反之亦然。
- **违背标准/共识/项目规范**：WCAG 3.1.1 语言标记与可理解性；项目 #474/i18n 契约与 #1195 F3；`docs/acceptance-contract.md` §3 一致 UI 标准。
- **用户影响**：中文投手在日志排查/筛选/导出/看详情时面对混排界面；英文用户被中文 aria-label 干扰辅助技术；新增字段/按钮持续扩大缺口，降低双语可信度。
- **建议修复**：
  - 为日志页建立 `logs.*` 命名空间，抽取上述硬编码文本（含 aria-label/placeholder/title/Toast/空态/错误/导出/详情/列选择器/FilterDialog/DateRange 预设与状态），中英同步；删除 `ColumnPicker` 默认中文 label，要求调用方传 `t(...)` 或把默认改为英文 key。
  - 统一 `L()`/`t()`：`MantinePager` 的 `First/Last page`、`L(exportLabel)` 传入 key，而不是依赖 `ui.<英文句子>` 的隐式映射；对 `RANGES`/`OPERATOR_LABELS` 用 key 映射。
  - 防止回归：加 i18n 键集一致性测试与 zh 日志页 smoke（工具栏/详情/列选择器无英文硬编码）；把 `ColumnPicker` 默认 label 测试改为显式传入翻译串。
- **原子化实施步骤**：
  1. 在 `web/src/locales/en-US.json` 与 `zh-CN.json` 建 `logs.*` 键集（页面/工具栏/搜索/导出/详情分组/列选择器/筛选/日期/状态/错误/空态），保持两份键集相等。
  2. 改 `ClickLog.tsx`/`ConversionLog.tsx`/`LogQuickFilterBar.tsx`/`LogRecordDetails.tsx`/`ColumnPicker.tsx`/`FilterDialog.tsx`/`MantinePager.tsx`/`DateRange.tsx`，用 `t("logs....")`/`t("ui....")` 替换字面量，保留 `defaultValue` 仅作英文回退；`ColumnPicker` 移除中文默认，日志页传 `t` 结果。
  3. 调整 `RANGES`/`OPERATOR_LABELS`/`STATUS_LABELS` 等数据标签为可翻译 key 或在渲染处映射，避免纯数据模块直接存最终 UI 文案（同时不破坏 CSV 表头契约，先定 CSV 是否跟随语言）。
  4. 修正 `MantinePager` 的 `First/Last page` 与 `L(exportLabel)` 调用（传现有 key/新增 key），并检查 `FilterDialog` 的 `scope` 默认日期文案。
  5. 加 zh/en 日志页 Playwright/i18n smoke：断言工具栏、搜索 aria-label、Filters/Apply/Cancel、导出、详情 Copy/Missing fields、列选择器 aria-label 与标题在两种语言下无残留；更新 e2e 的旧英文锚点（如 `click-log.spec.ts:163`）为 `seedLocale` 或中文锚点。
- **验收与测试建议**：zh-CN 与 en-US 下日志页所有可见/可访问文案一致；`ColumnPicker` 英文界面 aria-label 非中文；locale 键集 100% 对齐；axe 无 language 相关严重项。
- **关联 issue/去重**：**重复 #1195 F3**（归并）；日志页补充具体证据；与 F-LOG-06（ColumnPicker label）和 F-LOG-10（时区标签）协同修改，不另开重复 issue。
- **置信度**：高（静态；运行界面文本需浏览器确认）。

### F-LOG-12 列序重排后首列实体列出现 `<button><a>` 嵌套交互元素

- **页面/组件**：`MantineLogTable.tsx` + `ClickLog.tsx` / `ConversionLog.tsx` + `EntityRefLink.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/components/MantineLogTable.tsx:184-202`：任何列只要 `column.key === firstKey && firstColumnDetail`，就把 `column.render(row)` 包进 `<button type="button" data-log-detail ...>`。
  - `web/src/pages/ClickLog.tsx:269-276` / `web/src/pages/ConversionLog.tsx:278-282`：`logEntityForColumn(column.key)` 命中时 render 返回 `EntityRefLink`（内部为 React Router `<Link>` → `<a>`，见 `web/src/components/EntityRefLink.tsx:28-40`）；默认首列 `clickId`/`conversionId` 不映射实体，但用户可通过表头拖拽或列选择器把 `campaignId`/`offerId`/`flowId`/`landingId`/`sourceId` 排到第一列。
  - `web/src/lib/entity-link.ts:22-34` 映射 `campaignId/flowId/landingId/offerId/sourceId` 为实体列。
- **当前行为**：首列被重排为实体列时，DOM 生成 `<button aria-label="View click details ..."><span><a ...>Campaign</a></span></button>`：HTML 不允许 button 内嵌可交互 anchor；浏览器/读屏会暴露两个重叠的可操作语义，点击链接 `stopPropagation`（`EntityRefLink.tsx:38`）与按钮打开详情冲突，键盘 Tab 顺序出现重复焦点，可能触发“打开详情”而非导航或反之。
- **违背标准/共识/项目规范**：WHATWG HTML 交互内容模型（button 内容模型禁止 interactive content）；WCAG 2.2 AA 4.1.2；`impeccable-critique` 可点击语义/焦点管理；项目 `AGENTS.md` §3 前端表格语义一致性。
- **用户影响**：重排列后点击实体名可能导航/打开详情不确定；屏幕阅读器会把嵌套链接/按钮读作混乱控件；键盘用户 Tab 到两个可操作元素，易误操作。
- **建议修复**：
  - 不要让 detail trigger 包裹任意列内容：改为独立图标/行尾操作按钮，或首列按钮仅用于非交互内容；若首列是实体链接，则链接保留为导航，详情由行点击/单独按钮触发（`useLogDetails.onRowClick` 已忽略 button/a）。
  - 或者把“视图详情”放到行级独立 action 列，保持首列可排序/可重排时不产生嵌套。
- **原子化实施步骤**：
  1. 在 `MantineLogTable` 为 firstColumnDetail 增加条件：如果该列是实体链接/任何交互 render，不包 `<button>`，改为保留链接并渲染独立详情按钮（或仅依赖行点击+键盘可达的独立按钮）。
  2. 若选择独立按钮方案，新增列配置/行末固定 action（不参与列选择/拖拽），aria-label 包含记录 ID，键盘可聚焦；保留 `data-log-detail` 供 `useLogDetails.onRowClick` 聚焦。
  3. 处理首列点击：非交互内容可仍用按钮；`EntityRefLink` 的 `stopPropagation` 保留，确保点击链接只导航，不触发详情；点击行其他区域打开详情。
  4. 更新列序持久化/重置/列选择器逻辑，确保 action 列不被用户列序覆盖或显式排除。
  5. 加 Playwright：将 campaignId 重排到第一列，断言无 `button a`/`button button` 嵌套、链接导航成功、行点击与键盘打开详情、axe 无 nested-interactive serious；回归现有 log-details 用例。
- **验收与测试建议**：任意可见列重排到首列后 DOM 无嵌套交互元素；链接和详情可分别通过鼠标/键盘触发；读屏标签清晰；列序持久化和 CSV 不包含 action 列。
- **关联 issue/去重**：新增；与 F-LOG-13/列状态有关但独立；不重复 #1535 的 EntityModal/列选择器条目。
- **置信度**：高（静态）。

### F-LOG-13 空态只有静态“No clicks/No conversions”，无搜索/筛选清除或行动指引

- **页面/组件**：`ClickLog.tsx` / `ConversionLog.tsx` + `MantineLogTable.tsx`
- **严重度**：P2（设计改进）
- **代码证据**：
  - `web/src/pages/ClickLog.tsx:382`：`emptyText={query.isLoading || query.isFetching ? "Loading…" : hasError ? "" : "No clicks"}`；`ConversionLog.tsx:376` 同型 `"No conversions"`。
  - `web/src/components/MantineLogTable.tsx:226-228`：`customLoader`/`emptyState`/`noRecordsText` 仅渲染传入的纯文本 `emptyText`，没有清空搜索、清除筛选、重置日期或切换日期范围的按钮/链接。
  - 搜索状态为本地（F-LOG-01）；即使用户输入错 ID 得到空表，界面只显示“No clicks”，无法在该区域直接清除搜索或判断是时间范围太窄还是 ID 不存在。
- **当前行为**：有搜索词/筛选/日期限制且结果为空时，空态与“确实无数据”完全一样；用户必须记得手动清空搜索、打开 Filters 查看规则或点 Refresh；空态不是 actionable empty state，也不显示当前条件摘要。
- **违背标准/共识/项目规范**：`impeccable-critique` Operate surface 状态完整性（empty 需 actionable guidance）；NN/g 空态/错误状态设计；项目日志页常用排障流程（`#1535` 用户反馈强调高频操作）；`docs/acceptance-contract.md` §3 关键任务成功率。
- **用户影响**：投手/排障人员误以为没有点击/转化数据，实际是前一个搜索/筛选残留；增加往返检查和清空成本，尤其在移动端 Filters 入口较远时。
- **建议修复**：
  - 根据条件区分 empty 文案：无任何条件时“当前时间范围无记录”；有搜索时“没有匹配 ID 的记录”+ Clear search；有 filters 时“没有匹配筛选的记录”+ Clear filters/打开 Filters；日期范围异常时提示调整日期。
  - 提供至少一个主操作按钮（Clear search / Reset filters），保留当前日期等其他状态；把错误/加载/空态视觉区分，i18n。
- **原子化实施步骤**：
  1. 将 `emptyText` 从纯 string 升级为可接收条件摘要/操作节点的渲染（保持 DataTable `noRecordsText` 兼容，空表时用 `emptyState` 的组件内容）。
  2. 在 ClickLog/ConversionLog 根据 `debouncedSearch`、`filters.length`、`dateRange.kind`、`page>0` 生成分支文案和按钮；按钮调用 `setSearchInput("")`/`log.apply([])` 或打开 FilterDialog，注意重置 page/cursors/snapshot。
  3. 若当前页超出结果范围（page>0 且返回空），提供“回到第一页”而不是误报无数据。
  4. 所有文案入 locale（与 F-LOG-11 一起），按钮保留 `data-testid` 便于 e2e。
  5. 补 Playwright：搜索无结果显示 Clear search 且点击后请求恢复；筛选无结果显示 Clear filters 并清空条件；真正无数据不显示无关按钮；空态/错误/加载互斥。
- **验收与测试建议**：空态在明暗主题/390/1280 下可读可操作；空态操作后 URL 与请求同步；错误态只显示错误横幅不叠加空态（现有 `hasError` 逻辑保持）；空态 Axe 通过。
- **关联 issue/去重**：新增（设计改进）；与 #1195 F10/项目 UX 状态完整性同向但不重复旧条目。
- **置信度**：高（静态；视觉需浏览器确认）。

### F-LOG-14 列序/列宽未随 URL 恢复，两页列宽与单元渲染不一致（设计改进）

- **页面/组件**：`ClickLog.tsx` / `ConversionLog.tsx` + `use-table-column-order.ts` + `log-columns.ts`
- **严重度**：P3
- **代码证据**：
  - 可见列进 URL：`web/src/lib/report-url-state.ts:146-161` 的 `parseVisibleColsParam`/`appendVisibleColsParams`，以及 `ClickLog.tsx:69-72`、`ConversionLog.tsx:65-68`；但列序/列宽只存 localStorage：`web/src/lib/use-table-column-order.ts:17-32`（`loadGridOrder/saveGridOrder`，`name` 固定），`ClickLog.tsx:104-116` 的 `log.widths.clicks.v1`、`ConversionLog.tsx:107-119` 的 `log.widths.conversions.v1`；`useLogQuery` 只补 `cols` 不补 order/width（`use-log-query.ts:55-56`）。
  - 两页列显示实现不同：`ClickLog.tsx:256-289` 使用 `estimateAutoColumnWidth(column.key, column.label, rows, ...)` 自动估算列宽，并对 dimension 列使用 `DimensionValue`；`ConversionLog.tsx:264-285` 使用固定 `logWidths` 表与默认 140，非实体列直接 `String(column.value(row))`，截断时没有 ClickLog 那样的 `title`（ClickLog 在 `:285` 对长文本加 title）。
  - `ConversionLog.tsx:281` 的实体链接有 title，但普通长字段（如 clickId/URL/UA）截断后仅靠 `.tc-log-table tbody td` ellipsis（`MantineLogTable.css:1-6`），无完整值提示，除非打开详情。
- **当前行为**：用户把列拖成自定义顺序/列宽后，刷新同浏览器可恢复（localStorage），但分享 URL、换设备或别人打开不能复现顺序/宽度；仅 `cols` 可见性可复现。两页同一维度（如 country/browser）显示密度/图标/宽度不一致，ConversionLog 的窄固定列更容易截断长值且没有悬浮完整值。
- **违背标准/共识/项目规范**：`impeccable-critique` URL 状态/跨页一致性；`gstack-design-review` 表格密度/对齐/一致 token；#141/#170 的日志列状态 URL 化已做到可见列但未包含顺序/宽度；项目 `AGENTS.md` §3“列顺序只有一个状态源”（当前每页仍各有 localStorage/URL 两套状态源）。
- **用户影响**：分享排障链接时只恢复可见列、不恢复顺序/宽度，接收方需要重新调整；跨页观察同一字段时视觉不一致，ConversionLog 长字段辨识成本高；列宽/顺序/可见列三套状态分散增加维护成本。
- **建议修复**：
  - 决定是否把列序/列宽纳入 URL（或至少导出/导入偏好、按用户持久化的服务端偏好）；若只保留本地持久化，在 UI/文档明确“仅本浏览器”，并提供“复制视图链接”保证可复现的可见列+顺序。
  - 统一日志列宽算法与单元 renderer：共享 dimension/entity 渲染和截断 title；ConversionLog 使用与 ClickLog 相同的自动宽度估算或明确的统一尺寸 token；同步 CSV 表头/单元格渲染。
- **原子化实施步骤**：
  1. 评审决定列序/列宽 URL 契约：推荐在 `cols` 之外增加可选 `colorder`/`colwidths`（注意 URL 长度/敏感信息，可只用键名与数值）；或在列表偏好中统一存储并写入文档。
  2. 若纳入 URL，修改 `report-url-state.ts`/`useLogQuery`/`useTableColumnOrder` 与 `ClickLog`/`ConversionLog` 的 `onColsChange`，保持校验白名单/缺省回落、页面刷新/history 一致，失败 fail-open（不破坏查询）。
  3. 抽取共享 `renderLogCell`/列宽估算 helper，让两页对 `DimensionValue`、`EntityRefLink`、truncate title 行为一致；ConversionLog 引入 `estimateAutoColumnWidth` 或统一 `logWidths` token。
  4. 控制 URL 长度（大量列宽时回退 localStorage 并提示），补安全校验与序列化测试。
  5. 补 e2e：拖拽列序/调整宽度后复制 URL 到新 context/新设备打开，断言顺序/宽度/可见列一致；回归 `column-order.spec.ts`、`column-visibility-order.spec.ts`、现有 localStorage 持久化用例。
- **验收与测试建议**：同一 URL 在独立浏览器上下文复现列顺序/宽度/可见列；两页同字段渲染一致且截断有完整值提示；不改动现有 CSV 列顺序/内容契约（除非另立需求）。
- **关联 issue/去重**：新增设计改进；与 #141/#170 列状态 URL 化、#881 资产收敛相关，不重复既有“可见列已入 URL”的达标部分。
- **置信度**：高（静态）。

---

## 已核实达标项

> 以下为源码/测试契约核实到的正向事实，**不代表本轮已运行通过**；e2e 未在本地执行。

1. **日志查询主状态 URL 化与快照冻结设计完整（除搜索/列序外）**：`web/src/lib/log-query.ts:115-158,160-228` 处理 `page/cursors/snapshot/context_snapshot/since/until/range/filters/size`，游标放 hash、非法过滤器 fail-closed；`use-log-query.ts:19-61` 规范化 URL 并保持历史页面/快照；`e2e/log-query-lifecycle.spec.ts` 覆盖深链/刷新/前后退/上下文快照/UTC+8 跨日（测试契约存在）。F-LOG-01 仅指出搜索未接入该模型。
2. **排序白名单与分页重置逻辑正确**：`report-url-state.ts:110-140` 校验 `sort/order` 白名单；`ClickLog.tsx:59-68`、`ConversionLog.tsx:55-64` 把排序写入 URL 并在切换时 `resetLogObservation` + 新 `snapshot`；`ClickLog.tsx:243-254`/`ConversionLog.tsx:243-256` 在排序模式走 offset 分页；`e2e/log-sort-url.spec.ts` 覆盖刷新/后退/非法参数回落。唯一缺口是 F-LOG-01 的 `q` 与 F-LOG-05 的 ARIA。
3. **游标/offset 分页与每页条数**：Click 复合游标、conversion 游标、`page` 上限 `MAX_LOG_PAGE_INDEX=1000`、`cursors` 校验/截断（`log-query.ts:86-139`）与 `MantinePager` cursor/offset 两模式；`click-log.spec.ts:209-293`、`conversion-log.spec.ts:212-351`、`log-query-lifecycle.spec.ts:225-325` 覆盖游标漏行/恢复/最后一页/页大小重置；`MantinePager` 的上一页/下一页/每页条数/范围文本有 `L()` 翻译（`MantinePager.tsx:70-83`）。
4. **行详情弹窗/焦点/键盘/复制/缺失字段**：`LogRecordDetails.tsx` 使用共享 `Modal`（Mantine trapFocus/returnFocus/closeOnEscape/lockScroll，`Modal.tsx:56-66`），保留分组详情、`<details>` 缺失字段、复制及失败回退、`role="status"`；`e2e/log-details.spec.ts` 覆盖 390 宽详情溢出、键盘 Copy/Missing fields、Esc 焦点返回、断线失效、转换上下文三态、时区测试；`useLogDetails.ts:16-25` 防止文本选择/导航/按钮点击误开详情并聚焦详情按钮。F-LOG-06 的列选择器不是此弹窗。
5. **导出主链路（客户端）**：`ClickLog.tsx:171-193`、`ConversionLog.tsx:182-207` 调 `collect*ForExport` 跨页取全量匹配（最多 `CSV_EXPORT_MAX_ROWS=5000` 行）、按当前可见列生成 CSV、`fitCsvToByteLimit` 处理 2 MiB 上限并通知截断；`e2e/click-log.spec.ts:639-683`、`conversion-log.spec.ts:469-555` 覆盖跨页导出/CSV 表头/排序映射；F-LOG-02 仅指出搜索条件与服务端导出差异。
6. **表格粘性表头/首列冻结/列宽调整**：`MantineLogTable.tsx:179-184` 使用固定列宽 + `pinFirst && !narrow` 首列 pin，`MantineLogTable.css:1-6` 省略截断，`:215-234` 传 maxHeight/minHeight/fetching/empty；`e2e/click-log.spec.ts:201-207,713-730` 覆盖 sticky/pin/resize 锚点；`AGENTS.md` 的共享表格原语约束在日志页基本遵守（但行详情按钮嵌套见 F-LOG-12）。
7. **加载/错误/空态基础机制**：`QueryErrorNotice.tsx` 用 `ApiError` 区分 401/403/4xx/临时错误，不暴露上游原文、重试保留查询；`ClickLog.tsx:349-361`、`ConversionLog.tsx:343-355` 保留 log error 的 Reset query；`MantineLogTable.tsx:100-103,211,214,225-228` 提供骨架屏、`aria-busy`、fetching loader、空态；`e2e/log-details.spec.ts:385-414` 覆盖 loading/failure/retry/empty 不可开幽灵详情。F-LOG-13 只补充空态行动指引。
8. **筛选弹窗草稿/校验/取消/Esc/多选**：`FilterDialog.tsx:162-228,378-382` 使用草稿状态、Apply 前 `parseFilterRules` 校验、非法时禁用 Apply；`EntityValue` 支持远端搜索/分页/加载/错误/重试/已选归档 ID；`e2e/filter-builder.spec.ts` 覆盖取消/Esc 丢弃草稿、字段变更清空不兼容值、多选/搜索防抖/移动端弹窗边界；F-LOG-08 只修正 Reset 日期副作用。
9. **主题 token 使用与对比度门禁基础**：日志组件基本使用 `--tc-*` token（`ClickLog.tsx:273-287`、`LogRecordDetails.tsx:23-38`、`QueryErrorNotice.tsx:31` 等），无新增硬编码浅色背景；`e2e/click-log.spec.ts:705-712`、`conversion-log.spec.ts:569-574` 有 dark 主题断言；`e2e/a11y-contrast.spec.ts` 覆盖 `/reports/clicks` 的 light/dark color-contrast（测试契约存在）；F-LOG-06 提到 `ColumnPicker` 的 faint 小字为例外。
10. **列选择器响应式边界与持久化**：`ColumnPicker.tsx:40-64` 用 ResizeObserver/滚动/resize 计算 panel left、clamp 视口；`e2e/column-picker-responsive.spec.ts` 在 390/768/320 断言面板边界；列可见性 URL 与 localStorage 双写（`ClickLog.tsx:152-161`），`column-visibility-order.spec.ts` 覆盖隐藏列顺序与 CSV。列序/宽未入 URL 见 F-LOG-14。
11. **列拖拽键盘 Alt+方向键与 Escape 取消**：`use-column-reorder.ts:112-119,145-157` 实现 Escape 取消和 Alt+方向键移动；`e2e/column-order.spec.ts:36-64,104-123` 覆盖拖拽不误排序、取消后下一次点击、表头/选择器顺序一致/持久化。指针取消清理与触控冲突见 F-LOG-07。
12. **列表检索服务端契约**：`web/src/lib/clicks.ts:99-119`、`conversions.ts:117-143` 把 `q`/filters/sort/offset/context_snapshot 送到现有 API；服务端 `src/routes/clicks.ts:61-81,183-211`、`conversions.ts:368-410` 返回游标/next_before；客户端 `fetchConversions` 与 sort 的 OFFSET 分页配合 `conversionSortKey` 映射（`conversions.ts:350-377`）避免 UI 键与服务端键不一致。
13. **列选择器/筛选的移动端边界与焦点**：`FilterDialog` 使用共享 `Modal` 的 trapFocus/returnFocus/closeOnEscape；`e2e/filter-builder.spec.ts:238-285` 断言 390px 弹窗边界与 Apply 可用；`ColumnPicker` 的 ResizeObserver 定位在 320/390/768 已覆盖；`e2e/log-details.spec.ts` 断言详情 dialog 390 宽无横滚且无 serious axe。

---

## 审查缺口 / 未验证项

1. **未运行浏览器/Playwright 与截图**：本报告未启动 `npm run dev:*`，因此以下需要运行时确认：
   - `h-[30px]` 与 `.tc-btn/.tc-input/.tc-select` 的真实 computed height（F-LOG-04 的 CSS Cascade 推断），以及 Mantine `size="xs"` 在 390/375 下的实际像素；
   - 1280×800 页头实际折成几行、各子项 boundingBox 与是否出现非预期空隙（F-LOG-09）；
   - `DateRange` 在 375×812/390×844 下打开后的 dropdown `boundingBox`/`document.scrollWidth`、`FilterDialog` 内是否裁剪、Escape 是否只关日期浮层、隐藏 fixed 锚点是否拦截触发按钮点击（F-LOG-03）；
   - `ColumnPicker` 打开后 Escape/外部点击/焦点返回、面板是否遮住表头或超出视口（F-LOG-06）；
   - 触控拖动表头是否与横向滚动冲突、拖拽 pointercancel 后是否残留监听（F-LOG-07）。
   - **验证步骤**：`npm run dev:local` 或 CI hermetic 环境；`npx playwright test e2e/column-picker-responsive.spec.ts e2e/filter-builder.spec.ts e2e/log-details.spec.ts`；在 Playwright 中设置视口 1440×900/1280×800/390×844/375×812、`data-theme=light/dark`，用 `evaluate` 读取 `getBoundingClientRect()`/`getComputedStyle()`，保存截图与尺寸 JSON；对 DateRange 额外 `locator('[role="dialog"]').boundingBox()` 与 `document.documentElement.scrollWidth` 断言。
2. **e2e 未执行且存在过期断言**：`e2e/click-log.spec.ts:531-534` 仍查找已不存在的 `"Custom start time"`/`"Custom end time"`/`"Apply custom range"`（当前 `DateRange.tsx:159-180` 是 Mantine 日历范围选择）；`e2e/click-log.spec.ts:163` 在默认 `zh-CN` 下断言英文标题，而 `e2e/a11y.spec.ts:20-23`/`e2e/a11y-contrast.spec.ts:42-48` 已写中文标题锚点；`e2e/log-details.spec.ts` 多处使用英文标题/文案且未 `seedLocale`。这是测试合同漂移，不能据此判实现或验收通过/失败。验证步骤：用 `e2e/helpers.ts:5-6` 的 `seedLocale(page)` 明确语言，更新 DateRange 用例为当前日历 API，再跑 `npx playwright test --reporter=list` 并记录具体失败项与 HEAD。
3. **搜索跨页/刷新/导出未覆盖自动化**：现有 `click-log.spec.ts`/`conversion-log.spec.ts`/`log-query-lifecycle.spec.ts` 没有搜索框 `clicks-search`/`conversions-search` 的请求、URL、刷新/后退、分页、导出断言（全仓 `rg` 仅命中 `settings.spec.ts:379` 的维护页搜索和后端 `idSearch`）。验证步骤：新增 F-LOG-01/02 的 Playwright 用例并覆盖 mock 返回按 `q` 过滤的数据；至少两条：第 2 页搜索应重置到第 1 页且请求无旧游标；搜索后导出请求带 `q` 且 CSV 行数等于当前匹配行数。
4. **排序 ARIA 未验证真实 DOM**：静态库源码证明 `customAttributes` 不被消费（F-LOG-05），还需在浏览器确认 `th[aria-sort]`/`th[scope]` 实际缺失，并在修复后断言。验证步骤：Playwright `page.locator('th[data-col-key="ts"]').evaluate(el => ({ariaSort: el.getAttribute("aria-sort"), scope: el.getAttribute("scope")}))`；运行 axe 检查 `aria-required-attr`/表格语义；读屏/可访问性快照核对排序方向。
5. **时区展示未做真实数据断言**：`e2e/log-details.spec.ts` 的时区测试目前固定 report timezone UTC 并主要验证日期部件/格式；F-LOG-10 的标签与展示时区矛盾需要在 Asia/Shanghai、America/Los_Angeles 下实际打开 ConversionLog/详情/CSV 核对。验证步骤：`pinReportTimezone(page, "Asia/Shanghai")` 加 mock conversion `clickDatetime` 跨午夜，读取表头/单元格/详情/CSV 并断言标签与实际值一致；同步检查 Year/Month/Day/Hour。
6. **i18n 全量走查未执行**：本报告是静态清单，未在中文/英文浏览器逐页走查日志页所有弹层与空态/错误/正在重试文案。验证步骤：按 F-LOG-11 的键集修复后，分别 `seedLocale("zh-CN")`/`en-US` 打开 ClickLog/ConversionLog，依次打开 Filters、DateRange、ColumnPicker、行详情、错误/空态、导出通知，收集可见文本与 aria-label，断言无语言混排；校验两份 locale 键集相等。
7. **暗色/高对比主题与字号缩放**：仅静态确认 token 使用与现有 e2e dark 断言存在；`ColumnPicker` 的 `text-faint` 对比度、`dark-hc` 主题下未覆盖的 `--tc-muted` 继承值、200% 字体缩放/浏览器缩放的日志页工具栏换行和表格可读性未实测。验证步骤：在 5 个主题档（light/soft/dark/dark-hc 等）与 200% 字体/缩放，运行 `e2e/a11y-contrast.spec.ts` 与截图；用对比度计算脚本核对日志页所有 `text-faint`/`tc-log-sort-mark` 小字 ≥4.5:1，或记录豁免。
8. **Server CSV/HTML 导出历史与列/排序契约未验证**：代码确认服务端导出不调用 `recordExport` 且固定 20 列/默认顺序（F-LOG-02），但产品是否要求历史记录、是否必须包含搜索/当前列未在文档中明确。验证步骤：产品/后端确认契约，检查 `src/routes/clicks.ts:95-125`、`src/lib/clicks-export.ts:37-60` 与 `web/src/lib/log-export.ts:83-101`；Playwright 下载 Server CSV/HTML 断言 URL 参数、响应列、导出历史列表变化；若服务端新增 `q` 透传则补路由契约测试。
9. **设计/UX 门禁的实际拦截力**：`ops/scripts/dev/check-design-gates.mjs:124-152` 与 `check-ux-gates.mjs:163-222` 对 `base...HEAD` 差异扫描，CI 浅克隆/base 无法解析时 fail-open；且 e2e 2026-12-15 起为异步非阻塞（`AGENTS.md` §4/§9）。因此本次 #1533 新增 `h-[30px]`/手写 `tc-*` 可能与门禁口径冲突却未被当作合并阻断。验证步骤：在具备完整 `origin/main` 的本地 checkout 对当前 PR/后续分支运行 `node ops/scripts/dev/check-design-gates.mjs --base origin/main`、`node ops/scripts/dev/check-ux-gates.mjs --base origin/main`，确认是否报 ERROR；补 CI 可解析 base 或把规则改为存量收敛/静态规则，不只依赖 diff。
10. **真实数据量/性能与跨浏览器**：10k+ 行日志的渲染、列宽估算（ClickLog `estimateAutoColumnWidth` 遍历当前页 rows）、筛选选项远端搜索、触摸设备（iOS Safari/Android Chrome）日期浮层和拖拽行为未实测；`MantineLogTable` 无虚拟化。验证步骤：在本地 fixture/远端测试数据准备多页大数据，记录请求数、首屏/翻页耗时、内存与 Console errors；iOS/Android 真机或 DevTools 触摸模拟走 F-LOG-03/07 路径；记录为性能/移动端证据，不以实验室推测替代。

---

## 备注

- 本文件仅输出评审发现；未修改任何源码、未 commit/push、未创建 GitHub Issue。修复建议均为只读评审意见，实施时须按仓库 `AGENTS.md` §4/§5 走独立分支、测试与评审流程。
- 所有未标 `[未验证]` 的“高”置信度项是基于当前工作树源码与安装依赖静态核实；运行时验收必须重新按上述验证步骤取证，不能用本报告替代 CI/e2e/真实浏览器证据。
