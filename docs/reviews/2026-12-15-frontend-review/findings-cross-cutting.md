# 跨页面横向维度评审：设计体系 / 响应式 / 无障碍 / i18n / 浮层 / 审计资产

- **评审日期**：2026-12-15
- **工作区**：`D:/suyee/affiliate/track/.agents/worktrees/keitaro-dense-toolbar`
- **代码基线**：`origin/main` = `1602dc269020f7fd260f8f7fb57db0b16778d223`（Merge PR #1534）；worktree HEAD = `3eafaa4928b920ba7b025c6f360a384fcb2319c2`（`fix/keitaro-dense-toolbar`）。已核对 `git diff --stat <HEAD> <origin/main>` 为空，两者树内容一致。
- **评审范围**：全局样式与 token、Mantine 主题、浮层底座、响应式/移动端、无障碍/键盘、i18n、跨页面表格与列选择器、设计/UX 门禁脚本、e2e 审计资产、CI/e2e workflow、相关文档。
- **审查框架**：`gstack-design-review`（1440×900、1280×800、390×844、375×812；light/soft/dark/dark-hc；布局/溢出/换行/对比度/表格密度/浮层裁剪）+ `impeccable-critique`（状态完整性；Portal/裁剪；URL 状态；破坏性流程；桌面键盘/移动触控）。
- **方法**：只读代码审查 + 静态扫描（grep/read/只读 Node 脚本）+ 只读命令验证（Playwright `--list`、门禁脚本针对 PR #1533 base 的本地重放、token 对比度计算）。**未修改任何源码，未运行浏览器页面，未访问远端 CI 日志。**
- **证据口径**：下文 `file:line` 均指上述 worktree 内容；对比度按 WCAG 2.x sRGB 公式计算。

---

## 一、总览

### 覆盖范围

- 已读：`AGENTS.md`、`docs/mobile-checklist.md`、`docs/acceptance-contract.md`、`docs/industry-benchmark.md`、`docs/design-interaction-cloudflare-review-plan-2026-12-02.md`、`docs/frontend-stack-adr-2026-11-24.md`、`docs/e2e-strategy.md`、`docs/frontend-plan.md`（相关段落）。
- 已读代码：`web/src/styles.css`、`web/src/lib/theme.ts`、`token-contrast.ts`、`display-timezone.ts`、`calendar.ts`、`report.ts`（格式化部分）、`dialog-layer.ts`、`TcMantineProvider.tsx`、`AppShell.tsx`、`Modal.tsx`、`EntityModal.tsx`、`HeaderMenu.tsx`、`HelpTip.tsx`、`NotificationMenu.tsx`、`ColumnPicker.tsx`、`DashboardPreferences.tsx`、`ConfirmDialog.tsx`、`DateRange.tsx`、`MantineLogTable.tsx`、`ReportGrid.tsx`、`TcDataTable.tsx`、`MantinePager.tsx`、主要页面/设置页（ClickLog、ConversionLog、CreateReport、EntityEditor、Trends、Archive、Logs、S2SLogs、ExportedReports、Settings*、GeoDbs、ConversionTypes、BotSettings、MainSettings、SettingsShell、SettingsPage 等）。
- 已读门禁/测试：`ops/scripts/dev/check-design-gates.mjs`、`check-ux-gates.mjs` 及测试；`e2e/a11y.spec.ts`、`a11y-contrast.spec.ts`、`mobile.spec.ts`、`keyboard.spec.ts`、`design-system-audit.spec.ts`、`audit-frontend.spec.ts`、`shell.spec.ts`、`shell-keyboard.spec.ts`、`i18n.spec.ts`、`i18n-zh-smoke.spec.ts`、`theme.spec.ts`、`overlay-contract.spec.ts`、`settings-responsive.spec.ts`、`column-picker-responsive.spec.ts`、`entity-modal-short-height.spec.ts`、`trends-toolbar.spec.ts` 等；`.github/workflows/ci.yml`、`e2e-report.yml`、`playwright.config.ts`。

### 确定结论

1. **基础设计体系已经存在且在多处达标**：5 档主题 × 3 accent + 首帧主题脚本、Mantine 9 主题桥接、`Modal` 统一原语、`dialog-layer` Escape/焦点栈、skip link、`lang` 同步、i18n 双语包（各 667 key，无缺失键）、reduced-motion 规则，以及 axe/contrast/theme/mobile/keyboard 等测试资产都已建设。
2. **最大的系统性风险不是“没有测试”，而是“测试与门禁未接入执行路径”**：跨页面审计 spec 全部属于 `peripheral`，`e2e-report.yml` 只跑 `core`；`mobile.spec.ts` 至少 2 个核心用例 `test.skip`；`docs/mobile-checklist.md` 仍把它们写成“自动化已覆盖”。详见 F-CROSS-01、F-CROSS-09。
3. **设计/UX 静态门禁在 CI 中大概率 fail-open，且 PR #1533 的本地重放证明若 base 可解析则会被阻断**：`check-design-gates.mjs --base 4ca9d35a` 退出 1（11 处），`check-ux-gates.mjs --base 4ca9d35a` 退出 1（5 处新增 ERROR）；但当前 main 已包含 #1533。结合 `ci.yml` 的浅克隆与脚本自述“浅克隆跳过”，说明 CI quality 未实际执行差异门禁（或执行时未解析到 base）。详见 F-CROSS-09。
4. **颜色 token 的对比度仍有确定性缺口**：默认蓝色焦点环在 light/soft 下仅 2.21:1/1.88:1；`.tc-btn-danger` 文本在 danger-bg 上 3.50:1；Mantine 默认 filled 按钮白字在 accent/red 上约 3.45:1/3.28:1。相关单元测试只断言 `ACCENT_VALUES`，没有读取实际 CSS 焦点环，也没有覆盖 Mantine filled/danger 组合。详见 F-CROSS-02、F-CROSS-03。
5. **移动端工具栏的 30px 高度确实存在**（ClickLog/ConversionLog/ExportedReports/LogQuickFilterBar），且由 PR #1533 引入；项目门禁口径为 36px、移动清单口径 40/44px。静态门禁因为逐行正则无法识别多行 JSX 的 `<button` 与 `className` 分离，漏掉了这些按钮。详见 F-CROSS-04。
6. **i18n 只完成了“壳层 + 部分页面”**：核心日志/导出/设置/监控/编辑器组件仍有大量硬编码英文或中文；静态扫描到 114 行字面量 `aria-label`、204 行字面量 `title/placeholder/aria-label`、62 个 TSX 文件存在直接英文 JSX 文本节点；另有 68 个不透明 `_N` key。`t("_24")` 能解析为 `Close/关闭`，不是缺翻译，但仍是不透明 key。详见 F-CROSS-06。
7. **设置页未保存修改无拦截**：`SettingsShell` 没有 route blocker/beforeunload，只有 EntityEditor 有 `SingleLeaveBlocker`；切换 Settings 子路由会静默丢弃草稿。详见 F-CROSS-07。
8. **浮层系统存在“多层实现 + 硬编码 z-index + 未入栈浮层”的碎片化**：DateRange 使用 `withinPortal={false}` 且固定 680px；HelpTip 不在 dialog 栈，Escape 会先触发下层 Modal；TcDataTable 的列菜单 `withinPortal={false}`；EntityModal `lockScroll={false}`；MantineEntityList 列面板固定 `zIndex:1000`。详见 F-CROSS-05、F-CROSS-11。
9. **表格语义不统一**：`ReportGrid` 已有 `scope="col"` + `aria-sort`；但 `MantineLogTable` 的 `customAttributes` 不是 mantine-datatable 当前 API（类型只定义 `customCellAttributes`），运行时不会输出 `aria-sort`，也没有 `scope`；`TcDataTable` 同样没有 header scope/aria-sort；SettingsAudit 等原始 `Table` 也无 `scope`/caption。详见 F-CROSS-10。
10. **日期格式/时区只收敛了一部分**：`fmtDateTime` 按 `reportTimezone` 格式化为固定 `YYYY-MM-DD HH:mm:ss`；但 Archive、ExportedReports、SettingsAudit、Branding、ApiKeys 使用浏览器本地 `toLocaleString()`；自定义时间区间仍固定 UTC+8（MainSettings 自身也把这一点显示为 caveat）。详见 F-CROSS-13。

### 未验证项（简表）

- 未运行浏览器，因此所有“视觉溢出/浮层裁剪/虚拟键盘/真实焦点顺序”结论均标注为代码确定风险或 `[未验证]`；验证步骤见最后一节。
- 未读取远端 PR #1533 的 CI job 日志；只做了本地 base 重放。远端实际 quality 结果需 `gh run view` 复核。
- #1526 中“GeoDbs/ConversionTypes”“DashboardPreferences”的旧 issue 原文未随任务提供；本报告核实的是当前代码状态，并明确标注无法比对原断言措辞。
- 未执行 peripheral e2e（881 tests/87 files），因此 axe 当前是“全绿”还是“已知红”未在本会话实测；`a11y*.spec.ts` 文件头注释中的 2026-12-10 缺陷列表已明显部分过期（见“已核实达标项”）。

---

## 二、旧断言核实表

> 结论口径：**成立 / 部分成立 / 不成立 / 已修复 / 仍存在 / [未验证]**。表中“证据”均指当前代码。

### #1535

| 旧断言 | 当前结论 | 证据 | 建议 |
|---|---|---|---|
| 移动端工具栏全端 30px | **部分成立**：日志/导出/快捷筛选为 30px；并非“全端”（共享 `.tc-btn` 36.8px、`.tc-seg` 34.8px、Mantine `sm` 约 36px） | `ClickLog.tsx:301,313`；`ConversionLog.tsx:295,307`；`ExportedReports.tsx:178,181`；`LogQuickFilterBar.tsx:128`；`styles.css:298-303`（36.8px）；`styles.css:395-405`（min-height 34.8px） | 将 30px 控件统一抬到项目 36px 下限，移动端 ≥40/44px；见 F-CROSS-04 |
| EntityModal lockScroll/closeOnEscape | **仍存在**：`lockScroll={false}`、`closeOnEscape={false}` | `EntityModal.tsx:60-61`；Escape 由 `EntityEditor.tsx:1354-1377` 的 `useDialogLayer`/window handler 承担 | 明确设计意图；若作为独立 Modal 复用时至少补 body scroll lock；见 F-CROSS-11 |
| window.confirm 仍存在 | **不成立（已消除）**：运行时代码无 `confirm()` 调用，仅注释保留 `window.confirm` 字样；全仓删除/破坏性流程已使用 `ConfirmDialog` | grep 结果无运行时 `confirm(`；`ConfirmDialog.tsx:18-52`；`MantineEntityList.tsx:391-393,1690,2756` 仅注释 | 更新旧文档/测试注释，避免误导 |
| ReportGrid/MantineLogTable aria-sort/scope | **部分修复**：ReportGrid 已加 `scope="col"` + `aria-sort`；MantineLogTable 的 `customAttributes` 不受支持，`aria-sort` 不渲染且无 `scope`；TcDataTable 也无 | `ReportGrid.tsx:180-186`；`MantineLogTable.tsx:108-112`；`node_modules/mantine-datatable/dist/index.d.ts:154` 仅有 `customCellAttributes`；库内无 `aria-sort/scope` | 统一表头语义并加渲染断言；见 F-CROSS-10 |
| e2e “空转” | **成立（效果层）**：跨页面审计 spec 全部在 peripheral，e2e-report 只跑 core；mobile.spec 2 个核心用例 skip；CI 中 e2e 非阻塞 | `playwright.config.ts:18-44,49-56,117-130`；`e2e-report.yml:67-68`；`ci.yml:266-292`；`mobile.spec.ts:16,45`；命令结果：core 180 tests/25 files，peripheral 881 tests/87 files | 见 F-CROSS-01；不改“非阻塞”政策，至少让审计集在异步报告里真实执行并置顶展示 |
| 列选择器 fixed/z-index 1000 | **部分成立**：旗舰实体表 `MantineEntityList` 仍用 `position: fixed; zIndex: 1000`；共享 `ColumnPicker` 已改为 absolute z-30 并做视口夹取 | `MantineEntityList.tsx:2194-2207`；`ColumnPicker.tsx:86-92` | 统一列选择器实现与层级；见 F-CROSS-11 |
| DashboardPreferences | **footer 已具备**（`Modal` footer 独立于滚动区、flex-wrap）；但组件仍全英文硬编码且关闭不确认未保存草稿 | `Modal.tsx:25-34`；`DashboardPreferences.tsx:60-84`（title/Metrics/Cancel/Apply 等英文） | 补 i18n 与 dirty 提示；见 F-CROSS-06、F-CROSS-07 |
| Delete statistics | **仍是占位**：菜单动作打开说明 Modal，只有 OK；但文案明确“有意禁用，不开放删除端点”，不是隐藏缺陷 | `AppShell.tsx:111,573-587`；`en-US.json:544` / `zh-CN.json:544`；`AppShell.tsx:583` | 保留说明或改为只读入口；不建议恢复删除能力，除非产品明确要求 |
| ariaLabel 硬编码中文、t("_24") | **部分成立**：`ariaLabel="时间范围"`、`ariaLabel="Create Flow"`、`aria-label="Close"`、PostbackModal 多处中文 aria；`t("_24")` 的 key 存在（`Close/关闭`），但 68 个 `_N` 不透明 key 仍在（15 处非测试源码引用） | `DateRange.tsx:63`；`MantineEntityList.tsx:2138`；`EntityEditor.tsx:3202,3209`；`PostbackModal.tsx:29,38,135,151`；`en-US.json:25`；`zh-CN.json:25`；`Modal.tsx:67`；`ConfirmDialog.tsx:39` | 语义化 key 迁移 + 全量 aria 文案翻译；见 F-CROSS-06 |

### #1526

| 旧断言 | 当前结论 | 证据 | 建议 |
|---|---|---|---|
| Modal 滚动/焦点锁 | **基本修复**：Mantine Modal + 内容区独立滚动/footer 外置 + `trapFocus`/`returnFocus` + dialog-layer；嵌套时 `lockScroll` 仅深度 1 | `Modal.tsx:18-34,56-73`；`dialog-layer.ts:52-112`；`overlay-contract.spec.ts:96-138` | 保留；补移动端虚拟键盘/嵌套 lockScroll 回归 |
| EntityModal 宽度/trapFocus | **修复宽度/trap**：size 800/840，`max-w-full`、`maxHeight calc(100dvh - 1rem)`、`trapFocus`/`returnFocus`；`lockScroll`/escape 仍未开 | `EntityModal.tsx:50-79`；`entity-modal-short-height.spec.ts:64-137` | 见 F-CROSS-11 |
| CreateReport chip 浮层 | **已修复**：Mantine Popover 使用 portal、zIndex 350、flip/shift、maxWidth `calc(100vw - 24px)` | `CreateReport.tsx:725-759` | 保持；可补无障碍名称与 Escape 栈一致性 |
| DashboardPreferences footer | **已修复**（footer 存在且不随滚动丢失） | `DashboardPreferences.tsx:66-84`；`Modal.tsx:25-34` | 补 i18n/dirty |
| SettingsShell 未保存拦截 | **仍存在**：无 route blocker / beforeunload；仅 EntityEditor 有 blocker | `SettingsShell.tsx:16,59-70,80`；`SettingsPage.tsx:105-174`；全仓 blocker 仅 `EntityEditor.tsx:905-906` 及 entity 测试 | 见 F-CROSS-07 |
| MainSettings 焦点环 | **仍存在**：输入框 `outline-none`，外层无 focus-within 替代 | `MainSettings.tsx:72-82` | 见 F-CROSS-08 |
| BotSettings textarea 表面色 | **仍存在（token 缺失）**：textarea 无 `bg-[var(--tc-surface)]`/`text-[var(--tc-text)]`，依赖 UA color-scheme；同卡片 input 已显式使用表面 token | `BotSettings.tsx:49-55,57-60` | 补 token 类；见 F-CROSS-16 |
| Archive/Logs/S2SLogs Tab URL | **仍存在**：三页 tab/view 均为组件 state，不读写 URL | `Archive.tsx:42,121-137`；`Logs.tsx:146,464-488`；`S2SLogs.tsx:57,78-105` | 见 F-CROSS-15 |
| Archive 移动端 Tab | **已修复/可接受**：tabs 容器改为 `flex flex-wrap`，9 个 tab 会换行；Logs 则使用 `overflow-x-auto` | `Archive.tsx:121-138`；`Logs.tsx:464-488` | 加 320/390 截图/溢出断言 |
| GeoDbs/ConversionTypes | **当前代码有功能与 TcDataTable，但未证明整页移动布局**：GeoDbs 用 Mantine Tabs + `overflow-x-auto` 包 TcDataTable；ConversionTypes 用 `Modal width={500}` + TcDataTable；mobile.spec 只验证 conversion-types 弹窗宽度，无 GeoDbs/ConversionTypes 390 整页溢出用例 | `GeoDbs.tsx:247-252,289-299`；`ConversionTypes.tsx:100-108,191-214`；`mobile.spec.ts:59-74`；`settings-responsive.spec.ts:5-9`（仅 main/system/branding） | 补两个页面 390/320 布局验收；原 #1526 断言原文未随任务提供，无法逐字比对 |
| EntityEditor disabled 占位按钮 | **仍存在**：`Short link` ActionIcon 永远 disabled | `EntityEditor.tsx:2819` | 移除或改为明确“尚未支持”的只读提示；见 F-CROSS-17 |
| .tc-seg 折行 | **已修复**：CSS 允许换行；Trends 还加 `max-sm:w-full max-sm:flex-wrap` | `styles.css:388-416`；`Trends.tsx:398-416` | 可补多行时首尾 border-radius 细节；非阻断 |

### #1195

| 维度 | 当前结论 | 证据/缺口 |
|---|---|---|
| a11y | **已有资产但未进入 CI**：`a11y.spec.ts` 阻断 critical+serious，12 页；但属于 peripheral，e2e-report 不执行 | `a11y.spec.ts:37-103`（尤其 98-103）；`playwright.config.ts:18-44`；`e2e-report.yml:68` |
| contrast | **已有 4 主题 × 5 页 axe + token 单测，但仍存在 token 缺口且不跑 CI**：focus ring、Mantine filled、danger-accent 未覆盖；a11y-contrast 仍只在 peripheral | `a11y-contrast.spec.ts:218-236`；`token-contrast.test.ts:42-94`；`styles.css:119,110-112,362-366` |
| mobile | **有多套 spec，但覆盖被 skip 与 peripheral 削弱**：mobile.spec 375×667 且 2 skip；design-system-audit 390/1280；settings-responsive 390；均非阻塞/非 CI | `mobile.spec.ts:5-6,16,45`；`design-system-audit.spec.ts:14-53`；`settings-responsive.spec.ts:92-152` |
| i18n | **基础设施完成，内容未完成**：动态加载 zh、LanguageSwitcher、`lang` 同步、双包 667 key 完整；但硬编码文案/aria 大量残留 | `i18n.ts:10-75`；`LanguageSwitcher.tsx:1-42`；`en-US.json`/`zh-CN.json` 各 667 key；静态扫描见 F-CROSS-06 |
| 主题 | **5 档/3 accent 框架完成，局部 token 与单测口径不一致**：`theme.ts` 与 `styles.css` 对 blue light `focusRing` 不一致；Mantine 默认 filled 色未映射为 AA 语义色 | `styles.css:119,231-252`；`theme.ts:117-129`；`TcMantineProvider.tsx:45-70`；`theme-spec` 覆盖切换但未覆盖 token 对比 |
| 日期格式 | **报表路径完成，其他路径不一致**：`fmtDateTime` 按 reportTimezone，固定格式；Archive/导出/审计/品牌/API Key 仍用浏览器本地 `toLocaleString`；自定义区间仍 UTC+8 | `report.ts:892-914`；`Archive.tsx:35-38`；`ExportedReports.tsx:18-21`；`SettingsAudit.tsx:11-14`；`calendar.ts:5,24-53`；`MainSettings.tsx:156-158` |

---

## 三、Findings

### F-CROSS-01 — 跨页面 a11y/主题/移动/i18n 审计 spec 不在任何自动执行路径，mobile.spec 关键用例跳过

- **范围/组件**：`e2e/a11y.spec.ts`、`a11y-contrast.spec.ts`、`mobile.spec.ts`、`keyboard.spec.ts`、`design-system-audit.spec.ts`、`theme.spec.ts`、`i18n.spec.ts`、`shell*.spec.ts`、`settings-responsive.spec.ts`、`column-picker-responsive.spec.ts`、`entity-modal-short-height.spec.ts`；`playwright.config.ts`、`.github/workflows/e2e-report.yml`、`docs/mobile-checklist.md`
- **严重度**：**P1**
- **代码证据**：
  - `playwright.config.ts:18-44` 的 `CORE_SPECS` 白名单不含任何跨页面审计 spec；`:49-56` 在 CI/REMOTE 下还需排除 `parity/visual.spec.ts`、`parity/states.spec.ts`；`:117-130` 将其余全部归为 peripheral。
  - `e2e-report.yml:67-68` 只执行 `npx playwright test --project=core`；`:3-8` 明确非阻塞。
  - `ci.yml:266-292` 的 `ci-summary` 不依赖 e2e；`:291` 写明结果仅参考。
  - `mobile.spec.ts:16` 跳过“sidebar hidden by default, toggle shows it”，`:45` 跳过“campaign list table should allow horizontal scroll”；`:76-102` 只检查侧栏首个链接与主题按钮 ≥40px。
  - `docs/mobile-checklist.md:5-11` 仍将“侧栏滑出/遮罩关闭、表格横滚、触摸目标 ≥40px”列为自动化已覆盖。
  - 实测只读命令：`playwright test --list --project=core` = 180 tests / 25 files；`--project=peripheral` = 881 tests / 87 files；core 中无 a11y/theme/mobile/keyboard/design-system/i18n 审计 spec。
- **当前行为**：任何跨页面无障碍、对比度、移动端、键盘、i18n、主题回归都不会在 PR 上形成自动结果；即便异步 `e2e-report` 成功，也只覆盖业务 core 测试。`docs/mobile-checklist.md` 对覆盖面的描述与测试事实相反。
- **标准/共识/项目规范**：WCAG 2.2 AA（键盘、焦点、对比度、重排）需要回归证据；`docs/acceptance-contract.md:100-102` 要求“严重/阻塞交互缺陷=0、自动扫描零 serious/critical 不能替代人工”；项目规范要求“文档→代码回核”（AGENTS §9）。
- **用户影响**：移动端触控、深色对比度、浮层键盘、中文界面等回归可以在没有告警的情况下进入生产；审计人员/后续代理会被“已覆盖”的文档误导。
- **建议修复**：
  1. 不改变用户已定的“e2e 非阻塞”政策，但在 `e2e-report.yml` 增加独立的 `audit` project/步骤（或单列 job）运行 a11y/contrast/theme/mobile/keyboard/design-system/i18n/overlay/settings-responsive/column-picker-responsive/trends-toolbar/entity-modal-short-height；结果写入 job summary 与 PR comment，失败可见但非阻断。
  2. 取消 `mobile.spec.ts:16,45` 的 skip，用真实状态断言替代 TODO；至少覆盖侧栏开合、非空表格横滚、移动端 44/36px 触控。
  3. 在 `docs/mobile-checklist.md` 修正“自动化已覆盖”清单，并标注手工项状态/日期/审查人。
  4. 把当前 peripheral 覆盖清单与缺口写入 `docs/e2e-strategy.md`，每次增减 CORE/audit 白名单同步文档。
  5. 验收时用 `--project=audit`（或新 project 名）产出记录；PR comment 中必须区分 core 与 audit。
- **验收与测试建议**：新增 `e2e-report.yml` job 输出 audit 结果；`mobile.spec.ts` 无 skip；在 `docs/mobile-checklist.md` 中所有“已覆盖”项能指向具体 spec 行号；本地 `npx playwright test --project=peripheral --grep "a11y|theme|mobile|keyboard|i18n|design"` 有明确退出码记录。
- **关联 issue/去重**：#1535（e2e 空转）、#1195（a11y/mobile 覆盖）、本报告 F-CROSS-09（CI 门禁 fail-open）。
- **置信度**：高（代码与只读 list 命令已证实；远端 CI 是否曾跑过 audit 不影响当前配置结论）。

---

### F-CROSS-02 — 默认蓝色焦点环在浅色/柔和档仅 2.21:1 / 1.88:1，且 CSS 与 theme.ts 双源不一致

- **范围/组件**：全局 `:focus-visible`、accent 主题、`token-contrast` / `conditional-format` 测试
- **严重度**：**P1**
- **代码证据**：
  - `styles.css:293-296`：全局 `:focus-visible { outline: 2px solid var(--tc-focus-ring); }`。
  - `styles.css:119`：`--tc-focus-ring: var(--base-blue-300)` = `#64b5f6`；`:136-168` dark 块未覆盖；`:174-190` soft 块未覆盖。
  - `theme.ts:119`：`ACCENT_VALUES.blue.light.focusRing = "#1e88e5"`，与 CSS 实际值 `#64b5f6` 不一致（注释称 CSS 与其同步）。
  - 计算（WCAG 公式）：`#64b5f6` on `#ffffff` = **2.21:1**；on soft bg `#ececef` = **1.88:1**；on soft surface `#f7f7f9` = **2.07:1**。`#1e88e5` on white = 3.68:1。
  - `conditional-format.test.ts:175-203` 只读取 `ACCENT_VALUES` 做断言，不读取 CSS 的 `--tc-focus-ring`；`token-contrast.test.ts:42-94` 只断言 link/muted/primary/topbar，没有 focus ring。
- **当前行为**：默认蓝色主色下，键盘焦点框在浅色和柔和主题上几乎不可见；测试因拿 `theme.ts` 的期望值而通过，实际运行时 CSS token 不达标。绿色/紫色 accent 在浅色下分别约 3.39/4.23:1，达标。
- **标准/共识/项目规范**：WCAG 2.2 SC 1.4.11 非文本对比 ≥3:1、SC 2.4.7 Focus Visible；项目注释自述“focus-ring 图形 ≥3:1”（`styles.css:53-56`）。
- **用户影响**：键盘用户无法可靠判断焦点位置；低视力用户尤其受影响。错误测试还会掩盖后续回退。
- **建议修复**：
  1. 选定焦点环单一真源：把 light/soft 的 `--tc-focus-ring` 调到对 `--tc-surface` 和 `--tc-bg` 均 ≥3:1 的颜色（例如蓝色 `#1e88e5` 或更深），并同步 `theme.ts:119`。
  2. 给 `token-contrast.test.ts` 增加 4 主题 × 3 accent 的 `--tc-focus-ring` 对 `--tc-surface` / `--tc-bg` 断言；`theme-single-source.test.ts` 增加 focus/link 与 ACCENT_VALUES 的等值断言。
  3. 将负例写进测试：`#64b5f6 on #ffffff` 必须 <3（防止退回）。
  4. 检查所有覆盖 `outline: none` 的组件（见 F-CROSS-08），确保它们仍产生 ≥3:1 的可见焦点替代。
  5. 在 axe/e2e 中增加一个明确聚焦后计算 `outline-color` 的用例（light/soft blue accent），或至少单测+人工验证。
- **验收与测试建议**：`vitest` token 矩阵全绿；`--tc-focus-ring` 在 light/soft 默认 blue 下对比度 ≥3；e2e 聚焦任意按钮计算 outline 颜色/宽度；`theme-single-source.test.ts` 不再只检查 accent 圆点。
- **关联 issue/去重**：#1195（contrast/a11y）、本报告 F-CROSS-08、F-CROSS-09。
- **置信度**：高（代码与计算确定）。

---

### F-CROSS-03 — 主题状态/动作色覆盖不完整：Mantine 默认 filled 与 `--tc-danger-accent` 文本低于 4.5:1

- **范围/组件**：`TcMantineProvider.tsx`、`mantine-theme.ts`、Mantine Button/Alert/Notifications、`ConfirmDialog`、`S2SLogs`、`.tc-btn-danger`、Archive/Logs 删除文本
- **严重度**：**P1**
- **代码证据**：
  - `TcMantineProvider.tsx:45-70` 只映射 body/text/dimmed/anchor/border 与 `--mantine-primary-color-filled: var(--tc-accent)`，未映射 filled 按钮的前景/contrast 或 red palette；`mantine-theme.ts:33-48` 只在 `variant === "action-primary"` 时使用 `--tc-on-success` 深色前景。
  - Mantine 默认 `autoContrast: false`（`node_modules/@mantine/core/.../default-theme.mjs:19`），filled 变体使用白字；默认 red[6] `#fa5252`、blue[6] `#228be6`（`default-colors.mjs:27-38,87-98`）。
  - 计算：白字 on `--tc-accent` 浅色蓝 `#1d94c4` = **3.45:1**；白字 on Mantine red `#fa5252` = **3.28:1**。`a11y-contrast.spec.ts:38-40` 的注释本身记录了“默认 Mantine filled 主色白字 on #1d94c4 = 3.45”的历史缺陷。
  - `ConfirmDialog.tsx:41-48`：danger 使用 `<Button color="red">` 默认 filled；`S2SLogs.tsx:88-105` 选中态使用 `variant="filled"`；`toast.ts:12-16` 使用 green/red/blue 默认 Mantine 色。
  - `styles.css:110-112`：`--tc-danger-accent: var(--base-pink-500)` = `#e24b71`；`.tc-btn-danger`（`:362-366`）文字用 danger-accent、底为 danger-bg `#fef2f2`；Archive 删除永久按钮 `Archive.tsx:195-203` 用 `text-[var(--tc-danger-accent)]`。计算：`#e24b71` on `#ffffff` = **3.83:1**；on `#fef2f2` = **3.50:1**。
- **当前行为**：部分 Mantine filled 按钮（确认对话框的危险操作、S2S 选中视图等）以及 `.tc-btn-danger`/删除文本在浅色和柔和主题上不满足 WCAG AA 普通文本 4.5:1；现有 axe/contrast 用例没有覆盖这些元素/组合。
- **标准/共识/项目规范**：WCAG 2.2 SC 1.4.3（正常文本 ≥4.5:1）、SC 1.4.11（UI 状态）；项目自身 `docs/design-interaction-cloudflare-review-plan-2026-12-02.md` V-01 和 `a11y-contrast.spec.ts` 记录过同类问题。
- **用户影响**：危险确认、删除操作、日志视图切换在浅色主题下对比不足，低视力用户可能误读或漏看；视觉上 Mantine 默认红/蓝与 `--tc-*` 状态色也不一致。
- **建议修复**：
  1. 在 Mantine theme 中显式覆盖 primary/danger/red/green/blue 的 filled palette 和文字对比（或定义 `autoContrast` + 受控的 `--mantine-*-contrast`），让 filled 按钮用 `--tc-on-success` 类深前景或达到 ≥4.5 的色阶。
  2. 将 `ConfirmDialog` 危险按钮改为 token 化 `.tc-btn-danger`（或 `variant="action-danger"`），并保持 busy/disabled 状态。
  3. 把 light/soft `--tc-danger-accent` 调深到对 `--tc-surface` 与 `--tc-danger-bg` 均 ≥4.5（例如更深的红/粉），并同步 dark/dark-hc 的测试。
  4. 统一 `Notifications` 的 `color` 为受控语义色或扩展到 Mantine palette，并在 `toast.ts` 层做对比度验证。
  5. 在 `token-contrast.test.ts` 增加 danger 文本、Mantine filled 组合；在 `a11y-contrast.spec.ts` 增加 ConfirmDialog / S2SLogs 页面。
- **验收与测试建议**：单测断言所有 `*.tc-btn-danger` 文本、`--tc-danger-accent`、Mantine filled 色对对应背景 ≥4.5；axe/e2e 对 Archive/Logs/ConfirmDialog/S2SLogs 四主题扫描 0 serious/critical。
- **关联 issue/去重**：#1195（contrast）、#1526（theme/overlay 相关）、F-CROSS-02。
- **置信度**：高（颜色值与 Mantine 默认逻辑可复现；未运行浏览器验证 Mantine 实际 var 解析，但 test 注释已给出 3.45 实测）。

---

### F-CROSS-04 — 日志/导出/快捷筛选工具栏控件固定 30px，低于项目 36px 门禁与移动 44px 目标；静态门禁因逐行扫描漏检

- **范围/组件**：ClickLog、ConversionLog、ExportedReports、LogQuickFilterBar；`check-ux-gates.mjs`
- **严重度**：**P1**
- **代码证据**：
  - `ClickLog.tsx:299-301`（Filters 按钮 `h-[30px]`）、`:308-313`（搜索框 `h-[30px]`）；`ConversionLog.tsx:293-295`、`:302-307`；`ExportedReports.tsx:172-182`（搜索框和提交按钮）；`LogQuickFilterBar.tsx:123-128`（日期按钮 `h-[30px]`）。
  - `git blame`：这些 30px 行来自提交 `714385615`（PR #1533，2026-12-15），不是历史存量。
  - 门禁口径：`check-ux-gates.mjs:24-25` `TOUCH_MIN_PX = 36`；`:73-89` 对单行做 `INTERACTIVE_RE` 与尺寸正则匹配。`ClickLog.tsx:299` 的 `<button` 与 `:301` 的 `className` 分处两行，单行扫描无法把二者关联；`check-ux-gates.mjs` 的本地输出只标出 `ClickLog.tsx:313`（同一行有 `<input`），漏掉 `:301` 的按钮。
  - 对 PR #1533 base `4ca9d35a` 重放：`check-design-gates.mjs` exit 1（11 处新增 `.tc-btn/.tc-select/.tc-input`），`check-ux-gates.mjs` exit 1（5 处新增触控/溢出 ERROR）；当前 `check-ux-gates.mjs --base origin/main` 仅剩 29 个存量 WARN。
  - 移动清单口径 `docs/mobile-checklist.md:10` 写 ≥40px；设计技能要求 ≥44px 或 ≥36px 且留间距。
- **当前行为**：桌面和移动工具栏都在使用 30px 高控件；移动端触控目标既小于项目 36px 底线，也小于 44px 推荐。门禁对这类 JSX 跨行写法没有检测能力，因此新增回归可以通过静态检查。
- **标准/共识/项目规范**：WCAG 2.2 SC 2.5.8 AA 最小 24px（项目自定更严 36/44）；`check-ux-gates.mjs` 注释的“触控目标过小（#881，建议 >= 40px）”与 `docs/mobile-checklist.md` 均被违反；设计评审技能移动端要求 ≥44×44 或 ≥36 且间距。
- **用户影响**：日志/转化/导出页是高频操作面，移动端点击 Filters、日期、搜索、刷新时容易误触；密集工具栏在 320/390 宽度下也更容易挤压/换行异常。
- **建议修复**：
  1. 把工具栏控件统一到共享尺寸：桌面至少 36px，移动 `max-sm` 至少 40/44px；可为紧凑桌面保留移动端增高的响应式类，但不得低于项目 36px。
  2. 去掉零散 `h-[30px]`，优先使用共享 `.tc-btn`/`.tc-input` 或 Mantine 默认 `sm`，并通过 CSS 变量统一工具栏高度。
  3. 修复 `check-ux-gates` 的解析：至少以 JSX 元素/多行块为单位（或用轻量 AST），把标签、className、style 关联后判断交互元素尺寸；补充 `ClickLog.tsx:299-301` 这种跨行负例测试。
  4. 门禁阈值与移动清单统一（明确 36px 下限 / 44px 目标），把“新增”判定改为作用于 PR diff 的完整 JSX 元素而非单行。
  5. 增加 390×844 与 375×812 的工具栏几何 e2e（可扩展现有 `trends-toolbar.spec.ts`），断言所有工具栏按钮 `boundingBox` 高度、互不重叠且 `scrollWidth <= innerWidth`。
- **验收与测试建议**：`npx playwright test e2e/trends-toolbar.spec.ts` 风格扩展到 ClickLog/ConversionLog/ExportedReports；新增跨行 JSX 门禁单测先红后绿；修改后 `check-ux-gates` 对这些行报错而非 WARN/漏报。
- **关联 issue/去重**：#1533、#1535（工具栏 30px）、#881、本报告 F-CROSS-09。
- **置信度**：高（源码、blame、门禁实测输出）。

---

### F-CROSS-05 — DateRange 固定 680px 且 `withinPortal={false}`，移动端存在溢出/裁剪风险，日期快捷文案中英混杂

- **范围/组件**：`DateRange.tsx`；FilterDialog、LogQuickFilterBar、Trends、MantineEntityList 的日期入口
- **严重度**：**P1**（代码确定的移动端布局风险；未在浏览器实测）
- **代码证据**：
  - `DateRange.tsx:125-133`：`Popover width={680}`、`withinPortal={false}`、`trapFocus`、`position="bottom-end"`；`Popover.Dropdown` 没有 `maxWidth` / 响应式宽度规则。
  - `DateRange.tsx:159-180`：`DatePicker numberOfColumns={2}`，上一月/下一月标签硬编码中文 `"上一月"/"下一月"`，`ariaLabel` 默认 `"时间范围"`（`:63`）；`:183,186` 和预设按钮 `RANGES` 标签为英文。
  - 使用处：`FilterDialog.tsx:243-250`（在 Modal 内容中）、`LogQuickFilterBar.tsx:134-140`、`Trends.tsx:436-442`、`MantineEntityList.tsx:2138`（传入 `ariaLabel="时间范围"`）。
  - 现有 e2e：`overlay-contract.spec.ts:140-157` 在 390 验证“可点击/可选择”，未断言面板宽度、是否越过视口或是否被 Modal 内容裁剪。
- **当前行为**：在 390/375px 视口，Popover 仍按 680px 宽度布局；`withinPortal={false}` 让它位于祖先 DOM 中，若祖先有 `overflow` 裁剪/堆叠上下文，面板可能被截断或产生横向溢出。双列日历在窄屏也会挤压。日期组件文案随调用方不同出现中英文混合。
- **标准/共识/项目规范**：`gstack-design-review` 要求 375/390 无横向页面溢出、控件不被裁剪；`impeccable-critique` 要求浮层不裁剪、移动端可操作；WCAG 1.4.10 重排。
- **用户影响**：移动端用户无法完整看到或点击自定义日期范围，尤其是 Filters 弹层/日志快捷筛选；中英文 aria 对读屏用户也造成混淆。
- **建议修复**：
  1. 将 DateRange 宽度改为 `Math.min(680, calc(100vw - 24px))`（或用 Mantine Popover `width` + `maxWidth`/CSS clamp），`max-sm` 下改为单列或全宽 sheet。
  2. 评估将 `withinPortal` 打开（或确保父级无裁剪），并在 Modal 内测试点击穿透与 Escape 栈；当前 `FilterDialog` 的 `overflow` 祖先需要实测。
  3. 所有预设/月份导航/提示/ariaLabel 接入 `t()`，提供 en/zh 键；统一默认 `ariaLabel` 为可翻译值。
  4. 为 `DateRange` 增加窄屏截图/几何测试：面板 boundingBox 在视口内、所有预设按钮可点击、自定义区间确认后焦点返回触发器。
  5. 与 F-CROSS-11 的 dialog 栈联调，确保 Escape 只关闭日期面板，不关闭 FilterDialog/EntityEditor。
- **验收与测试建议**：`overlay-contract.spec.ts` 在 375/390 增加 `boundingBox` 与 `scrollWidth` 断言；axe 检查 `DateRange` 的 role/dialog 名称；四主题下检查选中态/焦点。
- **关联 issue/去重**：#1526（CreateReport chip/浮层）、#1535（浮层裁剪）、本报告 F-CROSS-06、F-CROSS-11。
- **置信度**：中高（固定宽度/无 portal 是确定的代码事实；实际裁剪位置需浏览器实测）。

---

### F-CROSS-06 — i18n 内容未完成：核心页面/组件大量硬编码英文/中文，68 个不透明 key，aria 文案语言混杂

- **范围/组件**：ClickLog、ConversionLog、ExportedReports、Archive、Logs、S2SLogs、Settings 各页、CampaignFlowsTable、CampaignLists、CampaignMabDialog、ColumnPicker、PostbackModal、MantineEntityList、EntityEditor、MantinePager、DashboardPreferences、DateRange 等
- **严重度**：**P1**
- **代码证据**：
  - 双语基础设施存在：`i18n.ts:10-75`（en-US 静态、zh-CN 懒加载、`languageChanged` 设置 `document.documentElement.lang`），`en-US.json` / `zh-CN.json` 各 **667** key、缺失键 0；但两者包含 **68** 个 `^_\d+$` 不透明 key。
  - 静态扫描（只读，非测试 TSX/TS；粗略分类）：
    - `aria-label="..."` 字面量约 **114** 行；`title/placeholder/aria-label` 字面量约 **204** 行；含直接英文 JSX 文本节点的 TSX 约 **62** 个文件（295 行近似）。
    - 例：`ColumnPicker.tsx:94-103`（Columns selector / Reset / Search columns / Search... / Select All / No matching columns / not captured）；`CampaignFlowsTable.tsx:105,113,122,131,140,177-179`（Edit/Clone/Detach/Archive、Regular/Default/Forced）；`CampaignLists.tsx:87,226-227`；`ClickLog.tsx:305,310,312,321,354,382`；`ConversionLog.tsx:299,304,306,315,348,376`；`Archive.tsx:82-91,106-116,155,162,179,202`；`Logs.tsx:460,498-500,518-529,536-543,560-590,594-609`；`S2SLogs.tsx:21-54,86-116`；`MantinePager.tsx:70-83,143-151`（"of" / "First page" / "Last page" / "Previous page" 等）。
  - 硬编码中文示例：`CampaignMabDialog.tsx:39-40,81-87,97-135`；`FlowProgressionSummary.tsx:49-81`；`LandingRoutingPanel.tsx:186-278`；`NetworkPostbackKey.tsx:107-110`；`PostbackModal.tsx:29,38,135,151`；`MantineEntityList.tsx:183,188,198,205,213,218,2138`；`EntityEditor.tsx:3202,3209,3690`（`"Create Flow"`, `"Close"`, `"编辑器"`）；`DateRange.tsx:63,177-178`。这些在英文界面下保持中文，或在中文界面下保持英文。
  - `_N` key 仍被使用：`Modal.tsx:67`、`ConfirmDialog.tsx:39`、`AppearanceSettings.tsx:52,72,73`、`EntityEditor.tsx:3510`、`Login.tsx:54,61,63,72,74,89`、`Trends.tsx:402,428,449`；`_24` 值为 en "Close"/zh "关闭"（`en-US.json:25` / `zh-CN.json:25`），所以不是缺失翻译，但语义不可读且无法按 key 审计。
- **当前行为**：语言切换后，部分壳层/页面切换成功，但核心操作面仍显示混合语言；英文页面仍会出现中文 aria/tooltip/placeholder；部分辅助技术名称无法翻译。i18n 测试只覆盖登录、切换壳层与中文烟雾，不会扫描全站残留。
- **标准/共识/项目规范**：项目已有双语产品需求（#1195、#474 等）；WCAG 3.1.1/3.1.2 语言标记与可读性；`docs/design-interaction-cloudflare-review-plan-2026-12-02.md` 阶段 4 明确要求 i18n 语义化重构与清硬编码。
- **用户影响**：中/英文用户都会遇到混合语言；读屏用户听到的语言与文档语言不一致；运营人员需要在设置/日志/编辑器等高频页面理解非母语术语。
- **建议修复**：
  1. 建立占位/aria/JSX 文本的静态清单，按页面优先级分批迁移；先处理高频操作面（日志/导出/设置/编辑器/列表/列选择器/日期范围）。
  2. 将 68 个 `_N` key 重命名为语义 key（如 `common.close`、`report.timeGranularity`），提供迁移映射并保留旧 key 作为回退过渡。
  3. 对硬编码中文/英文做同一套 key 化；统一 `aria-label`、`placeholder`、`title` 与 toast 文案；`DateRange`/`TimezoneSelect` 等组件接受 translate 后的 label 或内部统一使用 `t`。
  4. 补 i18n 审计：在 e2e 中对一组核心路由分别在 en-US/zh-CN 下扫描英文/中文残留（可按允许列表），并在 CI/audit 报告中展示。
  5. 让 `docs/e2e-strategy.md`、i18n 测试与 locale 文件同步，确保新增文案必须走 i18n。
- **验收与测试建议**：`i18n.spec.ts` 和 `i18n-zh-smoke.spec.ts` 扩展到核心页面；检查 `<html lang>`、可见文案、aria-label；`rg`/静态脚本检查未被豁免的硬编码字符串；locale 两包 key 一致且无 `_N` 新增。
- **关联 issue/去重**：#1195（i18n）、#474、#1535（ariaLabel/t("_24")）。
- **置信度**：高（大量逐文件证据；静态计数为近似值，具体行号已抽查）。

---

### F-CROSS-07 — Settings 未保存修改无拦截，切换子页/刷新会静默丢失草稿

- **范围/组件**：`SettingsShell`、`SettingsPage`、Main/Bot/System/Privacy/GeoDbs 等表单页；`DashboardPreferences`
- **严重度**：**P1**
- **代码证据**：
  - `SettingsShell.tsx:16,59-70,80` 只接收 `dirty` 用于 Save disabled / "Saved" 显示，未注册导航离开/刷新拦截；`:80` 只做宽度控制。
  - `SettingsPage.tsx:105-174` 用 `switch (section)` 直接切换渲染组件，父级路由变化会卸载当前 settings 页面；无 blocker。
  - 全仓 `useBlocker`/`beforeunload`/`SingleLeaveBlocker` 仅存在于 `EntityEditor.tsx:905-906` 及其测试（grep 结果）；Settings 页没有任何离开确认。
  - `DashboardPreferences.tsx:60-84` 持有 `draft`，关闭按钮/ Modal `onClose` 直接丢弃，无 dirty 检测；`Modal.tsx:58` 直接传 `onClose`。
- **当前行为**：编辑 Main/Bot/System/Privacy/GeoDbs 等表单后点击侧栏、切换设置子路由或关闭浏览器，修改直接丢失；`dirty` 只影响 Save 按钮，不阻止离开。Dashboard 偏好 Modal 同理。
- **标准/共识/项目规范**：`impeccable-critique` 状态完整性/破坏性流程：未保存变更需要 awareness 或显式确认；项目已有 EntityEditor 的 `SingleLeaveBlocker` 作为可复用模式。
- **用户影响**：运营在长表单（Bot UA/IP、全局参数别名、时区等）中误点击导航会丢失大量输入；这是实际数据丢失风险，而不仅是视觉问题。
- **建议修复**：
  1. 抽一个通用 `useUnsavedLeaveGuard(dirty, message)`（基于 react-router `useBlocker` + `beforeunload`），支持页面内 section 切换与浏览器刷新/关闭。
  2. 在 `SettingsShell` 以 `dirty` 自动接入 blocker，或在 `SettingsPage` 统一接入并在 Save 成功后解除；确认对话框使用 `ConfirmDialog`（含“放弃修改/继续编辑”）。
  3. 对 DashboardPreferences 的 draft 增加关闭确认（包括点击遮罩/Esc）。
  4. 处理并发：保存中/成功后清除 dirty，避免误弹；多表单（GeoDbs）用组合 dirty 谓词。
  5. 增加 e2e：编辑字段→点击另一 Setting 路由→出现确认；取消后留在原页且值保留；刷新触发 `beforeunload` 或应用内提示；保存后离开不弹。
- **验收与测试建议**：新增 unit（blocker 谓词）与 e2e（settings dirty leave）；至少覆盖 Main、Bot、GeoDbs、DashboardPreferences；无 blocker 的页面/已保存路径不误弹。
- **关联 issue/去重**：#1526（SettingsShell 未保存拦截）、本报告 F-CROSS-06。
- **置信度**：高（代码与 grep 结果确定）。

---

### F-CROSS-08 — MainSettings/PostbackModal 输入框用 `outline-none` 移除了焦点环，且没有 focus-within 替代

- **范围/组件**：`MainSettings.tsx`、`PostbackModal.tsx`；全局 focus-visible 规则
- **严重度**：**P1**
- **代码证据**：
  - `styles.css:293-296` 提供全局 `:focus-visible` 外框；但 `MainSettings.tsx:72-82` 的输入框 `className="w-full border-0 px-3 text-sm outline-none"`，位于带边框的 `div` 内，div 没有 `focus-within:*` 样式；输入框本身也没有替代 focus 样式。
  - `PostbackModal.tsx:37-50` 输入框 `className="h-7 min-w-[140px] flex-1 border-0 px-1 text-sm outline-none"`，外层 `min-h-[38px]` 边框容器（`:22`）没有 focus-within 高亮。
  - 其他 `outline-none`：`AppShell.tsx:552` 用于 `#main-content`（程序化跳转目标可接受，但需注意 skip-link 聚焦时用户可能看不到）；`PostbackModal.tsx:39`、`MainSettings.tsx:78` 是真实输入控件问题。
- **当前行为**：键盘 Tab 进入这两个输入框时，没有可见焦点提示；全局 `:focus-visible` 被 `outline-none` 覆盖。用户无法确认焦点在哪个字段。
- **标准/共识/项目规范**：WCAG 2.2 SC 2.4.7 Focus Visible、SC 2.4.11 Focus Not Obscured；项目自身全局 token 设计也以 focus-visible 为基线。
- **用户影响**：键盘/开关控制用户操作设置时会迷失焦点；在复杂弹层中尤其严重。
- **建议修复**：
  1. 移除输入框上的 `outline-none`，由全局 `:focus-visible` 统一绘制 ≥3:1 焦点环（先修 F-CROSS-02 token）。
  2. 或保留边框内样式，但给外层 `focus-within` 添加清晰的高对比描边/阴影，确保 3:1 并避免布局跳动。
  3. 为 `tc-input` / `tc-select` 建立统一 focus 规则，避免每个页面自行覆盖。
  4. 检查所有 `outline-none` 用法（含 `AppShell` 主内容以外的交互控件），逐一替换/补替代。
  5. 增加 Playwright 聚焦计算检查（outline/box-shadow 非 none + 对比度）及 axe 扫描。
- **验收与测试建议**：e2e 聚焦 `#settings-landing-path`、PostbackModal 输入框，断言焦点可见；`rg "outline-none"` 仅剩程序化非交互目标且经过说明。
- **关联 issue/去重**：#1526（MainSettings 焦点环）、#1195（a11y）、F-CROSS-02。
- **置信度**：高（代码确定）。

---

### F-CROSS-09 — 设计/UX 静态门禁在 CI 实际 fail-open；PR #1533 若 base 可解析会被阻断

- **范围/组件**：`check-design-gates.mjs`、`check-ux-gates.mjs`、`npm run lint`、`.github/workflows/ci.yml`
- **严重度**：**P1**
- **代码证据**：
  - `check-design-gates.mjs:11-17` 注释明确：“CI 的 lint job 是浅克隆（无 origin/main），本脚本会 fail-open 跳过”；`:106-121` 依次解析 `--base`、`DESIGN_GATE_BASE`、`GITHUB_BASE_REF`、`origin/main`、`main`；`:124-129` base 不存在直接返回 0。
  - `check-ux-gates.mjs:163-167` 同样 fail-open；两者只读取 `web/src` 的 diff 新增行（`check-design-gates.mjs:132`、`check-ux-gates.mjs:173`）。
  - `ci.yml:66-74` 的 `quality` job 使用默认 `actions/checkout@v4`（无 `fetch-depth: 0`）并执行 `npm run lint`；`package.json:35` 的 lint 尾链包含这两个脚本。
  - 本地以 PR #1533 的 base `4ca9d35a` 重放：
    - `node ops/scripts/dev/check-design-gates.mjs --base 4ca9d35a` → exit 1，11 处（`LogQuickFilterBar.tsx:128`、`MantineEntityList.tsx:2073`、`ClickLog.tsx:301/313`、`ConversionLog.tsx:295/307`、`CreateReport.tsx:629/687`、`ExportedReports.tsx:178/181/188`）。
    - `node ops/scripts/dev/check-ux-gates.mjs --base 4ca9d35a` → exit 1，5 处新增 ERROR。
  - 该 PR 已合并进 main；按当前 workflow 形态，唯一合理解释是 quality 中脚本因 base 不可解析而跳过（或未正确执行差异检查）。
  - 门禁质量：`check-ux-gates.mjs:73-89` 单行扫描无法关联跨行 JSX；实际 `check-ux-gates --base origin/main` 输出 29 个存量 WARN（例如把 `matchMedia("(min-width: 768px)")` 误报为宽度溢出，把正常表格 `overflow-x-auto` 报为溢出），信号噪声高；现有测试 `check-ux-gates.test.mjs` 只测单行纯函数。
- **当前行为**：PR 上的 `quality` 名义上包含设计/UX 门禁，实际上几乎不检查新增差异；同时误报噪声让开发者倾向于忽略 WARN。静态规则也没有覆盖 `width={680}`、`size={720}` 等组件属性宽度。
- **标准/共识/项目规范**：AGENTS §4/§5 要求门禁真实执行；设计评审门禁的目的是阻止新违规（`check-design-gates.mjs:1-10`）；#881 Phase 4 的约束在当前 CI 下无法成立。
- **用户影响**：新增 30px 触控目标、手写控件、固定宽度等会直接合入；设计系统回退不可见；审计报告中的“lint 通过”误导质量判断。
- **建议修复**：
  1. CI `quality` checkout 使用 `fetch-depth: 0`（或在 PR 中显式 `git fetch origin ${{ github.base_ref }}`），并给门禁传 `--base origin/${{ github.base_ref }}`。
  2. 门禁在 PR 事件下解析不到 base 时改为**报错**，不再 fail-open；非 PR/push main 可显式记录跳过原因。
  3. 重写扫描：按 JSX 元素/多行范围（或 AST）判断交互元素与尺寸；支持组件属性 `width={680}`/`size={...}`；将“设计门禁”与“存量 WARN 审计”分离，避免把 `matchMedia` 等误报混入。
  4. 为本次跨行 `<button` 与 `className` 分离场景增加回归测试（先红后绿）；把 `check-design-gates`/`check-ux-gates` 纳入 `test:ops` 的同时增加集成测试。
  5. 建议对当前 29 个存量 WARN 分类：真正的 30px/小字号单独建跟踪项，非问题（matchMedia、表格横滚）加豁免规则。
- **验收与测试建议**：CI 中模拟 PR 新增 `className="tc-btn h-[30px]"` 的跨行 JSX，quality 必须红；真实 PR 日志显示 `check-design-gates`/`check-ux-gates` 实际比较了 base；`check-ux-gates` 不再把 `matchMedia` 和正常表格 `overflow-x-auto` 误报为新增 ERROR/WARN（或明确标为非问题）。
- **关联 issue/去重**：#1533、#881、#1535（30px/门禁）、本报告 F-CROSS-01、F-CROSS-04。
- **置信度**：高（本地重放与脚本/CI 配置确定；远端具体 job 日志未取，见缺口）。

---

### F-CROSS-10 — 表格语义与表格原语不统一：MantineLogTable 的 `aria-sort` 失效，TcDataTable/Settings 表无 scope/caption

- **范围/组件**：`MantineLogTable.tsx`、`ReportGrid.tsx`、`TcDataTable.tsx`、`MantineEntityList`、`SettingsAudit.tsx`、`AlarmRulesSection.tsx`、`OptimizationProposalsSection.tsx`、`CampaignMabDialog.tsx`
- **严重度**：**P2**
- **代码证据**：
  - `MantineLogTable.tsx:108-112` 在列定义上设置 `customAttributes: { "aria-sort": ... }`。mantine-datatable 当前类型只提供 `customCellAttributes`（`node_modules/mantine-datatable/dist/index.d.ts:154`），库运行时没有 `aria-sort` 字符串（只读检查 minified bundle 亦无）；因此该属性不会落到 `<th>`，也不会被读取。列标题里虽然有排序按钮（`:115-128`），但没有 `scope`/`aria-sort`。
  - `ReportGrid.tsx:180-186` 已正确设置 `scope="col"` 与 `aria-sort`（仅 sortable 列）。
  - `TcDataTable.tsx:295-329` 把排序交给 mantine-datatable 的 `sortStatus`，没有自定义 header `aria-sort`；库同样不输出 `aria-sort/scope`。
  - `SettingsAudit.tsx:19-27` 的 `Table.Th` 没有 `scope`/caption；`CampaignMabDialog.tsx:32` 原始 `<table>` 也没有 caption/scope；`AGENTS.md:80` 要求“表格用共享 `TcDataTable`，列顺序只有一个状态源”，但当前同时存在 `TcDataTable`、`MantineLogTable`、`ReportGrid` 与多个原始 `Table`。
  - `MantineLogTable.tsx:119` 的排序按钮 aria-label 始终是通用的“按 X 排序”，不随当前升/降状态更新（仅视觉三角标记变化）。
- **当前行为**：屏幕阅读器用户无法从表头获知当前排序方向；部分表格没有列关联（scope）；多套表格实现导致排序/密度/空态/固定列/键盘行为持续漂移。`customAttributes` 是死代码。
- **标准/共识/项目规范**：WAI-ARIA Table/Grid pattern（th scope、aria-sort）、WCAG 1.3.1 信息与关系；项目架构不变量 AGENTS §3.9 与表格 ADR 的单一原语目标。
- **用户影响**：辅助技术用户在日志/报表/设置审计中无法判断排序；视觉上不同表格的密度/滚动/固定列行为不一致，增加操作认知成本。
- **建议修复**：
  1. 删除 `MantineLogTable` 中无效的 `customAttributes`，改用受支持的表头渲染（或统一迁移到 `TcDataTable`/共享表格原语），确保 `<th scope="col" aria-sort="...">`。
  2. 为 `TcDataTable` 增加可控的表头属性/排序语义（至少在 library 外层渲染或通过共享 adapter 注入），并补 `scope="col"`。
  3. 把 SettingsAudit、AlarmRules、OptimizationProposals、CampaignMab 等小表统一到 `TcDataTable` 或至少补 `scope`/`caption`/`aria-label`；按 AGENTS §3.9 制定迁移清单。
  4. 让排序按钮 aria-label 反映当前状态（升序/降序/未排序），排序切换后更新 `aria-sort`。
  5. 增加 DOM 级 e2e：在有排序的日志/报表/设置表中，断言 `th[aria-sort]`、`scope` 与按钮可访问名随排序变化。
- **验收与测试建议**：`page.locator('th[aria-sort="ascending"]')` 等断言；axe 扫描日志/报表/审计页 table 规则无 serious；`rg customAttributes` 不再出现在表格列定义。
- **关联 issue/去重**：#1535（ReportGrid/MantineLogTable aria-sort/scope）、#1148（表格原语）、AGENTS §3.9。
- **置信度**：高（库 API 与代码证据明确）。

---

### F-CROSS-11 — 浮层层级/Portal/焦点管理碎片化：硬编码 z-index、未入栈的 HelpTip、EntityModal 不锁滚动、ColumnPicker 两套实现

- **范围/组件**：`Modal.tsx`、`EntityModal.tsx`、`HelpTip.tsx`、`ColumnPicker.tsx`、`TcDataTable.tsx`、`MantineEntityList.tsx`、`RelationSelect.tsx`、`LogQuickFilterBar.tsx`、`CreateReport.tsx`、`TcMantineProvider.tsx`
- **严重度**：**P2**（其中 HelpTip/Escape 与 EntityModal 滚动锁定级偏用户行为；未做浏览器实测）
- **代码证据**：
  - 层级值散落：`Modal.tsx:62` `zIndex={300 + depth * 10}`；`TcMantineProvider.tsx:92` Notifications `zIndex={400}`；`RelationSelect.tsx:179` `zIndex={360}`；`LogQuickFilterBar.tsx:63,80,97`、`CreateReport.tsx:734` `zIndex=350`；`MantineEntityList.tsx:2201-2207` `position: fixed; zIndex: 1000`；`ColumnPicker.tsx:91` `absolute z-30`；`HeaderMenu.tsx:146` `z-50`；`AppShell.tsx:354,430,439` header z-40 / overlay z-20 / aside z-30。没有统一的 z-index token/层级表。
  - `HelpTip.tsx:29-50` 用 `document.addEventListener("keydown", onKey)`（冒泡阶段）处理 Escape；`dialog-layer.ts:97` 的 Modal 层用 `window.addEventListener("keydown", onKey, true)`（捕获阶段）。HelpTip 未注册 `useEscapeLayer`/dialog 栈，因此在 Modal 内按 Escape 会先触发下层 Modal 的关闭（丢失草稿），而不是仅关闭 HelpTip。
  - `HelpTip.tsx:85` 面板 `absolute z-50`，没有 portal；在 `overflow` 祖先/小视口中可能被裁剪。`DateRange.tsx:131` `withinPortal={false}`（见 F-CROSS-05）。`TcDataTable.tsx:166` 列显隐菜单 `withinPortal={false}`，在滚动容器/表格内可能被裁剪。
  - `EntityModal.tsx:60-61` `lockScroll={false}`、`closeOnEscape={false}`；Escape 改由 `EntityEditor.tsx:1354-1377` 处理（non-campaign 走 `useDialogLayer`，campaign 走 window keydown）。`EntityModal` 自身不注册 dialog 栈，若将来在其他地方复用它，Escape/焦点/滚动锁语义不会自动成立。全屏弹层打开时背景 body 仍可滚动（除非外层页面另有锁）。
  - 共享 `ColumnPicker.tsx` 使用 `<details>` + absolute 面板，没有 Escape 关闭/点击外部关闭处理；旗舰 `MantineEntityList` 另有一套 fixed/role dialog 的列面板（`:2194-2218`）。两者行为、层级、可访问性不同。
- **当前行为**：层级由各组件硬编码，新增浮层难以判断压盖关系；HelpTip 在对话框内按 Esc 会关闭整个对话框；`withinPortal={false}` 的面板可能被裁剪；EntityModal 背景滚动与列选择器焦点/关闭行为不一致。
- **标准/共识/项目规范**：WAI-ARIA APG Dialog/Popover 嵌套层；`impeccable-critique` Portal/裁剪、Escape 栈；项目 `dialog-layer.ts` 的既定设计目标是“最上层消费 Escape”。
- **用户影响**：编辑表单时按 Esc 关闭帮助提示会丢失未保存数据；移动端滚动到底部时背景页面跟着动；窄屏/表格内列菜单可能只显示一半；不同入口的列选择器行为不一致。
- **建议修复**：
  1. 定义 z-index 层级 token/常量（base/overlay/modal/popover/toast/column-picker），集中从 `dialog-layer` 导出，禁止散落字面量。
  2. 将 HelpTip/ColumnPicker/DateRange 统一接入 `useEscapeLayer`/dialog 栈或 Mantine Popover portal；Escape 仅关闭当前最上层，关闭后焦点归还触发器。
  3. EntityModal 增加 `lockScroll`（或显式 body scroll lock）并支持 `closeOnEscape`/自注册 dialog 层，或把 EntityEditor 的 Escape/焦点逻辑下沉到 EntityModal，保证独立可用。
  4. `TcDataTable` 菜单与 DateRange 开启 portal（或验证父级无裁剪）并统一使用 `withinPortal` + 碰撞中间件。
  5. 统一列选择器为单一共享组件（`ColumnPicker`），保留列宽/显隐/拖拽/keyboard reorder 能力；删除 `MantineEntityList` 的重复实现；增加嵌套 Modal/日期/Escape/滚动锁定测试。
- **验收与测试建议**：e2e 覆盖“Modal 内打开 HelpTip 按 Esc 只关 HelpTip”“DateRange 在 375/390 不出视口”“列选择器在表格/滚动容器内可完整点击”“背景不被滚动”；axe 检查嵌套 dialog 名称；单元测试 dialog 栈顺序。
- **关联 issue/去重**：#1526（Modal/EntityModal/CreateReport chip/ColumnPicker）、#1535（列选择器 fixed/z-index 1000）、F-CROSS-05。
- **置信度**：高（代码确定；部分浏览器影响需运行时验证）。

---

### F-CROSS-12 — 移动端侧栏打开后无焦点陷阱/Escape/背景 inert，顶栏与侧栏触控目标 40px 未达 44px

- **范围/组件**：`AppShell.tsx` 移动侧栏/遮罩/顶栏按钮、`HeaderMenu`、`LanguageSwitcher`
- **严重度**：**P2**
- **代码证据**：
  - `AppShell.tsx:354-363` 顶栏菜单按钮 `h-11 w-11`（44px，达标）；`:384-422` 右侧 LanguageSwitcher/ThemeToggle/HeaderMenu 为 `h-10 w-10`（40px）；`:270` ThemeToggle `h-10 w-10`；`HeaderMenu.tsx:136` `h-10 w-10`；`LanguageSwitcher.tsx:18` `h-10 w-10`。侧栏链接 `:458` `h-10`（40px），子动作 `:532` 移动端 `min-h-[44px]`（达标）。40px 满足项目 36px 下限但低于 44px 目标。
  - `AppShell.tsx:425-441` 侧栏遮罩/`aside` 只通过 `inert={!sidebarOpen}` 处理关闭态；打开态没有焦点陷阱，也没有 Escape 关闭监听（全文件无侧栏 keydown）。`:548-555` `main` 在侧栏打开时仍可聚焦/滚动；遮罩按钮 `:426-432` 在 Tab 顺序中。
  - 侧栏没有 `role="dialog"`/`aria-modal`，仅 `aria-label` 和 `inert`；`aria-expanded` 在切换按钮上（`:355-359`），这点是好的。
- **当前行为**：移动端键盘用户打开侧栏后，Tab 可以进入背景主内容/顶栏；Escape 不会关闭侧栏；侧栏与遮罩不是模态语义。40px 控件在 375/390 视口上低于 44px 触控目标。
- **标准/共识/项目规范**：WAI-ARIA Dialog/Disclosure、WCAG 2.4.3 焦点顺序、2.4.7 焦点可见；设计评审技能要求移动触控 ≥44px 或 ≥36px 且间距，项目清单写 ≥40px。
- **用户影响**：键盘/开关用户无法可靠在侧栏内导航；误触顶栏图标；背景页面滚动/焦点穿插导致迷失。
- **建议修复**：
  1. 侧栏打开时在 `aside` 内捕获 Tab（或将侧栏改为 Mantine Drawer/Modal 原语），关闭时初始焦点进入侧栏，Escape 关闭并归还焦点到切换按钮。
  2. 打开时给 `main` 加 `inert`（或 `aria-hidden` + 禁止滚动），遮罩作为可点击关闭按钮保留但不在主 Tab 流中造成意外。
  3. 将顶栏/侧栏关键触控提升至 44px（或 36px+足够间距）；至少保证窄屏下 `h-11 w-11`/`min-h-[44px]`。
  4. 为侧栏补 `aria-controls`/`aria-expanded` 的关联，并确认 `inert` 在 Safari/iOS 上的行为。
  5. e2e：375/390 下打开侧栏，断言 Tab 循环在侧栏内、Escape 关闭、焦点返回切换按钮、main 不可聚焦；测量顶栏控件高度 ≥44。
- **验收与测试建议**：新增 mobile sidebar keyboard spec（不能 skip）；`mobile.spec.ts:16` 的旧 TODO 改为真实断言；axe 在移动侧栏打开态扫描。
- **关联 issue/去重**：#1195（mobile/keyboard）、#1535（e2e 空转）、F-CROSS-01。
- **置信度**：高（代码结构确定；inert/Safari 行为未验证）。

---

### F-CROSS-13 — 日期/时间格式与时区在页面间不一致：报表用 reportTimezone/fmtDateTime，维护/导出/审计用浏览器本地 `toLocaleString`

- **范围/组件**：`report.ts`、`display-timezone.ts`、`calendar.ts`、Archive、ExportedReports、SettingsAudit、BrandingSettings、ApiKeysModal、Logs 等
- **严重度**：**P2**
- **代码证据**：
  - `report.ts:892-914`：`fmtDateTime` 按 `zone = getDisplayTimezone()` 格式化固定 `YYYY-MM-DD HH:mm:ss`，非法/空返回空。
  - `display-timezone.ts:19-28`：只接受合法 IANA 时间，默认 UTC；`MainSettings.tsx:156-158` 明确显示“自定义时间区间目前仍按 UTC+8 计算，本项仅作用于今天/昨天等相对日界”。
  - 其他页面使用浏览器本地：`Archive.tsx:35-38`（`d.toLocaleString()`）、`ExportedReports.tsx:18-21`、`SettingsAudit.tsx:11-14`、`BrandingSettings.tsx:125`、`ApiKeysModal.tsx:146`；`calendar.ts:5,24-53` 的 `dateTimeLocalToIso`/`formatCustomRange` 固定 UTC+8。
  - 数字格式：`report.ts:888-890` 用 `Math.round(v).toLocaleString()`，其他 `toLocaleString(undefined,...)`（`chart-model.ts:81`、`chart-tooltip.ts:28`）随浏览器 locale；`fmtInt` 与这些数字格式在不同 locale/环境下可能不同。
- **当前行为**：同一记录在报表页显示为 reportTimezone 的固定格式，在 Archive/导出/设置审计等页显示为浏览器本地时区和系统格式；语言切换也不改变这些日期格式。用户设置报表时区后，自定义区间仍固定 UTC+8，容易造成跨页时间错位。
- **标准/共识/项目规范**：项目 #463/#948/#942 的报表时区语义；`docs/acceptance-contract.md` Web 体验与一致性；`impeccable-critique` 可预测性/一致性。
- **用户影响**：运营/审计人员跨页核对时容易把同一事件误读为不同时间；自定义筛选与显示时间口径不一致；中英文环境格式不统一。
- **建议修复**：
  1. 建立统一 `formatDateTime(iso, {zone, style})` / `formatNumber`，所有运维/管理页使用；禁止散落 `toLocaleString()`。
  2. 明确自定义区间是否应跟随 `reportTimezone`；若暂不支持，至少在 DateRange/FilterDialog 显示“固定 UTC+8”并保持所有页面提示一致。
  3. 把 `fmtDateTime`/`formatCustomRange` 的 zone 作为显式参数，并用单元测试覆盖 4 主题无关、不同时区和 locale。
  4. 替换 Archive/ExportedReports/SettingsAudit/Branding/ApiKeys 的格式化，保留时间戳 tooltip 的原始 ISO/UTC。
  5. 增加 e2e：切换 reportTimezone 后报表、导出历史、归档、审计的时间文本一致或在允许范围内标明。
- **验收与测试建议**：新增 `display-format.test.ts` 对固定时区/locale 断言；`rg "toLocaleString\\(\\)"` 不再出现；e2e 在 `Asia/Shanghai` 与 `America/New_York` 下验证。
- **关联 issue/去重**：#1195（日期格式）、#1526（MainSettings 时区 caveat）。
- **置信度**：高（代码确定）。

---

### F-CROSS-14 — 表单错误与标签关联稀疏：EntityEditor/ConversionTypes 等只显示错误文本，缺 `aria-invalid`/`aria-describedby`

- **范围/组件**：`EntityEditor.tsx`、`ConversionTypes.tsx`、`CustomMetrics.tsx`、`SettingsShell` 表单、全局表单
- **严重度**：**P2**
- **代码证据**：
  - 静态扫描：全仓 TSX 约 **299** 处 `aria-label=`，而 `htmlFor=` 只有约 **21** 处；`aria-invalid`/`aria-describedby`/`aria-errormessage` 仅在少数组件出现（`CountrySelect.tsx:39`、`OfferSettingsEditor.tsx:39-49`、`RelationSelect.tsx:193`、`CustomMetrics.tsx:154`、`EntityEditor.tsx:874`）。
  - `EntityEditor.tsx:1861-1878` 的通用 `TextInput` 只设置 `aria-label={f.label}`，没有 `aria-invalid`/`aria-describedby`；校验错误在 `:2591-2593` 以全局 alert 显示（`editorValidationError`），未关联到具体字段。
  - `ConversionTypes.tsx:193-214,241-254` 字段用 label 包裹，但无 `aria-invalid`/错误描述；保存按钮仅在 `:304-308` 依 `name/values` 禁用，没有字段级错误提示。
  - 正面示例：`OfferSettingsEditor.tsx:37-49` 同时设置 `aria-invalid` 与 `aria-describedby` 指向 issue id，可复制该模式。
  - `CustomMetrics.tsx:154-160` 有 `aria-invalid`，但错误 span 没有 id 被 `aria-describedby` 引用。
- **当前行为**：读屏用户只知道“有校验错误”或保存按钮不可用，不知道是哪一字段、为什么错误；多个设置/编辑器表单未在错误与控件间建立程序化关系。
- **标准/共识/项目规范**：WCAG 3.3.1 Error Identification、3.3.3 Error Suggestion、1.3.1 Info and Relationships；WAI-ARIA `aria-invalid`/`aria-describedby`。
- **用户影响**：表单校验失败时键盘/读屏用户难以定位错误；运营效率下降，易重复提交/误以为按钮故障。
- **建议修复**：
  1. 为 `EntityEditor` 的字段校验定义 `id`、`aria-invalid`、`aria-describedby` 指向错误文本；错误文本使用 `role="alert"` 或 `aria-live="polite"`。
  2. `ConversionTypes`、`CustomMetrics`、Settings 各页统一接入字段错误 id；保存禁用时保留可聚焦的说明。
  3. 减少重复的 label + aria-label 双写，优先使用真实 `<label htmlFor>`；保持 e2e `getByLabel` 稳定。
  4. 提交失败后将焦点移到首个无效字段或错误摘要（附错误列表链接）。
  5. 增加 e2e：提交无效字段，断言 `aria-invalid="true"`、错误 id 被 `aria-describedby` 引用、焦点落点。
- **验收与测试建议**：axe 对表单页检查 aria 关联；`EntityEditor`/`ConversionTypes` e2e 增加无效提交用例；抽查 375/390 下错误文本可见且与字段关系正确。
- **关联 issue/去重**：#1195（a11y）、#1526（EntityEditor 表单相关）。
- **置信度**：高（代码与扫描）。

---

### F-CROSS-15 — Archive/Logs/S2SLogs（及 GeoDbs）Tab/View 状态未进入 URL，刷新/后退丢失上下文

- **范围/组件**：`Archive.tsx`、`Logs.tsx`、`S2SLogs.tsx`、`GeoDbs.tsx`
- **严重度**：**P2**
- **代码证据**：
  - `Archive.tsx:42`：`const [tab, setTab] = useState<EntityName | "users">("campaigns");`，切换只调用 `setTab(t.key)`（`:127`），没有 `useSearchParams`。
  - `Logs.tsx:146`：`const [tab, setTab] = useState<Tab>("System");`，tab 切换（`:469-478`）只改 state；`S2SLogs.tsx:57` `view` 同样是 local state，`:78-105` 切换只改 state。
  - `GeoDbs.tsx:186`：`const [tab, setTab] = useState<Tab>("databases");`，Mantine Tabs `value={tab}`（`:247-251`）。
  - 对比：CreateReport/Logs 查询参数、Settings 子页路由已支持 URL 状态（如 `report-url-state.ts`、`Logs` 的查询参数）；Tab 层未统一。
- **当前行为**：刷新页面、复制链接或浏览器后退会回到默认 Tab；跨页链接无法直达“Archive → Offers”或“Logs → Received postbacks / S2S attempts”。“Users”等展示态也丢失。
- **标准/共识/项目规范**：`impeccable-critique` 导航与 URL 状态一致性；WAI-ARIA Tabs pattern；`docs/design-interaction-cloudflare-review-plan` 的 URL 状态方向。
- **用户影响**：高频运维任务（归档清理、日志排障、S2S 回传）无法分享/恢复上下文，刷新后重复导航。
- **建议修复**：
  1. 为 Archive/Logs/S2SLogs/GeoDbs 定义稳定 query 参数（如 `?tab=offers`、`?view=attempts`），用 `useSearchParams` 读写；非法值回退默认并在 URL 中规范化。
  2. 同步筛选/分页（Logs 已有）与 Tab；切换 Tab 时按业务需要清空搜索/保留搜索，规则写清。
  3. 对 Archive 的 `users` 占位态、GeoDbs 的两 tab 也保留 URL；确保 `getByRole("tab")`/`aria-selected` 与 URL 一致。
  4. 增加 e2e：点击 Tab → 断言 URL；刷新/后退 → Tab 和内容恢复；非法值回退。
  5. 与已有 `log-query-lifecycle.spec.ts` 的 URL 恢复风格对齐。
- **验收与测试建议**：`e2e/archive-tabs.spec.ts`、`logs-tabs.spec.ts` 或扩展现有 spec；刷新/后退/深链三类断言；axe tab 语义检查。
- **关联 issue/去重**：#1526（Archive/Logs/S2SLogs Tab URL）。
- **置信度**：高（代码确定）。

---

### F-CROSS-16 — 深色/柔和主题表面与边界：textarea 未显式使用表面 token、表单边框对比不足、阴影未 token 化

- **范围/组件**：`BotSettings.tsx`、`styles.css` 的 border/faint token、`EntityModal`/HelpTip/HeaderMenu 阴影
- **严重度**：**P2**
- **代码证据**：
  - `BotSettings.tsx:49-55` 的 `<textarea>` 只有 `rounded-md border border-[var(--tc-border)] p-3 text-sm`，没有 `bg-[var(--tc-surface)]` 或 `text-[var(--tc-text)]`；同组 `input`（`:57-60`）有 `bg-[var(--tc-surface)]`。textarea 的背景/文字依赖浏览器 UA 的 `color-scheme`。
  - 表单控件主要靠边框识别：`styles.css:375-384` `.tc-input/.tc-select` 使用 `border: 1px solid var(--tc-border)`；light `--tc-border` `#e0e0e0` on surface `#ffffff` = **1.32:1**；dark `#3a3a3e` on `#232326` = **1.38:1**。`--tc-text-faint` `#bdbdbd` on white = **1.88:1**（用作 disabled/“not captured” 等弱信息，`ColumnPicker.tsx:144` 10px）。
  - 阴影：`EntityModal.tsx:79` `shadow-xl`、`HelpTip.tsx:85` `shadow-lg`、`HeaderMenu.tsx:146` `shadow-lg`、`ColumnPicker.tsx:91` `shadow-lg` 等均为 Tailwind 固定黑阴影，不随 dark/dark-hc 调整；在纯黑 `#000`（dark-hc）上不可见且缺少与表面的分离线索。
- **当前行为**：BotSettings 文本域在不同主题/UA 下可能出现与周围面板不一致的底色（尤其 soft/dark-hc）；输入框边界在明暗两档都低于 3:1；浮层阴影在暗色高对比档失去层次，可能靠边框勉强区分。
- **标准/共识/项目规范**：WCAG 1.4.11 非文本对比（控件边界/状态）；项目 token 三层化目标；gstack-design-review 表面/边界/暗色阴影一致性。
- **用户影响**：深色/高对比主题下输入框与背景边界难辨、textarea 视觉割裂；低视力用户在浅色主题下难以定位输入区域。
- **建议修复**：
  1. 给 textarea 补 `bg-[var(--tc-surface)] text-[var(--tc-text)]`，并纳入共享 `.tc-input` 或 Mantine Textarea。
  2. 定义控件边框 token（如 `--tc-control-border`）满足明/暗 ≥3:1（可与装饰性 `--tc-border` 分离）；在 `tc-input`/`tc-select` 和 Mantine input 使用。
  3. 定义 shadow/elevation token（light/dark/dark-hc），替换临时 `shadow-lg/xl/md`；暗色用边框 + 低透明高光。
  4. 为 `--tc-text-faint` 明确仅限非必要装饰；10px“not captured”改为常规弱文字 token/字号。
  5. 增加四主题截图/calculated style 检查（表面、边框、textarea、阴影）；axe 对深色表单页扫描。
- **验收与测试建议**：e2e 在 dark/soft/dark-hc 下 computed style 断言 textarea 背景=`--tc-surface`、控件 border 对比≥3；截图回归加入四主题（至少 smoke）。
- **关联 issue/去重**：#1526（BotSettings textarea 表面色）、#1195（theme/contrast）、F-CROSS-02/03。
- **置信度**：中高（token/代码确定；textarea 实际渲染需浏览器 computed style 验证）。

---

### F-CROSS-17 — 占位式禁用控件/动作仍以可交互外观存在

- **范围/组件**：`EntityEditor.tsx` 的 Short link 按钮；`AppShell.tsx` 的 Delete statistics 菜单动作
- **严重度**：**P3**
- **代码证据**：
  - `EntityEditor.tsx:2819`：`<ActionIcon variant="default" disabled title="Short link is not available yet" aria-label="Short link">…`，始终 disabled，无功能说明以外的价值。
  - `AppShell.tsx:111` 菜单项 `{ label: "Delete statistics", action: "delete" }`；`:573-587` 打开一个只有说明与 OK 的 Modal，不执行删除；`en-US.json:544`/`zh-CN.json:544` 说明“有意禁用，未开放删除端点”。
- **当前行为**：用户看到可点击样式的菜单项/按钮，点击后得到“暂不可用/有意禁用”的信息；虽然 Delete statistics 的说明已诚实，但入口本身仍可能引起困惑。Short link 按钮只有 title 提示，中文界面下 title 仍英文。
- **标准/共识/项目规范**：`impeccable-critique` 不提供模糊按钮/动作；WCAG 2.4.4 链接目的；项目 #499 要求生产 UI 不出现里程碑/Issue 注记，但这里是用户可见不可用能力。
- **用户影响**：增加无效点击和心理预期落空；对“Short link”是否有功能产生疑问。
- **建议修复**：
  1. Short link 在功能上线前移除，或在页面上以明确的“尚未支持”帮助文本替代 disabled 图标；如果保留，补 i18n 与 aria-description。
  2. Delete statistics 若永远不支持，考虑从菜单移除并仅在文档/帮助中说明；若产品要保留可见性，改为不可点击的说明项（非 action）。
  3. 统一“不可用能力”的展示模式（禁用 + tooltip + 可访问描述，或隐藏）。
  4. 同步 e2e/文档，避免测试依赖占位动作。
  5. 对整个导航做一次“每个菜单项都有实际行为”的审查。
- **验收与测试建议**：菜单键盘遍历时不再出现只有说明的 action；aria 名称/描述在 zh/en 下正确；无用户可见的英文 title 残留。
- **关联 issue/去重**：#1535（Delete statistics）、#1526（EntityEditor disabled 占位按钮）。
- **置信度**：高（代码确定）。

---

## 四、已核实达标项

以下项经当前代码核对已达标或显著改善（仍需在 CI/浏览器执行路径中保持）：

1. **主题系统与首帧**：`index.html:11-28` 首帧解析 `tc-theme`/`tc-accent` 并写 `data-theme/data-accent`；`theme.ts:1-166` 支持 auto/light/soft/dark/dark-hc 与 3 accent、存储不可写时回退；`theme.spec.ts` 覆盖默认跟随系统、显式固定、顶栏三态、Appearance 双向同步、storage 失败、accent 持久、dark axe。
2. **Mantine 全主题接线**：`TcMantineProvider.tsx:45-90` 监听 `data-theme`/`data-accent` 并将主要语义变量映射到 `--tc-*`；`forceColorScheme` 对 soft/dark-hc 做 light/dark 归类，CSS 块负责档位差异。
3. **`Modal` 统一原语**：`Modal.tsx:56-73` 使用 Mantine Modal、`lockScroll`（仅根层）、`closeOnEscape`、`trapFocus`、`returnFocus`；内容区 `maxHeight: calc(100dvh - 11rem)` 独立滚动（`:18-24`），footer 独立（`:25-34`）；`dialog-layer` 提供嵌套栈与焦点回收。`overlay-contract.spec.ts:96-138` 实测嵌套日期对话框 Escape/Tab 焦点往返。
4. **EntityModal 短视口/宽度**：`EntityModal.tsx:50-79` 使用 `max-w-full`、`maxHeight calc(100dvh - 1rem)`、`trapFocus`/`returnFocus`；`entity-modal-short-height.spec.ts:17-137` 覆盖 390×420/768×420/390×844/1280×720 与等效 640×360，验证 footer/主按钮可达及真实 Tab 序列。
5. **Skip link 与 `lang`**：`AppShell.tsx:348-353` skip link 指向 `#main-content`，`:548-555` main `tabIndex={-1}`；`i18n.ts:19-26` 在 `languageChanged` 写 `document.documentElement.lang`，e2e `i18n.spec.ts` 覆盖 `lang` 与切换后持久。
6. **i18n 基础**：`i18n.ts` 双语资源完整（各 667 key，缺失 0），en-US 静态、zh-CN 懒加载并在首帧前 `ensureLocaleForPrimaryLanguage`（`main.tsx`）；`LanguageSwitcher` 可见且 `aria-label` 明确目标语言。
7. **reduced-motion**：`styles.css:715-724` 全局 `prefers-reduced-motion: reduce` 降级动画/过渡/滚动行为；`modal`/Tooltip 过渡有明确 duration。
8. **CreateReport chip 浮层**：`CreateReport.tsx:725-759` 使用 Mantine Popover portal、`zIndex=350`、`middlewares={{flip:true, shift:{padding:12}}}`、`maxWidth calc(100vw - 24px)`，修复了旧的自绘裁剪问题；`DashboardPreferences.tsx:66-84` footer 存在且 `flex-wrap`。
9. **`.tc-seg` 折行**：`styles.css:388-416` 已 `flex-wrap: wrap`；`Trends.tsx:398-416` 另加 `max-sm:w-full max-sm:flex-wrap`，与 `trends-toolbar.spec.ts` 的 320/390 几何断言一致。
10. **Archive/Logs 移动 Tab**：Archive `flex flex-wrap`（`Archive.tsx:121`），Logs `overflow-x-auto` + 移动 `flex-nowrap`（`Logs.tsx:464`）；不再强制单行溢出页面（但 Tab URL 状态仍缺，见 F-CROSS-15）。
11. **a11y-contrast 注释中的历史缺陷已部分修复**：`DashboardChart.tsx:226` 图例文字已用 `var(--tc-text)`；`styles.css:183` soft `--tc-muted` 已为 `#5c6063`；`SettingsShell.tsx:63` Save 已恢复 `tc-btn-primary`；`TimezoneSelect.tsx:47` 已加 `withExpandedAttribute`。因此 `a11y-contrast.spec.ts:28-40`/`a11y.spec.ts:10-17` 的“已知红”注释需按当前代码复核/清理。
12. **window.confirm 清理**：已无运行时 `confirm()` 调用，`ConfirmDialog` 覆盖 Archive/Users/EntityEditor/MantineEntityList 等破坏性流程（例如 `Archive.tsx:217-236`、`Users.tsx:257`）。
13. **Delete statistics 透明化**：`en-US.json:544`/`zh-CN.json:544` 明确说明有意禁用，避免“静默失效”的旧问题（但入口形态仍可优化，见 F-CROSS-17）。
14. **`t("_24")` 不是缺键**：中英文均存在 `"_24": "Close"/"关闭"`（`en-US.json:25`/`zh-CN.json:25`）；当前问题是不透明 key 债，而非翻译缺失。
15. **基础 36.8px 控件**：`.tc-btn`/`.tc-icon-btn`/`.tc-input`/`.tc-select`（`styles.css:298-384`）为 36.8px，高于项目 36px 下限（但低于移动 44px 推荐）；不能因为 30px 工具栏问题否定整个体系。

---

## 五、审查缺口 / 未验证项（含验证步骤）

1. **浏览器运行时视觉/焦点/裁剪未实测**（本次无浏览器/服务器）。  
   - 验证：按 1440×900、1280×800、390×844、375×812 × light/soft/dark/dark-hc，逐页打开 Dashboard、Campaigns、Offers、Clicks/Conversions、Trends、CreateReport、Archive、Logs、Settings main/bots/system/geo-dbs/conversion-types、EntityEditor（新建/编辑）；检查 `documentElement.scrollWidth <= innerWidth`，检查 DateRange/HelpTip/ColumnPicker/HeaderMenu 的 `boundingBox` 与祖先 `overflow`，截图留证。
2. **200% 文本/页面缩放**：`docs/mobile-checklist.md:35-43` 仍是未勾选手工项；`entity-modal-short-height.spec.ts:77-87` 只有等效 640×360 视口，不是真实浏览器缩放。  
   - 验证：Chrome `chrome.tabs.setZoom(2)` 或 200% 文本缩放，覆盖 1280×800/1440×900 的表格、工具栏、Settings 表单、Modal/EntityModal；断言控件不遮挡/不截断、焦点可达。
3. **e2e peripheral 当前真实结果未跑**：本会话只 `--list`，没有执行 881 个 peripheral 测试；无法确认 `a11y.spec.ts`/`a11y-contrast.spec.ts` 当前是否仍有失败（文件头注释明显部分过期）。  
   - 验证：在 hermetically 启动服务后执行 `npx playwright test --project=peripheral --grep "a11y|contrast|mobile|keyboard|theme|i18n|design|responsive|overlay|trends-toolbar|entity-modal-short-height"`，记录失败数与截图；把结果写入报告/PR。
4. **PR #1533 的远端 CI 日志未取**：本地重放证明 base 可解析时两个门禁均会失败；远端是否因 `fetch-depth` 导致 fail-open 需确认。  
   - 验证：`gh run list --workflow ci.yml --branch main` 找到 #1533 merge 对应 run，`gh run view <id> --log` 搜索 `[design-gates]`/`[ux-gates]`；同时检查 `quality` checkout 的 `git rev-parse origin/main` 是否成功。
5. **Toast / live region 未验证**：`toast.ts` 使用 Mantine Notifications（`TcMantineProvider.tsx:92` 配置 position/zIndex），但未验证通知容器的 `aria-live`/role/键盘关闭行为。  
   - 验证：触发成功/失败/信息 toast，用 axe + 读屏/键盘检查 live region 公告、自动关闭时间与焦点不被抢走。
6. **虚拟键盘/滚动锁定**：`Modal` 有 `lockScroll`，但 `EntityModal` 为 false；真实 iOS/Android 键盘弹起、overscroll-behavior、背景滚动未验证。  
   - 验证：真机或 Chrome DevTools 移动模拟（带软键盘），检查输入时表单可视、背景不滚动、关闭后滚动恢复、焦点返回。
7. **数据充实下的移动表格**：`design-system-audit.spec.ts` 使用 `mockEntityApi` 默认空行；`mobile.spec.ts` 表格横滚被跳过；无法证明多列、长 ID、长 URL 在 390/375 下不溢出。  
   - 验证：用 14+ 列、长名称/32+ 字符 ID 的 fixture 跑 390/375，检查页面横溢与表格容器内横滚、冻结列/首列策略。
8. **#1526 部分原始断言文本缺失**：GeoDbs/ConversionTypes、DashboardPreferences footer 的具体原断言细节不在任务文本或仓库文档中；本报告只能给出当前代码状态与风险。  
   - 验证：由协调者补充 issue 原文或链接后逐条对照。
9. **视觉回归/截图基线**：`parity/visual.spec.ts`、`parity/states.spec.ts` 在 CI/REMOTE 被 `testIgnore` 排除（`playwright.config.ts:49-56`）；本地基线在 Windows 生成，Linux CI 不可移植。未验证 `e2e-report` 是否有任何截图门禁（当前无）。  
   - 验证：如需视觉回归，建立 Linux 基线并单独 job/容器运行；至少把 4 主题 × 390/1440 的少量 smoke 截图纳入审计报告。
10. **不透明 key 和硬编码文案的完整清单**：静态扫描是近似的、排除测试文件；需人工按页面确认哪些是用户可见/可访问文本。  
    - 验证：用 `rg`/codemod 生成清单并建 issue/分批 PR，避免在本评审中直接改源码。
11. **Mantine filled/current computed colors**：本报告的 3.45/3.28 基于 Mantine 默认 palette 与测试注释；Mantine 实际 CSS var 解析受 theme/resolver 影响，需浏览器 computed style 验证。  
    - 验证：在 light/soft/dark 下计算 ConfirmDialog danger、S2SLogs active、Notifications 的实际 `color/background-color` 对比度。
12. **文档漂移**：`docs/mobile-checklist.md`（自动化覆盖声明）、`docs/e2e-strategy.md`（111 spec 统计 vs 当前 112 spec / 87 listed）、`docs/design-interaction-cloudflare-review-plan`（a11y 仅 critical 的旧描述、phase 4 验收要求）与当前代码有偏差。  
    - 验证：同步文档或标注“已过时 → 指向新证据”，并纳入 `docs/README.md` 索引（AGENTS §8）。

---

## 六、建议的收敛顺序（跨维度）

1. **先保证“看得见”**：修复 CI base/fetch-depth，令设计/UX 门禁真实执行（F-CROSS-09）；在 e2e-report 增加 audit 子集（F-CROSS-01），修正 mobile 文档。
2. **再修复可测的颜色/焦点**：focus ring token + 单测读 CSS（F-CROSS-02）；Mantine filled/danger token（F-CROSS-03）；移除 `outline-none` 输入焦点问题（F-CROSS-08）。
3. **修触控与移动浮层**：30px 工具栏（F-CROSS-04）；DateRange 宽度/portal/i18n（F-CROSS-05）；侧栏焦点陷阱/Escape（F-CROSS-12）。
4. **修数据丢失与语义**：Settings 未保存拦截（F-CROSS-07）；表格 aria-scope/sort（F-CROSS-10）；表单错误关联（F-CROSS-14）。
5. **逐步内容治理**：i18n 硬编码与 `_N` key（F-CROSS-06）；日期/时区统一（F-CROSS-13）；Tab URL（F-CROSS-15）；深色表面积 border/shadow（F-CROSS-16）；占位动作（F-CROSS-17）。

---

**报告结束**。本文件只包含只读审查结论；未改动任何源码/配置，未创建 issue。
