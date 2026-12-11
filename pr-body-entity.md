## #881 Phase2 前端统一：EntityEditor 拆分 + 浮层→Modal + 微交互统一 notifications

**组件拆分**：
- `web/src/components/EntityModal.tsx`：共享 Modal 浮层子组件，收敛 EntityEditor 两处手写 MantineModal.Root；统一 flex 布局/role/aria/zIndex/DialogDepth；遮罩/内容 testid 契约经 overlayTestId/contentTestId 透传，零破坏。
- `web/src/lib/entity-feedback.ts`：纯文案/错误归一 + createEntityFeedback 纯工厂（可注入 toast，单测覆盖）。
- `web/src/lib/toast.ts`：统一成功/失败/信息三态 notifications（绿3s/红6s/蓝3s，node 无 DOM 空操作）。
- `web/src/lib/useEntityEditor.ts`：反馈 hook（saved/archived/flowOk/fail），失败用稳定 id 去重防连点堆叠。

**页内接线**（仅 web/src/pages/EntityEditor.tsx 一个 pages 文件）：
- save/remove 散落 notifications → feedback.saved/archived，save 失败 → feedback.fail；archive/clone/detach/association 失败统一走 feedback.fail。
- 补上此前静默无反馈的 Flow 克隆/归档/解绑成功 toast（flowOk）。
- 两处 MantineModal.Root → EntityModal；archiveFlowErrorText 抽到 lib。
- 保留全部既有 data-testid + 内联错误文案（e2e 依赖），EntityEditorProps/router 使用点零改动，无新增 .tc-*/fixed inset-0（design-gates PASS）。

**异常自愈**（用户准则）：异步失败统一红色可操作 toast + 页面内联 error 兜底；并发提交/连点用既有 isPending/batchBusy/creation.locked 禁钮 + fail id 去重；不新增手写浮层。

**验证**：typecheck(root+web+qa) exit0、lint(eslint+prettier+design-gates) exit0、vite build exit0、受影响单测全绿（entity-feedback/toast 新增 + entity-editor-module 静态回归）。全量 test 仅 vite.config.test.ts 3 个环境用例失败（本机 DSH 环境，与本次无关）。

**诚实的边界**：字段表单/动作条按钮保留页内 tc-btn 语义（design-gate 拦新增 .tc-*，且 Mantine 化会改变视觉需视觉/e2e 复核），未拆成新组件；建议拆字段表单/动作条列为 Phase3。
