# 前端评审：实体编辑器、表单与浮层/弹窗/抽屉

- **评审日期**：2026-12-15
- **评审对象工作区**：`.agents/worktrees/keitaro-dense-toolbar`
- **实际基线**：HEAD `3eafaa4928b920ba7b025c6f360a384fcb2319c2`；`git diff 1602dc269020f7fd260f8f7fb57db0b16778d223..HEAD -- web/src` 为空，即 `web/src` 内容与指派基线 `origin/main` `1602dc2` 一致（HEAD 额外含 #1532/#1533 的测试/文档提交，未改本次相关源码）
- **评审方式**：只读源码审查；未修改源码、未提交、未创建 GitHub Issue、未运行浏览器/E2E（运行时项明确标注 `[未验证]`）
- **审查范围**：`web/src/pages/EntityEditor.tsx`、`web/src/components/{EntityModal,Modal,ConfirmDialog,PostmarkModal,StatusModal,...}`、EntityEditor 相关表单组件（OfferSettingsEditor、OfferValuesEditor、InboundParametersEditor、OutboundTrackingBuilder、FlowPoolEditor、FlowFiltersEditor、FlowBotUaEditor、FlowAttachDialog、FlowCreationRecovery、FlowProgressionSummary、CampaignMabDialog、CampaignTrackingLink、CampaignClickApi、DateRange、FilterDialog、SavedReportsPopover、SimulateTrafficModal、StatusModal、PostbackModal、BlackWhiteListsModal、CloudflareDomainsPanel、LandingRoutingPanel、LandingSimulatorDrawer）、`web/src/lib/dialog-layer.ts`、`web/src/lib/entity-leave-guard.ts`、`web/src/lib/entity-editor-module.test.ts` 及相关 e2e
- **已按要求核对的项目规范**：`AGENTS.md`、`docs/acceptance-contract.md`、`docs/mobile-checklist.md`、`docs/industry-benchmark.md`、`ops/scripts/dev/check-design-gates.mjs`、`ops/scripts/dev/check-ux-gates.mjs`、`web/src/styles.css`、`web/src/components/TcMantineProvider.tsx`
- **关联旧 Issue / PR 基线**：#881（设计/交互收敛）、#1195（UX 前端架构）、#1526（弹层/Tab/表单审查）、#1528（已合入的弹层修复）、#1535（评审发现及 Top 5）

> 说明：本报告不把外部文档中的机制性断言当作事实；所有结论均回代码核对，并给出 `file:line`。`[未验证]` 表示需要浏览器/真机运行证据的项，不代表已经复现。

---

## 总览

### 总体判断

本轮代码在浮层底座上有实质进步：`Modal.tsx` 已收敛到 Mantine Modal（滚动体、footer、`lockScroll`、`closeOnEscape`、`trapFocus`、`returnFocus`），`EntityModal` 已开启 `trapFocus`/`returnFocus`，`dialog-layer` 提供了按 depth 排序的 Escape/焦点栈，`RelationSelect` 也已接入 `useEscapeLayer` 并补回 `aria-selected`。但**整页实体编辑器的 Escape 归属与 Mantine 自带浮层/原生 Modal 之间仍存在系统性冲突**，且长表单整页化后主操作栏没有固化、表单 onSubmit 可绕过按钮禁用、Create Flow 草稿与浏览器关闭没有脏保护。浮层/编辑器还存在加载失败空白表单、历史 JSON 静默丢失、裸 Mantine Modal 双重 Escape、移动端 DateRange 溢出等缺陷。

### 分布

| 严重度 | 数量 | 主题 |
|---|---:|---|
| P0 | 0 | 本轮未发现确定会造成不可恢复视觉遮挡/立即数据破坏的 P0；同实体 SPA 路由复用的数据覆盖问题列 P2 并需运行时复现 |
| P1 | 10 | Escape 栈盲区、CampaignMabDialog 双重 Escape、Create Flow 草稿丢失、整页操作栏不固化、DateRange 移动端溢出、Landing 加载失败空白表单、表单 Enter 绕过禁用/校验/防重 |
| P2 | 10 | modal footer 未固化、EntityModal 不锁滚动、次要浮层草稿/进行中关闭、错误无重试、`?flow` 内嵌形态、Tab 非 URL、非法 JSON 丢失、破坏性动作无确认、a11y/触控、i18n、beforeunload、e2e 漂移 |
| P3 | 1 | 浮层长文本换行、禁用占位控件等 polish（并入改进建议与已核实项） |

### 关键结论

1. **Escape 栈只对“已注册层”正确**。`dialog-layer` 的编辑器层用 `window` **capture** 监听并 `stopImmediatePropagation()`；而 TimezoneSelect、TemplateCombobox、FlowFiltersEditor 的 Mantine MultiSelect、FilterDialog 内的 DateRange Popover、LandingSimulatorDrawer 的裸 Mantine Modal 都没有注册更高层。结果是**下拉展开时按 Esc 会关闭/离开整个编辑器或外层 Modal**，而不是只收起下拉（#1148 的同类问题只修了 RelationSelect）。
2. **CampaignMabDialog 是另一种双重处理**：裸 Mantine Modal 默认 `closeOnEscape` 在 window capture 关闭弹窗，而 Campaign 页面自己的 `window` keydown 处理器不检查该 Modal，仍执行 `navigate(leaveTo)`，导致一次 Esc 同时关弹窗并离开 Campaign。
3. **长表单整页化后操作栏未固化**：offers/landings/flows/page 编辑器把 Save 放在顶部 header，滚动到长表单/短视口下部后必须滚回顶部；modal 内则有多处把按钮放在滚动 body 末尾而不是 `Modal` 的 `footer` 插槽。
4. **表单可被 Enter 绕过按钮状态**：Campaign/全页编辑器/页面编辑器的 `<form onSubmit>` 只检查 `selectorCatalogBlocked`，不检查 `campaignSaveDisabled`、`isPending`、`listsInvalid` 等；按钮禁用无法阻止 Enter 隐式提交，存在重复提交与提交无效数据路径。
5. **Create Flow 模态的整份草稿（flowForm/rows/pools/monitoringDrafts）不在编辑树 dirty 判定中**，Esc/遮罩/X/Cancel 会直接清空；请求进行中（creation locked/pending）也能被 Esc/遮罩关闭。
6. **Landing 编辑页缺少 `q.isError` 分支**：查询失败时会落入默认空表单，不显示错误/重试，用户补齐名称后甚至可能保存覆盖原 Landing。
7. **e2e 与实现明显漂移**：`entity-modal-short-height.spec.ts`、`flow-drafts.spec.ts`、`overlay-contract/click-log/reports` 的“Custom start time”断言等仍引用已移除的旧 UI；e2e 已按 2026-12-15 决策改为异步非阻塞报告，漂移不会阻断合并，但也意味着这些编辑器/浮层缺陷不会被门禁捕获。

---

## Findings

### F-MODAL-01 [P1] 未注册的蒙层/下拉被整页编辑器 capture 级 Escape 抢先关闭，而不是只收起最上层浮层

- **页面/组件**：`web/src/lib/dialog-layer.ts`、`EntityEditor.tsx`、`TimezoneSelect.tsx`、`TemplateCombobox.tsx`、`FlowFiltersEditor.tsx`、`DateRange.tsx`、`FilterDialog.tsx`、`LandingSimulatorDrawer.tsx`
- **代码证据**：
  - `web/src/lib/dialog-layer.ts:74-100`：dialog 层在 `window.addEventListener("keydown", onKey, true)` 中按栈顶判定并执行 `preventDefault()` + `stopImmediatePropagation()`，随后调用 `close.current()`。
  - `web/src/lib/dialog-layer.ts:119-143`：只有显式调用 `useEscapeLayer` 的 popup 才进入栈；`useEscapeLayer` 也只在 active 时注册。
  - `web/src/pages/EntityEditor.tsx:1377`：所有非 campaign 编辑器（offers/flows/landings/sources/networks/groups/domains）都注册 `entityModalLayer` 处理 Escape；`EntityEditor.tsx:1364-1371` 为 Campaign 内 Create Flow 模态注册 `inlineFlowLayer`。
  - `web/src/components/TimezoneSelect.tsx:44-67`：Mantine `Combobox` + 自定义 `Combobox.Target`，**没有** `useEscapeLayer`，也没有 onKeyDown Escape 处理。
  - `web/src/components/TemplateCombobox.tsx:64-80`：自研 listbox 仅在输入框 React `onKeyDown` 里 `e.stopPropagation()` 并关闭；但 window capture 的 dialog-layer 已在事件到达 input 之前拦截并 `stopImmediatePropagation()`。
  - `web/src/components/FlowFiltersEditor.tsx:267-277`：`MultiSelect` 是 Mantine Combobox，未注册 dialog-layer；渲染在 Flow 编辑器、Landing 的 `LandingRoutingPanel` 以及 Campaign 的 Create Flow 模态内（`EntityEditor.tsx:2377-2382`、`2729-2732`、`3357-3362`；`LandingRoutingPanel.tsx:32` 附近复用 FlowFiltersEditor）。
  - `web/src/components/DateRange.tsx:125-140`：Popover 本身无 `useEscapeLayer`；在 `FilterDialog.tsx:196-247` 中 DateRange 嵌套在 Modal 内。Modal 的 `Modal.tsx:13` 通过 `useDialogLayer` 注册 capture 级 Escape，先于后挂载的 DateRange Popover 执行，因此 Esc 会关闭整个 FilterDialog，而不是关闭日历。
  - `web/src/components/LandingSimulatorDrawer.tsx:72-79`：在 Landing 编辑页内使用**裸** `@mantine/core` Modal；Esc 先被 EntityEditor 的 `entityModalLayer`（capture）抢走，执行 `close()` 离开编辑器，而不是关 Simulator。
- **当前行为**：上述浮层打开时按 Esc，事件被页面的 dialog 层/Modal 层消费：整页编辑器直接发起 `close()/navigate(leaveTo)`（脏时弹离开确认），FilterDialog 整个关闭，Create Flow 弹窗被关闭；最上层下拉/日历没有机会自行关闭。Mantine MultiSelect 自带的组合框 Esc 逻辑（输入框 keydown）也永远收不到事件。
- **规范/共识/项目规范**：WAI-ARIA APG 对话框/组合框模式要求 Escape 每次只关闭最上层可交互层；项目自身 `dialog-layer.ts` 注释也明确“Escape 必须由最上层可交互层消费”；`#1148` 已把这一约定用于 RelationSelect（`RelationSelect.tsx:152` 的 `useEscapeLayer(close, dropdownOpen)`）。
- **用户影响**：在编辑 Flow 的 Filters/多选、Offer 的时区、Source/Network 的模板、落地页的分流过滤器、FilterDialog 的日期选择时，误按 Esc 会丢失当前选择/离开整页编辑器；Form 草稿可能被弹确认（甚至直接丢弃），是高频键盘操作阻塞点。
- **建议修复**：
  1. 给所有可展开浮层（TimezoneSelect、TemplateCombobox、FlowFiltersEditor 的 MultiSelect/SegmentedControl？菜单、DateRange Popover、LandingSimulatorDrawer 的 Modal）统一接入 `useEscapeLayer` 或改造为项目 `Modal`/`Combobox` 包装层，确保展开时注册为更高层。
  2. 或在 `dialog-layer` 顶层 EOI 判定中兼容 Mantine 的 `data-mantine-stop-propagation="true"` 标记，并让页面编辑器层在检测到任何打开中的 Combobox/Popover/Modal 时直接让出 Escape；无论选哪种，都要保持“一次 Esc 只关一层”。
  3. 对裸 Mantine Modal 统一替换为 `Modal` 组件或用 `useDialogLayer` 注册（见 F-MODAL-02）。
  4. 为 Modal 内部 popup 增加栈深度测试：Modal -> Combobox -> Esc 只关 Combobox；再次 Esc 关 Modal；再次 Esc 触发页面离开。
  5. 在 e2e 中为 TimezoneSelect、TemplateCombobox、MultiSelect、FilterDialog->DateRange 逐一增加 Esc 回归用例。
- **验收与测试建议**：
  - `FlowFiltersEditor` 的 MultiSelect 展开后按 Esc：下拉关闭、编辑器仍在、URL 不变；再按 Esc 才触发离开确认。
  - `FilterDialog` 内 DateRange 打开后 Esc：日历关闭、FilterDialog 保持、日期触发按钮重新聚焦；FilterDialog 内再次 Esc 才关闭弹窗（保留现有 `overlay-contract.spec.ts` 的意图，更新其过期 UI 选择器）。
  - `TemplateCombobox`/`TimezoneSelect`：输入框聚焦展开 -> Esc 只收起下拉，不触发 page Escape。
  - `LandingSimulatorDrawer`：Esc 关闭 Simulator，不离开 Landing 编辑页。
- **关联 issue/去重**：#1148（已修 RelationSelect，未覆盖其余浮层）；#1526 弹层底座；#1535 未涵盖该 Escape 栈盲区；与 F-MODAL-02、F-EDITOR-01 相关但不重复。
- **置信度**：高（代码路径可静态证明；具体浏览器事件顺序仍受 Mantine 监听注册顺序影响，建议用 e2e 复验）。

### F-MODAL-02 [P1] CampaignMabDialog 使用裸 Mantine Modal，Esc 会同时关闭弹窗并离开 Campaign

- **页面/组件**：`web/src/components/CampaignMabDialog.tsx`、`web/src/pages/EntityEditor.tsx`（Campaign 分支）
- **代码证据**：
  - `web/src/components/CampaignMabDialog.tsx:103-139`：直接 `import { Modal } from "@mantine/core"`，`opened={open}`、`onClose={() => setOpen(false)}`，未使用项目 `Modal` 包装、未注册 `useDialogLayer`。
  - `web/src/pages/EntityEditor.tsx:1354-1362`：Campaign 页面注册 `window.addEventListener("keydown", onKey)`（非 capture，且只排除 `flowOverlayId/flowOpen/attachOpen`，不排除 MAB Modal），触发 `navigate(leaveTo)`。
  - `web/src/pages/EntityEditor.tsx:2808`：`<CampaignMabDialog ... />` 位于 Campaign 头部。
- **当前行为**：Mantine Modal 的 `useWindowEvent("keydown", ..., { capture: true })` 在 Esc 时调用自身的 `onClose` 关闭 MAB 弹窗（Mantine 默认 `closeOnEscape` 为 true）；事件继续冒泡/传播到 Campaign 的 window bubble handler，执行 `navigate(leaveTo)`。Campaign 干净时直接离开 `/campaigns/:id`；脏时先弹出 `SingleLeaveBlocker` 的离开确认，用户会经历“弹窗关闭 + 意外离开/确认”的连锁行为。`[未验证]` Mantine 的具体监听注册顺序依赖实际渲染顺序，但两个结果都不可接受。
- **规范/共识/项目规范**：APG 要求 Esc 只关闭当前最上层 Modal；`EntityEditor.tsx:1372-1377` 注释明确“内嵌子弹窗各自 useDialogLayer 叠加为更高层并独占 Escape”，MAB 弹窗没有遵守该约定。
- **用户影响**：打开 MAB 预览后按 Esc 可能丢失 Campaign 编辑上下文、触发离开确认或离开页面；键盘用户无法可靠关闭 MAB 弹窗。
- **建议修复**：
  1. 将 `CampaignMabDialog` 的裸 Mantine Modal 改为项目 `Modal` 组件（自动获得 `useDialogLayer` + `DialogDepth` + `lockScroll` + `trapFocus` + 统一 z-index），或接 `useDialogLayer`/`useEscapeLayer` 并关闭 `closeOnEscape` 的重复处理。
  2. Campaign 的 window keydown 处理器改为基于 `hasActiveDialogLayer()`/`topLayer()` 或 capture 栈判定，不直接无条件 `navigate`。
  3. 给 MAB Modal 增加 `useEscapeLayer` 与焦点归还测试。
  4. 在 `campaign-flow-modal.spec` 或新增 MAB e2e 中覆盖“Esc 只关 MAB、URL 不变”。
  5. 检查同一类裸 Mantine Modal（`LandingSimulatorDrawer`）并统一处理（与 F-MODAL-01 合并修）。
- **验收与测试建议**：`/campaigns/1` 打开 MAB（mock API 返回空 byFlow 或简单 flow），按 Esc：MAB dialog 消失，`page.url()` 仍为 `/campaigns/1`，Campaign 表单未触发离开确认；脏表单场景下再按 Esc 才走离开确认。Tab 焦点留在 MAB 内并回到触发按钮。
- **关联 issue/去重**：与 F-MODAL-01 同属“浮层未注册 dialog 层”，但机制不同（Mantine Modal 默认 capture + 页面 bubble 双重处理）；#1535 的“EntityModal Esc 契约”未覆盖 MAB。
- **置信度**：高（代码静态可确认页面 handler 未排除 MAB；Mantine 默认 `closeOnEscape: true` 为库默认值）。

### F-MODAL-03 [P1] Create Flow 模态草稿没有脏确认/未进入编辑树守卫，请求中也可被 Esc/遮罩关闭

- **页面/组件**：`web/src/pages/EntityEditor.tsx`（Campaign 页 Create Flow）、`web/src/components/EntityModal.tsx`
- **代码证据**：
  - `web/src/pages/EntityEditor.tsx:1235-1246`：`resetInlineFlow()` 直接 `setFlowOpen(false)` 并把 `flowForm` 重置为 `EMPTY_FLOW`、清空 `newFilterDraftCount/newFlowRows/newLandingPool/newOfferPool/newFlowMode/flowTab/monitoringDrafts/validateMonitoring`；无确认、无 dirty 检查。
  - `web/src/pages/EntityEditor.tsx:1349-1371`：`close()` 直接 `navigate(leaveTo)`；`inlineFlowLayer` 的 Escape 回调直接 `if (flowOpen) resetInlineFlow()`。
  - `web/src/pages/EntityEditor.tsx:1151-1155`：编辑树 dirty 判定只包含 `formRef`、flows 的 `flowPayloadNowRef`、domains 的 `moreHosts`；**不包含** `flowOpen` 时的 `flowForm/newFlowRows/newLandingPool/newOfferPool/monitoringDrafts`。
  - `web/src/pages/EntityEditor.tsx:3190-3430`：Create Flow 模态的关闭 X、Cancel、Apply 都调用 `resetInlineFlow`；`EntityModal.tsx:43-72` 的 Overlay `onClick={onClose}` 与 Mantine Root `onClose` 也走同一 `onClose`。
  - `web/src/pages/EntityEditor.tsx:3244` 只把表单 fieldset `disabled={creation.isPending || creation.locked}`，但 Escape/遮罩/X 不检查 `creation.isPending/locked`，请求进行中仍可关闭并清空草稿。
- **当前行为**：用户在 Create Flow 中填了名称/条件/过滤/池/监控任务后，点遮罩、按 Esc、点 X 或 Cancel，全部草稿立即丢失且无确认；浏览器后退如果父 Campaign 干净，`SingleLeaveBlocker` 看到父 form 未 dirty，会直接离开 Campaign，草稿丢失。请求进行中按 Esc 也会关闭模态，而 Flow 创建仍在后台进行/恢复 UI 被隐藏。
- **规范/共识/项目规范**：`impeccable-critique` 要求破坏性流程有未保存意识与确认；项目本身在 `EntityEditor.tsx:905-924`、`1148-1160` 为整页编辑器实现了 `SingleLeaveBlocker`/编辑树 dirty，说明 Create Flow 也应纳入同一状态模型；`#612/C05` 精神是“关闭或离开前保护未保存草稿”。
- **用户影响**：多标签/多区块的 Flow 创建表单容易因一次误触遮罩或 Esc 全部丢失；慢网络下创建中关闭对话框会造成不确定状态，页面不再显示恢复/重试入口。
- **建议修复**：
  1. 建立 `inlineFlowDirty` 派生状态（比较 `flowForm/newFlowRows/newLandingPool/newOfferPool/monitoringDrafts` 初始值），将其并入 `registerEditTreeGuard.isDirty` 或只在 `flowOpen` 时注册。
  2. 为 `resetInlineFlow` 增加请求确认路径：dirty 时弹 `ConfirmDialog`（复用 `editorConfirm` 或局部确认），`creation.isPending/locked` 时禁止关闭并禁用 X/Cancel/遮罩/Esc。
  3. Escape 回调与 Overlay `onClose` 统一走该受保护的 `requestCloseInlineFlow`，不要直接 reset。
  4. 浏览器 back/退出时依赖编辑树 dirty 拦截；若 Create Flow 草稿独立于父表单，必须注册为 dirty。
  5. 增加 e2e：填 Flow 名称/过滤条件 -> Esc/遮罩/Cancel -> 出现确认；Cancel 确认后草稿仍在；Apply 后关闭；pending 时 Esc 不关闭。
- **验收与测试建议**：在 `flow-drafts.spec.ts` 或新增用例中验证（注意该 spec 现有保存后 URL 断言已过时，见 F-TEST-01）；另外用浏览器 `goto('/campaigns/1')` -> Create Flow -> 输入 -> `history.back()` 验证 dirty 拦截。
- **关联 issue/去重**：#612/C05 脏保护、#1148 模态统一、#1526 弹层；与 F-MODAL-08（其他浮层草稿）同族，可共用一个 dirty-confirm 机制。
- **置信度**：高。

### F-MODAL-04 [P1] 整页编辑器的保存操作栏未固化，长表单/短视口下 Save 滚出视口

- **页面/组件**：`web/src/pages/EntityEditor.tsx`（fullpage/landing/campaign/page 分支）
- **代码证据**：
  - fullpage（offers/flows 编辑）：Save 只在顶部 header `EntityEditor.tsx:2525-2540`；页面主体 form（`:2576-2606`）末尾没有 footer/actions；没有 sticky/fixed 类（对 EntityEditor 全文检索 `sticky|fixed|bottom-0` 仅命中无关文本）。
  - landing：Save 只在顶部 header `EntityEditor.tsx:2673-2682`；表单页面滚动。
  - campaign：顶部 Save `EntityEditor.tsx:2809-2818` + 左侧 form 底部 Save `3011-3017`；两者都不 sticky，左栏表单很长时顶部按钮先滚走、底部按钮需滚到底。
  - page 对象（sources/networks/domains/groups）：`editorBody` 的 header `:3478-3517` 没有 Save，`footer("Save")` 在 `form` 内部 `:3679`，也不是 sticky；且 `editorBody` 原本为固定高度弹层写的 `overflow-hidden`/`flex-1` 容器被直接放进普通页面 section（`:3554-3561`），在页面高度下不形成独立滚动区的 sticky footer。
  - 旧 e2e `e2e/entity-modal-short-height.spec.ts:29-51,71-118` 仍以 `entity-modal` + 底部固定 footer 为目标，但 offers/landings/sources 现在分别走 fullpage/landing/object-editor，该测试已不覆盖当前布局。
- **当前行为**：页面滚动到长表单（Flow Schema 多行/池、Offer Settings、Sources/Networks 参数、Campaign Lists 等）下部时，主 Save/Cancel 操作不在视口内；短视口（390×420、640×360、200% 缩放）更明显。用户必须回到顶部才能保存，或忘记保存。
- **规范/共识/项目规范**：`impeccable-critique` 要求长表单/抽屉有 sticky action footers；`docs/mobile-checklist.md` 要求长表单可滚动且关闭/主操作可触达；#610 的原始验收意图就是“短视口不裁掉提交操作栏”，但整页化后在页面级没有对应替代。
- **用户影响**：高频编辑任务增加滚动与误离开风险；移动端用户填完表单后找不到 Save；审阅验收项无法再被旧 e2e 证明。
- **建议修复**：
  1. 为 fullpage/landing/page 编辑器统一增加底部粘性操作栏（`position: sticky; bottom: 0` + surface 背景 + border-top），或在顶部 header 使用 sticky 工具栏。
  2. 保证安全区（iOS `env(safe-area-inset-bottom)`）与 `z-index` 低于浮层，避免覆盖内容最后一行；长表单底部留 padding。
  3. 把 `editorBody` 的 `overflow-hidden/flex-1/min-h-0` 容器改为页面布局语义（或明确 page 模式使用普通流式布局，不再依赖弹层高度）。
  4. e2e 用新的 `fullpage-entity-editor`/`landing-page-editor`/`object-editor` 重写 #610 短视口矩阵（390×420/768×420/640×360），断言主按钮 boundingBox 在视口内且可点击；增加 200% 缩放人工/浏览器测试。
  5. 同步更新 `docs/mobile-checklist.md` 的“长表单/footer”条目和旧 spec。
- **验收与测试建议**：390×420 下打开 `/flows/f1`（Schema 长内容）滚动到底，Save 仍在视口内且可 trial click；1440×900 下长表单底部 Save 可见；不遮挡表单最后字段；与 F-MODAL-05（弹层 footer）一起验收。
- **关联 issue/去重**：#610、#1148 E3、#1526、#1535 的“弹窗膨胀/布局”议题；旧 `entity-modal-short-height.spec.ts` 需重写（见 F-TEST-01）。
- **置信度**：高（源码无 sticky/fixed 样式；运行时具体滚动容器表现需浏览器复验）。

### F-MODAL-05 [P2] 多个浮层的操作按钮放在滚动 body 末尾，未使用 `Modal` 的 footer 插槽

- **页面/组件**：`web/src/components/Modal.tsx`、`FlowAttachDialog.tsx`、`PostbackModal.tsx`、`BlackWhiteListsModal.tsx`、`SimulateTrafficModal.tsx`、`StatusModal.tsx`、`FlowFavouriteInsert.tsx`
- **代码证据**：
  - `web/src/components/Modal.tsx:18-38,75-77`：Modal 支持 `footer` 插槽，footer 固定在滚动体之外（`Box` 滚动区域与 `<footer>` 分离）。
  - `web/src/components/FlowAttachDialog.tsx:101,224-242`：取消/Attach 按钮在 body 末尾，没有 `footer`。
  - `web/src/components/PostbackModal.tsx:121,188-203`：取消/Save 在 body 内。
  - `web/src/components/BlackWhiteListsModal.tsx:82,137-150`：取消/Save 在 body 内。
  - `web/src/components/SimulateTrafficModal.tsx:55,161-179`：Simulate 按钮在 body 中段。
  - `web/src/components/StatusModal.tsx:208-216`：无 footer（按钮需求少，但长内容需滚动）。
  - 对比 `FilterDialog.tsx:196-250` 正确使用 `footer` 插槽。
- **当前行为**：`ModalLayer` 的 body 有 `maxHeight: calc(100dvh - 11rem); overflow-y: auto`；在短视口/长内容（FlowAttach 表格、Postback 模板、BlackWhiteLists 规则表）中，用户必须滚到内容底部才能看到操作按钮；按钮会随内容滚走。
- **规范/共识/项目规范**：`docs/mobile-checklist.md` 与 `impeccable-critique` 要求模态操作栏可触达/固定；项目 `Modal` 已提供 footer 插槽但调用方未使用。
- **用户影响**：移动端/短视口增加额外滚动与误触风险；主操作不可见。
- **建议修复**：
  1. 将 FlowAttachDialog、PostbackModal、BlackWhiteListsModal、SimulateTrafficModal 的操作按钮移入 `Modal footer={...}`（Modal 已有 footer 固定机制）。
  2. 保留 modal 顶部关闭 X；footer 按钮在移动端保持 44px 高度。
  3. 为 body 底部保留 padding，避免内容被 footer 遮挡。
  4. 增加 390×844 与 640×360 弹层 footer 可达 e2e（对 FlowAttach/Postback/BlackWhiteLists 各一条）。
  5. 把“操作栏是否固定”写入设计评审清单/门禁（可扫描 Modal 内尾部按钮或截图）。
- **验收与测试建议**：打开 PostbackModal（模板折叠内容展开）与 FlowAttachDialog（长列表）在 390×420 下，footer 按钮 boundingBox 位于视口内，不需要滚动 body 即可点击；body 内容仍可独立滚动。
- **关联 issue/去重**：#610 短视口、#1526 弹层、#881 设计一致性；与 F-MODAL-04 同一原则，可同 PR 处理。
- **置信度**：高。

### F-MODAL-06 [P1] DateRange 固定 680px 且 `withinPortal={false}`，移动端/Modal 内溢出或被裁剪

- **页面/组件**：`web/src/components/DateRange.tsx`、`FilterDialog.tsx`（以及 LogQuickFilterBar/CreateReport/Dashboard 使用处）
- **代码证据**：
  - `web/src/components/DateRange.tsx:125-133`：`Popover` 固定 `width={680}`、`withinPortal={false}`，`trapFocus`；`Popover.Dropdown` 在 `:140-191`。
  - `web/src/components/DateRange.tsx:89-118`：定位锚用 `position: fixed` 的不可见 span 贴合触发按钮矩形；`withinPortal={false}` 时 Dropdown 留在父级 DOM，父级若 `overflow-y:auto` 会同时裁剪 x 轴。
  - `web/src/components/DateRange.tsx:162`：`numberOfColumns={2}` 固定两列日历，窄屏宽度更明显。
  - `web/src/components/FilterDialog.tsx:196-247`：FilterDialog 使用 Modal（body 可滚动），DateRange 在 body 内；触发按钮 `minHeight: 32`（`:234`），低于项目触控建议。
  - 旧 e2e `overlay-contract.spec.ts` 仍期望“390px date portal”和“Custom start time”字段（`:149-167`、`:65-72`、`:152`），但当前 DateRange 已是 Mantine DatePicker（无 Custom start time），属于过时断言（见 F-TEST-01）。
- **当前行为**：[未验证] 375/390 视口打开 FilterDialog 或点击工具栏 DateRange 时，680px 宽 Popover 可能超出视口造成横向溢出/被 body 的 `overflow-y:auto` 裁切；两列日历在窄屏不可完整显示。`withinPortal={false}` 也让浮层无法在 Modal/滚动容器上层稳定显示，与 `impeccable-critique` 的 portal 逃逸要求相反。
- **规范/共识/项目规范**：`docs/acceptance-contract.md` 要求窄屏无非预期横滚、控件无遮挡；`docs/mobile-checklist.md` 要求 DateRange 移动端可用；项目 `check-design-gates` 鼓励使用 Mantine Portal；Mantine `Popover` 的 `middlewares.shift/flip` 没有在消费方启用 `withinPortal`，无法跨容器修正。
- **用户影响**：移动端用户无法完整查看/操作日期范围，可能横向滚动或点不到预设/日期；FilterDialog 中日期浮层被 Modal 滚动区域裁剪。
- **建议修复**：
  1. DateRange 改为 `withinPortal`（默认 true 或显式 `withinPortal`），并设置 `middlewares={{ flip: true, shift: { padding: 12 } }}`。
  2. 取消固定 `width={680}`：桌面用 `width={Math.min(680, ...)}` 或 `width="target"` + 响应式，移动端宽度 `calc(100vw - 24px)`；日历 `numberOfColumns={viewport>=640 ? 2 : 1}` 或使用 Mantine DatePicker 的响应式容器。
  3. 修正 `targetStyle` 的 fixed 锚点在 portal 下的定位策略（可用 Mantine Popover.Target 包裹真实触发按钮，或让 DateRange 接收触发按钮 ref，避免 document.querySelector 猜测）。
  4. 触发按钮最小高度提高到 44px（移动端）并保持 `aria-expanded`/`aria-controls`。
  5. 新增 375/390/1440 三视口 DateRange 打开截图/几何 e2e：dropdown 四边在视口内、`scrollWidth <= innerWidth`、可点击 Yesterday/日期。
- **验收与测试建议**：`/reports/clicks` 390×844 打开 FilterDialog -> Date range：日历完全可见，页面无横向滚动；点击预设后关闭；再次打开可选中日期；关闭后焦点回到触发按钮。
- **关联 issue/去重**：#47/#229（DateRange 历史）、#881 Mantine 收敛（74513027 引入）、#1535 浮层越界；与 F-TEST-01 的过时 Custom start time 断言联动。
- **置信度**：高（代码固定宽度/非 portal 明确；具体溢出几何为 `[未验证]` 运行时项）。

### F-MODAL-07 [P2] EntityModal 关闭 `lockScroll`，Create Flow 模态打开时背景页面仍可滚动

- **页面/组件**：`web/src/components/EntityModal.tsx`、`web/src/pages/EntityEditor.tsx:3190-3430`
- **代码证据**：
  - `web/src/components/EntityModal.tsx:52-71`：`MantineModal.Root` 显式 `lockScroll={false}`、`closeOnEscape={false}`、`trapFocus`、`returnFocus`。`closeOnEscape=false` 由调用方 `useDialogLayer` 提供是合理设计（#1535 关于“缺 Esc”的断言已部分失效），但 `lockScroll=false` 对顶层 Create Flow 模态仍生效。
  - `web/src/components/Modal.tsx:63` 对共享 Modal 仅在 `depth === 1` 时 `lockScroll`；对照 EntityModal 没有等价的顶层锁定。
  - `web/src/pages/EntityEditor.tsx:3190-3203`：Create Flow 是顶层模态，背景是 Campaign 整页（可滚动）。
- **当前行为**：Create Flow 模态打开时，wheel/触摸在遮罩上或模态外的滚动会滚动背景 Campaign 页面（尤其移动端）；模态内容本身已有 `overflow-y:auto`，两层滚动竞争。`[未验证]` 不同浏览器对 Mantine `lockScroll=false` + 自定义 Overlay 的具体滚动传递。
- **规范/共识/项目规范**：APG/项目 Modal 约定顶层模态背景防穿透滚动；`docs/mobile-checklist.md` 长表单滚动不应带动底层页面；#1535 也提出此点。
- **用户影响**：移动端滑动模态正文时容易带着背景滚动，关闭模态后位置跳变；长表单操作不稳定。
- **建议修复**：
  1. 在调用方传入 `lockScroll={dialogDepth === 0 || dialogDepth === 1}` 的显式规则，或让 EntityModal 接收 `lockScroll` 并在顶层默认 true、嵌套时 false，避免嵌套锁冲突。
  2. 与 `Modal` 共用同一 `useDialogLayer` + lockScroll 策略；评估 `dialogRef` 存在时使用 Mantine 的 RemoveScroll body lock。
  3. 为 Overlay 增加 `overscroll-behavior: contain` 并验证移动端滚动只在 modal body 内。
  4. 增加 390×844 触摸/滚轮 e2e：模态打开时滚动 body，背景 `scrollY` 不变。
  5. 同步更新 `entity-editor-module.test.ts` / 注释，说明顶层与嵌套的 lockScroll 规则。
- **验收与测试建议**：在 Campaign 页打开 Create Flow，页面滚到 y=600 后打开模态；在模态 body 滚动/滚轮后 `window.scrollY` 仍为 600；关闭后背景位置未变化。
- **关联 issue/去重**：#1535 P1 EntityModal lockScroll（其“缺 Esc”部分不成立，见已核实项）；#610 短视口。
- **置信度**：高（配置明确）；运行时滚动表现为 `[未验证]`。

### F-MODAL-08 [P2] 次要浮层/表单的草稿与进行中操作关闭无保护，部分请求可被中断

- **页面/组件**：`web/src/components/FlowAttachDialog.tsx`、`PostbackModal.tsx`、`BlackWhiteListsModal.tsx`、`SimulateTrafficModal.tsx`、`FlowFavouriteInsert.tsx`（对照）
- **代码证据**：
  - `FlowAttachDialog.tsx:101-242`：Modal `onClose={onClose}`（`EntityEditor:3431-3435` 直接 `setAttachOpen(false)`）；`attach.isPending` 只禁用 Cancel/搜索/勾选按钮（`:122,133,137,178,224`），但 Esc/X/遮罩仍可调用 `onClose`；多 Flow 逐个 POST 的循环在 `mutationFn:66-92`，中途关闭后已完成写入的结果/失败不再显示，且可能是部分成功。
  - `FlowFavouriteInsert.tsx:54-57,78,244`：有 `submitting.current` 关闭守卫（`Escape`/关闭 X 也不关），是较好的对照实现。
  - `PostbackModal.tsx:60-91,121-204`：`aliases` 仅本地 state，取消/X/Esc/遮罩直接 `onClose`，不保存也不确认；`save` 期间只有 Save 按钮 disabled，X/Esc/遮罩仍可关闭导致请求结果不可见。
  - `BlackWhiteListsModal.tsx:20-80,82-150`：切换 Campaign 时通过 `prevKey` 重置 `draft`，会静默丢失当前名单编辑；关闭也不确认。
  - `SimulateTrafficModal.tsx:21-180`：所有输入/结果本地 state，关闭无确认（模拟输入价值较低，可作为统一策略的例外）。
- **当前行为**：用户在 FlowAttach 勾选多个 Flow 后误点遮罩/Esc 直接关闭；Attach 请求进行中也能关闭，后台部分写入不可见；Postback aliases/BlackWhiteLists 规则修改后关闭无提示；BlackWhiteLists 切换下拉直接清空草稿。
- **规范/共识/项目规范**：`impeccable-critique` 要求破坏性/未保存流程有明确反馈；`#259` 已验证 FlowFavouriteInsert 的“pending 不可关闭”模式，说明项目认可该交互契约。
- **用户影响**：部分 Attach 成功但用户以为全失败/未发生；配置编辑白做；重复操作增加网络请求。
- **建议修复**：
  1. 为 FlowAttachDialog 增加与 FlowFavouriteInsert 相同的 pending 关闭守卫（Esc/遮罩/X 均拒绝；显示进度/结果），或使用受保护 `close()`。
  2. 为 PostbackModal/BlackWhiteListsModal 增加 dirty 判定与 `ConfirmDialog` 离开确认（或明确“Cancel 丢弃”并在关闭时提示）。
  3. BlackWhiteListsModal 切换 Campaign 前提示未保存名单（或保持草稿按 Campaign 缓存）。
  4. 将 `attach.isPending`/`saving` 纳入 Modal 的关闭禁用策略（`closeOnEscape`/overlay 拦截）。
  5. e2e：FlowAttach pending 时按 Esc/点遮罩仍保持打开且结果最终可见；PostbackModal 修改 alias 后关窗出现确认。
- **验收与测试建议**：参考 `e2e/flow-favourite-insert.spec.ts:143-164` 的 pending 用例，复制到 FlowAttach；PostbackModal 新增 cancel-confirm 用例。
- **关联 issue/去重**：#259（pending 守卫先例）、#1526 弹层、#612 dirty 保护；与 F-MODAL-03 共享 dirty 机制。
- **置信度**：高。

### F-MODAL-09 [P2] 浮层加载失败无重试路径，部分查询错误被静默

- **页面/组件**：`PostbackModal.tsx`、`StatusModal.tsx`、`BlackWhiteListsModal.tsx`、`EntityEditor.tsx`（LandingZipPanel）、`LandingSimulatorDrawer.tsx`
- **代码证据**：
  - `PostbackModal.tsx:121-126`：`q.error != null` 只显示 “Load failed: …”，无 Retry/refetch 按钮；只有一个加载态与错误文本。
  - `StatusModal.tsx:189-216`：`q` 失败显示 “Load failed”，`freshness`/`cockpit` 两个查询错误完全没有错误 UI；无 Retry。
  - `BlackWhiteListsModal.tsx:82-89`：`campaigns.error` 显示 “Load failed”，无 Retry；错误时下方仍不渲染选择器。
  - `EntityEditor.tsx:410-450`：LandingZipPanel 的 `zipQ` 查询无 `isError` UI；`zipQ` 失败后只显示空白；`upload.error` 有显示但无重试按钮（可重新选文件）。
  - `LandingSimulatorDrawer.tsx:106`：simulation 失败仅显示 message，无重试按钮（可再次点击 Run，算隐式重试）。
- **当前行为**：服务端瞬时失败或网络抖动时，用户只能关闭并重新打开浮层；部分依赖查询失败（Status 的 freshness/cockpit、LandingZip 列表）无任何提示，页面表现为空/缺少数据。
- **规范/共识/项目规范**：`impeccable-critique` 要求 `error` 状态可恢复重试；项目其它组件（FlowAttachDialog、SavedReportsPopover、FlowMonitoringPanel、QueryErrorNotice）均提供 Retry，风格不一致。
- **用户影响**：临时网络失败被当作“没有数据”，用户无法恢复，增加关闭重开成本。
- **建议修复**：
  1. 为 PostbackModal/BlackWhiteListsModal/StatusModal 的加载错误增加 Retry 按钮（`q.refetch()`），并确保只重试失败查询。
  2. StatusModal 将 freshness/cockpit 失败以非阻断 inline alert 显示并提供重试。
  3. LandingZipPanel 显示 `zipQ.isError` 与 Retry；LandingSimulatorDrawer 失败保留输入并给 Retry。
  4. 统一 `QueryErrorNotice`/重试样式到共享小组件，避免各 modal 手写。
  5. e2e 为至少 PostbackModal 与 StatusModal 添加 503 -> Retry 成功用例。
- **验收与测试建议**：mock `/api/admin/settings` 首次 503，打开 PostbackModal 看到错误 + Retry；点击后返回成功，面板渲染且错误消失；StatusModal 相同。
- **关联 issue/去重**：#1195 前端错误恢复；#1526 弹层状态；与 F-EDITOR-01 同为错误状态处理。
- **置信度**：高。

### F-EDITOR-01 [P1] Landing 编辑页查询失败时渲染空表单（无错误/重试），可覆盖原对象

- **页面/组件**：`web/src/pages/EntityEditor.tsx`（`ui.editor === "landing"` 分支）
- **代码证据**：
  - `web/src/pages/EntityEditor.tsx:2630-2684`（landing 分支）：`landingSaveDisabled = save.isPending || Boolean(editorValidationError) || !String(form.name ?? "").trim()`；没有 `detailBlocked`/`q.isError` 判断。
  - `web/src/pages/EntityEditor.tsx:2697-2735`：只判断 `!isNew && !q.isError && seenQData === null` 为 Loading；**没有** `q.isError ? detailError : ...`，失败后直接渲染 `form`（来自 `rowToForm(config)` 的默认/空值）。
  - `web/src/pages/EntityEditor.tsx:2686-2690`：错误提示为 `{err && !q.isError && ...}`，查询失败时被隐藏，且无 Retry。
  - 对照 fullpage 分支 `:2568-2574`、campaign `:2839-2843`、page/modal fallback `:3543-3547` 都有 `q.isError ? detailError : ...` 和 `Retry`（`detailError` 定义 `:1704-1711`）。
- **当前行为**：打开一个已有 Landing 的编辑页，若详情查询失败（404/503/网络），页面显示空/默认表单而不显示失败；header 不显示错误；用户填入名称等字段后 Save 可用（只要本地校验通过），可能把空/部分字段发 PUT 覆盖原 Landing 数据。加载中的空表单也不会由 `detailBlocked` 禁用 Save。
- **规范/共识/项目规范**：`impeccable-critique` 要求错误可恢复且不把失败呈现为有效编辑态；项目 fullpage/campaign 已采用 `detailError`；`EntityEditor` 的 `offers` 还有读权限失败态作为先例。
- **用户影响**：数据覆盖风险（高）与失败不可见；这是“错误/空态完整性”问题，不只是视觉。
- **建议修复**：
  1. 在 landing 分支复用 `detailBlocked` 与 `q.isError ? detailError : ...`，与 fullpage 对齐。
  2. `landingSaveDisabled` 加入 `detailBlocked`、`q.isError`、`!q.isSuccess`（编辑态）与 `selectorCatalogBlocked`，并在 `onSubmit`/点击前防御。
  3. 查询失败时隐藏/禁用表单（或只读错误态 + Retry + Cancel）。
  4. 检查 `seenQData` 是否在错误重试后正确重置（`Retry` -> refetch -> on success 加载）。
  5. 增加 e2e：mock `/api/admin/landings/:id` 503 -> 显示错误 + Retry；点击 Retry 成功 -> 回填原有名称；期间 Save 不可用。
- **验收与测试建议**：`/landings/l1` 查询 503 时 `entity-form` 不渲染可编辑字段；`entity-form-error`/`Retry` 可见；重试成功后原值回填。
- **关联 issue/去重**：#621 错误状态、#1195 前端状态、`EntityEditor` 其它分支已有实现可复用。
- **置信度**：高。

### F-EDITOR-02 [P2] `?flow=<id>` 内嵌编辑器是追加在同页下方的第二套整页编辑器，不是覆盖层

- **页面/组件**：`web/src/pages/EntityEditor.tsx`（Campaign 分支）
- **代码证据**：
  - `web/src/pages/EntityEditor.tsx:3446-3454`：`{flowOverlayId && <EntityEditor key={flowOverlayId} name="flows" ... embedded />}` 渲染在 Campaign `<section data-testid="campaign-editor">` 内部、两栏内容之后。
  - `web/src/pages/EntityEditor.tsx:2464-2468`：Flow 的 fullpage 分支返回 `<section data-testid="fullpage-entity-editor">`，是正常文档流中的整页 section，没有固定/覆盖层/滚动定位。
  - `web/src/pages/EntityEditor.tsx:2753-2757`：Campaign 编辑页本身保留 `<h1 class="sr-only">Campaign 编辑器</h1>` 和完整 `section`。
  - `e2e/campaign-flow-modal.spec.ts:89-109` 只断言 Flow 编辑器 “toBeVisible()”，Playwright 的可见不等于在视口内；没有断言焦点/滚动位置。
- **当前行为**：从 Campaign 的 Flows 表点 Edit，URL 变为 `?flow=id`，Campaign 页面仍完整保留，Flow 完整编辑器作为第二套 section 追加在 Campaign 下方（可能位于首屏之下）。没有滚动到该区域、没有焦点转移，DOM 同时存在两套整页标题/操作栏；用户可能看不到任何变化，屏幕阅读器会遍历两份编辑器。
- **规范/共识/项目规范**：项目注释称其为“覆盖层”（`:927-929`），`impeccable-critique` 要求打开/收起生命周期有明确状态与滚动/焦点管理；单页主内容不应同时暴露两个独立编辑器。
- **用户影响**：编辑 Flow 的第一步不可见/需要手动滚动；误操作两套 Save/Back；键盘焦点仍在 Campaign 表单中，Tab 顺序跨两套编辑器。
- **建议修复**：
  1. 明确交互形态：推荐 true overlay（fixed 覆盖或 Drawer）或路由切换替换主内容；若坚持同页展开，至少在打开时 `scrollIntoView`、焦点移到 Flow 标题并给 Campaign 区 `aria-hidden`/inert。
  2. 若保留双 section，确保两套编辑器标题层级、DOM id/form id 不冲突（已有独立 formId），并给出跳转/返回的可见路径。
  3. 关闭 `?flow` 时还原滚动位置与焦点到 Flows 表 Edit 按钮。
  4. 增加 e2e：点击 Edit 后 Flow 标题在视口内且获得焦点；tab 序列不进入 Campaign 表单；关闭后焦点返回触发按钮、URL/滚动恢复。
  5. 补充屏幕阅读器/axe 检查重复主区域/标题问题。
- **验收与测试建议**：1440×900 与 390×844 从 Campaign 列表点 Edit，`fullpage-entity-editor` 的 heading 在视口内且 `document.activeElement` 进入 Flow 编辑器；关闭后 URL 为 `/campaigns/1` 且焦点回到 `campaign-flow-edit-*`。
- **关联 issue/去重**：#1148 D1/E3 布局统一、#1526 Tab/页面布局；与 F-EDITOR-04（Tab 非 URL）同属导航状态。
- **置信度**：中高（渲染位置确定；是否“设计上如此”需产品确认，但字段/交互问题确定）。

### F-EDITOR-03 [P2] 同实体路由参数变化不重新载入表单（`seenQData` 不重置），潜在把旧对象保存到新对象

- **页面/组件**：`web/src/pages/EntityEditor.tsx`
- **代码证据**：
  - `web/src/pages/EntityEditor.tsx:960-964`：包装组件只以 `name === "offers" ? sessionIdentity() : "entity"` 作为 key，未包含 `name`/`id`；`useLocation()` 返回值未使用。
  - `web/src/pages/EntityEditor.tsx:966-983`：`id = recordId ?? routeId`，仅按当前参数初始化 state（`useState(() => rowToForm(config))` 在 `:1010`）。
  - `web/src/pages/EntityEditor.tsx:1165-1168`：渲染期载入表单的条件为 `q.isSuccess && !q.isFetching && q.data && seenQData === null`；一旦首次加载设置 `seenQData`（`:1166-1169`），同一实例内后续 `id` 变化不会重新进入该分支，`seenQData` 也不会重置（只有在 schema Reload 按钮 `:2230` 会 `setSeenQData(null)`）。
  - `web/src/pages/EntityEditor.tsx:1703`：`detailBlocked = !isNew && (!q.isSuccess || seenQData === null)`，在旧 `seenQData` 非空且新 `q` 成功时为 false，Save 可用；`body()` 会把当前（旧对象的）form 提交给新 `id`（`:1447-1448`）。
  - 路由表 `web/src/router.tsx:139-158`：每个实体的 `:id` 是独立 route 对象；同一 route 参数变化（SPA navigate 到另一个同实体 id）不会卸载该 route 的组件实例。
  - 当前主要 UI 入口多通过不同实体路由/列表进入，同实体 id 之间 SPA 直切路径有限（全局搜索对象命中会跳到列表 `?q=`，见 `web/src/components/GlobalSearch.tsx:55-61`）；因此可达性需 `[未验证]`，但作为路由契约缺口存在。
- **当前行为**：若在同一个已挂载的 EntityEditor 实例中 `id` 从 A 变为 B（未来链接、浏览器 history 或直接 SPA 导航），query 会请求 B，但表单仍停留 A 的值，页面标题/其他 query 数据可能已是 B；点击 Save 可能用 A 的字段 PUT 覆盖 B，或误以为在编辑 B。`seenQData`/`pendingClean` 也不会随 id 重置。
- **规范/共识/项目规范**：`impeccable-critique` 要求路由/对象切换状态一致；项目自身在 offers 上以 sessionIdentity 做缓存隔离（`:991-997`、`useLocation()` 注释 `:961`），但没有按 entity id 隔离。
- **用户影响**：数据覆盖与错误对象编辑的潜在风险；SPA 前进/后退后的状态不可信。
- **建议修复**：
  1. 将 `EntityEditorBody` 的 key 设为 `${name}:${id ?? "new"}`（或路由 element 节点 key），保证对象切换重新挂载表单与查询状态；至少对 `id` 变化重置 `seenQData/pendingClean/form/cleanMirror`。
  2. 在 `useQuery` 的 `dataUpdatedAt`/`q.data` 变化处显式 hydrate（若要保持组件复用），并重置 tab/行/池/草稿状态。
  3. 保存前核对当前 `id` 与 query key，避免用旧快照提交。
  4. 增加 e2e：在同一页面实例中通过真实 SPA 链接导航 `/offers/1 -> /offers/2`（可先用 `history.pushState` 前触发 router navigate），断言 B 的名称/字段回填且保存 body 对应 B；浏览器 forward/back 也覆盖。
  5. 单测/静态测试 `entity-editor-module.test.ts` 加 key 断言。
- **验收与测试建议**：`/offers/o1` 加载后不刷新，SPA 导航到 `/offers/o2`（或先注入测试路由链接），表单显示 `o2` 名称；点击 Save 的请求路径为 `/offers/o2` 且 body 为 `o2` 数据；离开时 dirty 不误报。
- **关联 issue/去重**：#614-C21 offers 身份隔离、`useBlocker` 编辑树；与 F-EDITOR-02 的导航状态相关但独立。
- **置信度**：中（state/query 逻辑确定；当前 UI 是否有稳定可达路径属 `[未验证]`，建议先补 e2e 复现）。

### F-EDITOR-04 [P2] 编辑器 Tab 状态不进入 URL，且 tabs 缺少 tablist/tab/aria-selected 语义

- **页面/组件**：`web/src/pages/EntityEditor.tsx`（Campaign、Offer、Flow、Create Flow）
- **代码证据**：
  - `web/src/pages/EntityEditor.tsx:1030-1032`：`requestedTab` 用 `useState(ui.tabs?.[0] ?? "")`；`:1053` `requestedFlowTab` 用 `useState("Main")`；刷新/复制链接/前进后退均回到第一个 Tab。
  - `EntityEditor.tsx:2544-2565`（fullpage tabs）、`:2853-2869`（campaign tabs）、`:3216-3234`（Create Flow tabs）、`:3519-3540`（modal fallback tabs）使用 `EditorTabButton`（`:856-890`）和普通 `<button aria-pressed>`；没有 `role="tablist"`、`role="tab"`、`aria-selected`、`aria-controls`、tabpanel 关联，也没有左右箭头键 roving tabindex。
  - 仅 `?flow=<id>` 在 URL 中（`:977-982`）；其它 tab 状态不可深链。
  - `docs/mobile-checklist.md` 与 `#1526` 第 5/6 项把 Tab URL/语义列为主流优化；其他页面已有修复先例但 EntityEditor 未覆盖。
- **当前行为**：用户切换到 Flow Schema/Filters/Monitoring 或 Campaign Lists/Tracking 后刷新、发送链接或浏览器后退，Tab 回到首项；键盘/读屏用户听到的是 pressed toggle buttons，无法用 Tab 模式语义识别当前面板。
- **规范/共识/项目规范**：WAI-ARIA APG Tabs 模式（tablist/tab/tabpanel、aria-selected、键盘左右键）；`impeccable-critique` 要求导航/筛选/分页/抽屉状态跨刷新与深链可保持。
- **用户影响**：深链分享与回退体验差；复杂编辑器每次刷新重新定位；屏幕阅读器语义弱。
- **建议修复**：
  1. 将当前 Tab 写入 URL query（如 `?tab=Schema`）并 `replace`；`?flow` 场景保留子编辑器内部 tab 或独立键；初始 state 从 search param 读取并校验合法值。
  2. 使用 Mantine Tabs 或补齐 `role="tablist"`、`role="tab"`、`aria-selected`、`aria-controls`、`tabpanel` 与 ArrowLeft/Right/Home/End 键盘支持。
  3. 保留现有计数 badge/aria-describedby 的可访问名称逻辑，避免语义改造破坏 e2e 定位。
  4. 增加 e2e：切到 Schema -> reload -> 仍在 Schema；复制 URL 打开同 Tab；键盘左右切换 tab；`aria-selected` 断言。
  5. 同步更新受影响的测试和文档（#1526 项 5/6 的 EntityEditor 部分）。
- **验收与测试建议**：`/flows/f1?tab=Filters` 直接打开 Filters；切换 Monitoring 后 reload 保持；Tab 键步进到 tablist，ArrowRight 切下一个，Enter/Space 激活；Panel 与 tab `aria-controls`/`aria-labelledby` 关联。
- **关联 issue/去重**：#1526 项 5/6、#1195 Tab/URL、#881 ARIA；与 F-EDITOR-02 同属导航状态。
- **置信度**：高（代码确定）。

### F-FORM-01 [P1] 表单 `onSubmit` 绕过按钮禁用/校验/防重（Enter 可重复提交或提交无效数据）

- **页面/组件**：`web/src/pages/EntityEditor.tsx`（fullpage / campaign / page modal fallback）
- **代码证据**：
  - `web/src/pages/EntityEditor.tsx:2576-2584`：fullpage form `onSubmit` 仅 `if (!selectorCatalogBlocked) submit()`；未检查 `save.isPending`、`batchBusy`、`editorValidationError`、`detailBlocked`、`offersBlocked`、`selectorCatalogBlocked` 之外的 `creation` 状态。
  - `web/src/pages/EntityEditor.tsx:2845-2851`：Campaign form `onSubmit` 仅 `if (!selectorCatalogBlocked) save.mutate()`；**未检查** `campaignSaveDisabled`（`:2743-2752` 含 `listsInvalid`、`inboundError`、空名称、`save.isPending`、`batchBusy`、`detailBlocked` 等）。
  - `web/src/pages/EntityEditor.tsx:3551-3559`：page/modal fallback form 同样只检查 `selectorCatalogBlocked`，直接 `submit()`。
  - `web/src/pages/EntityEditor.tsx:2431-2458`：`submit()` 在非新 Flow 分支会直接 `save.mutate()` 或打开共享 Flow 确认；没有 `save.isPending` 锁；`save` mutation `:1442-1472` 没有 `onMutate` 防重。
  - 按钮禁用逻辑见 `:2350-2359`、`:2529-2537`、`:2812`、`:3015`；native 表单 `noValidate` 只在 `name==="flows" && isNew` 时开启（`:2580`），其它表单的 required 可能拦截一部分，但空 Campaign 名称输入在 header 不在 formBody、且没有 required（`:2763-2773`），`Enter` 可提交空名并走 `body()` 自动命名（`:1423-1438`）。
- **当前行为**：Save 按钮显示 disabled 时，在输入框中按 Enter 仍可触发表单 `onSubmit`：
  - Campaign `listsInvalid`（`:1379-1380`、`:2881-2888` 已在前端标出错误）时 Enter 仍会 `save.mutate()` 发出写入（`body()` 不校验 listsInvalid）；
  - 保存已 pending 时 Enter 可再次调用 `save.mutate()`（TanStack Query `mutate` 不会因为 `isPending` 自动丢弃，可能并发发出第二次 POST/PUT）；
  - `detailBlocked`/`selectorCatalogBlocked` 场景 Enter 绕过前者/进入 `body()` 抛错；Flows 新建外的创建状态也可能被绕过。
- **规范/共识/项目规范**：`impeccable-critique` 要求保存中禁用与重复提交防护；项目已有 `batchBusy`/`creation.locked` 设计说明 `#612` 对慢保存的保护，但只在按钮/click 路径生效，HTML 隐式 submit 未覆盖；`#612` 的“慢保存期间防止重复提交”目标被绕过。
- **用户影响**：重复点击/Enter 造成重复写请求、客户端并发/乱序、服务端 409/500；无效数据请求增加；与“按钮禁用”预期不一致。
- **建议修复**：
  1. 抽出统一的 `canSubmitEditor`/`guardSubmit()`，在三个 `onSubmit` 与 `submit()` 开头共同校验（pending、batchBusy、validationError、detailBlocked、offersBlocked、selectorCatalogBlocked、creation）；不满足则 `preventDefault` 并返回。
  2. 在 `useMutation` 的 `mutationFn` 调用前用 ref 防重（`submittingRef`）或依赖 TanStack 的 `isPending` 早退；对 `save.mutate` 统一封装 `requestSave()`。
  3. Campaign 空名称与自动命名语义统一：允许空名自动命名，或取消 placeholder/自动命名承诺；不要一边 disabled 一边 body 自动生成。
  4. Campaign Lists/Offer rows 等前端校验纳入同一提交 guard，避免服务端往返才发现已知错误。
  5. 增加 e2e：把按钮置 disabled 后聚焦字段按 Enter，断言 `saveRequests.length` 不增加；pending gate 期间按两次 Enter 仍只有 1 个请求；修复后正常 Enter 仍可提交。
- **验收与测试建议**：在 `entity-dirty-leave.spec.ts` 的慢保存 gate 用例中，提交 A 后响应前在名称输入框按 Enter，断言请求数仍为 1；Campaign Lists 加一条无效 rule 按 Enter，断言无 PUT 请求；所有正常表单 Enter 仍触发一次保存（键盘可达性保留）。
- **关联 issue/去重**：#612 慢保存/防重、#621 校验、#1526 表单交互；与 F-FORM-02 有交叉。
- **置信度**：高（HTML 隐式提交与表单 handler 逻辑确定）。

### F-FORM-02 [P2] Campaign 自动命名与禁存互相矛盾；Offer 行内校验不参与 Save 禁用

- **页面/组件**：`web/src/pages/EntityEditor.tsx`、`OfferSettingsEditor.tsx`、`OfferValuesEditor.tsx`
- **代码证据**：
  - `web/src/pages/EntityEditor.tsx:2743-2752`：`campaignSaveDisabled` 包含 `!String(form.name ?? "").trim()`，名称为空时 Save 禁用。
  - `web/src/pages/EntityEditor.tsx:2767`：Campaign name 输入框 placeholder 写 `"Campaign name (auto-named if left blank)"`；`:1423-1438` `body()` 在空名称时确实会 `buildAutoCampaignName` 并自动填 `out.name`；`:2774-2799` 空名称时显示 Auto name 按钮。
  - 形成矛盾：按钮承诺空名可自动命名，但空名时按钮 disabled，用户只能点击 Auto name（且当来源/Offer/Flow/Group 都未选时 `suggested` 为空，仍无法命名）或靠 Enter 绕过（F-FORM-01）。
  - `web/src/components/OfferSettingsEditor.tsx:17-35`：`offerRowIssues(rows)` 生成逐行错误并在 `:58-88` 显示；但 `EntityEditor.tsx` 的 `editorValidationError`/`campaignSaveDisabled` 不包含 offers settings/values 的行错误，Save 按钮仍可用，只能等服务端 400。
  - `OfferValuesEditor.tsx:3-12` 同样依赖行错误提示但无前端提交拦截。
- **当前行为**：新建 Campaign 想用自动命名必须额外点击 Auto name 或按 Enter；手动输入后 Save 才可用。Offer Settings/Values 有重复名等行错误时，UI 显示错误但仍允许点击 Save 发出无效请求。
- **规范/共识/项目规范**：`impeccable-critique` 要求校验时机清晰、错误与保存状态一致；`#293` 注释：“duplicate names are rejected on save” 当前仅服务端拦截。
- **用户影响**：自动命名路径不可预期/多一步；已知无效表单仍可提交并增加失败往返。
- **建议修复**：
  1. 决定产品语义：若支持自动命名，则从 `campaignSaveDisabled` 移除名称空值条件（或仅当 `autoName` 无来源时禁用并在 UI 解释），保持按钮与 `body()` 逻辑一致。
  2. 若必须手填名称，则移除 placeholder/Auto name 的误导文案；但优先保留自动命名能力（符合 `#474`/`body()` 现有实现）。
  3. 将 `offerRowIssues(rows).length > 0` 纳入 `editorValidationError`（或 Save disabled），把行错误与提交 gate 绑定。
  4. 为自动命名增加“点击 Auto name”与“空名 Enter/保存”行为的一致性测试。
  5. 增加 Offer Settings 重复名/空名时 Save 禁用 + 行错误可见 e2e。
- **验收与测试建议**：新建 Campaign 不填名称但有来源/Offer/Flow，点击 Save（若采用允许空名）成功且请求含自动名；Offer Settings 添加两行同名 -> Save disabled 且行错误仍在；删除重复行后恢复可用。
- **关联 issue/去重**：#474（自动命名/标签）、#293（Offer Settings 校验）、#621 字段错误；与 F-FORM-01 同批修。
- **置信度**：高。

### F-FORM-03 [P2] 非法历史 JSON 在编辑器首次修改时被静默清空/覆盖（往返契约风险）

- **页面/组件**：`RowFieldEditor.tsx`、`S2sPostbacksEditor.tsx`、`FlowBotUaEditor.tsx`、`CampaignLists.tsx`/`lib/lists.ts`、`LandingRoutingPanel.tsx`
- **代码证据**：
  - `web/src/components/RowFieldEditor.tsx:9-24`：`parseRows` catch 后 `return []`，注释写“无效 JSON：保持空行，保存时由服务端校验兜底”，但 `:47-55` 本地 `rows` 初始化为 `[]`；用户点 Add row/编辑任意行后 `commit -> onChange(rowsToJson(next))`（`:65-78`），会把原先非法原始串覆盖成新 JSON（通常为空或仅新行）。
  - `web/src/components/S2sPostbacksEditor.tsx:21-43`：`parseS2sRows` catch 返回 `[]`；`commit` 在 `:77` 后会 `onChange(s2sRowsToJson(next))`（`:50-63`），同一问题。
  - `web/src/components/FlowBotUaEditor.tsx:22-45,47-65,83-92,142`：解析失败设置 `parseError` 且 `patterns=[]`，但 Add Pattern 按钮仍可点击，`commitPatterns` 立即用新空模式数组覆盖原始非法值，parseError 警告消失，非法原文丢失。
  - `web/src/lib/lists.ts:68-78`：`parseRules` 对非数组/非法项直接丢弃，CampaignLists `useState(() => parseRules(...))` 与 `commit(serializeRules(...))` 会把未知旧规则静默删除；`campaignListsInvalid` 也基于丢弃后的结果。
  - `web/src/components/LandingRoutingPanel.tsx:242`：`parseLandingRoutingRules`（`shared/landing-routing.ts:45-57`）对非法 JSON/schema 失败返回 `[]`；首次添加/编辑规则会覆盖原非法 `routing_rules`。
  - 对照：`CountryJsonField.tsx`、`OfferSettingsEditor.tsx`（`OfferRowsRepair`）、`SourceStatusMappingEditor.tsx` 保留原文并显示 repair UI，是项目内正确模式（`AGENTS.md` §7.1 往返契约/不得静默降级）。
- **当前行为**：历史数据（旧版本/手工导入/损坏 JSON）在上述编辑器内只表现为空行/空列表，不显示修复入口；用户一改即把原始串覆盖掉，无法恢复；`#474/#293` 等历史字段可能受影响。
- **规范/共识/项目规范**：`AGENTS.md` §7.1 明确要求“写入宽松、读取严格”的往返契约，清理/编辑不得丢功能；`docs/mobile-checklist` 无关但 acceptance contract 要求任务成功率 100%（不能静默丢数据）。
- **用户影响**：历史配置/别名/规则静默丢失；与项目已有 repair UI 不一致，排障困难。
- **建议修复**：
  1. 为 `parseRows`/`parseS2sRows`/`parseRules`/`parseLandingRoutingRules` 返回 `{ok|error}` 或保留原文修复模式（沿用 OfferRowsRepair / CountryJsonField 模式）。
  2. 当解析失败时禁用结构编辑器的 Add/修改（或切换到只读 repair textarea），不得在 `onChange` 时覆盖原值；FlowBotUaEditor 的 Add Pattern 在 parseError 时禁用或先确认。
  3. 增加往返单测：非法 JSON 加载 -> 不修改 -> Save 原值不变；尝试编辑 -> 进入 repair/禁止覆盖；修复后能往返。
  4. CampaignLists 对 parseRules 的非法旧项显示 warning 并保留原文，不静默丢弃。
  5. 迁移/兼容检查现有 e2e（`flow-filters-v2` 已对 filters 做类似修复，可复用模式）。
- **验收与测试建议**：mock `/api/admin/sources/:id` 返回 `api_config: "{broken"`，打开编辑器不显示空列表而是 repair 提示；编辑其他字段不会把 `api_config` 改为空；修复保存后新值合法且可重开。对 S2S/FlowBotUa/CampaignLists 各一条单测。
- **关联 issue/去重**：`AGENTS.md` §7.1（2026-12-04 全角逗号事故）、Offer settings repair、#293；与 F-FORM-01 的校验不重复。
- **置信度**：高（源码确定）。

### F-FORM-04 [P2] Flow 监控“Run now”直接执行写动作、MAB“一键应用”无确认

- **页面/组件**：`web/src/components/FlowMonitoringPanel.tsx`、`CampaignMabDialog.tsx`
- **代码证据**：
  - `FlowMonitoringPanel.tsx:87-105`：`runTask` mutation POST `/monitoring-tasks/:id/run`，`onSuccess` 在 `actionApplied && action_type in ["disable_flow","replace_direct_url","grab_from_page"]` 时调用 `onFlowChanged()`；`action_type` 可为替换 URL/停用 Flow 等实际写入。
  - `FlowMonitoringPanel.tsx:231-238`：`Run now` 按钮 `onClick={() => runTask.mutate(task)}`，无确认（删除任务有 `ConfirmDialog` `:430` 之后）。
  - `CampaignMabDialog.tsx:130-136`：“一键应用推荐权重”直接 `apply.mutate()`；mutation `:70-88` POST `/mab-weights` 修改各 Flow offer 池权重，无确认/预览二次确认（虽然弹窗本身展示预览表）。
  - `CampaignMabDialog.tsx:81-88` 应用结果通知为中文硬编码，与其他 i18n 问题同在。
- **当前行为**：在 Flow Monitoring 任务列表点击 Run now 会立即执行任务副作用（包括停用 Flow/替换 Direct URL），没有二次确认；用户在 MAB 预览表内点击“一键应用”会直接批量更新权重。删除类操作有确认，而这类实际配置变更没有。
- **规范/共识/项目规范**：`impeccable-critique` 要求破坏性动作有明确确认、操作可预期；项目 `ConfirmDialog`/`SingleLeaveBlocker` 已用于 Delete/Archive/Detach/Shared Flow Save。
- **用户影响**：误触“Run now”可能让线上 Flow 停止/目标 URL 被替换，且难恢复；MAB 权重批量变更可能影响多个 Flow。
- **建议修复**：
  1. 为 Run now 在执行有副作用动作（`disable_flow`/`replace_direct_url`/`grab_from_page`/webhook 等）前弹 `ConfirmDialog`，展示目标/动作/影响 Flow；只读检查类（av-detected 等）可不弹。
  2. MAB“一键应用”增加确认对话框，展示将变更的 Flow 数/Offer 数（与共享 Flow 保存确认一致）。
  3. 确认按钮 busy 状态与管理、错误留在对话框内。
  4. e2e 验证点击 Run now 先出现确认，取消无 POST；确认后请求与反馈；MAB 同理。
  5. 同步文档/README 交互说明（监控任务副作用范围）。
- **验收与测试建议**：`flow-monitoring.spec.ts` 增加 cancel/confirm 用例：点击 Run now -> dialog 可见 -> Cancel -> 无 run 请求；Confirm -> 1 个请求且 feedback 显示。MAB 预览有数据时 apply 先确认。
- **关联 issue/去重**：#1526 破坏性确认、#431/#530 监控任务；与 F-MODAL-08 的确认机制可复用。
- **置信度**：高。

### F-A11Y-01 [P2] 编辑器控件与浮层的 ARIA/焦点/触控目标不完整

- **页面/组件**：`TimezoneSelect.tsx`、`TemplateCombobox.tsx`、`LandingRoutingPanel.tsx`、`dialog-layer.ts`、`FlowBotUaEditor.tsx`、`styles.css`、`CampaignFlowsTable.tsx`
- **代码证据**：
  - **TimezoneSelect 组合框**：`TimezoneSelect.tsx:44-67` 使用 Mantine Combobox.Target 但未设置 `aria-controls` 稳定引用；`withExpandedAttribute` 提供的 `aria-controls` 仅在 `dropdownOpened && listId` 时出现（Mantine `useComboboxTargetProps` 逻辑），收起/首次聚焦时组合框缺少 `aria-controls`；`:72-74` `Combobox.Option` 未显式 `aria-selected`（RelationSelect 已修，TimezoneSelect 未修）。`a11y.spec.ts:13-16` 顶部注释仍记录该缺陷，但当前代码又新增了 `withExpandedAttribute`，旧注释/断言状态需重新核对 `[未验证]`。
  - **TemplateCombobox**：`:56-80` 自研 listbox；`aria-activedescendant` 未设置，键盘焦点/活动项只能靠视觉高亮，不能读屏宣告；`:89-119` 选项为 `<button role="option">`（可聚焦 tab stop，listbox 语义不标准）。
  - **LandingRoutingPanel**：`:43-89` 的 variant textarea/select/input（HTML/URL/action payload）、`:115-135` 的 variant name/weight/type 输入、`:178-184` rule name 输入均无 `aria-label` 或 `<label for>`/包裹 label（只有 placeholder）；`:184` rule name 输入框无 label；多个 select 无 label。屏幕阅读器无法知道字段名称。
  - **焦点陷阱**：`dialog-layer.ts:39-46` `focusableSelector = "button, [href], input, select, textarea, [tabindex]"` 漏掉 `<summary>`、`[contenteditable]`、`audio/video[controls]` 等可聚焦元素；EntityEditor 的 `FlowSchemaFields`/`OutboundTrackingBuilder` 多处 `<details><summary>`（`EntityEditor.tsx:793-795`、`OutboundTrackingBuilder.tsx:92-96`）在 Modal 内时焦点旋转不完整。
  - **触控目标**：`styles.css:299-301,388-396` 的 `.tc-btn` 高 36.8px、`.tc-seg > button` 最小高 34.8px，低于 `docs/mobile-checklist.md` 的 ≥40px（更低于 44px HIG）；`FlowBotUaEditor.tsx:100-104` checkbox `h-4 w-4`（16px）无 label 包裹；`CampaignFlowsTable.tsx:225,242` 原生 checkbox；`CampaignLists.tsx:189` 删除按钮仅 `p-1`（约 24px）；`EntityEditor.tsx:1861-1866` 等原生 checkbox/radio 未扩大 hit area。`check-ux-gates.mjs` 只静态检查新增行，存量编辑器控件因此仍为 WARN 不阻断。
- **当前行为**：读屏器在 Timezone/Template 下拉与 LandingRouting 表单上得不到完整名称/选中/活动项信息；Modal 内 Tab 顺序可能跳过/无法正确循环到 summary；移动端 375/390 下大量编辑控件触控尺寸不足，易误触。
- **规范/共识/项目规范**：WAI-ARIA APG（combobox/listbox/tabs）、WCAG 2.2 AA（4.1.2 名称/角色/值、2.5.8 目标尺寸最小 24px/推荐 44px）；`docs/mobile-checklist.md` 明确触控目标 ≥40px；`ops/scripts/dev/check-ux-gates.mjs:20` 设 TOUCH_MIN_PX=36（项目已有收紧意图）；`impeccable-critique` 要求焦点环/键盘可达/触控。
- **用户影响**：键盘/读屏/移动用户难以完成编辑器任务；自动化 axe 仅覆盖少数路由且 current a11y spec 注释已失配（见 F-TEST-01）。
- **建议修复**：
  1. TimezoneSelect/TemplateCombobox 补齐 aria-controls（稳定 listbox id，收起时也保留 DOM/或 `keepMounted`）、aria-activedescendant、option `aria-selected`；考虑统一使用已验证的 RelationSelect 模式。
  2. 给 LandingRoutingPanel 的每个输入/选择框加 `aria-label` 或显式 label（包括 variant name/type/HTML/URL/action payload/rule name）。
  3. `dialog-layer` 的 focusable selector 增加 `summary, [contenteditable="true"]` 并排除 `aria-hidden`/inert（或直接使用 Mantine FocusTrap 处理）。
  4. 在移动断点提升 `.tc-btn`/`.tc-seg`/原生 checkbox/radio/行删除按钮的命中区到 ≥44px（桌面可保留密度），或给这些控件加 label/透明 padding 扩展 hit area。
  5. 增加 axe + 键盘 e2e：打开 Offer Settings 的 Timezone 下拉、Landing 路由面板、Create Flow 的 details summary；375×812 触摸目标测量。
- **验收与测试建议**：`npx playwright test e2e/a11y.spec.ts`（需先更新它顶部已过时的缺陷注释/断言）在 `/offers/new` Settings、`/landings/new` 打开 axe 无 critical/serious；TimezoneSelect 展开时 axe combobox required attrs 通过；Tab 在 Modal 内可循环到 summary；375px 下关键按钮/checkbox hit box ≥44px（或符合间距例外）。
- **关联 issue/去重**：#881 a11y、#874 Mantine 迁移后 ARIA 丢失（RelationSelect 已修）、#1195、#1535 触控；与 F-MODAL-01/02 的焦点栈相关。
- **置信度**：高（ARIA/触控代码可核对）；axe/行为结果需 `[未验证]` 运行。

### F-UX-01 [P2] 中英文硬编码混杂、`ConfirmDialog` 默认按钮文案错误

- **页面/组件**：`EntityEditor.tsx`、`ConfirmDialog.tsx`、`Modal.tsx`、`FlowProgressionSummary.tsx`、`LandingRoutingPanel.tsx`、`CampaignMabDialog.tsx`、`PostbackModal.tsx`、`NetworkPostbackKey.tsx`
- **代码证据**：
  - `EntityEditor.tsx` 中使用 `useTranslation` 但仅 `aria-label={t("_24")}`（`:3510`）；大量硬编码中英文：`SingleLeaveBlocker` title/message/confirm 中文 `:911-914`；`关联的 Campaigns / Flows` `:2710`；tracking 文案中英混排 `:2933-2934`、`生成中…/生成跟踪链接` `:2949`、`已复制/Copy to clipboard` `:2981`；`收起` `:3088`、`Flows 时间范围` `:3092`、`刷新 Flows` `:3108`；`Failed to save ...` 等。
  - `FlowProgressionSummary.tsx:48-81`：按钮/加载/错误/指标标签全中文（如“刷新 LP/Offer 指标”“LP/Offer 指标读取失败”“估计”）。
  - `LandingRoutingPanel.tsx:186-278`：大量中文 UI（“变体”“总权重”“收起/展开配置”“删除”“流量过滤条件”“A/B 变体…”“+ 添加分流规则”“暂无分流规则…”）。
  - `CampaignMabDialog.tsx:81-135`：标题、说明、取消、按钮、通知全中文；`PostbackModal.tsx:29,38,135,151-157` 中文 aria-label/“已复制/复制”；`NetworkPostbackKey.tsx:107` 中文宏参数提示。
  - `ConfirmDialog.tsx:39`：默认取消按钮用 `t("_24")`——`zh-CN.json:25` 为“关闭”、`en-US.json:25` 为“Close”，而该按钮语义是 Cancel；`:48` 默认确认文案硬编码 `"Confirm"`（zh 界面仍显示英文）。
  - `Modal.tsx:67`：关闭按钮仍使用不透明翻译 key `t("_24")`（#1535 此点仍成立，属 i18n 键命名债）。
- **当前行为**：英文界面出现大量中文（特别是 Flow progression/Landing routing/MAB/离开确认），中文界面出现英文（编辑器的所有 Label/按钮/错误、Cancel/Delete/Save 等）；`ConfirmDialog` 的取消按钮显示“Close/关闭”而不是“Cancel/取消”，默认确认在中文界面显示“Confirm”。用户跨语言使用和管理团队协作时语义混乱。
- **规范/共识/项目规范**：`docs/acceptance-contract.md` Web i18n、项目 `web/src/locales` 双语机制（`e2e/i18n-zh-smoke.spec.ts` 仅覆盖列表 chrome），`#474` i18n 标签约定；`#1535` 也提出 i18n 缺口但覆盖不全。
- **用户影响**：英文用户难以理解中文说明/错误，中文用户看到英文操作；按钮语义“Close” vs “Cancel”可能改变用户对是否保存的决定。
- **建议修复**：
  1. 先建立 locale key 清单，将编辑器/浮层的可见文案与 aria-label 全部接入 `t()`（保留 testId 稳定）；优先 SingleLeaveBlocker、FlowProgressionSummary、LandingRoutingPanel、CampaignMabDialog、ConfirmDialog、PostbackModal、NetworkPostbackKey。
  2. `ConfirmDialog` 默认 `cancelLabel` 改为新增明确的 `common.cancel`（“取消”/“Cancel”），`confirmLabel` 默认也接入 i18n；保留显式传入的标题/文案。
  3. 把 `_24` 这类数字 key 纳入可读命名（如 `common.close`），同时兼容旧 key 或一次性迁移；补 check/test 防止新增硬编码中文 `aria-label`（可加 lint 规则/静态扫描）。
  4. 增加 i18n 截图/e2e：en-US 与 zh-CN 分别打开 offers/landings/flows/campaigns 编辑器、FlowProgression、LandingRouting、MAB、ConfirmDialog，断言关键文案语言且无混排。
  5. 对已有 `zh()` 分支的 CampaignTrackingLink 做统一迁移参考（`CampaignTrackingLink.tsx:11`）。
- **验收与测试建议**：`e2e/i18n-zh-smoke.spec.ts` 扩展到编辑器/浮层；英文 locale 下 ConfirmDialog 取消为 Cancel、确认默认不为 Confirm（除非显式传入）；中文下 Save/Cancel 等为中文；`rg` 静态扫描无裸中文字符串（注释除外）作为门禁。
- **关联 issue/去重**：#474 i18n、#1195 i18n、#1535 P2（其 `_24` 项仍有效）；与 F-EDITOR/i18n 范围不重复。
- **置信度**：高（文案代码明确）。

### F-UX-02 [P2] 浏览器刷新/关闭无 `beforeunload` 脏保护（仅 SPA 路由拦截）

- **页面/组件**：`web/src/lib/entity-leave-guard.ts`、`EntityEditor.tsx`
- **代码证据**：
  - `entity-leave-guard.ts:1-47` 只有内存 guard 集合与 `isDirty/stillEditing` 组合，没有 `beforeunload`。
  - `EntityEditor.tsx:905-924` 的 `SingleLeaveBlocker` 仅 `useBlocker`（SPA 导航）；`:1372-1377` Escape 走 SPA navigate；`:1467,1486` 保存/删除后 SPA navigate；全文没有 `beforeunload`（grep `beforeunload` 在 web/src 无命中）。
  - `e2e/entity-dirty-leave.spec.ts:120-160` 覆盖 Esc/Cancel/`history.back()`，没有 `page.reload()`/关闭标签页用例。
- **当前行为**：编辑长表单或 Create Flow（加上 F-MODAL-03 草稿）后刷新、关闭标签页/浏览器、在地址栏输入其他 URL，浏览器不会提示未保存；所有草稿直接丢失。SPA 内部导航（点击侧栏/后退）才触发确认。
- **规范/共识/项目规范**：`impeccable-critique` 明确要求“dirty 状态与浏览器 close”；`#1526` 项 8 已对 SettingsShell 提出 `beforeunload`+useBlocker；项目 `#612/C05` 的 leave guard 未覆盖 unload。
- **用户影响**：误刷新/关闭标签页丢失编辑，尤其 Flow 多 tab/长表单；比 SPA 导航更常见。
- **建议修复**：
  1. 在 `EntityEditorBody` 或 `SingleLeaveBlocker` 注册 `beforeunload`：当 `shouldBlockNavigation`/本地 dirty 为真时设置 `event.preventDefault(); event.returnValue = ""`（浏览器文案标准提示）。
  2. 对 `embedded`/内嵌 Flow 也通过组合 guard 判断（不能只父脏）；Create Flow 草稿并入 dirty（F-MODAL-03）。
  3. 在卸载/成功后清除监听，避免已保存页面仍弹提示；测试保存/删除成功后刷新无提示。
  4. 增加 e2e：编辑后 `page.on('dialog')` 或 `page.reload()` 检测 beforeunload（Playwright 对 beforeunload 有专门处理，需按浏览器行为编写）并断言；至少 `page.evaluate(() => window.onbeforeunload...)`/手工步骤记录。
  5. 与 SettingsShell 的 beforeunload 实现抽共享 hook，避免各页面重复。
- **验收与测试建议**：手工在 Chrome 打开 `/flows/f1` 改名字，F5/关闭标签页出现“离开此网站？”提示；保存成功后刷新不再提示；Esc 的 SPA 确认行为保持不变。Playwright 中可用 `page.on('dialog')` 接 `beforeunload` 对话框或 `page.close({runBeforeUnload:true})` 验证。
- **关联 issue/去重**：#612/C05、#1526 项 8（SettingsShell）、#1535；与 F-MODAL-03 共享 dirty 判定。
- **置信度**：高（代码无 beforeunload；浏览器行为标准）。

### F-TEST-01 [P2] e2e 与当前实现漂移：多条编辑器/浮层断言仍引用旧 UI，且异步非阻塞导致缺陷不被门禁捕获

- **页面/组件**：`e2e/entity-modal-short-height.spec.ts`、`entity-dirty-leave.spec.ts`、`flow-drafts.spec.ts`、`overlay-contract.spec.ts`、`click-log.spec.ts`、`reports.spec.ts`、`relation-select.spec.ts`、`a11y.spec.ts`
- **代码证据**：
  - `e2e/entity-modal-short-height.spec.ts:29-51,71-118`：对 `/offers/new`、`/landings/new`、`/sources/new` 期望 `entity-modal` + 关闭按钮“关闭” + footer；但 offers/landings 现在分别是 `fullpage-entity-editor`/`landing-page-editor`，sources 是 `object-editor`（`EntityEditor.tsx:2468,2635,3694`；`EntityEditor.tsx:4` 注释明确 modal 仅回退、无实体到达）。整份 spec 的布局断言不再覆盖当前实现。
  - `e2e/flow-drafts.spec.ts:99,131,190,250,276,293`：编辑保存后断言 URL 为 `/flows`/`/flows/f1`；当前 `save.onSuccess` 仅在 `isNew` 时 `navigate(leaveTo)`（`EntityEditor.tsx:1465-1467`），编辑保存后停留在当前编辑器（同文件 `entity-dirty-leave.spec.ts` 慢保存用例也断言留在 `/campaigns/1`）。这些 URL 断言会失败，除非实现回退。
  - `e2e/overlay-contract.spec.ts:65,72,152`、`click-log.spec.ts:532`、`reports.spec.ts:445,484,515,562`：仍查找 `getByLabel("Custom start time")` / `"Custom end time"`；当前 `DateRange.tsx:125-190` 已改用 `@mantine/dates` DatePicker，无这些输入（最后修改 commit `74513027`），测试与组件不匹配。
  - `e2e/relation-select.spec.ts:259,346-347,387,416-417,711`：注释仍称 dialog-layer 的 Escape 会让下拉直接离开页面；但当前 `RelationSelect.tsx:152` 已使用 `useEscapeLayer(close, dropdownOpen)`，且 `:251` 已显式补 `aria-selected`。这些“真实产品缺陷”注释过期；测试本身仍期待 Escape 保留 URL/值（现在应通过，需运行确认）。
  - `e2e/a11y.spec.ts:13-16`：注释仍把 TimezoneSelect 作为缺 `aria-expanded`/`aria-controls` 的已知缺陷；当前 `TimezoneSelect.tsx:47` 已使用 `withExpandedAttribute`（但仍需验证收起时 aria-controls，见 F-A11Y-01）。
  - `AGENTS.md` §4 已记录 2026-12-15 e2e 迁至异步非阻塞 `e2e-report.yml`；因此上述失配不会阻断 PR，编辑器/浮层回归无阻塞门禁。
- **当前行为**：e2e 提供混合信号：部分测试按旧弹层/旧 DateRange/旧保存后跳转断言，运行会失败或误报；另一些测试（如 relation-select）注释宣称缺陷仍在但代码已修，误导后续审查/修复；关键新缺陷（模态 Escape、Enter 绕过、Create Flow 脏保护、移动端 footer、DateRange 溢出）没有对应用例。
- **规范/共识/项目规范**：`AGENTS.md` §5 完成定义要求 UI 改动跑相关 Playwright 并贴结果；`docs/e2e-strategy.md`/#1195 要求 e2e 是验收依据；测试断言必须与合同/实现一致。
- **用户影响**：表面 CI/测试报告无法证明编辑器可靠；回归可能在无人注意下合入（e2e 仅异步报告）；维护者被过时注释误导重复排查。
- **建议修复**：
  1. 按当前 DOM 重写 `entity-modal-short-height.spec.ts`：覆盖 fullpage/landing/object-editor 的短视口/200% 缩放主操作可达（与 F-MODAL-04 一起）。
  2. 更新 `flow-drafts.spec.ts` 保存后停留在当前页面的断言，并补保存成功 toast/基线断言；更新 DateRange 相关所有 spec 为 DatePicker 交互（或确认有兼容层再保留旧断言）。
  3. 清理 relation-select/a11y 中的过时缺陷注释，保留实际仍然成立的断言；将“Escape 只关下拉”从准备动作改为正式断言。
  4. 为 F-MODAL-01/02/03、F-FORM-01、F-EDITOR-01/03、F-MODAL-06 新增 e2e；把能在已有 CI 执行的 e2e 纳入阻塞门禁或至少在 PR 评论中强制人工检查。
  5. 建立简单的测试漂移检查（如运行关键 suite 在异步报告中标红/PR comment 固定），并在 PR 模板要求贴相关 spec 结果。
- **验收与测试建议**：在本地/CI 运行相关 suite（`npx --no-install playwright test e2e/entity-modal-short-height.spec.ts e2e/flow-drafts.spec.ts e2e/overlay-contract.spec.ts e2e/relation-select.spec.ts --reporter=line`），确认预期失败清单被修复后全绿；报告记录退出码与基线。注意 AGENTS.md 现在不把全量 e2e 作为本地必跑，但 UI 改动仍需相关用例证据。
- **关联 issue/去重**：#1195 e2e 底座、#1526/#1535 评审、#1148 E3 布局迁移；不是单个组件的产品缺陷，但会放大本轮所有风险，建议单独跟踪。
- **置信度**：高（断言与当前代码静态对照明确）；具体哪些用例当前失败需运行确认 `[未验证]`。

---

## 已核实达标项（以及不再成立的旧 Issue 断言）

### 已核实达标

1. **dialog-layer 栈排序与测试存在**：`web/src/lib/dialog-layer.ts:27-31` 的 `pushLayer/topLayer` 按 depth + 注册顺序处理；`web/src/lib/dialog-layer.test.ts:10-56` 覆盖空栈、下拉压栈、后开优先、下层关闭不影响上层。
2. **共享 Modal 底座已修复 #1526 所列问题**：`web/src/components/Modal.tsx:18-38,59-77` 已具备 `maxHeight: calc(100dvh - 11rem); overflowY: auto; overscrollBehavior: contain` 滚动体、`footer` 固定插槽、`lockScroll={depth === 1}`、`closeOnEscape`、`trapFocus`、`returnFocus`、zIndex 300+depth*10。
3. **EntityModal 的焦点/关闭契约**：`web/src/components/EntityModal.tsx:52-71` 已 `trapFocus` + `returnFocus`、`role=dialog`/`aria-modal`/`aria-label`；`closeOnEscape={false}` 由调用方 `useDialogLayer` 处理（Create Flow 的 `inlineFlowLayer`：`EntityEditor.tsx:1364-1371`；非 campaign 整页编辑器 `entityModalLayer`：`:1377`），`EntityModal.tsx` 不再硬编码 `w-[800px]`。#1535 中“EntityModal 缺 Esc/关闭契约”的整体断言不成立（但 `lockScroll=false` 仍见 F-MODAL-07，嵌套下的裸 Mantine Modal 例外见 F-MODAL-01/02）。
4. **未保存草稿离开保护（SPA 路径）已实现并被 e2e 覆盖**：`web/src/lib/entity-leave-guard.ts` 组合多实例 dirty/`stillEditing`；`EntityEditor.tsx:905-924` `SingleLeaveBlocker` 使用 `shouldBlockNavigation(next)`；`:1148-1160` 注册表单/Flow payload/domains moreHosts dirty；成功基线用提交瞬间快照（`:1020-1026,1093-1107,1450-1454`）；`entity-dirty-leave.spec.ts` 覆盖 Esc/关闭按钮/浏览器后退 × 继续/放弃 + 慢保存期间继续编辑 + 组合树；`createBrowserRouter`（`router.tsx:198`）支持 `useBlocker`。仅浏览器 unload 缺口见 F-UX-02；Create Flow 草稿缺口见 F-MODAL-03。
5. **RelationSelect 的 Escape/ARIA 修复已落地**：`RelationSelect.tsx:152` `useEscapeLayer(close, dropdownOpen)`，`:251` 显式 `aria-selected`；旧 e2e 注释中“Escape 必离开页面 / aria-selected 丢失”对 RelationSelect 已不再成立（其他未注册浮层仍见 F-MODAL-01）。`TimezoneSelect.tsx:47` 已补 `withExpandedAttribute`（仍存在 aria-controls/选项语义缺口，见 F-A11Y-01）。
6. **ApiError 字段级错误与失败/成功反馈**：`EntityEditor.tsx:1698-1702,2274-2293,2289-2292` 将 `ApiError.fieldIssues` 映射到字段；`feedback.saved/archived/fail`（`useEntityEditor.ts`、`entity-feedback.ts`）统一成功/失败 toast 与稳定失败 id；`entity-field-errors.spec.ts` 覆盖字段/未知路径/409；`useEntityEditor` 失败不静默。
7. **Flow 创建恢复与部分 Attach 结果保留**：`FlowCreationRecovery.tsx:4-28` 显示未确认创建并可 Retry original creation；`EntityEditor.tsx:1247-1272,1315-1325` recovery baseline/派生基线处理；`FlowAttachDialog.tsx:66-92` 多 Flow 逐个请求失败时保留已成功结果/未尝试选择，`onSuccess` 刷新现有缓存；`FlowFavouriteInsert.tsx:54-57` pending 关闭守卫已由 `e2e/flow-favourite-insert.spec.ts:143-164` 覆盖。
8. **DateRange/SavedReportsPopover 使用 Mantine 原语**：`DateRange.tsx:12-13,125-191` 使用 Mantine Popover/DatePicker/Button（无手写 portal）；`SavedReportsPopover.tsx:206-246` 使用 `withinPortal`、`middlewares={{ flip: true, shift: { padding: 12 } }}`、`style={{ maxWidth: calc(100vw - 24px) }}`；`FilterDialog.tsx:196-250` 使用共享 `Modal` footer 插槽（操作固定见 F-MODAL-05 的反例）。
9. **部分旧断言已不成立**：
   - #1526 所称 `Modal.tsx` 无 `maxHeight/overflow-y-auto`、`lockScroll/trapFocus/returnFocus` 全 false：**已不成立**（证据 `Modal.tsx:18-38,59-67`）。
   - #1526 所称 `EntityModal` 硬编码 `w-[800px]` 且关闭 `trapFocus/returnFocus`：**已不成立**（`EntityModal.tsx:52-71`）。
   - #1535 所称 EntityModal 缺 Esc/三关闭路径：**部分不成立**（Esc 由调用方 dialog layer 处理；遮罩与 X 已接线；`lockScroll` 仍为 false）。
   - #1535 所称 `ReportGrid`/`MantineLogTable` 排序表头缺 `aria-sort`/`scope`：**ReportGrid 已不成立**（`ReportGrid.tsx:182-185` `scope="col"` + `aria-sort`）；`MantineLogTable.tsx:106-112` 已通过 `customAttributes` 输出 `aria-sort`；`scope` 交给 mantine-datatable 渲染（源码未见设置，需 DOM 验证 `[未验证]`）。
   - #1535 所称 `MantineEntityList` Assign/Replace Domain/Report 仍用 `window.confirm`：**已不成立**。全 `web/src` 检索 `window.confirm|window.alert|window.prompt` 仅命中注释/防线文案（`MantineEntityList.tsx:391,393,1690,2756`）及测试字符串，无运行时代码；`ConfirmDialog` 已成为确认实现。
   - #1535 所称 Modal 关闭按钮用 `t("_24")`：**仍成立**（`Modal.tsx:67`），属 i18n 键命名/可读性债，不阻塞功能；`ConfirmDialog` 默认取消还用该 key（见 F-UX-01）。
   - #1526 所称 `EntityEditor` 永久禁用占位图标按钮：**仍成立**（`EntityEditor.tsx:2819` Short link disabled，`:3088` 收起 disabled）；可随 polish 清理或改为 Tooltip 禁用原因。
   - #1526 所称 `.tc-seg` 折行边框断裂：**源码仍为 `flex-wrap: wrap` + 内部 border-right 规则**（`styles.css:388-410`），运行时表现 `[未验证]`，保留为 polish。
   - #1535 所称 e2e 111 用例在 CI 空转：**治理已变化**——`AGENTS.md` §4/§9 记录 2026-12-15 起 e2e 迁至独立异步非阻塞 `e2e-report.yml`，只产出 PR comment/job summary/artifacts，不参与 merge/deploy 门禁；这不是代码缺陷但意味着 UI 回归不再阻断合并。
10. **暗色/主题 token 使用**：在本次 scope 的 `EntityEditor.tsx` 与组件中检索硬编码 `text-*/bg-*/border-*` 颜色工具类/6 位 hex 无命中；`TcMantineProvider.tsx:47-68` 将 Mantine 变量映射到 `--tc-*`，`styles.css` 为 light/dark/dark-hc/soft 提供 token 覆盖；`entity-mantine-controls.spec.ts:25-39` 覆盖 light/soft/dark/dark-hc 主按钮对比度。实际运行对比度/暗色视觉仍 `[未验证]`。

---

## 审查缺口 / 未验证项（含验证步骤）

1. **浏览器运行时未执行**：本轮未启动 dev server/Playwright/axe，因此所有布局几何（移动端溢出、200% 缩放、虚拟键盘、iOS 安全区）、对比度、读屏语义、焦点顺序、DateRange 裁剪、Mantine 监听顺序均为静态推断，需运行验证。
   - 建议命令（本机按 AGENTS §2 入口，不替代 CI；先 `npm run dev:local` 或已有服务）：
     - `npx --no-install playwright test --config e2e/playwright.config.ts e2e/entity-modal-short-height.spec.ts e2e/entity-dirty-leave.spec.ts e2e/campaign-flow-modal.spec.ts e2e/filter-builder.spec.ts e2e/overlay-contract.spec.ts e2e/relation-select.spec.ts --reporter=line`（先修正过时断言）
     - 运行 `npx --no-install playwright test e2e/a11y.spec.ts e2e/a11y-contrast.spec.ts e2e/design-system-audit.spec.ts e2e/mobile.spec.ts --reporter=line`
     - 用 Chrome DevTools 1440×900、1280×800、390×844、375×812，light/dark/soft/dark-hc，200% zoom，逐项检查编辑器/浮层。
2. **关键运行时验证步骤**（按本报告 finding）：
   - **Esc 栈**：`/offers/o1` Settings 打开 TimezoneSelect 下拉按 Esc；`/flows/f1` Filters 打开 MultiSelect 按 Esc；`/sources/s1` 打开 TemplateCombobox 按 Esc；`/reports/clicks` 打开 FilterDialog -> Date range -> Esc；`/landings/l1` 打开 Simulate -> Esc；`/campaigns/1` 打开 MAB -> Esc。分别记录下拉/日历是否先关、URL/草稿是否保留。
   - **Form Enter 绕过**：Campaign Lists 加无效 rule（Save 按钮 disabled）后在名称或其他 input 按 Enter，检查 Network 是否发出 PUT；慢保存 gate 期间按 Enter 检查请求数；Offer Settings 重复行按 Enter/Save。
   - **脏保护**：Create Flow 填名称/过滤/池后 Esc、点遮罩、X、Cancel、浏览器后退、刷新/关闭标签页；FlowAttach 勾选多个后进入 pending 再 Esc/遮罩；验证草稿/结果。
   - **错误态**：mock landing 详情 503 打开 `/landings/l1`；mock Postback/Status/BlackWhite 查询 503；检查 Retry/是否出现空表单；检查 zipQ 失败。
   - **布局**：长 Flow Schema / Offer Settings / Campaign Lists / DateRange 在 390×420、375×812、1440×900、1280×800 滚动到下部，验证 Save/footer、DateRange 几何、无横向溢出（`document.documentElement.scrollWidth <= innerWidth`）。
   - **同实体路由切换**：在浏览器中从 `/offers/o1` SPA 导航到 `/offers/o2`（可通过测试 hook 或 devtools 触发 `history.pushState` + popstate/React Router；当前 UI 稳定路径未发现），确认 F-EDITOR-03 是否真实可达并复现。
   - **a11y**：axe 扫描 `/offers/new` Settings、`/landings/new`、`/flows/f1` Filter、EditFlow 下 Timezone/Template/DateRange；键盘 Tab 检查 Modal 内 summary、焦点归还；移动触控测量。
3. **未覆盖范围（按分工）**：`GlobalSearch`（归 shell）、`MantineEntityList` 列选择器/列表工具栏、`AppShell` 侧栏与其它页面（另由 shell/其它评审员负责）；本报告仅在其与编辑器/浮层交互时引用。
4. **e2e 现状**：异步 e2e 非阻塞（`AGENTS.md` §4/§9），未运行因此不能断言当前红绿；F-TEST-01 中的静态不匹配需运行确认并更新。`e2e/a11y.spec.ts` 当前注释提到的 TimezoneSelect 缺陷已部分改变，需重新生成 baseline 后决定是否仍阻断。
5. **未验证的库行为**：
   - Mantine `Combobox.Option` 是否自动输出 `aria-selected`：RelationSelect 注释称不会（`RelationSelect.tsx:247-251`）；TimezoneSelect 未补，需以实际 DOM/axe 输出确认。
   - Mantine Modal/Popover 的 capture 监听注册顺序与实际事件传播（影响 CampaignMabDialog/LandingSimulatorDrawer/Escape 结论），需浏览器实测；代码层面两者都未满足“只关最上层”的合约。
   - mantine-datatable 是否自动输出 `scope="col"`（`MantineLogTable`/`TcDataTable` 的 DOM 语义），需检查渲染 DOM 或表头可访问性树。
6. **数据/环境**：本轮未访问真实 D1/远端数据、未验证真实保存/重开；`npm run dev:remote`/`dev:local`、单位/E2E 命令均未运行，报告只提供验证步骤。
