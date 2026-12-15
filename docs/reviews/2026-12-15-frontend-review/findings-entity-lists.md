# 实体列表页与批量操作前端评审（findings-entity-lists）

> **评审基线**：`origin/main` @ `1602dc269020f7fd260f8f7fb57db0b16778d223`（PR #1534 已合并）。
> 工作树为 `.agents/worktrees/keitaro-dense-toolbar`（HEAD `3eafaa49`，分支 `fix/keitaro-dense-toolbar`）；本次范围文件与 `origin/main` 的 `git diff --stat` 为空，即所审源码内容与基线一致。
> **评审方式**：只读代码核查 + 现有单元/e2e 断言核对；未修改源码、未提交、未创建 Issue、未运行浏览器/Playwright/axe（按仓库约定本地不跑全量 e2e）。所有 `[未验证]` 项在文末给出运行时验证步骤。
> **评审标准**：`gstack-design-review`（1440×900 / 1280×800 / 390×844 / 375×812；明暗主题；溢出/换行/对比度/密度/浮层）、`impeccable-critique`（状态完整性/Portal/URL 状态/破坏性确认/键盘焦点/移动触控/可点击语义），以及项目 `AGENTS.md`、`docs/acceptance-contract.md`、`docs/mobile-checklist.md`、`check-design-gates.mjs`、`check-ux-gates.mjs`。

---

## 一、总览

### 1. 审查范围

- 统一实体列表：`web/src/components/MantineEntityList.tsx`（`router.tsx:138-195` 实际承接 **8 个实体页**：campaigns / offers / flows / landings / sources / networks / groups / domains，经 `MantineEntityList` 懒加载；brief 所述的 7 个实体少计了 flows，路由中 flows 也走同一列表组件）。
- 共享组件：`TcDataTable.tsx`、`MantinePager.tsx`、`ColumnPicker.tsx`、`ConfirmDialog.tsx`、`EntityRefLink.tsx`、`StatusBadge.tsx`、`MetricCell.tsx`、`FlowFavouriteFilter.tsx`、`FlowFavouriteButton.tsx`、`CampaignLists.tsx`、`OfferCapacityStatus.tsx`、`MantineEntityList.css`、`DateRange.tsx`、`Modal.tsx`。
- 行为依据：`campaign-list-state.ts`、`entity-ui.ts`、`entity-columns.ts`、`column-order.ts`、`use-column-reorder.ts`、`pagination.ts`、`bulk-group.ts`、`exports.ts`、`styles.css`、`mantine-theme.ts`、`TcMantineProvider.tsx`。
- 相关 e2e 覆盖：`mantine-entities.spec.ts`、`mantine-offers.spec.ts`、`mantine-domains.spec.ts`、`campaigns-page.spec.ts`、`column-order.spec.ts`、`column-visibility-order.spec.ts`、`column-picker-responsive.spec.ts`、`object-pagination.spec.ts`、`list-recovery.spec.ts`、`mobile.spec.ts`、`keyboard.spec.ts`、`a11y.spec.ts`、`a11y-contrast.spec.ts`、`audit-frontend.spec.ts`、`design-system-audit.spec.ts`、`entity-*.spec.ts`、`object-*.spec.ts`。

### 2. 确定结论摘要

- **P0 × 1**：实体列表工具栏、行内操作、分页、行选择、列选择面板的触控热区在移动端普遍为 **18–30px**（12–20px 勾选框），低于项目 `check-ux-gates.mjs` 的 36px 警告口径与 `docs/mobile-checklist.md` 的 ≥40px 目标，更低于 44px 行业建议；且静态门禁只扫 TSX 显式像素，抓不到 Mantine 尺寸 token。
- **P1 × 5**：
  1. `DateRange` 浮层固定 `width={680}`、`withinPortal={false}`、无 `max-height`，且 Mantine Popover 默认 `returnFocus=false`，实体列表触发按钮又缺少其内部选择器约定，移动端/200% 缩放会溢出或裁剪、关闭后焦点可能丢失。
  2. URL 状态只做「初始读取 + 单向 replace 写入」：同路由 `<Link>` 筛选（Groups 单元格）会被立刻覆盖；浏览器前进/后退不恢复列表状态；`landing` 过滤工作但无任何可见控件可清除；`dns` 参数被静默抹掉。
  3. 列选择器仍是手写 `position: fixed` + 手算坐标 + `zIndex:1000` 的非 Portal 面板：无 FocusTrap、无 `aria-controls`、无移动端遮罩、200% 缩放下 240px 面板超宽，且层级高于 Modal（310）/通知（400）。
  4. 页头右侧工具组 `wrap="nowrap"`，配合 200/190/220px 固定宽度与长自定义日期标签，在 200% 缩放/窄屏存在横向溢出；`Button` 自身又是 `white-space:nowrap`。
  5. 列拖拽在触摸端 `touchAction: "none"` 直接附着在表头标题与列选择器整行上（含 `overflow-y-auto` 列表面板），触摸滑动会被重排劫持、面板无法滚动；列宽握柄仅 6px 宽，低于 WCAG 2.2 2.5.8 的 24×24 最小目标。
- **P2 × 12**：ConfirmDialog 取消按钮误用 `t("_24")` 显示「Close/关闭」及确认标题/按钮缺 locale 键；实体列表大量中英硬编码（含行内操作 aria-label、状态选项、日期标签、分页 aria-label）；共享组件 i18n 缺口；表格排序缺 `aria-sort`/`scope` 且排序与行选标签为英文默认值；导出/行导出在指标未就绪或失败时静默写出 `—`；非 Assign 批量动作的 unknown/untried 结果不持久；CampaignLists 排序后按显示索引编辑/删除会改错规则行；浅色焦点环 2.21:1、ColumnPicker「not captured」10px/1.88:1、CampaignLists danger 小字 4.23:1；工具栏按钮高度与危险色不统一（Create 36.8px，批量 Delete 红色被 `variant="default"` 忽略）；移动端操作列不固定；Cloudflare detach 无确认；绕过共享 `TcDataTable` 原语。
- **P3 × 5**：Replace Domain 预检/写入无进度指示；非名称列长串无换行/省略保护 `[未验证]`；表格内普通 `<Link>` 未套 `.tc-link`；空态不可行动；过时注释仍称保留 `window.confirm`。
- **已核实达标**：全局 `window.confirm` 已不存在（全仓仅剩注释）；Assign/Replace Domain/Report/Delete/Group 删除均已走 Mantine `ConfirmDialog`；Modal 的焦点陷阱/返回焦点/Esc/滚动锁已到位；批量动作能力矩阵、选择代次保护、跨页选择、分页纠偏、空/错/加载分离、桌面首列冻结/吸顶、列状态持久化与列重排键盘备选（列选择面板 Alt+↑/↓）均有代码与既有 e2e 用例支撑（未在本机执行）。
- **与已知 Issue 的关系（核实而非照抄）**：
  - **#1535**：触控 30px、列选择器 fixed/z-index 1000、工具栏 nowrap、缺 `aria-sort`/`scope`、`ariaLabel="时间范围"`、`Modal` 的 `t("_24")` 均已核实；但其「Assign / Replace Domain / Report 仍用 `window.confirm`」已过时（当前已全部迁移到 `ConfirmDialog`）；「e2e 111 个 Playwright 在 CI 空转」已过时（2026-12-15 已新增 `.github/workflows/e2e-report.yml`，4 shard 异步执行、非阻塞）；「列选择器无焦点管理」不准确（已有打开聚焦、Esc 关闭并返回触发按钮、外点关闭，缺的是 FocusTrap/遮罩/ARIA 关联）；「全端写死 30px」也不准确（实际 ActionIcon 为 18/22/28px、Checkbox 16/20px、Pagination 26px、Button/Input 30px）。
  - **#1526**：弹层/浮层底座问题相关；本次只在实体列表上下文中复核 `DateRange`、列选择面板与 `ConfirmDialog`，不重复其已由 PR #1528 修复的 `Modal` body/footer/focus 项。
  - **#1195**：i18n 覆盖、e2e/a11y 验收载体相关；其 F1「CI 无 Playwright job」已被新的异步 `e2e-report.yml` 部分改变，但 e2e 仍非合并/发布门禁；i18n 结论仍成立并在本报告细化到实体列表。
  - **#881**：设计 token/Mantine 收敛/触控门禁；本次 F-ENTITY-01/08/14/20 与之相关，其中 `.tc-btn` 旧类与 Mantine 混用、焦点环 CSS/theme.ts 双源不一致是新增证据。
  - **#1533 / PR #1534**：单行紧凑工具栏重构引入了 F-ENTITY-01/05；#1533 中「保留全部既有 data-testid / aria-label 契约」改造后，`Rows` 下沉、icon 化按钮本身按 PR 描述已落地。
  - 同批报告去重：`findings-cross-cutting.md`（F-CROSS-02/04/05/06/10）、`findings-dashboard-reports.md`（F-DASH-01/09/11/12）、`findings-editor-modals.md`（F-MODAL-06）、`findings-shell-settings.md`（F-SHELL-05）与以下条目存在重叠；本文件保留实体列表证据与「与 #1535 的纠偏」，建议汇总时合并为同一 Issue/子项，不重复开单。

### 3. 严重度计数（本文件）

`P0 × 1 / P1 × 5 / P2 × 12 / P3 × 5`（共 23 条；其中 1 条为过时注释清理）。

---

## 二、Findings

### F-ENTITY-01 移动端实体列表触控热区全面低于 36/44px 目标

- **页面/组件**：`MantineEntityList`（8 实体页）、行内操作、分页、批量栏、列选择面板；`FlowFavouriteButton` / `FlowFavouriteFilter`。
- **严重度**：**P0**（重复 #1535 Top 1 / P0；同批 F-CROSS-04、F-DASH-09、F-SHELL-05）。
- **代码证据**：
  - `web/src/components/MantineEntityList.tsx:1814-1826` 行内复制/报表/复制操作 `ActionIcon size={narrow ? "md" : "sm"}`；`1974-2024` Domains/Groups/导出操作同为 `md/sm`；`2151-2168`、`2180-2190` Refresh/Columns `size={30}`；`2313-2324` Search `size="xs"`；`2380-2390` 筛选 Select `size="xs"`；`2504-2614` 批量按钮 `size="xs"`；`2826-2838` Rows `size="xs"`；`2901-2911` Export `size="xs"`；`2846-2861` Pagination 使用主题默认 `size="sm"`；`2253-2288` 列面板内排序/左右移 `ActionIcon size="xs"`。
  - 实际像素由 Mantine CSS 决定：`node_modules/@mantine/core/styles/ActionIcon.css:2-4`（xs=18px、sm=22px、md=28px）；`Button.css:2-3`（xs=30px、sm=36px）；`Input.css:6`（xs=30px）；`Pagination.css:3`（sm=26px）；`Checkbox.css:2-3`（xs=16px、sm=20px）。行选择复选框未传 `size`/`selectionTrigger`（`MantineEntityList.tsx:2801-2807`），使用 DataTable 默认的 Mantine Checkbox。
  - `web/src/components/FlowFavouriteButton.tsx:27-36` `h-7 w-7`（28px 高）；`FlowFavouriteFilter.tsx:9-12` `min-h-9`（36px）。
  - 项目门槛：`ops/scripts/dev/check-ux-gates.mjs:25` `TOUCH_MIN_PX = 36`；`docs/mobile-checklist.md:10` 记录自动化目标 ≥40px；`docs/acceptance-contract.md:100-102` 要求固定桌面/窄屏下控件可操作。
- **当前行为**：桌面与移动端使用同一套紧凑尺寸；移动端 `narrow` 仅把行内 ActionIcon 从 22px 提到 28px，其余 30px/26px/20px/16px 不变。工具栏、分页、批量动作、列表勾选框、列选择面板均为 16–30px 命中区。
- **标准/共识/项目规范**：`impeccable-critique` 要求移动端触控目标 ≥44×44px（或 ≥36px 且有间距）；项目 `docs/mobile-checklist.md` 以 ≥40px 为基线；WCAG 2.2 2.5.8（24×24 最小目标）对 16–20px 勾选框也不满足（部分相邻间距例外需实测）。
- **用户影响**：375/390 宽移动端极易误触（复制链接、删除、启用/停用、翻页、勾选、列显隐），批量操作误触代价高；触控用户难以稳定完成实体列表核心任务。
- **建议修复**：保留桌面紧凑密度，移动端单独提升交互尺寸：
  1. 在 `<48em` 给 Button/Input/Select/ActionIcon/Pagination/Checkbox 统一设置 ≥44px 最小命中区（可用 Mantine 响应式 props 或 CSS `@media (max-width:48em) { .mantine-... }`/组件 wrapper 类；不要只改 `narrow` 分支的 `md` 为 `lg`，`lg`=34px 仍不足）。
  2. 行内操作图标 `ActionIcon` 移动端改为 44px 命中盒（图标本身可保持 16px），并加大相邻间距/避免 3 个图标挤在名称行。
  3. DataTable 行选择启用 `selectionTrigger="cell"` 或 `getRecordSelectionCheckboxProps` 包裹 44px 可点区域，保持 `aria-label`；表头全选也同步。
  4. 分页控件移动端改为 `size="md"` 以上或自加 44px CSS，`Rows`/Export/跳页同样处理；列选择面板内 checkbox/拖拽/左右移按钮使用 44px 行高。
  5. 在 `check-ux-gates` 增补对 Mantine `size="xs"`/`ActionIcon` 尺寸 token 与移动断点的静态提示，或在 e2e 增加统一触控尺寸探针。
- **验收与测试建议**：新增/扩展 Playwright：在 375×812、390×844 下遍历 `[data-testid="object-list-campaigns"]` 与 domains/offers，对可见 `button, [role=checkbox], a[href], input, select` 取 `boundingBox()`，断言 `min(width,height) >= 44`（或项目约定 ≥40/44 并记录例外）；同时验证桌面 1280×800 工具栏仍维持 30–36px 紧凑高度。可参考 `e2e/mobile.spec.ts:76-101`（目前只测侧栏链接/主题按钮，未覆盖实体列表）。
- **关联 issue/去重**：#1535（触控项，证据纠正：实际存在 18/22/26/28px 而非仅 30px）；#881（Phase 4 触控门禁）；同批 F-CROSS-04、F-DASH-09、F-SHELL-05。
- **置信度**：高（像素值来自安装的 Mantine CSS 与源码调用；具体 viewport 下 boundingBox `[未验证]`）。

---

### F-ENTITY-02 DateRange 浮层在窄屏固定 680px、非 Portal，且焦点返回/触发器契约不完整

- **页面/组件**：`DateRange.tsx`；`MantineEntityList` 页头日期按钮（campaigns/offers/landings/sources/networks 显示）。
- **严重度**：**P1**（同批 F-CROSS-05、F-DASH-01、F-MODAL-06 的实体列表侧证据）。
- **代码证据**：
  - `web/src/components/DateRange.tsx:125-136` `<Popover opened onChange onClose width={680} position="bottom-end" withinPortal={false} trapFocus shadow="lg">`；未传 `returnFocus`、`maxHeight` 或响应式宽度。
  - `DateRange.tsx:159-180` `<DatePicker type="range" numberOfColumns={2} ...>`，双月日历在 375/390 视口必然超宽；`DatePicker` 的 `numberOfColumns=2` 未按断点降为 1。
  - `DateRange.tsx:76-88` 通过 `button[aria-expanded][aria-label^="${ariaLabel}"]` 查找触发器；默认 `ariaLabel="时间范围"`（`DateRange.tsx:63`），而实体列表的真实按钮 `MantineEntityList.tsx:2126-2135` 只有文本 `rangeLabel`，没有 `aria-label`，最终退回到测量父容器（当前碰巧可用，但契约脆弱）。
  - `MantineEntityList.tsx:2136-2149` 传入 `ariaLabel="时间范围"`（英文界面仍读中文）；`DateRange.tsx:143-155` 预设按钮、`177-187` 上一月/下一月/状态文案/取消按钮均为硬编码英文/中文混用。
  - Mantine Popover 默认 `returnFocus: false`（`node_modules/@mantine/core/esm/components/Popover/Popover.mjs:45`），默认 `withinPortal: true`（同文件 `:41`）被覆盖为 false。
  - 页面容器 `web/src/components/AppShell.tsx:552` 主内容 `px-4`；375 视口内容宽约 343px，远小于 680px。
- **当前行为**：打开日期范围后，Popover 以 680px 宽 + 双月日历渲染；`withinPortal={false}` 使其留在页头 `div.relative` 内，可能被父级/视口裁剪或撑出横向滚动；没有 `max-height`，`375×667` 短视口下可能从底部越界。焦点进入对话框后，关闭（Esc/选择预设/点击外点）不会可靠回到日期按钮（`returnFocus` 默认 false，且 Popover.Target 是隐藏的定位 span，不是真实按钮）。
- **标准/共识/项目规范**：`impeccable-critique` §2 要求浮层用 Portal/正确包含块避免裁剪；§4 要求状态与焦点闭环；`gstack-design-review` 375×812/390×844 零横向溢出；WCAG 2.2 2.4.3（焦点顺序/返回）、1.4.10（320 CSS px 重排）。
- **用户影响**：移动端无法完整点选日期范围（日历超出屏幕/页头被顶开），键盘用户关闭后焦点丢失；中文界面日期预设仍显示英文，英文界面对话框 aria-label 为中文。
- **建议修复**：
  1. 改用 Mantine Popover 的默认 Portal 或显式 `withinPortal`，启用 `middlewares={{ flip: true, shift: { padding: 12 } }}`；宽度改为 `min(680px, calc(100vw - 2rem))`，移动端 `numberOfColumns={1}`。
  2. 为 dropdown 设置 `maxHeight: calc(100dvh - 2rem)` 且 `overflowY: auto`，窄屏可降级为底部 Drawer。
  3. 给真实触发按钮加稳定 `aria-label`/`aria-haspopup="dialog"`/`aria-controls`，并在 `DateRange` 中显式绑定 trigger ref（不要再依赖字符串选择器与隐藏 span）；Popover 传 `returnFocus`。
  4. 将日期预设/月份切换/取消/状态文案统一走 i18n（`ui.*`），ariaLabel 用 `L("Date range")`，删除 `DateRange.tsx:177-187` 的中英硬编码。
  5. 双主题、双端视觉断言：打开浮层时 dropdown 必须落在 `0..innerWidth` 与 `0..innerHeight` 内，`documentElement.scrollWidth <= innerWidth`。
- **验收与测试建议**：新增 Playwright（375×812、390×844）：点击 `campaigns-date-range`，断言 `getByRole("dialog")` boundingBox 在视口内、无横向滚动；按 Escape 后焦点回到 `campaigns-date-range`；切换 zh-CN 断言预设/取消/aria-label 中文化；点击自定义起止后 URL 带 `since/until` 且刷新恢复。另跑 `e2e/campaigns-page.spec.ts` 与 `column-picker-responsive.spec.ts` 验证不回归。
- **关联 issue/去重**：已核实 #1535 未覆盖此条；同批 F-CROSS-05、F-DASH-01、F-MODAL-06 与本条重叠，建议合并为「DateRange 窄屏/焦点/字体」子项；#1526 相关浮层结论需补入 `withinPortal=false` 与固定宽。
- **置信度**：高（宽度/Portal/returnFocus 均为静态确定；裁剪与焦点运行时表现标 `[未验证]`）。

---

### F-ENTITY-03 URL 状态单向同步：同路由筛选链接被覆盖、历史/返回失效、landing 不可清除、dns 丢失

- **页面/组件**：`MantineEntityList`（全部 8 实体页）；`GroupFilterLink`；Offers landing 过滤；Domains dns 参数。
- **严重度**：**P1**。
- **代码证据**：
  - `MantineEntityList.tsx:301-323` 仅在首次挂载从 `searchParams` 初始化 state；`241` 调用 `useLocation()` 但未读取参数；`476-503` 是唯一同步 effect，使用 `writeCampaignListState` 后 `setParams(next, { replace: true })`，没有监听外部 params 变化回填 state。
  - `MantineEntityList.tsx:235-238` `GroupFilterLink` 渲染 `<Link to={`${basePath}?group=...`}>`，`1918-1919` 用于 Group 列；同路由点击时 `MantineEntityListBody` 不重挂载，URL 改变后 effect 以旧 state 重算并把 `group` 覆盖回去。
  - `MantineEntityList.tsx:317` `landing` 只在 offers 初始化；`532` 进入 `listFilters`；`2311-2408` 工具栏没有 landing 控件，`setLanding` 全文件未调用；`1894-1904` Landings 的 Offers 计数会导航到 `/offers?landing=<id>`，进入后过滤生效但用户无法在 UI 看到/清除。
  - MantineEntityList.tsx:487 `dns: ""` 固定写入；`lib/campaign-list-state.ts:93` 解析 `dns`、`:101-103` 解析 landing/favourite；`MANAGED_KEYS`（`:44-61`）包含 dns/landing，因此 dns 初始会被写掉，landing 会一直被保留。
  - 所有筛选/搜索/分页/排序写入都用 `replace: true`（`MantineEntityList.tsx:503`），不产生可后退的历史筛选状态。
- **当前行为**：同路由 `/campaigns` 页面内点击 Group 单元格的筛选链接，界面不更新（且地址栏被同步 effect 改回）；浏览器前进/后退到带不同 query 的列表状态不会恢复 UI；从 Landings 跳转到 `/offers?landing=...` 后列表被筛选但没有可见过滤条件、无清除入口；`/domains?dns=...` 会被静默删除。
- **标准/共识/项目规范**：`impeccable-critique` §3 要求 filters/sort/pagination 在 refresh、back/forward、cross-page links 下保持预期状态；项目 e2e 已有 URL 持久化承诺（如 `audit-frontend.spec.ts:5-22`、`campaigns-page.spec.ts:180-205`）；`#677` 的「一次点击完成筛选」设计依赖该链接。
- **用户影响**：核心一键筛选路径在列表内失效；从其他页带入的过滤条件可能变成「隐形锁定」；用户无法用浏览器后退回到上一筛选状态；dns 深链状态丢失。
- **建议修复**：
  1. 以 `useSearchParams` 为唯一状态源（或加载后对 `params` 变化做受控同步，区分本组件写入与外部导航），替换「只初始化一次」。
  2. 将 `GroupFilterLink` 等列表内筛选链接改为显式事件调用本地筛选/导航，并确保同路由导航后状态与 URL 一致。
  3. 为 `landing`（以及已解析的 `dns`，或在 parser 明确拒绝）提供可见筛选 chip/Select 与清除按钮，写入与删除都经 `writeCampaignListState`。
  4. 对用户主动筛选/搜索建议 push（或给出可配置策略），至少保证浏览器后退能回到上一筛选；`replace` 仅用于连续输入防历史污染。
  5. 补同路由链接、popstate、landing/dns 清除的回归测试。
- **验收与测试建议**：在 campaigns 列表点击 Group 链接，断言 UI 选中值、列表请求与 URL 同步；浏览器后退/前进断言状态恢复；`goto("/offers?landing=1")` 断言筛选 chip 可见并可清除（URL 参数移除、列表恢复）；`goto("/domains?dns=...")` 按产品决定保留或显式拒绝。可扩展 `e2e/campaigns-page.spec.ts`、`e2e/mantine-offers.spec.ts`、`e2e/audit-frontend.spec.ts`。
- **关联 issue/去重**：#677/#537 链接（功能归属）；#1526 第 5 项为维护日志 Tab 的 URL 问题（同类别但不同组件，可合并到 URL 状态子项）；无直接重复已有实体列表 issue。
- **置信度**：高（同路由 Link + 单向 effect 的代码路径可直接推导；运行时复现步骤见文末）。

---

### F-ENTITY-04 列选择器浮层：手写 fixed/无 FocusTrap/无 ARIA 关联/超 Modal 层级，200% 缩放超宽

- **页面/组件**：`MantineEntityList.tsx` 列选择面板（`columns-panel`）与触发按钮。
- **严重度**：**P1**（重复 #1535 Top 3 / P1 的列选择器项，已纠正其「无焦点管理」表述）。
- **代码证据**：
  - `MantineEntityList.tsx:815-829` `placeColumnsPanel()` 手算 `top/left/maxHeight`；`:831-858` 打开后 `placeColumnsPanel()`、`columnsPanelRef.current?.focus()`、resize/scroll 重新定位、document mousedown 外点关闭、window Esc 关闭并 `columnsButtonRef.current?.focus()`。
  - `MantineEntityList.tsx:2193-2306` 面板 DOM：外层 `<div data-testid="column-picker-panel">` + `<Paper ref ... style={{position:"fixed", top, left, width:240, maxHeight, overflowY:"auto", zIndex:1000}} role="dialog" aria-label={L("Columns")} tabIndex={-1}>`。没有 `aria-modal`、`aria-labelledby`、`aria-controls`（触发按钮 `:2180-2188` 有 `aria-haspopup="dialog"`/`aria-expanded` 但无 `aria-controls`），没有 FocusTrap。
  - `MantineEntityList.tsx:2253-2288` 面板内拖拽/左右移 ActionIcon `size="xs"`（18px）；`:2261` `title="Drag to reorder; Alt+↑ / Alt+↓"` 硬编码英文；`:2297` `aria-label="Reset"` 覆盖可见 `L("Reset")`。
  - 层级：`Modal.tsx:62` 使用 `zIndex={300 + depth * 10}`；`TcMantineProvider.tsx:92` Notifications `zIndex={400}`；列面板 `zIndex:1000`，打开时高于 Modal/通知。
  - 宽度：固定 240px 且无 `maxWidth: calc(100vw - 16px)`；200% 缩放下 375px 物理视口有效 CSS 宽约 187px，面板必然超宽。
  - 触发：`MantineEntityList.tsx:2170-2192` 用包裹 `<span data-testid="column-picker" onClick>` 承载点击，ActionIcon 自身无 onClick；键盘可经按钮激活（click 冒泡），但点击语义挂在无 role 的 span 上。
- **当前行为**：打开后焦点进入面板容器，Tab 会顺序离开面板到后续页面（面板不关闭），没有模态/非模态焦点约束；点击外部关闭时焦点不返回触发按钮（只有 Esc 返回）；滚动/resize 会重算坐标，但 200% 缩放超宽、高于 Modal 的 z-index 会造成遮挡；面板内 18px 按钮难触达。
- **标准/共识/项目规范**：`impeccable-critique` §2（浮层 Portal/裁剪）、§5（桌面键盘焦点/Esc/Tab、移动触控）；WAI-ARIA APG Dialog/Popover 语义（`role=dialog` 的标签/描述与焦点管理）；`gstack-design-review` 375/390 与 200% 缩放零溢出。
- **用户影响**：键盘/读屏用户不理解面板与触发器的关联、Tab 到看不见的内容；200% 缩放或窄屏时面板超出屏幕；Modal 打开后（键盘路径）列面板可能盖在确认框上；移动端无遮罩、易误触。
- **建议修复**：
  1. 用 Mantine `Popover`（`withinPortal` 默认 true、`middlewares={{ flip: true, shift: { padding: 12 } }}`、`trapFocus` 可按非模态选择、`returnFocus`、`aria-controls`/labelledby）替换手写 fixed 面板；窄屏（<640px）切 Bottom Sheet/Drawer。
  2. 保留现有的打开聚焦与 Esc 返回逻辑，但用 Mantine 管理焦点；外点关闭也返回触发按钮；触发按钮加 `aria-controls`/`aria-haspopup`。
  3. 面板宽度 `min(240px, calc(100vw - 16px))`，`maxHeight` 基于 `100dvh` 并保证上下留白；统一 z-index 语义 token，避免面板高于 Modal/通知。
  4. 面板内 checkbox/拖拽/左右移/Reset 在触控断点 ≥44px；删除硬编码 `title`/`aria-label`，使用 L/i18n；补充可视搜索框（Sources 24+ 列）作为体验改进。
  5. 移除 `span[data-testid=column-picker]` 点击代理，将 testid/onClick 放到按钮自身；保留 e2e 锚点。
- **验收与测试建议**：Playwright 在 390/375/320 与 200% 缩放（通过 `deviceScaleFactor` 或缩小视口模拟）打开面板，断言实际面板（`{name}-columns-panel`）bbox 在视口内且 `scrollWidth<=innerWidth`；键盘 Tab 从触发按钮进入面板、Esc 关闭后焦点回到按钮；用 axe 检查 dialog 名称/aria 关联；截图检查明暗主题层级。修正 `column-picker-responsive.spec.ts` 的 testid 选择（见缺口）。
- **关联 issue/去重**：#1535 P1/Top3（部分确认；已纠正「无焦点管理」「无遮罩」周边表述）；#1526 浮层层级（与 Modal/Popover 相关）；同批 `findings-cross-cutting.md` 的 i18n/层叠发现可合并。
- **置信度**：高（ARIA/portal/宽度/z-index 静态确定；实际裁剪与焦点运行时 `[未验证]`）。

---

### F-ENTITY-05 页头右侧工具组 `nowrap` + 固定宽筛选/日期标签在 200% 缩放与长自定义范围下溢出

- **页面/组件**：`MantineEntityList` 顶部工具栏（title 行右侧 DateRange/Refresh/Columns）与筛选条。
- **严重度**：**P1**（重复 #1535 P1/Top3 的 nowrap 项）。
- **代码证据**：
  - `MantineEntityList.tsx:2124` `<Group gap="xs" align="center" wrap="nowrap" ml="auto">`；内部日期按钮 `2126-2135`（Button 文本无截断），Refresh/Columns `2151-2190`。
  - 自定义范围标签 `MantineEntityList.tsx:726-729`：`${isoToDateTimeLocal(...)} → ${isoToDateTimeLocal(...)}`；Mantine Button 默认 `white-space: nowrap`，文本约 30+ 字符。
  - 筛选条固定宽：Search `w={200}`（`2323`）、Group/Source `190`、Network `220`（`2376-2389`）；这些是 CSS px，200% 缩放后 375 视口有效宽度约 187px，单个 200/220px 控件就超宽。
  - `AppShell.tsx:552` 主内容 `px-4`；`e2e/design-system-audit.spec.ts:30-41` 只访问默认路径且不含日期浮层/自定义范围。
- **当前行为**：外层 Group 可换行，但右侧工具组自身永远横排；当日期标签较长（自定义日期范围、中文长日期格式）或 200% 缩放时，工具组宽度超过可用行宽，产生横向滚动/按钮被挤出。普通英文默认日期（如 "Last 7 days"）在 375 下可能刚好不溢出，因此不是所有场景都复现（与 #1535 的「375px 必然」表述不同，需条件化）。
- **标准/共识/项目规范**：`gstack-design-review` 375/390 零横向溢出；WCAG 2.2 1.4.10 重排；`docs/mobile-checklist.md` 第 5 项移动端交互；`check-ux-gates` 的 375 固定宽门禁只扫单行显式 px，不会把 200% 缩放算入。
- **用户影响**：日期范围选中较长的自定义起止、语言切换、系统放大字体或用户浏览器 200% 缩放时，工具栏出现横向滚动/控件被裁切，必须横向拖动才能点列按钮或刷新。
- **建议修复**：
  1. 右侧工具组改为可换行：`wrap="wrap"`（或窄屏单独占一行、`justify-content:flex-end`），不锁定 `nowrap`。
  2. 日期按钮设置可收缩/截断：`max-width: 100%`、文本 `truncate`/`overflow-wrap:anywhere`，或窄屏收紧为图标 + 短标签；自定义范围保留 tooltip 全文。
  3. 筛选控件宽度改为响应式：`w={{base:"100%", sm: 200}}` 或 `maxWidth:"100%"`，Search/Group/Network 在 `<640px` 下 100% 行宽或 flex-basis 自适应。
  4. 验证 200% 缩放与 390/375 下 `documentElement.scrollWidth <= innerWidth`，并保持桌面单行。
  5. 将测试用例扩展到自定义日期范围与窄屏/缩放场景，而非仅默认路由。
- **验收与测试建议**：扩展 `design-system-audit.spec.ts` / `campaigns-page.spec.ts`：在 390 与 375、`zoom=200%`（或等效 CSS 视口）下选择自定义日期范围后断言无横向滚动；截图对比 light/dark；检查日期/刷新/列按钮仍在首屏可点。
- **关联 issue/去重**：#1535 P1/Top3（建议保留但把「必然 375 溢出」改为「长标签/200% 缩放确定、默认英文可能不溢出」）；#881 响应式；同批 F-CROSS-05 的日期部分。
- **置信度**：高（nowrap 与固定 px 确定）；默认 375×812 精确溢出 `[未验证]`，200% 缩放确定。

---

### F-ENTITY-06 触摸端列拖拽/列宽拖拽与滚动冲突；列宽握柄 6px 低于 24px 目标

- **页面/组件**：`useColumnReorder`、`ColumnPicker`、`MantineEntityList` 表头拖拽/列宽调整。
- **严重度**：**P1**（已知 `docs/mobile-checklist.md:56,92` 的 ColumnPicker 移动端问题，升级证据与范围）。
- **代码证据**：
  - `web/src/lib/use-column-reorder.ts:161-166` `headerProps` 对承载元素设置 `style: { touchAction: "none", userSelect: "none" }`，并在 `:35-66` pointerdown 后移动 ≥5px 开始拖拽。
  - `MantineEntityList.tsx:1757-1763` 表头标题 span 套用 `reorder.headerProps`；`:2229-2235` 列面板每一行 Group 套用 `pickerReorder.headerProps`；`ColumnPicker.tsx:126-133` 列表面板行套用 `reorder.headerProps`（`max-h-72 overflow-y-auto` 在 `:126`）。
  - `styles.css:496-502` `.tc-drag-handle { touch-action: none }`；`styles.css:511-520` `.tc-col-resize { width:6px; touch-action:none }`；`MantineEntityList.tsx:1772-1789` 表头对除最后一列外始终渲染 resize separator；`1541-1560` `startResize` 只注册 pointermove/pointerup，无 pointercancel。
  - 文档：`docs/mobile-checklist.md:53-59` 第 5 条「拖拽列（ColumnPicker）在移动端禁用或改为点选」；`:92` 已知问题「ColumnPicker 拖拽移动端拖拽体验差 P2」。
- **当前行为**：触摸滑动从表头标题或列面板行开始时，由于 `touch-action:none`，浏览器不执行页面/面板滚动，而是进入列重排逻辑；在列选择面板（Sources 有 24+ 列，列表需要竖向滚动）上，手指按在行文本上无法滚动面板。列宽握柄只有 6px 宽，触控难以命中；误命中后会开始调整列宽而不是滚动/排序。
- **标准/共识/项目规范**：WCAG 2.2 2.5.8 最小 24×24 目标；`impeccable-critique` §5 明确「无意外横向拖拽 vs 纵向滚动冲突」；`docs/mobile-checklist.md` 明确移动端禁用拖拽或改点选。
- **用户影响**：移动端无法顺畅滚动长列表面板，容易意外改变列顺序/列宽；无法稳定触达 6px 握柄；列配置更难恢复。
- **建议修复**：
  1. 用 `(pointer: coarse)` / `<48em` 媒体查询或 `useIsNarrow` 在触摸端关闭表头/面板整行拖拽，仅保留点选 checkbox 与显式左/右移按钮；或把拖拽限制到独立 ≥44px 手柄，而不是整行/整个表头。
  2. 去掉列表滚动容器与面板行上的 `touch-action:none`（至少不要跨满行）；仅在拖拽激活后动态设置，并处理 `pointercancel`。
  3. 列宽握柄桌面端保留 6px 视觉线但扩展 24px 透明命中区；触摸端隐藏/禁用列宽拖拽（或长按进入）。
  4. 桌面端继续保留键盘/鼠标拖拽与 Alt+↑/↓；补充移动端点选/按钮重排的可发现性。
  5. 更新 `docs/mobile-checklist.md` 的勾选状态与实现对齐。
- **验收与测试建议**：Playwright Mobile 触摸模拟：在列面板列表上 swipe，断言 `scrollTop` 变化且列顺序不变；在表头 swipe 横向滚动表格，断言未触发重排；点击/触摸 resize 分隔符的 24px 命中区并验证宽度调整；桌面鼠标拖拽/Alt+方向键回归（`e2e/column-order.spec.ts:36-146`）。
- **关联 issue/去重**：`docs/mobile-checklist.md:53-59,92` 已知问题（从 P2 细化/升级）；#881 触控与门禁；同批 F-CROSS-04（触控门禁）。
- **置信度**：高（CSS `touch-action` 与事件路径静态确定）；具体移动浏览器滚动表现 `[未验证]`。

---

### F-ENTITY-07 ConfirmDialog 取消按钮显示「Close/关闭」，确认标题/按钮缺翻译键

- **页面/组件**：`ConfirmDialog.tsx`；`MantineEntityList` 的 Assign / Replace Domain / Report / Delete / Group Delete 确认。
- **严重度**：**P2**（重复 #1535 P2 的 `Modal` `_24` 发现，并扩展为实体列表确认交互缺陷）。
- **代码证据**：
  - `web/src/components/ConfirmDialog.tsx:37-49`：取消按钮文案 `cancelLabel ?? t("_24")`，确认按钮 `confirmLabel ?? "Confirm"`。
  - `web/src/locales/en-US.json:25` `"_24": "Close"`；`zh-CN.json:25` `"_24": "关闭"`。
  - `MantineEntityList.tsx:1019-1030`（Assign）、`:1188-1197`（Replace Domain）、`:1302-1319`（Delete）、`:1339-1349`（Report）均调用 `openConfirm`，传入 `confirmLabel`，但未传入 `cancelLabel`。
  - locale 全仓检索缺 `ui.Assign group`、`ui.Replace domain`、`ui.Replace`、`ui.Open` 等键（实体列表在 zh 下这些标题/按钮回退英文）；`en-US.json:368` 有 `"ui.Columns"` 等已翻译键，说明缺的是对应新增键。
- **当前行为**：所有实体列表确认框的次按钮显示 “Close/关闭” 而非 “Cancel/取消”；中文界面批量 Assign/Replace Domain/Report 的确认标题/确认按钮回退英文（如 “Assign group”/“Replace”/“Open”）；其他调用方未传 confirmLabel 时回退英文 “Confirm”。
- **标准/共识/项目规范**：`impeccable-critique` §4 要求破坏性/确认按钮语义无歧义；项目 i18n 约定（#474 / #1195）要求 chrome 文案走 `L`/`t`；ARIA 名称应与可见文案一致。
- **建议修复**：
  1. 在 locale 增加 `common.cancel` / `common.confirm`（或 `ui.Cancel` 等），`ConfirmDialog` 使用 `t("common.cancel")` 作为默认取消按钮文案，确认默认也走 i18n；不要复用 `_24` 的 Close 语义。
  2. 仅保留 `_24` 给 Modal 关闭按钮的 aria-label，或迁移到明确 key。
  3. 补齐 `ui.Assign group`、`ui.Replace domain`、`ui.Replace`、`ui.Open` 等实体列表确认键，并检查所有 `L("...")` 目标 key 是否存在（可写单测扫描）。
  4. 保持 ConfirmDialog 的 tone=danger/filled red、loading、disabled cancel 与 Modal focus trap/returnFocus 不回归。
  5. 为确认框添加中英文 snapshot/可访问名称断言。
- **验收与测试建议**：Expanded `campaigns-page.spec.ts`/`mantine-entities.spec.ts` 断言确认框 `getByRole("button", { name: "取消" })`（zh）与 `Cancel`（en），并断言 Assign/Replace/Report 标题本地化；检查 `data-testid=confirm-cancel` 保留。
- **关联 issue/去重**：#1535 P2（`Modal` `_24`）的延伸；同批 `findings-cross-cutting.md` F-CROSS-06 i18n。
- **置信度**：高。

---

### F-ENTITY-08 实体列表大量硬编码中英文文案与状态选项，zh/en 界面语言混杂

- **页面/组件**：`MantineEntityList.tsx`（行内操作、筛选、空/错提示、分页、批量结果）、`DateRange` 日期标签、`report.ts` 的 `RANGES`。
- **严重度**：**P2**（重复 #1535 P2 的 `ariaLabel="时间范围"`；#1195 i18n 大项下的实体列表实例）。
- **代码证据**：
  - 中文硬编码：`MantineEntityList.tsx:183-218` 行内复制链接/查看报表/复制 tooltip 与 aria-label（`"复制链接"`, `"已复制"`, `"对象未激活，无法签发链接"`, `"查看报表"`, `"复制中…"`, `` `复制 ${entityLabel}` ``）；`:1978,2006,2019` Domains/Groups/导出 aria-label（`"解除附挂"/"附挂"/"删除"/"导出"`）；`:2138` `DateRange ariaLabel="时间范围"`。
  - 英文硬编码：`:1582-1585` Features `Crawlers/Admin/HTTPS`；`:1591-1612` DNS/Cloudflare 状态（`DNS resolved; HTTP/TLS unverified`, `Attached/Detached/Error/External`）；`:1760` `— drag to reorder`；`:2261` `Drag to reorder; Alt+↑ / Alt+↓`；`:2297` `aria-label="Reset"`；`:2418,2424` Alert title `Duplicate failed`/`Import failed`；`:1190-1193` Replace Domain 确认说明；`:1508` `Export failed: ... No file was downloaded.`；`:2715` `Replaced ...; skipped ...`；`:2775-2777` network metrics note；`:2854-2859` `First page/Last page/Previous page/Next page`；`:2937` `Clear selection`；`:802` `(copy)`；`:2567-2569` `Replace with domain`/`new-domain.com`；`:2362` state options 原样显示 `active/inactive/paused/archived`。
  - 日期/指标：`web/src/lib/report.ts:671-688` `RANGES` 的 `label` 全英文；`MantineEntityList.tsx:729` 直接取 `RANGES...label`，`DateRange.tsx:143-155` 预设按钮直接用 `r.label`。
  - 已经有 `L()`/locale 的键在 `en-US.json`/`zh-CN.json` 存在（如 `ui.Columns`、`ui.Search`），但上述字符串未走 `L`/`t` 或未建键。
- **当前行为**：切换到 zh-CN 后，表头部分列名已翻译，但行操作 aria/tooltip、分页 aria-label、日期预设、部分结果/错误、状态值等仍为英文；切到 en-US 后，行内操作和日期对话框 aria-label 仍是中文，屏幕阅读器语音混杂。
- **标准/共识/项目规范**：`#474`（实体列表 chrome/标签统一走 i18n）；`#1195` D9 i18n 维度；WCAG 3.1.2 Language of Parts / 4.1.2 Name Role Value；`docs/i18n-implementation-plan.md`（如适用）。
- **用户影响**：中英文界面均出现混合语言；屏幕阅读器听到与界面语言不符的 aria-label/tooltip；状态过滤选项不可本地化，影响 zh 用户理解。
- **建议修复**：
  1. 将所有展示/aria/title/placeholder/options/错误 fallback 统一经 `L()` 或 `t()`；中文现有字符串迁入 `ui.*` 键（en/zh 双侧），英文硬编码同样建键。
  2. 状态/健康/Cloudflare/Features 值映射到本地化标签（数据层枚举与展示层分离），筛选 Select options 使用翻译 label。
  3. 日期范围预设统一走 locale key（`report.range.*` 或 `ui.*`），删除 `DateRange` 中硬编码的中/英文。
  4. 对 `L("...")` 的所有字面量做 key 存在性检查（脚本/单测），防止新键再漏。
  5. 加 zh-CN 实体列表 snapshot/断言（现有 `campaigns-page.spec.ts:527-535` 只覆盖部分 toolbar/headers，不够）。
- **验收与测试建议**：在 zh-CN 下打开 campaigns/offers/domains/flows 列表，逐项检查行内 aria-label、tooltip、空态、alert、分页 aria、日期预设、state 选项；axe 与视觉快照；`npm run lint`/typecheck 后跑 `campaigns-page.spec.ts`、`mantine-entities.spec.ts`。
- **关联 issue/去重**：#1535 P2（`ariaLabel="时间范围"` 已包含在此条）；#1195 F3（i18n 覆盖）；同批 F-CROSS-06。
- **置信度**：高（字符串位置静态可见；未做浏览器语言切换实测 `[未验证]`）。

---

### F-ENTITY-09 共享组件 i18n 缺口：ColumnPicker / MantinePager / FlowFavourite / OfferCapacityStatus / CampaignLists

- **页面/组件**：共享组件（其中 `ColumnPicker` 不在实体列表，但用于 ClickLog/ConversionLog/Trends/CreateReport；其余在流程/Offers/Campaign 编辑器与实体列表行内使用）。
- **严重度**：**P2**（#1195 i18n 的子项；同批 F-CROSS-06、F-DASH-11）。
- **代码证据**：
  - `ColumnPicker.tsx:94,96,101,103,123,127,144,151`：`Columns selector`、`Reset`、`Search columns`、`Search...`、`Select All`、`No matching columns`、`not captured`、`Drag to reorder; Alt+↑ / Alt+↓` 均硬编码英文；`aria-label="Search columns"` 同样英文。
  - `MantinePager.tsx:75` `${from}${separator}${to} of ${total}` 的 `of` 硬编码；`:118-121` `First page`/`Last page` 硬编码（locale 已有 `ui.First page`/`ui.Last page` 却未用）；`exportLabel = "Export"` 经 `L` 但其他文案未统一。
  - `FlowFavouriteFilter.tsx:11` `Favourite flows`；`FlowFavouriteButton.tsx:24,30,43` `Add/Remove favourite`、aria-label、`Unable to save favourite`；`OfferCapacityStatus.tsx:28-36` `Disabled/Loading…/Unavailable/Capacity:` 与 aria-label `Offer capacity`。
  - `CampaignLists.tsx:87-258` 几乎全英文（`Add rule`, `No rules.`, `Type`, `Value`, `Choose a class…`, `Choose a country…`, `Blacklist/Whitelist wins`, 提示句、`Remove ... rule`, `List mode`, `Blocked redirect URL` 等），且组件未引入 `useTranslation`/`L`。
- **当前行为**：切换到 zh-CN 后上述共享组件仍展示英文/英文 aria；ColumnPicker 面板在英文界面提示已可接受，但 entity/logs/trends 用户切换语言时不一致。
- **标准/共识/项目规范**：`#474` 统一 i18n；`#1195` D9；WCAG 3.1.2；项目语言切换器覆盖全应用。
- **用户影响**：语言切换后大量操作文案、错误提示、列选择器/分页/流程收藏/Offer 容量/点击黑名单编辑器仍是非当前语言；中文用户需要英文理解编辑器选项，降低可用性。
- **建议修复**：
  1. 为上述组件统一引入 `useTranslation`/`L`；为所有用户可见与 aria 文案建立 en/zh key。
  2. 分页把 `of`/`First page`/`Last page` 等改为 `L`/`t`；`MantinePager` 与实体列表分页共享同一组分页文案 key。
  3. FlowFavourite/OfferCapacity 的 loading/error 文案走 i18n，错误保留可重试/告警语义。
  4. CampaignLists 的字段标题/规则类型 options/占位/提示/错误全部翻译；保留 `data-testid` 与现有 aria 结构。
  5. 增加组件级语言切换测试（或 e2e 抽查）。
- **验收与测试建议**：zh-CN 下打开 `/offers`（容量列）、`/flows`（收藏按钮/过滤）、`/campaigns/:id` Lists 面板、`/reports/clicks` ColumnPicker；断言关键文案中文化；`MantinePager` 在日志/报表页检查分页 aria-label。
- **关联 issue/去重**：#1195 F3；同批 F-CROSS-06；ColumnPicker 部分与 F-DASH-11/12 重叠。
- **置信度**：高。

---

### F-ENTITY-10 表格排序/选择无障碍语义缺失：无 `aria-sort`/`scope`，排序头变 `role=button`，默认标签英文

- **页面/组件**：`MantineEntityList` 的 DataTable 与其列头；`TcDataTable` 同样受影响。
- **严重度**：**P2**（重复 #1535 P2；同批 F-CROSS-10）。
- **代码证据**：
  - `MantineEntityList.tsx:1754-1802` 自定义表头 title 为 `<span>`，并将 `reorder.headerProps` 与 resize 控件嵌在其中；`:2781-2807` 直接渲染 Mantine `<DataTable sortStatus ...>`，没有设置 `scope`/`aria-sort`；`:2801-2807` 未传 `selectionCheckboxProps`/`getRecordSelectionCheckboxProps`。
  - 安装依赖 `@mantine/datatable@9.8.4`（`node_modules/mantine-datatable/package.json:3`）在排序表头渲染 `TableTh` 时设置 `role="button"`、`tabIndex={0}`，未设置 `scope="col"` 或 `aria-sort`；默认排序图标 `role="img" aria-label="Sorted ascending/descending"` 为英文；选择列默认 `aria-label="Select all records"` / `"Select record N"`（`node_modules/mantine-datatable/dist/index.js:1`）。
  - `web/src/components/TcDataTable.tsx:309-329` 同样直接透传 DataTable，未补语义；`web/src/styles.css:464-474` 虽有 `.tc-table th[aria-sort="ascending"]` 样式，但 Mantine 表格根为 `.tc-mantine-table`/`.tc-datatable`（`:546-568`），该样式不会命中，且 TSX 未绑定 `aria-sort`。
- **当前行为**：屏幕阅读器把可排序表头读成按钮而非列头，无法得知当前排序字段和方向；行选择 checkbox 的英文默认名称在 zh 界面朗读英文，且表头全选数量/范围信息仅靠未本地化 aria；表格无 caption/列 scope 关联。
- **标准/共识/项目规范**：WCAG 2.2 1.3.1（信息与关系）、4.1.2（Name/Role/Value）；WAI-ARIA APG 表格排序应保留 columnheader 语义并给 `aria-sort`；项目 `acceptance-contract.md` 要求 WCAG 2.2 AA；#1535 已指出。
- **用户影响**：键盘/读屏用户无法辨别排序列、排序方向与选择对象；中英文混合朗读；排序控件语义错误影响辅助技术操作。
- **建议修复**：
  1. 在共享表格原语层解决：升级/包装 DataTable，使可排序 `<th>` 保持 `scope="col"`/`aria-sort`，排序触发放在 `<th>` 内的 button（或保留 th 语义）。
  2. 传入本地化的 `sortLabels`（升序/降序）与选择 checkbox 的 `aria-label`（`选择第 N 行`/`全选`）以及在表头显示“当前排序”。
  3. 若暂不能改上游，至少在 `MantineEntityList` 给列头通过 `title`/ARIA 自定义或改用 `TcDataTable`；移除无效的 `.tc-table th[aria-sort]` 依赖。
  4. 添加 axe/语义测试（如 `getByRole("columnheader")`、`aria-sort` 断言）。
  5. 同步修复 `TcDataTable`，避免两套表格继续分叉。
- **验收与测试建议**：Playwright 点击 ID 表头后断言对应 `th` 有 `aria-sort="ascending|descending"`、`scope="col"`；键盘 Space/Enter 排序；zh-CN 下断言行选择 checkbox 可访问名称；axe 扫描实体列表表头。
- **关联 issue/去重**：#1535 P2（已确认）；同批 F-CROSS-10；#1195 a11y；修复应在共享原语层合并。
- **置信度**：高（库行为经安装包源码核查；当前实际 AX 树 `[未验证]`）。

---

### F-ENTITY-11 导出/行导出在指标未加载或失败时静默写入 `—`

- **页面/组件**：`MantineEntityList` 的整表 CSV / 单行 CSV 导出。
- **严重度**：**P2**。
- **代码证据**：
  - `MantineEntityList.tsx:1476-1511` `exportCsv` 只 `listAllEntities`（列表数据），指标来自独立 `statsQ`（`:650-683`）；`:1626-1627` `entityCellText` 在 `statsQ.isLoading || statsQ.error` 时返回 `"—"`；`:1732-1750` `exportRow` 同样经 `entityCellText`；`:2901-2911` Export 只 `disabled={!offersReadable}`，不等待 `statsQ` 就绪。
  - 指标 query 使用 `staleTime: 30_000`、`retry: false`（`:671-673`），失败后 `statsQ.error` 持续存在；`QueryErrorNotice` 虽提示但不会阻止导出。
- **当前行为**：用户刚进入列表立即点 Export、或指标查询失败时，导出的 CSV 中所有指标列（Clicks/Revenue/Profit/ROI 等）变成 `—`，且导出成功记录仍被写入；单行导出一致。用户可能把空指标当作真实无数据/0 使用（`—` 虽显示未知，但 CSV 离开上下文后更像空值）。
- **标准/共识/项目规范**：`acceptance-contract.md` 1.2 分层记账/数据真实性；`impeccable-critique` §1 状态完整性要求 loading/error 不得伪成功；项目 `#620` 的「失败≠真实 0」原则应延伸到导出。
- **用户影响**：运营/报表数据被静默污染，导出文件与实际数据不一致，难以追溯；批量导出可用于后续分析，风险高。
- **建议修复**：
  1. 导出前检查 `statsQ` 状态：若指标列可见且未就绪/失败，禁用 Export 并显示原因，或先 `await statsQ.fetch()` 再导出。
  2. 或在导出任务内按相同窗口/过滤器重新请求指标报告并合并；请求失败显式报错且不生成文件（复用 `beginCsvExport` 失败提示）。
  3. 行导出同样校验；若允许部分导出，CSV 中明确错误标记/列头提示，不要静默 `—`。
  4. 导出按钮 loading/disabled 状态与指标请求绑定，展示可重试入口。
  5. 为指标 pending/error/成功三种状态补导出测试。
- **验收与测试建议**：mock 指标接口延迟/500，点击 Export/行导出：断言无下载或明确错误、不生成全 `—` 文件；指标恢复后重试成功。可扩展 `e2e/mantine-entities.spec.ts:358-363`、`mantine-offers.spec.ts` 导出用例。
- **关联 issue/去重**：与 `#620`（计数 unavailable 不冒充 0）同原则；无直接已知 Issue；`audit-frontend.spec.ts:125-153` 只覆盖 401/403 导出拒绝，不覆盖指标失败。
- **置信度**：高（代码路径直接）。

---

### F-ENTITY-12 非 Assign 批量动作的 unknown/untried 结果不持久，关闭提示/新动作后丢失

- **页面/组件**：`MantineEntityList` 批量 Enable/Disable/Clone/Delete（以及 Replace Domain 结果）与 Assign 的未对账状态。
- **严重度**：**P2**。
- **代码证据**：
  - Assign：`MantineEntityList.tsx:995-996` 将 `outcome.unknown` 写入独立 `unresolved`，`:2693-2712` 持久 Alert + Reconcile & retry 按钮；`clearSelection`（`:860-866`）不清理 `unresolved`，符合注释 `:418-424`。
  - 其他动作：`executeBulkAction`（`:1210-1275`）只 `setBulkResult({ updated, failed, unknown, untried, error, action })`（`:1262-1269`），没有 `setUnresolved`；`runBulkEnable/Disable/Clone/Delete` 都走此路径（`:1277-1319`）。
  - `bulkResult` 的 Alert 可关闭（`:2619-2625` `onClose={() => setBulkResult(null)}`），下一次动作开始即 `setBulkResult(null)`（`:1222`），select-all 也清空（`:938`）；`unresolved` 渲染只与 Assign 对账相关。
- **当前行为**：批量 Delete/State/Clone 发生分片中断时，结果 Alert 显示 "Interrupted: N results unknown, M not attempted"，但用户点关闭或开始下一次批量动作后，未知集合/未尝试集合从界面消失，没有任何持久阻断/对账；重复 Clone/Delete 可能产生重复记录或重复归档请求。
- **标准/共识/项目规范**：`#538 C06`（未对账未知证据独立于可关闭结果，不应被 dismiss/清空抹掉）；`impeccable-critique` 状态完整性/错误恢复；`acceptance-contract` 要求显式 pending/unavailable，禁止静默丢弃。
- **用户影响**：批量操作中断后用户无法确认哪些对象已生效，易重复执行或遗漏；删除/克隆结果不可追溯。
- **建议修复**：
  1. 为 `state/clone/delete` 也保留 `unresolved` 结构（至少记录 unknown IDs 与 action），关闭结果 Alert 不清除；显示持久警告并在对账/确认前禁用同一动作或重复提交。
  2. 为支持服务端批量结果的端点提供只读查询/对账策略（状态/归档/存在性）；Clone 至少记录 unknown 并不自动重试。
  3. 结果 Alert 关闭仅隐藏明细，不重置未知计数；新动作开始前提示未解决项。
  4. 断开页面/切换筛选时保留（或明确提示丢弃）未对账信息。
  5. 增加中断响应的 e2e/单测。
- **验收与测试建议**：mock bulk-delete/clone/state 返回部分失败 + 中断/未知响应，断言 Alert 可关闭但持久警告仍在、重复动作被阻止/确认；验证 `unresolved` 对 Assign 现有回归不破坏。
- **关联 issue/去重**：#538 C06（现有设计延伸）；#753 批量确认；无直接新 Issue。
- **置信度**：高（代码路径静态确定；分片中断实际模拟 `[未验证]`）。

---

### F-ENTITY-13 CampaignLists 排序后按显示索引编辑/删除会改错规则行

- **页面/组件**：`CampaignLists.tsx`（Campaign Lists tab / BlackWhiteListsModal 复用）。
- **严重度**：**P2**（跨模块编辑路径；数据可能被误改）。
- **代码证据**：
  - `CampaignLists.tsx:91-97` 为每行附加原始序号 `__i`；但 `:104-118`、`:128-166` 的 render 用 `(rule, i)` 的 `i` 调 `updateRule(key, rows, i, patch)`；`:180-195` 删除也用 `i` 过滤 `rows`。
  - `TcDataTable.tsx:132-147` `decorateColumns` 把有 accessor/title 且非 `__` 的列自动设为 `sortable: true`；`:281-285` 用 `sortRows` 重排后传给 DataTable。CampaignLists 的 Type/Value 列都有 title/accessor，因此表头可点击排序。
  - DataTable 的 `render(record, index)` 的 `index` 是重排后的显示索引，而 `rows` 仍是原顺序；因此排序后编辑第 0 行会写入原行 0（或其外）而不是 `rule.__i` 对应行。
- **当前行为**：用户在 Lists 规则表点击 Type/Value 排序，再修改/删除某行，实际更新的是原始顺序同索引的另一条规则（或越界），导致规则内容错位/表单数据损坏；保存后会把错误规则提交到后端。
- **标准/共识/项目规范**：`impeccable-critique` 状态/数据完整性；项目 `AGENTS.md` §7.1 清理/修改不得丢能力，编辑表单应保持行身份；`TcDataTable` #676/#1148 设计应避免消费方以显示索引做写操作。
- **用户影响**：Campaign 过滤规则可能被静默改写为错误 IP/国家/类型，直接影响流量投放与黑名单行为；风险高且难以察觉。
- **建议修复**：
  1. 在 `CampaignLists` 的 render 中用 `rule.__i`（或稳定行 ID）进行 `updateRule`/删除，而不是显示索引 `i`；`rows` 更新基于原始 `__i`。
  2. 或者对可编辑规则表显式设置 `sortable: false` / 关闭 TcDataTable 自动排序，避免排序与行身份混用。
  3. 给 `rowKey`/`idAccessor` 使用稳定 `__i`（已用），确认排序后 key 跟随记录而非位置。
  4. 增加排序后编辑/删除的测试（断言 payload 对应正确规则）。
  5. 检查其他使用 TcDataTable 且 render 中按 index 修改源数组的组件。
- **验收与测试建议**：新增 e2e/组件测试：打开 Lists，添加多条规则→点击 Type/Value 排序→修改/删除某显示行→断言编辑后的 JSON 中只有目标规则变化；可加到 `entity-journey` 或 `campaign` 相关 spec。
- **关联 issue/去重**：#676/#1148（TcDataTable）；无直接已知 Issue；属 CampaignLists 组件问题，建议与编辑器评审合并。
- **置信度**：高（库/包装器静态行为；具体用户路径需运行时确认 `[未验证]`）。

---

### F-ENTITY-14 对比度与焦点可见性：焦点环 2.21:1、ColumnPicker 10px 1.88:1、CampaignLists danger 小字 4.23:1

- **页面/组件**：全局焦点环；`ColumnPicker`（日志/趋势/报表）；`CampaignLists` 错误提示；实体列表键盘焦点。
- **严重度**：**P2**（同批 F-CROSS-02/F-CROSS-03、F-DASH-12；#1195 a11y）。
- **代码证据**：
  - `web/src/styles.css:119` `--tc-focus-ring: var(--base-blue-300)`（#64b5f6）；`:293-296` `:focus-visible { outline: 2px solid var(--tc-focus-ring) }`。而 `web/src/lib/theme.ts:118-120` 的 blue/light `focusRing` 为 `#1e88e5`，`conditional-format.test.ts:190-202` 测试的是 `ACCENT_VALUES` 而非 CSS 实际值。
  - 计算对比度：`#64b5f6` on `#ffffff` = **2.21:1**，on `#fafafa` = **2.12:1**（项目 token 注释 `:53` 要求图形 ≥3:1）；`#1e88e5` 才接近达标。
  - `ColumnPicker.tsx:144` `<span className="text-[10px] text-[var(--tc-text-faint)]">not captured</span>`；`styles.css:98` light `--tc-text-faint: #bdbdbd`、`:148` dark `#6e7276`。计算：light #bdbdbd on #fff = **1.88:1**，dark #6e7276 on #232326 = **3.23:1**；字号 10px 低于 `check-ux-gates.mjs:29` 的 13px 可读性下限。
  - `CampaignLists.tsx:171,246` `text-xs text-[var(--tc-danger)]`；`styles.css:109` light `--tc-danger: #e53935`（on #fff **4.23:1**，on #fef2f2 **3.86:1**），`:157` dark `#ef5350`（on #232326 **4.50:1** 但仍低于普通小字 4.5 边缘/在红底上更低）。语义文本色应使用 `--tc-neg`（#b91c1c on #fef2f2 = 5.91:1）。
- **当前行为**：浅色/柔和档键盘焦点环在白底仅约 2.1–2.2:1，低于项目自身 3:1 图形门；ColumnPicker 的 “not captured” 标记几乎不可读；CampaignLists 错误提示在浅色下 <4.5:1 且仅 12px。暗色档焦点环尚可，但 light/soft 文件覆盖缺失。
- **标准/共识/项目规范**：WCAG 2.2 AA 1.4.3（文本对比 4.5:1）、1.4.11（非文本对比，焦点指示的项目内部 3:1 口径）；`docs/acceptance-contract.md:98-102` 要求固定主题下可见焦点、对比度实测；`check-ux-gates.mjs:29-31` 字号/行高下限。
- **用户影响**：键盘用户难以看到焦点位置（实体列表控件密集）；低视力用户在浅色主题下读不到列缺失标记/错误提示，容易漏掉无效规则。
- **建议修复**：
  1. 将 `styles.css` 的蓝/绿/紫 accent + 四主题 `--tc-focus-ring` 与 `theme.ts` `ACCENT_VALUES` 收敛为单一源（CSS 变量由主题生成或补测试直接解析 styles.css），light 至少取 `#1e88e5`/达 3:1 的值。
  2. ColumnPicker 的 “not captured” 改用 `--tc-text-muted` 或 `--tc-neg`，字号 ≥12px（项目建议 ≥13px）；增加语义 tooltip/说明而非仅弱色小字。
  3. CampaignLists 错误文案改用 `var(--tc-neg)`/`var(--tc-danger-accent)` 中达 4.5:1 的 token，必要时加深背景/字重；检查行内 error `<p role=alert>` 对比度。
  4. 对明暗/soft/dark-hc 四档做实际 CSS 计算（而非只测 theme.ts 键），并补 axe 扫描打开弹层/列的页面。
  5. 在 e2e 中强制 contrast audit 覆盖 ColumnPicker 面板与 CampaignLists 错误态。
- **验收与测试建议**：`web/src/lib/conditional-format.test.ts` 增加从 `styles.css` 解析 `--tc-focus-ring` 与 surface 的对比断言；Playwright `a11y-contrast.spec.ts` 增加打开列选择面板后的 `/campaigns` 扫描与 CampaignLists 错误态。
- **关联 issue/去重**：#1195 a11y；#881 token 收敛；同批 F-CROSS-02/F-CROSS-03、F-DASH-12。
- **置信度**：高（对比度为据 token 计算；运行时渲染字体/背景 `[未验证]`）。

---

### F-ENTITY-15 按钮视觉体系不统一：Create 套旧 `.tc-btn` 高 36.8px，批量 Delete 红色被 `variant="default"` 忽略

- **页面/组件**：`MantineEntityList` 页头 Create、批量 Delete 按钮；全局 `.tc-btn` 与 Mantine Button。
- **严重度**：**P2**。
- **代码证据**：
  - `MantineEntityList.tsx:2069-2079` Create `<Button component={Link} ... size="xs" className="tc-btn tc-btn-primary" style={...}>`；`styles.css:299-319` `.tc-btn { height: 36.8px; padding: 0 12px; font-size: 14px; border... }` 为未分层 CSS（`@import "tailwindcss"` 之后，`:1-138`），按 cascade 覆盖 Mantine layered Button 的 xs 高度（`node_modules/@mantine/core/styles/Button.css:2-3` 30px）；同页 Import CSV/Groups/Help 为 `size="xs"` 原生（`MantineEntityList.tsx:2096-2121`）。
  - `MantineEntityList.tsx:2540-2551` 批量 Delete `variant="default" color="red"`；Mantine `defaultVariantColorsResolver` 对 `variant === "default"` 固定返回 default 主题色并忽略 `color`（`node_modules/@mantine/core/esm/core/MantineProvider/color-functions/default-variant-colors-resolver/default-variant-colors-resolver.mjs:163-168`），红色语义不会呈现。
  - `docs/design-system-audit.spec.ts` 只测页面标题与横向溢出，无按钮高度/颜色快照。
- **当前行为**：页头 Create 比相邻工具栏按钮更高、字号更大，破坏单行对齐（且与 #1533/PR #1534 的紧凑工具栏目标相悖）；批量 Delete 看起来与其他中性按钮相同，没有危险色，用户需要读文字才能发现是归档删除。
- **标准/共识/项目规范**：`gstack-design-review` 间距/对齐一致性、`#881` Token/Mantine 资产收敛；`#676` 动作色约定（Create/primary-success 绿、destructive 红）；`impeccable-critique` 破坏性动作需明显区分。
- **用户影响**：工具栏视觉不齐/密度不一致；批量归档删除缺少危险提示，增加误操作风险。
- **建议修复**：
  1. Create 按钮去掉 `.tc-btn/tc-btn-primary` 旧类，改用 Mantine 主题已支持的 `variant="action-primary"` 或统一 `variant="filled"` + `color`/主题 vars；移除 inline style 重复。
  2. 批量 Delete 改用 `variant="light" color="red"` 或项目 `.tc-btn-danger`/Mantine destructive 语义（注意保留 `data-testid` 和 loading/disabled）。
  3. 统一工具栏按钮高度（桌面 30/36 一致，移动 ≥44），给 `.tc-btn` 旧控件制定逐步收敛计划或明确作用域隔离；避免未分层 CSS 覆盖 Mantine。
  4. 对主要 state（hover/focus/disabled/loading）做视觉检查，确保 danger 与 neutral 在明暗主题区分度。
  5. 用 computed style 测试防回归（Create/Import CSV 高度一致；Delete 背景或边框/文字色为 danger 语义）。
- **验收与测试建议**：Playwright 断言 `campaigns-create` 与 `campaigns-import-csv` 高度差 ≤1px（或按设计各自规格）；断言批量 Delete 的 danger 视觉属性；截图 light/dark。参考 `campaigns-page.spec.ts` 工具栏用例扩展。
- **关联 issue/去重**：#881（Mantine 资产收敛）；#676 动作色；#1533/PR #1534 工具栏统一目标；#1535 未列此细节。
- **置信度**：中高（CSS cascade/解析器行为可静态确定；实际 computed style `[未验证]`）。

---

### F-ENTITY-16 移动端操作列位于最右侧且不固定，符合「固定操作列」清单的缺口

- **页面/组件**：`MantineEntityList` 表格操作列（Domains/Groups 等）与 `pinFirstColumn`。
- **严重度**：**P2**（体验/移动端一致性；与 `docs/mobile-checklist.md:28-30` 手动清单项不一致）。
- **代码证据**：
  - `MantineEntityList.tsx:1962-2028` 操作列作为最后一列追加，包含 Domains 的 CF 附挂/Recheck、Groups 删除、Export；`:2793` `pinFirstColumn={!narrow}` 只在桌面冻结第一列（名称）；`:1798-1802` 仅 name 的首列单元格加 `data-pinned`。
  - `web/src/styles.css` 没有对操作列做右侧 sticky 样式；`docs/mobile-checklist.md:27-30` 要求「固定列（如操作列）在滚动时保持可见」「表头不溢出视口」；`e2e/campaigns-page.spec.ts:537-552` 明确断言 390px 下 pinned 名称为 0（当前产品行为与清单存在冲突）。
  - 默认列数较多（如 domains 默认 11 列、offers 默认 12 列），移动端需横向滚动至最后才能看到操作。
- **当前行为**：390/375 移动端操作列在最右端，用户需要横向滚动多列后才能点击删除/附挂/导出；name 列也取消冻结，滚动后行身份丢失；Domains/Groups 没有像 Campaigns 那样把操作放在名称单元格内。
- **标准/共识/项目规范**：`gstack-design-review` 表格移动密度/固定列；`docs/mobile-checklist.md` 第 2 项；`impeccable-critique` §5 移动高频操作可达性。
- **用户影响**：移动端高频行操作需要多次横滑且滚动后难辨认当前行；误操作/漏操作风险高。
- **建议修复**：
  1. 移动端把操作收进行内可见的「…」菜单或放在名称单元格中（至少一行一个明显 44px 操作入口），或固定操作列为右侧 sticky 并带阴影。
  2. 若保留横向滚动，给出滚动提示/固定首列（可在移动端固定名称列为更窄版本）；更新 `mobile-checklist` 或产品决策。
  3. 操作列宽度/图标在触控端 ≥44px，避免 3 个 28px 图标挤压。
  4. 对 Domains/Groups 行操作做可见性/滚动测试。
  5. 更新 `campaigns-page.spec.ts:537-552` 的 pinned 断言以匹配新产品行为，避免测试与清单互相矛盾。
- **验收与测试建议**：Playwright 375×812 打开 domains/groups：滚动表格 0→max，断言操作入口始终可见（或 1 次操作内可达）且可点；截图 light/dark；检查表头不溢出。
- **关联 issue/去重**：`docs/mobile-checklist.md` 手动项与 #881；无直接已知 Issue，属清单与实现冲突。
- **置信度**：高（布局静态确定；是否产品接受该折中需产品确认）。

---

### F-ENTITY-17 Cloudflare 解除附挂无二次确认（破坏性外部状态变更）

- **页面/组件**：`MantineEntityList` Domains 行操作 `toggleCf`。
- **严重度**：**P2**。
- **代码证据**：
  - `MantineEntityList.tsx:1650-1663` `toggleCf` 根据 `row.cf_status === "attached" ? "detach" : "attach"` 直接 POST `/api/admin/domains/${id}/${action}`，无确认；错误仅写 `cfError`。
  - `:1973-1985` 行内 ActionIcon `onClick={() => void toggleCf(row)}`，图标仅 link/link-off，窄屏 28px（F-01）；`:1992` recheck 也无二次确认（只读检查尚可接受）。
  - `:2728-2732` `cfError` Alert 显示，但没有撤销入口。
- **当前行为**：点击附挂/解除附挂图标立即改变 Cloudflare 域名的附挂状态（detach 会解除外部 Cloudflare 绑定），没有确认、影响说明或撤销提示；移动端小图标更易误触。
- **标准/共识/项目规范**：`impeccable-critique` §4 明确破坏性操作显式确认、零歧义按钮；`#552/#753` 项目已将 Delete/Group 迁移到 `ConfirmDialog`，同一页面内破坏性动作应一致。
- **用户影响**：误触可导致域名从 Cloudflare 管理/代理链路上解绑，影响线上投放/访问；恢复需人工重新附挂/查 DNS。
- **建议修复**：
  1. 对 `detach`（以及必要时 attach）打开 `ConfirmDialog`，文案说明影响（域名将不再由 Cloudflare 托管/需要手动恢复），使用 danger tone；`attach` 可按产品决策确认或保留即时。
  2. 行内按钮提供 Tooltip/aria-label 说明当前动作与状态，触控端 ≥44px。
  3. 操作成功后刷新实体缓存并显示结果反馈；失败保留错误 Alert 与可重试。
  4. 同一行操作中区分只读 Recheck 与写操作。
  5. 加 e2e：点击 detach 出现确认、取消零请求、确认后请求与缓存刷新。
- **验收与测试建议**：mock `/api/admin/domains/:id/detach`，点击附挂图标断言 `confirm-dialog` 出现、取消无 POST、确认后 1 次 POST；`mantine-domains.spec.ts` 扩展。
- **关联 issue/去重**：#753/`#552` 确认模式一致性；无直接已知 Issue。
- **置信度**：高（代码路径确定；是否产品要求每次确认需产品确认）。

---

### F-ENTITY-18 Replace Domain 预检/写入大量对象时无进度反馈

- **页面/组件**：`MantineEntityList` Offers 批量 Replace Domain。
- **严重度**：**P3**。
- **代码证据**：
  - `MantineEntityList.tsx:1101-1205` `runReplaceDomain` 设置 `bulkBusy`；`:1112-1127` 分页最多扫描 `min(total, 5000)` 个对象；`:1132-1153` 逐项预检；`:1158-1177` 逐项 `updateEntity`；`:1188-1197` 预检后才打开 ConfirmDialog。
  - `:2578-2586` Replace 按钮只 `disabled={!replaceDomain.trim() || bulkBusy}`，没有 `loading={bulkBusy}`；其他批量按钮使用 `loading={bulkBusy}`（如 `:2510,2533,2546`）。
- **当前行为**：点击 Replace Domain 后，在大列表/慢网下长时间只看到按钮变灰，没有 spinner/进度/阶段说明；用户可能认为无响应而重复导航；确认框出现前无反馈。
- **标准/共识/项目规范**：`impeccable-critique` §1 interactive state loading；Operate surface 零摩擦反馈。
- **用户影响**：误以为操作卡死，增加重复操作/离开页面风险。
- **建议修复**：
  1. 给按钮加 `loading={bulkBusy}`，并在批量栏显示“正在检查 N 个对象/写入 M 个对象”的进度或至少阶段文案。
  2. 预检后展示可确认摘要（当前 ConfirmDialog 在预检后打开，但预检期间缺少提示）；必要时用 `aria-live` 状态。
  3. 分批请求期间允许取消（在安全点中止后续写入并如实显示已写数量）。
  4. 失败/部分成功结果沿用 Alert 并保留 skipped 列表可见。
  5. 加慢网/大选择集测试。
- **验收与测试建议**：mock 每页 250 行 + 延迟 300ms，点击 Replace 后断言 spinner/aria-live 出现，完成后确认框/结果；无重复请求。
- **关联 issue/去重**：#538 批量执行反馈；无直接已知 Issue。
- **置信度**：高（静态）。

---

### F-ENTITY-19 非名称列长字符串无换行/省略保护（`[未验证]` 溢出风险）

- **页面/组件**：`MantineEntityList` 表格文本列（domains 的 error_note/dns_nameservers/notes、group 等）。
- **严重度**：**P3**（设计评审规则；需运行时长串 fixture 确认）。
- **代码证据**：
  - `MantineEntityList.css:6-27` 只针对 `.tc-name-cell`/`.tc-campaign-name` 提供 `min-width:0`/`overflow-wrap:anywhere`；注释称名称超长省略，但实际 `white-space: normal` + `overflow-wrap:anywhere` 会换行，不是 ellipsis。
  - `MantineEntityList.tsx:1754-1924` 列定义未给长文本列设置 `ellipsis`/`noWrap`；`styles.css` 的 `.tc-mantine-table` 桥接（`:561-568`）仅设置 `thead th` 的 nowrap，未给 `td` 设置 `overflow-wrap`。
  - Mantine DataTable 仅在列显式设置 `ellipsis` 时才给 td 加 `.mantine-datatable-ellipsis { overflow:hidden; text-overflow:ellipsis }`（`node_modules/mantine-datatable/dist/styles.layer.css`），默认不裁切/不强制断词。
- **当前行为**：长且无空格的域名错误信息、DNS nameserver 列表或 Notes 可能撑宽/溢出单元格，造成列重叠或更宽的横向滚动；名称列反而多行增高，与 CSS 注释的省略意图不一致（`[未验证]` 实际渲染）。
- **标准/共识/项目规范**：`gstack-design-review` Typography & String Wrapping；`docs/mobile-checklist.md` 表格响应式。
- **用户影响**：长错误/备注破坏表格可读性，移动端需更多横滑。
- **建议修复**：
  1. 给可预期的长文本列设置 `ellipsis: true` 并加 `title` 全文/展开方式；或统一 `.tc-mantine-table td { overflow-wrap:anywhere; }` 并定义最大行高。
  2. 明确名称列换行 vs 省略的产品选择，修正 CSS 注释/交互（hover title 已提供全文）。
  3. 对列宽自适应/拖拽后的文本裁切回归测试。
- **验收与测试建议**：用含 200+ 字符无空格错误/域名的 mock fixture，在 1440/390 与明暗主题截图，断言无相邻列重叠、无 document 横向溢出；检查 hover title。
- **关联 issue/去重**：设计评审清单；无直接已知 Issue。
- **置信度**：中（溢出需运行时几何验证 `[未验证]`）。

---

### F-ENTITY-20 表格内可点击计数/Group 链接未套 `.tc-link`，外观与普通文本无区别

- **页面/组件**：`MantineEntityList` 的 GroupFilterLink、Flows 计数、Networks Offers 计数、Landings Offers 计数链接。
- **严重度**：**P3**（可点击语义/设计一致性）。
- **代码证据**：
  - `MantineEntityList.tsx:235-238` `GroupFilterLink` `<Link to=...>{group}</Link>` 无 `className="tc-link"`；`:1855-1857` Flows 计数 `<Link>` 无类名；`:1886-1891` Networks offer_count `<Link>` 无类名；`:1895-1903` Landings offer_count `<Link>` 无类名。只有名称链接（`:1816`）和 `EntityRefLink.tsx:34-36` 使用 `tc-link`。
  - `web/src/styles.css:417-423` 仅定义 `.tc-link` 的颜色/下划线；Tailwind preflight（`node_modules/tailwindcss/preflight.css:92-95`）把 `a { color: inherit; text-decoration: inherit; }`，普通 `<Link>` 继承正文色且无下划线。
- **当前行为**：这些可点击的单元格链接在表格中看起来与纯文本一致（没有链接色/下划线/悬停反馈），用户难以发现可点击；CSS 对比度虽继承正文（不违背对比），但可发现性/一致性差。
- **标准/共识/项目规范**：`gstack-design-review` 可点击语义/一致性；`#677` 内联引用统一 Anchor 语义；WCAG 2.2 1.4.1/2.4.7（链接可感知/焦点）。
- **建议修复**：给所有表格内 `<Link>` 统一加 `.tc-link`（或改用 Mantine Anchor / `EntityRefLink` 语义），补齐 hover/focus-visible；保证深色主题 token；增加视觉/可访问名称测试。
- **验收与测试建议**：检查 computed color/text-decoration 与 hover 样式；键盘 Tab 到计数链接可见焦点；axe link-in-text-block（如适用）。
- **关联 issue/去重**：#677；#1535/#1195 视觉一致性相关。
- **置信度**：高（样式规则/JSX 静态）。

---

### F-ENTITY-21 MantineEntityList 绕过共享 TcDataTable/StatusBadge/MetricCell，违反表格原语单一入口契约

- **页面/组件**：`MantineEntityList` 整体表格渲染。
- **严重度**：**P3**（架构/维护性；间接造成 a11y/交互修复需双份）。
- **代码证据**：
  - `AGENTS.md:80` 架构不变量 9：「前端不得引入第二套状态/表格原语：表格用共享 `TcDataTable`，列顺序只有一个状态源」。
  - `MantineEntityList.tsx:27` 直接 `import { DataTable, type DataTableColumn, type DataTableSortStatus } from "mantine-datatable"`；`:2781-2820` 直接渲染 `<DataTable>`，未经过 `TcDataTable`；`TcDataTable.tsx` 注释自称共享表格原语（`:114-126`）。
  - `StatusBadge.tsx`、`MetricCell.tsx` 全仓无生产调用（仅 `lib/tc-components.test.ts` 与注释）；实体列表状态/指标渲染自行实现（`MantineEntityList.tsx:1860-1868`、`1920-1922`、`entityCellText` `:1575-1648`）。
  - 直接后果：F-ENTITY-10 的排序/选择语义修复、F-ENTITY-01 的触控尺寸、F-ENTITY-04/15 的视觉一致性需要在两个表格路径重复修改；`MantineEntityList` 与 `TcDataTable` 的列排序状态语义不同（前者始终服务端 asc/desc 循环，后者支持 none/asc/desc，见 `TcDataTable.tsx:103-112` vs `MantineEntityList.tsx:2795-2800`）。
- **当前行为**：存在两套表格实现与两套列状态/排序语义；共享 StatusBadge/MetricCell 未被旗舰实体列表使用，形成视觉/状态展示潜在漂移。
- **标准/共识/项目规范**：`AGENTS.md` §3.9；`#676`/`#1148` 共享渲染器目标；`#1195` 单体组件/架构债。
- **用户影响**：短期用户不直接感知，但后续触控/无障碍/主题修复容易只改一套，造成页面不一致与回归。
- **建议修复**：
  1. 让 `MantineEntityList` 的表格部分迁入/扩展 `TcDataTable`（支持服务端分页/排序、冻结首列、行选择、列宽/列显隐/面板），或反过来将 `TcDataTable` 作为外壳共享排序/选择/无障碍补丁。
  2. 实体列表状态列改用 `StatusBadge`（或统一状态渲染器），指标列改用 `MetricCell`/共享 formatter，确保 CSV 与单元格同口径。
  3. 合并服务端/客户端排序状态协议，明确 `none` 状态是否保留；统一列状态持久化键逻辑。
  4. 删除重复 CSS/逻辑后跑回归 e2e。
  5. 在 AGENTS 校验或代码评审中记录例外与迁移计划，避免长期双轨。
- **验收与测试建议**：迁移后跑 `campaigns-page.spec.ts`、`mantine-entities.spec.ts`、`mantine-offers.spec.ts`、`column-order.spec.ts`、`column-visibility-order.spec.ts`、`list-recovery.spec.ts` 全部实体列/排序/选择用例，覆盖至少一行的键盘/axe 断言。
- **关联 issue/去重**：#676/#1148/#881；#1195 单体组件；同批 F-CROSS-10（表格语义统一）可合并。
- **置信度**：高（导入/调用静态确定）。

---

### F-ENTITY-22 空态仅显示 “No data”，无清除筛选/创建等可行动引导

- **页面/组件**：`MantineEntityList` 空态。
- **严重度**：**P3**。
- **代码证据**：
  - `MantineEntityList.tsx:2808-2819` `emptyState` 只在非 loading/fetching/error 时显示 `<div data-testid="entity-empty"><Text>{L("No data")}</Text></div>`，`noRecordsText` 同样只有 `No data`；没有清除筛选/search/landing、没有创建入口、没有解释当前过滤条件。
  - 成功空数据（真实无对象）与过滤后无结果不区分；工具栏/批量栏在无数据时仍显示。
- **当前行为**：用户设置搜索/过滤/landing 条件后无结果，只看到 “No data”，不知道是过滤导致还是系统空；需要手动逐个清除条件（landing 还无控件，见 F-ENTITY-03）。
- **标准/共识/项目规范**：`impeccable-critique` §1 empty（可行动引导）；Operate surface 降低恢复成本；`acceptance-contract` 状态完整性。
- **用户影响**：增加困惑与恢复点击；尤其 landing 隐形过滤会让用户误以为数据丢失。
- **建议修复**：
  1. 区分「无对象」与「筛选无结果」；后者显示当前条件摘要与「清除筛选」按钮（清空 q/state/group/source/network/landing 等）。
  2. 无对象时提供 Create 入口（有写权时）或说明权限/数据为空原因。
  3. 保留 `data-testid=entity-empty`/`{name}-mantine-empty` 兼容 e2e；加 i18n key。
  4. 与错误态分离（error 时仍由 QueryErrorNotice 负责）。
  5. 补空态 e2e（筛选无结果/清空恢复）。
- **验收与测试建议**：mock 空结果与筛选空结果，断言引导文案/清除按钮出现并可恢复列表；`list-recovery.spec.ts` 扩展。
- **关联 issue/去重**：无直接已知 Issue；与 #677 过滤可用性相关。
- **置信度**：高。

---

### F-ENTITY-23 代码注释仍称 Assign/Replace/Report 保留 `window.confirm`，与实现相反

- **页面/组件**：`MantineEntityList.tsx` 注释；关联文档漂移。
- **严重度**：**P3**。
- **代码证据**：
  - `MantineEntityList.tsx:391-393` 注释：「批量 Delete 走 Mantine ConfirmDialog……Assign / Replace Domain / Report 按 brief「保留」维持 window.confirm。」；`:1208` 注释「Delete 的二次确认由打开的 ConfirmDialog 承担……状态/复制类直接调用端点」。
  - 实际实现：Assign `:1019-1030`、Replace Domain `:1188-1197`、Report `:1339-1349`、Delete `:1302-1319`、Group Delete `:1699-1715` 全部 `openConfirm()`，最终由 `:2757-2771` 渲染 `ConfirmDialog`；全仓源码检索 `window.confirm`/`globalThis.confirm` 无调用（仅注释，见 `web/src/components/MantineEntityList.tsx:391,393,1690,2756` 与 `e2e/entity-dirty-leave.spec.ts:8`）。
- **当前行为**：注释与代码相反，会误导后续评审/修复（也是 #1535 误判的来源）；无运行时影响。
- **标准/共识/项目规范**：`AGENTS.md` §9 文档与代码漂移纪律；干净注释/交接要求。
- **用户影响**：维护者可能按旧注释重新引入原生确认或误判缺陷；间接风险。
- **建议修复**：更新/删除过时注释，写明四种批量动作均走 `ConfirmDialog`；同步检查 docs/reviews 或 Issue 的旧断言；无需代码逻辑改动。
- **验收与测试建议**：代码审查 + grep 确认无 `window.confirm` 调用；可选增加 lint 规则禁止新增 `window.confirm`。
- **关联 issue/去重**：#1535（错误断言来源）；`e2e/entity-dirty-leave.spec.ts:8` 的类似历史说明也可更新。
- **置信度**：高。

---

## 三、已核实达标项（代码 + 既有测试覆盖；未在本机执行）

1. **`window.confirm` 已清零**：全仓源码检索无调用（仅注释）；实体列表 Assign/Replace Domain/Report/Delete/Group Delete 全部经 `MantineEntityList.tsx:1019-1030,1188-1197,1302-1319,1339-1349,1699-1715` → `ConfirmDialog`（`:2757-2771`）。`ConfirmDialog` 使用 `Modal`（`Modal.tsx:56-67`）具备 `trapFocus`、`returnFocus`、`closeOnEscape`、`lockScroll`、`zIndex=300+depth*10`；取消不触发请求的用例由 `campaigns-page.spec.ts:1148-1169` 覆盖。
2. **破坏性流程确认/取消**：Delete/Group Delete 文案含归档可恢复/占用说明（`MantineEntityList.tsx:1301-1319,1692-1716`），Confirm 使用 danger tone；批量 Assign/Replace/Report 均有确认（代码如上）。
3. **批量动作能力矩阵与部分失败处理**：仅 `supportsBulkState/Clone/Delete/Report/Group/ReplaceDomain` 渲染对应按钮（`:454-462,2503-2616`）；失败原因脱敏 `maskBulkReason`（`:990-994,1255-1259`）；Assign 的 unknown 对账独立持久（`:995-996,1033-1080,2693-2712`）；`runBulkGroupAssignment` 分片执行/代次校验（`:964-1012,1210-1275`）。
4. **选择状态与跨页选择**：选择代次 `makeSelectionEpoch` 保护旧响应（`:354-355,860-873,932-962`）；翻页保留选择、行列 `onSelectedRecordsChange` 合并/保留非当前页（`:2801-2807`）；全选匹配最多 5000 行（`:932-962,129`）；placeholder/防抖期间禁用操作（`:616,2802-2804`）；相关覆盖见 `campaigns-page.spec.ts:734-820`、`mantine-entities.spec.ts:592-605`、`mantine-offers.spec.ts:220-249`、`list-recovery.spec.ts`。
5. **分页正确性**：0-based URL、size 白名单/offset 预算、末页纠偏、翻页精准重查/预取（`MantineEntityList.tsx:301-310,731-790,2032-2058,2823-2912`）；Enter/Home/End 跳页与窄屏分页不越界由 `object-pagination.spec.ts:491-514` 覆盖；服务端分页参数由 `campaigns-page.spec.ts:241-257` 覆盖。
6. **URL 深链基础能力**：q/state/group/source/network/landing/page/size/sort/order/range/since/until/clicks/favourite 在刷新与 URL 直达时恢复（`MantineEntityList.tsx:302-310,476-503`；`campaign-list-state.ts:72-139`）；覆盖见 `campaigns-page.spec.ts:180-205`、`mantine-entities.spec.ts:506-606`、`audit-frontend.spec.ts:5-22`、`mantine-entities.spec.ts:609-680`（例外见 F-ENTITY-03：同路由 Link/历史/landing 清除/dns）。
7. **搜索/筛选并发保护**：`useDeferredValue` + `scopeActionable`（`:311-312,616`），URL 序列化相等才 replace（`:500-503`）；查询 key 原子依赖（`:553-592`）；placeholder 保护身份缓存（`:608-612`）；`list-recovery`、`campaigns-page` 覆盖重试保留过滤/页码/列状态。
8. **空/错/加载状态分离**：`listQ.isLoading` 文本（`:2411-2415`）；`QueryErrorNotice` 带 role=alert/重试/安全 reason（`QueryErrorNotice.tsx:28-55`），列表与指标错误分离（`:2416,2467-2472`）；错误/加载时 `emptyState` 隐藏（`:2808-2819`）；`list-recovery.spec.ts:51-77` 验证指标失败不影响列表且可单独重试。
9. **桌面吸顶表头 + 首列冻结**：`DataTable height` + `pinFirstColumn={!narrow}`（`:2788-2793`），首列 `data-pinned`（`:1798-1802`）；`campaigns-page.spec.ts:260-277` 断言滚动后保持位置；390px 不固定且页面无横向溢出由 `campaigns-page.spec.ts:537-552` 与 `design-system-audit.spec.ts:30-41` 覆盖（移动操作列问题见 F-ENTITY-16）。
10. **列状态持久化/列序**：`loadEntityColumnState`/`saveMantineColumnState`（`:356-383,466-472`）；隐藏列保留完整顺序、重置、宽度保存、默认 name 前置逻辑（`:357-382,877-917`）；列拖拽遮罩/点击抑制/Escape 取消、面板 Alt+方向键（`use-column-reorder.ts:112-157`）；覆盖见 `column-order.spec.ts`、`column-visibility-order.spec.ts`、`campaigns-page.spec.ts:367-478`（触摸冲突见 F-ENTITY-06）。
11. **导出与筛选同口径**：整表导出按当前筛选/排序、最多 5000 行、隐藏列不导出、记录导出历史、失败不下载（`MantineEntityList.tsx:1476-1511,1491-1505`）；行导出按可见列（`:1732-1751`）；测试 `campaigns-page.spec.ts:514-525`、`mantine-offers.spec.ts:220-231`、`mantine-entities.spec.ts:358-363,595-605`、`audit-frontend.spec.ts:125-153`（指标未就绪的缺口见 F-ENTITY-11）。
12. **主题 token 桥接与基础对比度**：`styles.css:546-568` 把 `--mantine-datatable-*` 桥接到 `--tc-*`；`a11y-contrast.spec.ts` 对 `/campaigns`、`/offers` 四主题 × 1440 做 axe color-contrast；`campaigns-page.spec.ts:622-642` 对实体页做 axe critical/serious 断言（但未在本机执行，且未覆盖打开浮层/移动端；对比度缺陷见 F-ENTITY-14）。
13. **中英文实体工具栏/批量栏基础翻译**：`zh-CN` 工具栏/表头/bulk 文案测试见 `campaigns-page.spec.ts:527-535,610-618`；locale 中 `ui.*` 与 `bulk.*` 键集 en/zh 对齐（本次抽查无缺 zh 的 `ui.*` 键，但缺 `ui.Replace Domain` 等新键，见 F-ENTITY-07/08）。
14. **状态渲染隔离语义**：Metrics 未就绪/失败显示 `—` 不冒充 0（`:1860-1868,1626-1627`），关联计数 `unavailable`/`denied` 三态明确（`:1832-1858,1873-1905`）；`#620`/`#486` 相关用例覆盖（见 `campaigns-page.spec.ts:685-733`、`list-recovery.spec.ts:211-260`）。
15. **Header ARIA 基础**：列触发按钮 `aria-expanded`/`aria-haspopup="dialog"`（`:2184-2188`），列面板 `role="dialog"`/`aria-label`（`:2210-2212`），日期按钮 `aria-expanded`（`:2131`），分页控件有标签（部分英文化见 F-ENTITY-08），Modal 焦点陷阱/返回（`Modal.tsx:64-67`）；未满足部分见 F-ENTITY-02/04/10。

---

## 四、审查缺口 / 未验证项（含验证步骤）

### A. 未运行运行时验证

本次严格只读，未启动 dev server、未运行 Playwright/axe、未做真机触摸。以下均基于源码与既有测试源码推断，标记 `[未验证]`：

1. **F-ENTITY-01**：375×812 / 390×844 下所有交互控件的实际 `boundingBox()`；Mantine scale 与浏览器 zoom 200% 后的实际 CSS px。验证：Playwright 遍历 `[data-testid="object-list-*"]` 可见 interactive 元素，输出 `{tag,testid,w,h}`，断言 min ≥44（移动）/记录桌面；在 200% zoom 下重复。
2. **F-ENTITY-02**：DateRange 打开后的 dropdown 实际 bbox、是否被页头/视口裁剪、document.scrollWidth；选择预设/自定义/取消后焦点落点。验证：Playwright 390/375 点击 `campaigns-date-range`，取 `getByRole("dialog").boundingBox()`、`documentElement.scrollWidth`、`document.activeElement`；按 Escape 后再取 activeElement；加截图（light/dark）。
3. **F-ENTITY-03**：同路由点击 Group 链接是否无效果+URL 被改回；浏览器 `goBack()/goForward()` 的列表状态；`/offers?landing=...` 清除可用性；`/domains?dns=...` 是否丢失。验证：带 mock API 的 Playwright 脚本，逐步记录 URL、请求参数和屏幕筛选值。
4. **F-ENTITY-04**：列面板 Tab 顺序、关闭后焦点、200% 缩放下 bbox、与 Modal 同时打开的叠层。验证：打开面板后连续 Tab 记录 activeElement，Esc 后记录；打开 ConfirmDialog 与面板检查 `elementFromPoint`/z-index；在 390/320 视口测量 `{name}-columns-panel`（注意不是 wrapper）。
5. **F-ENTITY-05**：自定义日期范围、zh 长日期、200% zoom 下工具栏是否溢出。验证：Playwright 375/390 设置自定义范围（mock 或直接 click 日历），读取 scrollWidth 与工具组 bbox；`page.setViewportSize` + CSS zoom emulate 200%。
6. **F-ENTITY-06**：真机/触摸模拟在 ColumnPicker 列表上竖向 swipe 是否滚动；表头横向 swipe 是否触发重排；6px resizer 可点性。验证：Playwright `page.touchscreen`/`dispatchEvent` pointer/touch，或 Chrome DevTools 真机；记录 scrollTop 与列顺序变化。
7. **F-ENTITY-14**：实际 computed color/contrast（focus ring、ColumnPicker not captured、CampaignLists error）与 axe 打开浮层后的结果。验证：`getComputedStyle` + axe（在 light/soft/dark/dark-hc 下打开 ColumnPicker 面板、Campaign Lists 错误态）。
8. **F-ENTITY-15**：Create/Import 按钮 computed height；批量 Delete computed color；`.tc-btn` 对 Mantine 的覆盖是否如静态推断。验证：`getComputedStyle` 或截图；若实际未覆盖，则降级为文档/清理项。
9. **F-ENTITY-19**：长串 mock fixture 在 1440/390 下是否重叠/溢出（`[未验证]`）。验证：mock 200+ 字符无空格 error_note/hostname，截图 + 比较相邻 cell box。
10. **F-ENTITY-17 产品决策**：Cloudflare detach 是否必须二次确认（技术上有风险，产品可能接受即时操作）。验证：向产品/维护者确认，并查 `mantine-domains.spec.ts` 现行预期。
11. **Tooltip disabled 行为**：`EntityNameActions` 的禁用复制链接 Tooltip 是否在禁用态还能展示原因（Mantine Tooltip 对 disabled button 需 wrapper）。验证：hover/focus 禁用 `row-link-*`，检查 tooltip；若不可见，应包 span 或提供可见说明。
12. **F-ENTITY-12 分片中断模拟**：bulk-state/clone/delete 返回 unknown 的 client 解析（`runBulkGroupAssignment`）是否与 Assign 一致，需运行时/单元补测。
13. **F-ENTITY-13 排序编辑**：实际点击 TcDataTable 排序后编辑规则是否确实改错行（需运行时验证）。验证：e2e Path 见条目。

### B. 现有自动化测试缺口（读源码确认）

1. `e2e/column-picker-responsive.spec.ts:30-54`：对实体列表选择 `page.getByTestId("column-picker-panel")`，而 `MantineEntityList` 中该 testid 在包住 fixed Paper 的**外层 wrapper div**（`MantineEntityList.tsx:2194`），真正可见面板 testid 是 `${name}-columns-panel`（`:2209`）。因此 bbox 断言测的是零/静态尺寸 wrapper，不能证明可见面板在 320/390/768 内。建议改为按路径选择 `${name}-columns-panel`（或其他真实面板）并断言宽度/位置/滚动。
2. `e2e/design-system-audit.spec.ts:6-41`：核心路由只含 `/`、`/campaigns`、`/offers`、`/reports/clicks`、`/trends`；实体只覆盖 campaigns/offers，不含 flows/landings/sources/networks/domains/groups；不打开日期浮层/列面板/确认框/批量栏，不覆盖 dark/hc/soft、375、200% zoom。
3. `e2e/a11y.spec.ts:11-34`：实体页仅 `/offers`，且只阻断 critical（不阻断 serious），不含实体列表卡片/面板。`a11y-contrast.spec.ts:44-49` 五页只含 `/campaigns`、`/offers`，1440 且不打开面板/对话框；均未在本地执行。
4. `e2e/mobile.spec.ts`：375 视口用例只测侧栏/全局搜索/设置页弹窗/主题按钮，且实体列表横向滚动用例 `test.skip`（`:44-57`）；未测实体列表工具栏触控、分页、批量、行操作、列面板。
5. 缺少针对：ConfirmDialog 取消文案（Close vs Cancel）/缺 locale 键；`aria-sort`/`scope`/行选 checkbox 本地化；DateRange 移动/焦点返回；同路由 Group 链接/后退前进；landing 过滤 chip/清除；dns 参数；导出指标 pending/error；非 Assign 批量 unknown；CF detach 确认；Touch swipe 列面板；长串换行；深色主题下批量动作危险色。
6. `a11y-contrast`/axe 测试未覆盖 ColumnPicker/CampaignLists 等共享组件在打开状态下的对比度；`check-ux-gates` 只扫描 TSX 显式 px 且新增行才报 ERROR（`check-ux-gates.mjs:73-137,187-222`），Mantine `size` token、CSS 内固定宽度、200% zoom、Mantine ActionIcon/Pagination/Checkbox 尺寸不会被它发现；`check-design-gates` 只拦新增 `.tc-*`/`fixed inset-0`（`check-design-gates.mjs:23-30`），不拦本次已存在的 `.tc-btn` 覆盖与 `fixed` 手写面板（后者只恰好不是 `inset-0`）。
7. E2E 执行状态：`e2e-report.yml:30-78` 确实在 PR 上异步跑 Playwright core 4 shard，但 `ci.yml`/合并/部署不等待它（`AGENTS.md:100`），因此 F-ENTITY-01/02/03 等视觉/交互回归不会阻塞合并；#1535 的「CI 无 e2e」已过时，但“验收非阻塞”仍成立。
8. 已知旧断言核验：#1535 的 `window.confirm` 项已不成立（本报告 F-ENTITY-23 注释为准）；#1195 F1 的 e2e 缺失历史结论应更新为「异步非阻塞报告存在」；#1526 的 `Modal` 修复已在 PR #1528 合入（本次复核 `Modal.tsx` 已具备 trap/return/lockScroll），但 `DateRange` 的 `withinPortal=false`/固定 680 仍未收口。

### C. 建议的运行时验证命令（只读/本地开发时）

```powershell
# 在已启动 dev:local / dev:remote 且服务可用的环境（按 AGENTS.md §2 约定）
npx --no-install playwright test e2e/mantine-entities.spec.ts e2e/mantine-offers.spec.ts e2e/mantine-domains.spec.ts e2e/campaigns-page.spec.ts e2e/column-order.spec.ts e2e/column-visibility-order.spec.ts e2e/column-picker-responsive.spec.ts e2e/object-pagination.spec.ts e2e/list-recovery.spec.ts --reporter=list
npx --no-install playwright test e2e/a11y.spec.ts e2e/a11y-contrast.spec.ts e2e/mobile.spec.ts e2e/design-system-audit.spec.ts --reporter=list
```

> 本次未执行上述命令；上述结果只作为后续修复的验收基线。修复后应至少补跑新增/改动的 e2e 与 `npm run lint`、`npm run typecheck`、相关 `vitest`（`web/src/lib/*column*`、`bulk-group`、`token-contrast`、`conditional-format`）。

---

**报告结束**。只写入了本文件；未修改任何源码、未创建/修改 Issue、未提交或推送任何 commit。
