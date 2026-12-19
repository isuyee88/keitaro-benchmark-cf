# 前端全面评审方法论开源调研

> 调研日期：2026-12-15（Asia/Shanghai）
> 仓库：`isuyee88/keitaro-benchmark-cf`；worktree `keitaro-dense-toolbar`
> 基线：worktree HEAD `3eafaa4928b920ba7b025c6f360a384fcb2319c2`；已核对 `git diff --name-only 1602dc269020f7fd260f8f7fb57db0b16778d223..HEAD` 为空（两 commit 树内容一致）。
> 方法：只读文档/源码（`gh api`、官方文档 `web_fetch`、`web_search`），未 clone、未执行任何第三方仓库代码；未修改项目源码。
> 引用约定：GitHub 文件链接尽量固定到调研时 commit；官方文档页面标注访问日期。无法直接核实的内容明确标注“未验证”。

---

## 0. 结论摘要

1. **评审方法最成熟的开源组合是 gstack + impeccable**：gstack 提供了可执行的“审计 → 分级 → 修复 → 复验 → 回归”流程与硬证据规则；impeccable 提供了“双独立评估 + 检测器/浏览器证据 + Nielsen 十启发式评分 + P0–P3 严重度”的报告骨架。（[gstack design-review](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md)、[impeccable critique](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/critique.md)）
2. **布局评审的核心不是“好不好看”，而是阅读顺序、分组、节奏、密度、结构迁移**：impeccable 的 `layout` 要求每条布局判断都给出渲染或源码证据，并明确“机械扫描干净不能证明层级与节奏”；gstack 用 First Impression、Trunk Test、10 类约 80 项清单和截图证据覆盖这一层。（[impeccable layout](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/layout.md)、[gstack design-review](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md)）
3. **交互逻辑评审必须显式覆盖状态矩阵**：默认、hover、focus-visible、active、disabled、loading、empty、error、success，以及 selected/read-only/permission 等扩展状态；浮层必须逃出 `overflow` 容器并管理焦点、Esc、滚动锁。impeccable 的 Operate 规则和 gstack 的 12 项交互状态清单可以合并使用。（[impeccable operate](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/operate.md#L32)、[gstack design-review 第 5 类](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md#L569-L581)）
4. **自动化无障碍只能做第一道门，不能替代人工**：axe-core 官方称平均可自动发现约 57% 的 WCAG 问题，并会返回必须人工复核的 `incomplete`；Playwright、Storybook a11y addon 都明确说明自动测试不能覆盖全部 WCAG 问题，需结合人工评估和包容性用户测试。（[axe-core README](https://github.com/dequelabs/axe-core/blob/96d3e6fc9368bb243ca9db3ca7dafe15dd11c375/README.md#L15-L21)、[Playwright accessibility testing](https://playwright.dev/docs/accessibility-testing)、[Storybook accessibility tests](https://storybook.js.org/docs/writing-tests/accessibility-testing)）
5. **视觉回归与组件测试应为“补充门禁”，而非唯一证据**：Storybook/Chromatic 以像素快照对比基线，支持多浏览器、多 viewport 并行；但 Storybook 自己也提示视觉测试与 DOM 快照测试的差异，且需要人工接受/拒绝基线变更。本项目当前没有 Storybook/Chromatic，现有视觉基线由 Playwright 承担，且 CI/远程模式明确忽略 `parity/visual.spec.ts`。（[Storybook visual tests](https://storybook.js.org/docs/writing-tests/visual-testing)、[Chromatic viewports](https://www.chromatic.com/docs/modes/viewports/)、[playwright.config.ts:55](../../../playwright.config.ts#L55)）
6. **严重度应使用一套稳定的 P0–P3 定义，并配合可审计的证据门槛**：impeccable 给出 P0–P3 定义与“需要用户联系支持的问题至少 P1”的判据；gstack review 的“证据化阻断门”要求 `path:line` + 原文引用 + 具体触发与执行轨迹 + 调用方/守卫核对，且一个根因只报一条 finding。这两者可组合成 issue 的验收标准。（[impeccable critique 严重度](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/critique.md#L231-L238)、[gstack blocker-gate](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/review/references/blocker-gate.md#L13-L27)）
7. **项目现有两个技能覆盖了方向，但缺“可执行性”**：`gstack-design-review` 侧重视觉/主题/响应式，缺页面清单、状态矩阵、无障碍、证据格式、评分与工具命令；`impeccable-critique` 侧重交互逻辑，缺双评估、评分细则、人工/自动工具、证据与 issue 规则。具体缺口见第 3 节。
8. **推荐给 keitaro-benchmark-cf 的做法**：以“全路由清单 × 视口/主题/状态矩阵”为骨架，自动门禁（lint + 现有 Playwright axe/视觉/尺寸测试）先跑，再做逐页与逐流程的人工/代理评审；每条 finding 带截图/DOM/控制台/代码锚点；按“一个根因一个 issue”拆分并先与已知 issue、已有分稿 `findings-dashboard-reports.md` / `findings-shell-settings.md` 去重。

---

## 1. 来源清单

### 1.1 开源技能与指南

| 名称 | 链接 / 固定版本 | 许可证 | 核心方法 | 可借鉴点 |
|---|---|---|---|---|
| **garrytan/gstack — design-review** | [repo](https://github.com/garrytan/gstack)，commit `377f6f7b56c9d53cb248f4936cd2af74a99b14eb`；[design-review/SKILL.md](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md) | MIT | 11 个阶段：First Impression → 设计系统提取 → 逐页视觉审计（10 类约 80 项）→ 交互流程 → 跨页一致性 → 报告/评分 → 修复/逐项提交/复验；输出 Design Score、AI Slop Score、逐页截图与 DOM dump | 阶段化执行、截图即证据、设计系统校准、修复一次只做最小改动且一 finding 一 commit、回归基线 JSON、Quick Wins |
| **garrytan/gstack — design-review 的 craft-audit / motion-review** | [craft-audit.md](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/sections/craft-audit.md)、[motion-review.md](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/sections/motion-review.md) | MIT | 页面级设计 lint 的 blocks/ask/polish 分级；Persuade 页面检查项；motion 有单独规则表（时长/曲线/origin/可中断/reduced-motion） | 设计 lint 的“可机械修 / 需判断 / 仅提示”分层；动效规则可用作验收阈值 |
| **garrytan/gstack — qa** | [qa/SKILL.md](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/SKILL.md)；[qa-patterns.md](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/sections/qa-patterns.md)；[issue-taxonomy.md](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/references/issue-taxonomy.md)；[worst-case-values.md](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/references/worst-case-values.md) | MIT | 浏览器探索式 QA：先证明成功基线再挑战异常；5 分钟/12 探针预算；精确重放；截图/控制台证据；7 类问题分类；0–100 Health Score（8 个类别权重）；最坏数据清单 | 探索预算与“精确重放”防误报；健康分权重与扣分规则；worst-case 值表；每个问题的复现步骤与 before/after 截图 |
| **garrytan/gstack — review** | [review/SKILL.md](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/review/SKILL.md)；[review/checklist.md](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/review/checklist.md)；[design-checklist.md](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/review/design-checklist.md)；[blocker-gate.md](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/review/references/blocker-gate.md)；[TODOS-format.md](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/review/TODOS-format.md) | MIT | Diff 评审；CRITICAL/INFORMATIONAL；证据化阻断门（path:line + 原文 + 触发 + 轨迹 + caller/guard 核对）；同一根因合并；置信度 1–10；源码级 AI slop 检测清单（分级可自动修/需判断/仅可能） | 评审证据门槛、根因去重、严重度与置信度分离、finding 的“文件:行号”输出格式、TODOS 条目模板 |
| **garrytan/gstack — plan-design-review** | [plan-design-review/SKILL.md](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/plan-design-review/SKILL.md) | MIT | 实现前评审设计计划：找出缺失的设计决策并补进计划；每个 gap 解释“为什么重要”并要求单独决策；UI scope 检测 | 把“设计审查前置到计划阶段”，减少实现后返工；计划验收也是评审的一部分 |
| **pbakaus/impeccable — critique** | [repo](https://github.com/pbakaus/impeccable)，commit `acf8ea246360e9ef8cedd82adb4f9be82c1867e1`；[skill/reference/critique.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/critique.md)；[critique-rubric.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/critique-rubric.md) | Apache-2.0 | 两个独立评估：A 设计评审（源文件 + 实时页面）与 B 检测器/浏览器证据；Nielsen 10 条启发式 0–4 打分（总分 /40，允许 n/a 重新归一）；认知负荷、5 类人物角色、情绪旅程；每个缺陷单独编号 F1…；报告包含 Design Health Score、Design Specificity、Priority Issues、Persona Red Flags、All Findings；可选历史快照与趋势 | 双评估防锚定、报告结构、P0–P3 与 /40 评分带、persona 检查、快照/趋势与“Since Last Run”、降级运行时必须显式标记 |
| **pbakaus/impeccable — audit / operate / layout / polish / harden / adapt** | [audit.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/audit.md)、[operate.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/operate.md)、[layout.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/layout.md)、[polish.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/polish.md)、[harden.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/harden.md)、[adapt.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/adapt.md) | Apache-2.0 | audit：5 维 0–4（无障碍、性能、主题、响应式、实现完整性）；operate：产品界面的状态/一致性/浮层/密度规则；layout：阅读顺序/分组/节奏/结构/密度/适配；polish：按“功能缺陷 → 缺失状态 → 流程/层级/响应式 → 视觉/动效 → 清理”排序；harden：极端输入、i18n、错误、并发、中断手势；adapt：真实设备/输入方式与触摸手势 | 五维评分 /20；Operate 的“所有交互状态必须齐全”；浮层必须用 dialog/popover API/portal；极端数据矩阵；先功能后视觉的修复顺序；明确输入方式（pointer/hover）而非只看宽度 |
| **Vercel Web Interface Guidelines（通过 `vercel-labs/agent-skills`）** | [skill SKILL.md](https://github.com/vercel-labs/agent-skills/blob/18e8440f8e9eebe072fe1617bf19af957e942a97/skills/web-design-guidelines/SKILL.md)；规则上游 [web-interface-guidelines/command.md](https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/command.md) | `agent-skills` 仓库元数据未声明 license；上游 `web-interface-guidelines` 为 MIT | 按主题列出前端规则：无障碍、焦点、表单、动画、排版、内容处理、图片、性能、导航与 URL 状态、触摸与交互、安全区、深色主题、i18n、水合、hover 状态、文案；输出 `file:line - issue` | 极强的“可 grep/可对照代码”规则；明确禁用 `outline:none` 无替代、禁止粘贴拦截、URL 状态、focus-visible、`color-scheme: dark`；可直接转 issue 验收 |
| **Anthropic `frontend-design`** | [SKILL.md](https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/frontend-design/SKILL.md)；[LICENSE.txt](https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/frontend-design/LICENSE.txt) | skill 自带 Apache-2.0（仓库根未声明 license 元数据） | 面向“从无到有做设计”的审美指导：以主题/用户为中心、排版、避免生成式默认套路、两轮先计划再实现、自我批评和截图检查；质量底线包括 responsive、visible focus、reduced motion、可访问配色 | 设计来源与“反模板”检查；截图自评；“质量底线”可以作为验收最低要求，但它不是评审 checklist 或工具化流程 |
| **OpenAI `skills`** | [repo](https://github.com/openai/skills)，commit `49f948faa9258a0c61caceaf225e179651397431`；`skills/.curated/playwright/SKILL.md`、`playwright-interactive`、`screenshot` | 仓库根未声明 license（未验证详细许可条款） | 公开 catalog 中与前端评审相关的是浏览器自动化：`playwright` CLI skill（snapshot → 交互 → 再 snapshot → 截图/trace）、`screenshot`、`playwright-interactive`；**未发现专门的前端设计评审/无障碍评审 skill**（检索时 `.curated` 列表） | 浏览器交互应“每次重大 DOM 变化后重新 snapshot”，避免 stale ref；截图保存位置与工具优先级约定；没有现成评分/严重度模板可借用 |
| **GitHub Primer（Design System）** | [primer/design](https://github.com/primer/design)，commit `87f799f202ec95df15c99f473c9c0c803da8e6b3`（MIT）；[Designer Checklist](https://primer.style/accessibility/tools-and-resources/checklists/designer-checklist/)、[Accessibility](https://primer.style/accessibility/) | MIT（文档仓库） | 基于 WCAG 2.2 A/AA + GitHub best practices 的设计师清单：颜色对比、层级/H1/landmarks、内容与阅读级别、截断（通常反模式）、键盘/焦点、动画等；另有工程师/移动清单 | 权威说明“设计阶段就要处理的 a11y 项”；可复用其“一个 H1、连续标题、landmarks、功能文本 4.5:1 / 图形 3:1、60–70 字符行宽”等具体标准；适合作为设计师版验收基础 |
| **IBM Equal Access Toolkit** | [IBMa/equal-access](https://github.com/IBMa/equal-access)，commit `0e8104c8ebdbfd7f909c2b7966bbfdeb292d2bfd`，Apache-2.0；[README](https://github.com/IBMa/equal-access/blob/0e8104c8ebdbfd7f909c2b7966bbfdeb292d2bfd/README.md) | Apache-2.0 | Plan/Design/Develop/Verify 阶段工具；浏览器扩展 + Node `accessibility-checker`（支持 Selenium/Puppeteer/Playwright），可对照 baseline 文件、扫描本地文件；规则引擎独立实现 | CI 中的 baseline 管理思路；除 axe 之外的第二规则集可降低单一引擎盲点；规则按 WCAG 版本与级别组织 |
| **Shopify Polaris** | 仓库 [Shopify/polaris-react-archive](https://github.com/Shopify/polaris-react-archive)（描述标为 Deprecated；license “Other”）；官方文档 [Apps accessibility](https://shopify.dev/docs/apps/build/accessibility)、[Using Polaris web components](https://shopify.dev/docs/api/polaris/using-polaris-web-components) | 仓库归档，许可证非标准（未验证）；文档归 Shopify 所有 | Polaris 组件内置语义 HTML、键盘导航、ARIA、焦点管理和对比度；组件文档逐组件列 Keyboard support / Accessibility / Do-Don't（如 Modal 关闭后焦点回到触发按钮、Action list 的 Enter/Space 支持） | 组件级“键盘支持/焦点返回/高对比模式”验收点；官方设计系统将 a11y 作为组件 API 的一部分。**注意：原 Polaris React docs 页面已重定向/部分抓取失败，本文只核对到检索摘要与当前文档入口，未验证全部页面正文** |
| **The A11y Project Checklist** | [repo a11yproject/a11yproject.com](https://github.com/a11yproject/a11yproject.com)，commit `db739f2bdb7cbfcde2f63a6a205b5a3c697c5434`（Apache-2.0）；[Checklist](https://www.a11yproject.com/checklist/) | Apache-2.0（站点仓库） | 以 WCAG A/AA 为参照的 16 个检查部分清单：Content、Global code、Keyboard、Images、Headings、Lists、Controls、Tables、Forms、Media、Video、Audio、Appearance、Animation、Color contrast、Mobile and touch；每项对应 WCAG success criterion；明确“不保证 100% 可访问” | 检查项措辞直接、可执行；包含 plain language、唯一 title、lang、landmark、线性焦点顺序、autofocus 避免、唯一 H1、不跳级、表单标签/错误、skip link、触控、动画等；适合作为人工清单的基础模板 |
| **WebAIM WCAG 2 Checklist** | [WebAIM's WCAG 2 Checklist](https://webaim.org/standards/wcag/checklist)（WebAIM 站点，无公开仓库，版权归 WebAIM/Utah State University；未验证其站点代码许可） | 文档版权；非开源代码 | 按 POUR 组织，覆盖 WCAG 2.2 A/AA/AAA 的常见实现要点：对比度 4.5:1/3:1、200% 缩放、320px reflow、文本间距、focus not obscured、target size 24px/44px、错误建议、状态消息等 | 具体数字阈值与成功判据；特别适合作为“响应式/缩放”和“低视力/触摸”验收依据 |
| **Nielsen Norman Group — 10 Usability Heuristics / Severity Ratings** | [10 Heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/)、[Severity Ratings](https://www.nngroup.com/articles/how-to-rate-the-severity-of-usability-problems/)（访问 2026-12-15；正文抓取被截断，见 1.3） | 站点内容，版权 NN/g；无公开仓库 | 经典十条可用性启发式；严重度由频率（frequency）、影响（impact）、持久性（persistence）三因素组合判断 | 作为评审的理论骨架与“为什么重要”的分类学；impeccable 的评分 rubric 已把这十条具体化为 0–4 分检查项，可直接借用其可执行版本 |

### 1.2 工具与测试生态

| 名称 | 链接 / 固定版本 | 许可证 | 核心方法 | 可借鉴点 |
|---|---|---|---|---|
| **axe-core** | [dequelabs/axe-core](https://github.com/dequelabs/axe-core)，commit `96d3e6fc9368bb243ca9db3ca7dafe15dd11c375`；[README](https://github.com/dequelabs/axe-core/blob/96d3e6fc9368bb243ca9db3ca7dafe15dd11c375/README.md) | MPL-2.0 | 规则覆盖 WCAG 2.0/2.1/2.2 A/AA/AAA 与 best practices；返回 violations / incomplete（需人工复核）等结果；可嵌入单元/集成/浏览器测试 | 自动检查的边界意识；按 WCAG tag 过滤；“incomplete 必须人工复核”的流程要求 |
| **Playwright accessibility testing** | [官方文档](https://playwright.dev/docs/accessibility-testing)（访问 2026-12-15）；仓库 [microsoft/playwright](https://github.com/microsoft/playwright)，commit `126d29c8ea93cd0771269d326f54238ba9858e87`（Apache-2.0） | Apache-2.0（仓库） | 推荐 `@axe-core/playwright` 在页面/交互后状态运行 axe；按 WCAG tag（如 `wcag2a/wcag2aa/wcag21a/wcag21aa`）扫描；可将完整结果作为 test attachment；明确自动测试不能发现全部 WCAG 问题，推荐 Accessibility Insights for Web 做人工评估 | 扫描“当前 UI 状态”而不是只看初始加载；交互后等待目标出现再 analyze；把 axe 结果附到测试报告；排除/禁用规则要有遗留管理 |
| **Microsoft Accessibility Insights for Web** | [microsoft/accessibility-insights-web](https://github.com/microsoft/accessibility-insights-web)，commit `d755afc0099310728e0439f8944faea049ad8f1f`（MIT） | MIT | 浏览器扩展，自动检查 + 引导式人工评估，覆盖 WCAG 2.1 AA（Playwright 文档推荐的手工评估工具） | “自动检查 + 人工评估”双轨；浏览器中逐页走查与截图证据 |
| **Storybook Accessibility addon** | [Storybook docs](https://storybook.js.org/docs/writing-tests/accessibility-testing)（访问 2026-12-15）；仓库 [storybookjs/storybook](https://github.com/storybookjs/storybook)，commit `a1ea21612944d6a724f47b9416cf7c5af46ceb88`（MIT） | MIT | 基于 axe-core，在 Storybook 中展示 Violations / Passes / Incomplete 三个标签页；可通过 Vitest addon 在 CI 运行；默认禁用对组件 stories 不合适的 `region` 规则 | 组件级 a11y 检查与交互后状态；Incomplete 需人工确认；可把组件测试与 a11y 合并；但仅覆盖 stories，不替代整页/流程评审 |
| **Storybook Visual tests / Chromatic** | [Storybook visual tests](https://storybook.js.org/docs/writing-tests/visual-testing)（访问 2026-12-15）；[Chromatic CLI](https://github.com/chromaui/chromatic-cli)，commit `08ce3f44eeb31e4d350a89ddb1d49e9aec9ce41e`（MIT）；[Chromatic viewports 文档](https://www.chromatic.com/docs/modes/viewports/) | CLI MIT；Chromatic 云服务为商业服务 | 每个 story 自动生成像素快照并与基线比较；Chromatic 支持并行、跨 Chrome/Firefox/Safari/Edge、跨 viewport 测试，基线按浏览器/viewport 管理，UI 变更需人工 accept；CI 可配置 PR check | 在多视口/多浏览器上对组件做视觉回归；人工审核基线差异；将视觉变更与代码变更绑定在 PR；注意本项目当前无此工具链 |
| **Lighthouse（Accessibility）** | [GoogleChrome/lighthouse](https://github.com/GoogleChrome/lighthouse)，commit `317a8e792219c37dc9054bb46d1c35f87ddf6434`（Apache-2.0）；[Lighthouse accessibility score](https://developer.chrome.com/docs/lighthouse/accessibility/scoring?hl=en) | Apache-2.0（仓库） | Accessibility 分数是所有可访问性审计的加权平均，权重基于 axe 的 user impact 评估；人工审计与低影响/最佳实践审计不计入分数 | 可作为“基于 axe 的加权分”参考；不能把它当完整可访问性证明；需要区分计分审计与非计分人工项 |
| **A11y Project / WebAIM / Primer / Shopify / IBM** | 见上表 | 见上表 | 人工清单与规则集 | 用于人工评审的系统性覆盖与具体阈值 |

### 1.3 验证限制与未验证项

- **NN/g 页面正文**：`ten-usability-heuristics` 与 `severity-ratings` 返回 HTTP 200，但 `web_fetch` 抓取时正文被截断（仅拿到页面头部/站点导航）；严重度三因素（frequency/impact/persistence）来自 `web_search` 的官方片段；0–4 分级的具体措辞**未从页面正文逐字核实**，本文不将其作为精确引用。impeccable 的 `critique-rubric.md` 是其对十条启发式的可执行复述，本文以此作为可操作评分来源。
- **Lighthouse scoring 页面**：多次 `web_fetch` 连接超时；上述“加权平均、权重基于 axe user impact”来自官方页面的检索摘要，**未逐字核对全文**；Lighthouse 仓库 commit 可核对。
- **Shopify Polaris**：`shopify.github.io/polaris-react-archive/foundations/accessibility` 已重定向/404；`storybook.polaris.shopify.dev/foundations/accessibility` 返回 404；仓库描述为 Deprecated。本文只采用 `shopify.dev` 官方文档检索摘要和仓库元数据，**未验证设计系统页面全文**。
- **Chromatic 文档**：`chromatic.com/docs/visual-testing/` 返回 404；`/docs/modes/viewports/` 与 `/docs/visual-tests-addon/` 页面可访问但正文抓取被截断；跨浏览器/视口并行和基线管理取自官方文档的检索摘要（`chromatic.com/docs/llms-full.txt` 片段），**部分细节未逐页验证**。
- **OpenAI 设计博客**：[gstack 引用的 OpenAI 文章](https://developers.openai.com/blog/designing-delightful-frontends-with-gpt-5-4) 在本环境抓取超时；只通过检索摘要看到标题/作者与片段，未作为独立一手来源引用。
- **Anthropic 仓库 license**：`anthropics/skills` 根仓库元数据 license 为空，但 `frontend-design/LICENSE.txt` 为 Apache-2.0（已读取）；仓库整体许可范围**未验证**。
- **Vercel `agent-skills` 仓库**：GitHub 元数据 license 为空；其规则上游 `vercel-labs/web-interface-guidelines` 明确 MIT；以规则文件自身及其快照 SHA 固定版本。
- **OpenAI `skills` 仓库**：根元数据 license 为空；未发现前端设计/评审 skill 是依据检索时的 `.curated` 目录列表，不能排除后续新增。
- **未 clone/未执行**：未运行任何第三方仓库脚本或技能。
- **项目源码事实**：本文件引用的项目行为来自当前 worktree 只读检查；无远端写入、无 Issue 创建。

---

## 2. 横向对比

### 2.1 维度对比（技能/指南）

| 维度 | gstack | impeccable | Vercel Guidelines / Anthropic frontend-design | 无障碍/视觉工具生态（axe、Playwright、Storybook、Lighthouse、清单） |
|---|---|---|---|---|
| **布局** | 10 类约 80 项视觉清单：层级/构图、字体、颜色、间距、交互状态、响应式、动效、内容、AI slop、性能；First Impression、Trunk Test、设计系统提取（字体/颜色/字号/间距）；按页面与模板类型（Persuade/Operate/Read/Experience）区分规则（[design-review](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md#L513-L647)、[模式规则](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md#L776-L855)） | `layout` 用阅读顺序、分组、节奏、结构、密度、适配、极端状态 7 组问题诊断，要求每条判断附渲染或源码证据；先建立“spatial thesis”再改；明确“干净扫描不能证明层级/节奏”（[layout.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/layout.md#L13-L43)） | 强调长文本换行/截断、flex `min-w-0`、显式图片尺寸、URL 状态；Anthropic 强调先计划排版/布局 token，再实现并截图自审（[command.md](https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/command.md#L71-L116)、[frontend-design](https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/frontend-design/SKILL.md#L36-L53)） | 工具覆盖“可度量项”：横向溢出、对比度、文本缩放/缩放 reflow、触控目标、布局稳定性；手工清单覆盖语义/结构；没有工具能自动判断视觉层级是否合理 |
| **交互逻辑与状态** | 交互状态 12 项（hover/focus-visible/active/disabled/loading/empty/error/success/44px/cursor/选择点/浏览器表面）；Phase 4 走 2–3 条关键流程，评估响应感、过渡、反馈与表单打磨；QA 每页检查点击每个控件、表单、导航、状态、控制台（[design-review](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md#L569-L581)、[qa-taxonomy](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/references/issue-taxonomy.md#L75-L86)） | Operate：**每个交互组件必须有 default/hover/focus/active/disabled/loading/error**；补 success 状态；状态颜色/语义词表标准化；overlay 必须逃出 overflow 容器；不把 modal 当第一选择；`harden` 补并发、失败、重复提交、中断手势（[operate.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/operate.md#L30-L43)、[polish.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/polish.md#L25-L36)、[harden.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/harden.md#L199-L242)） | 规则化：表单标签/错误/禁用粘贴/`beforeunload` 未保存提醒；动作后 URL 状态；链接用 `<a>`；图标按钮 aria-label；交互状态对比度应高于静态；动画可中断（[command.md](https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/command.md#L29-L168)） | Playwright 可驱动真实交互并断言 UI，安全扫描自动化边界明确；Storybook 可测组件状态（play function）；这些是工具能力，仍需评审清单决定“必须覆盖哪些状态” |
| **无障碍** | 颜色对比、焦点、触控目标、键盘可达、a11y 作为 checklist 一部分；QA 的 Accessibility 类别包括 alt、label、键盘、focus trap、ARIA、对比度（[qa-taxonomy](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/references/issue-taxonomy.md#L66-L73)） | critique 包含无障碍维度；audit 的 A11y 维度是 5 维之一；检查对比、motion sensitivity、ARIA、键盘、语义 HTML、alt、表单；允许 WCAG AA/AAA 目标；`harden` 包含高对比模式、焦点管理、live region（[audit.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/audit.md#L11-L22)、[harden.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/harden.md#L274-L292)） | Vercel 把 a11y 规则具体到 aria-label、语义按钮、live region、skip link、`aria-hidden`；Anthropic 把可见键盘焦点、reduced motion、可访问配色列为质量底线（[frontend-design](https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/frontend-design/SKILL.md#L57-L59)） | axe 自动覆盖部分 WCAG；Playwright 明确自动测试不足；Storybook 展示 incomplete 需人工；Lighthouse 加权分基于 axe；A11y Project/WebAIM/Primer 提供人工验收判据；IBM 提供第二规则集 |
| **响应式/视口** | 明确 375/768/1440 截图 + 375/390 移动端要求；检查横向滚动、导航折叠、表单可用、`user-scalable=no`；覆盖 1440/1280 桌面与 390/375 移动（[design-review](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md#L450-L460)、[清单](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md#L583-L589)） | `adapt` 强调“适配不是缩放”：移动/平板/桌面/输入方式/慢网/真实设备；触控目标 44px；`pointer`/`hover` media query；安全区；自定义手势要真实验证（[adapt.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/adapt.md#L31-L62)、[输入方式](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/adapt.md#L211-L241)） | Vercel：safe-area、`touch-action`、`overscroll-behavior`、hover 状态、touch target、zoom、autoFocus、长文本；Anthropic：responsive down to mobile（[frontend-design](https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/frontend-design/SKILL.md#L57-L59)） | WebAIM 给出可测阈值：320 CSS px reflow（1280 宽 400% 缩放）、200% 文本缩放、文本间距 1.4.12、目标大小 AA 24px/AAA 44px；axe 可检部分响应式问题；Chromatic/Storybook 可做多视口快照 |
| **深色模式/主题** | 检查 light/dark 对比、暗色用 elevation 而非简单反相、正文避免纯白、accent 降饱和、`color-scheme: dark`、语义色、color-only 编码（[design-review 颜色清单](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md#L544-L554)） | audit 的 Theming 维度：硬编码颜色、暗色缺失、token 不一致、切主题不更新；polish 要求每个主题下验证文本/控件/focus 对比（[audit.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/audit.md#L36-L44)、[polish.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/polish.md#L32-L34)） | Vercel：`color-scheme: dark`、`theme-color`、原生 select 在 Windows 暗色下的颜色、`color-scheme` 与浏览器默认表面；gstack 还检查浏览器表面（selection/caret/scrollbar）（[command.md](https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/command.md#L118-L122)） | 对比度工具/axe 可测；主题切换后的状态、焦点、hover、图表颜色难以自动覆盖，需人工矩阵；不能只测 light/dark 而漏 soft/high-contrast 档 |
| **浮层/弹窗** | 检查 z-index、下拉不被 overflow 裁剪、移动抽屉/模态可滚动与粘性操作栏；gstack QA taxonomy 包含 z-index/模态 focus trap；不把“裁切”归为小问题（[design-review](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md#L520-L525)、[qa-taxonomy](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/references/issue-taxonomy.md#L14-L21)） | 明确规则：`overflow: hidden` / `auto` 祖先中的绝对定位 dropdown 会被裁切，应使用 `<dialog>`、popover API、`position: fixed` 或 portal；modal 通常是懒惰方案，先尝试 inline/渐进式（[operate.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/operate.md#L36-L52)） | 截图、portal、window 点击关闭、Escape、focus trap 等由实现决定；Vercel 规则包含 sticky overlay 不遮挡焦点元素、`overscroll-behavior: contain`、hover 状态、触控交互 | axe 不验证视觉裁剪或焦点陷阱逻辑；Playwright 可脚本验证 portal/focus；Storybook 可对弹层状态做视觉快照；人工 + 代码定位仍是主力 |
| **测试与证据** | 截图是证据；每 finding 至少一张图；可标注截图；DOM dump（签名化、脱敏、大小限制）；console errors、导航耗时；修复后 before/after 截图；回归测试（JS 行为修复）；QA 报告模板有日期/URL/分支/commit/PR/视口/设备等元信息；review 要求 `path:line` + 原文引用 + 触发/轨迹（[design-review](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md#L763-L774)、[qa-report-template](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/templates/qa-report-template.md#L1-L16)、[blocker-gate](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/review/references/blocker-gate.md#L13-L27)） | Assessment A/B 独立，先完成 A 再合成 detector 结果；浏览器注入/overlay 前先验证可变注入；报告要求声明方法、扫描文件/URL/视口、假阳性与跳过步骤；不把空扫描说成“干净”；每个缺陷 F 编号独立（[critique.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/critique.md#L48-L91)、[report](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/critique.md#L101-L168)） | Vercel 输出 `file:line`，要求高信号低噪音；Anthropic 建议“截图自评”（描述中称图片价值 1000 tokens） | axe 完整结果可作 test attachment；Storybook/Chromatic 提供像素与基线证据；Lighthouse 给审计结果；证据必须区分自动/人工/未测试 |
| **严重度分级** | design-review：High/Medium/Polish + 类别 A–F + Design Score 加权 + AI Slop Score（[评分](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md#L733-L745)）；QA：critical/high/medium/low + 0–100 Health Score（[qa-patterns](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/sections/qa-patterns.md#L161-L209)）；review：CRITICAL/INFORMATIONAL + 置信度 1–10（[review](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/review/SKILL.md#L131-L142)） | critique：P0–P3；Nielsen 0–4×10 总分 /40，评分带 Excellent/Good/Acceptable/Poor/Critical；audit：5 维 0–4 /20，评分带 18–20/14–17/10–13/6–9/0–5；P0–P3 定义明确（[critique](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/critique.md#L219-L238)、[audit](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/audit.md#L75-L103)） | Vercel 无严重度体系；Anthropic 无；以清单项为主 | 严重度需要“用户影响 × 是否可绕过 × 是否阻断任务”定义；工具仅提供规则影响（axe impact）或可量化分数（Lighthouse），不能直接当产品严重度 |

### 2.2 严重度与评分标准对照

| 体系 | 级别/刻度 | 定义要点 | 适用性/注意 |
|---|---|---|---|
| gstack design-review | High / Medium / Polish；类别 A–F | High 伤第一印象与信任；Medium 是失去打磨感；Polish 时间允许再修；每类从 A 起，High 降一整级、Medium 降半级，Polish 不计分；Design Score 按 10 类加权（[L733-L745](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md#L733-L745)） | 适合品牌/营销站点；对内部 Operate 应用容易把审美权重放得过高，应只借用证据/回归结构 |
| gstack qa | critical / high / medium / low；Health Score 0–100 | critical 阻断核心流程/数据丢失/崩溃；high 主要功能不可用且无绕过；medium 有问题但有绕过；low 外观/润色；类别权重 Console 15%、Links 10%、Visual 10%、Functional 20%、UX 15%、Performance 10%、Content 5%、Accessibility 15%；C/H/M/L 扣 25/15/8/3（[qa-patterns](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/sections/qa-patterns.md#L161-L209)） | 适合整站 QA 健康分；评分只可比较相同覆盖；缺省类别不扣分 |
| gstack review | CRITICAL / INFORMATIONAL；置信度 1–10 | 已验证的具体行为缺陷必须 CRITICAL；非缺陷的风格/命名/重构建议为 INFORMATIONAL；blocking 需四项证据；一个根因一条 finding；该体系主要面向代码 diff，不是 UI 问题分级（[blocker-gate](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/review/references/blocker-gate.md#L5-L27)） | 可借用“证据门槛”和“置信度”，其两级严重度不适合 UX 评审的报告排序 |
| impeccable critique | P0–P3 + Nielsen 0–4×10 | P0 阻断任务立即修；P1 显著困难/困惑，发布前修；P2 烦扰但有绕过，下个 pass 修；P3 润色，时间允许；若用户会联系支持至少 P1；/40 分带 36–40 Excellent、28–35 Good、20–27 Acceptable、12–19 Poor、0–11 Critical；支持 n/a 并按百分比归一（[critique L219-L238](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/critique.md#L219-L238)） | 推荐作为本项目主严重度体系；分数应记录 max_score 与 n/a，不要用 /40 覆盖非 10 条全部适用的情况 |
| impeccable audit | 5 维 0–4 /20 + P0–P3 | 维度：Accessibility、Performance、Theming、Responsive Design、Implementation Integrity；18–20 Excellent、14–17 Good、10–13 Acceptable、6–9 Poor、0–5 Critical（[audit L75-L103](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/audit.md#L75-L103)） | 适合技术质量“体检”；评分含主观判断，需报告证据与覆盖范围 |
| 项目现有技能 | P0–P3 | 两个技能均仅给 P0 Blocking / P1 Major / P2 Minor / P3 Polish，无更细定义；impeccable-critique 另称关键旅程 0–10（Clarity、Efficiency、State Coverage、Error Recovery、Mobile Ergonomics），但无评分带/分母（[impeccable-critique SKILL.md:22-23](../../../.agents/skills/impeccable-critique/SKILL.md#L22-L23)） | 需要统一：严重度用 P0–P3 + 写明定义；评分若要保留，补评分带、适用范围与分母 |

### 2.3 可直接复用的矩阵

**视口（建议）**

| 档 | 宽度×高度 | 来源/依据 |
|---|---|---|
| 最小 reflow | 320×720（或 1280 宽 400% 缩放等效检查） | WebAIM 1.4.10 要求 320 CSS px 无水平滚动（表格/复杂图等例外）；`adapt` 也要求测试 320px（[WebAIM](https://webaim.org/standards/wcag/checklist)、[adapt](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/adapt.md#L181-L189)） |
| 手机 | 375×812、390×844 | 项目现有技能与 gstack 均覆盖 |
| 平板 | 768×1024 | gstack design-review；impeccable adapt 768–1023 |
| 笔记本 | 1024×768 / 1280×800 | 现有项目技能含 1280；gstack 清单提到 1024 |
| 桌面 | 1440×900 | 现有项目技能与 gstack |
| 可选大屏 | 1920×1080 | 现有前端评审常用；本项目现有 audit 使用 1920×1080（`e2e/audit-frontend.spec.ts`） |

**主题（本项目实际档位）**

`web/src/lib/theme.ts` 定义 `ThemeMode = "auto" | "light" | "soft" | "dark" | "dark-hc"`；auto 解析为 light/dark，`data-theme` 写入具体档位。现有 `gstack-design-review` 只写了 Light & Dark，**未覆盖 soft、dark-hc 和 auto/system 联动**；`web/src/styles.css` 有 `--tc-*` 三层 token 与 light/soft/dark/dark-hc 覆盖块（[theme.ts](../../../web/src/lib/theme.ts)、[styles.css](../../../web/src/styles.css#L136-L195)）。评审矩阵至少应覆盖 light、soft、dark、dark-hc；auto 需验证 `prefers-color-scheme` 切换和持久化。

**状态/数据矩阵**

- 页面状态：默认/加载中/空/错误/成功/部分失败/权限不足/只读/无权限/全量（大量数据）/溢出（长文本）/离线或慢网/初始化/刷新后/浏览器前进后退。
- 交互状态：default、hover、focus-visible、active、disabled、loading、error、success、selected、expanded/collapsed、read-only。
- 内容极端值：见 gstack `worst-case-values.md`（长姓名/emoji/RTL/CJK/超长 URL/Emoji/0/1/多语言/缺失字段/500 行等）；impeccable `harden` 的极端输入与 i18n 清单（[harden.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/harden.md#L5-L29)）。
- 输入方式：鼠标、键盘、触屏/粗指针、200% 缩放、reduced motion、系统高对比。

**证据矩阵（每条 finding 最低要求）**

| 项 | 要求 | 依据 |
|---|---|---|
| 基线 | commit SHA + 日期 + 分支/PR | gstack QA report 模板、项目 `AGENTS.md` 证据四要素 |
| 环境 | URL/route、视口、主题、语言、登录角色、fixture/数据状态 | gstack QA/design-review 脚本都会打印 URL 与视口；impeccable 要求报告扫描的文件/URL/视口 |
| 视觉 | 至少一张截图；交互/浮层问题用 before/after 或步骤截图；优先标注截图 | gstack design-review 规则 2（截图是证据）、Phase 8d before/after |
| 交互/状态 | DOM/ARIA snapshot 或交互前后 diff；步骤、等待条件、实际结果 | Playwright/axe 在交互后的当前状态扫描；gstack QA flow snapshot + diff |
| 错误 | console errors / failed requests / 网络响应（如有） | gstack QA 每次交互后 `CONSOLE_ERRORS=`；Playwright 可 attach 结果 |
| 代码/根因 | `path:line` + 原文引用（代码侧）；无源码时说明仅运行时证据 | gstack blocker-gate 四项证据 |
| 自动结果 | axe violations/incomplete 明细、测试命令、退出码、artifact 路径 | Playwright/Storybook/axe 官方文档；项目自动化 |
| 未验证项 | 明确写出“未跑/未测/仅模拟/仅源码推断”，不得用“看起来”替代证据 | gstack review 只报具体缺陷；impeccable 要求写 skipped/failed 步骤 |

---

## 3. 对比本项目已有技能与自动化

### 3.1 覆盖矩阵（现有技能）

| 维度 | `.agents/skills/gstack-design-review/SKILL.md` | `.agents/skills/impeccable-critique/SKILL.md` | 缺口判断 |
|---|---|---|---|
| 页面/路由清单 | 只给视口+主题，没有列出本项目路由、页面与弹层 | 只列 Dashboard/Campaigns/Offers/Flows/Logs/Reports/Settings 作为名称，无逐页清单 | 无“逐页/逐路由”覆盖台账，容易抽样偏置 |
| 布局 | 有布局、排版、间距、层级、表格 | 无布局/视觉层级细则 | 两者互补，但缺少“阅读顺序/分组/节奏/密度/极端内容”的可验证问题（可从 impeccable layout 引入） |
| 响应式 | 4 个视口（1440/1280/390/375），零横向溢出、固定像素宽度 | 仅桌面/移动定性描述，无具体断点/输入方式 | 缺 320/768/1024/1920、缩放 200%/reflow、`pointer/hover`、安全区、手势、真实设备 |
| 主题 | Light/Dark，`--tc-*` | 未涉及主题 | 漏 soft、dark-hc、auto/system；漏主题切换后的焦点/图表/原生控件/hover 对比 |
| 交互状态 | 仅表格/下拉等视觉项；无“全状态”矩阵 | default/hover/focus/active/disabled/loading/empty/error；缺 success/selected/read-only/permission | `impeccable-critique` 较全，但缺少状态逐组件清单、恢复/并发/触屏/键盘陷阱验证 |
| 浮层/弹窗 | 提到 dropdown 不能被 `overflow:hidden` 裁剪；未覆盖 dialog focus trap/Esc/滚动锁/短视口/焦点返回 | overlay/portal 规则齐全，含 focus/键盘/触屏 | 缺验收标准、ARIA 角色、`aria-modal`/`aria-labelledby`、backdrop 策略、滚动锁、焦点返回、短视口/缩放 |
| 无障碍 | 仅颜色/对比度与层级 | 仅键盘、焦点环、触控目标、destructive guard 简述 | 缺 axe/WCAG 清单、语义/ARIA、skip link、表单错误、live region、图表替代文本、reduced motion、屏幕阅读器手工验证 |
| 数据/内容/边界 | 提到长 URL/ID/UA 换行、`overflow-wrap:anywhere` | 无数据极端值、i18n、错误状态/恢复、最坏数据 | 缺最坏数据值表、i18n 文案、权限/错误矩阵、空/错误/部分失败区分、并发/重复提交 |
| 测试/工具/证据 | 无工具命令，无证据格式/退出码/artifact 要求 | 无工具命令/截图/DOM/axe/console 证据要求 | 现有技能无法直接执行或验收；需要 runbook 把工具与证据补齐 |
| 评分/严重度 | 有 P0–P3 定义（视觉向） | 有 P0–P3 + 5 维 0–10 评分，但无评分带/分母/证据 | 统一 P0–P3 定义；评分以 impeccable 0–4×10 /40 或项目自定义可审计评分为准 |
| 修复/验证/回归 | 无修复流程、无回归/基线 | 无修复流程、无回归/复验 | 缺“finding → issue → fix → before/after 复验 → 回归测试/门禁”的闭环 |
| 去重/issue | 无 | 无 | 缺根因去重、已有 issue 检索、父/子 issue、原子化验收标准 |

### 3.2 具体缺口（按优先级）

1. **没有页面/路由台账和覆盖矩阵**：当前项目路由包括 `/login`、Dashboard `/`、`/trends`、`/reports/trends`、`/reports/create`、`/reports/clicks`（含 `/logs/clicks` 重定向）、`/reports/conversions`、`/reports/exported`、8 个实体列表（campaigns/offers/landings/sources/networks/groups/domains/flows）与实体编辑器 `/new`、`/:id`、`/users`、`/integrations`、`/integrations/:slug`、`/settings/:section`、`/settings/monitoring`、`/maintenance/{geo-profiles,logs,archive,import}`、`*` 404（`web/src/router.tsx`）。现有技能都没有把这套路由作为评审清单。
2. **主题矩阵不完整**：项目实际有 5 种模式（auto/light/soft/dark/dark-hc），`gstack-design-review` 只覆盖 light/dark（[SKILL.md:13](../../../.agents/skills/gstack-design-review/SKILL.md#L13)、[theme.ts:8](../../../web/src/lib/theme.ts#L8)）。`dark-hc` 是高对比深色，应有独立的对比度/焦点/图表可读性验收。
3. **没有“每页每元素每状态”的检查方法**：`impeccable-critique` 只有一句“Every control/view handles default...”，缺少逐组件矩阵、真实数据状态、超长/空/错误/权限/只读/并发/中断手势/离线等；gstack `qa` 的 worst-case 值表和 QA taxonomy 可以补齐。
4. **没有无障碍验收闭环**：现有技能没有提到 axe、WCAG 版本/级别、skip link、landmark、表单错误关联、`aria-live`、图表可读替代、焦点陷阱/恢复、focus not obscured、reflow/缩放、reduced motion、屏幕阅读器手工测试。现有自动化中 `e2e/a11y.spec.ts` 只覆盖 12 个页面（初始/空 fixture 状态）并拦截 `critical || serious`（[a11y.spec.ts:99-102](../../../e2e/a11y.spec.ts#L99-L102)；注释第 6 行写“阻断 critical”，与代码不一致），且不覆盖交互后弹层状态与完整 WCAG。
5. **没有“证据标准”**：项目 `AGENTS.md` §5 要求证据四要素，§8 要求评审报告带 `文件:行号`；两个技能都未定义截图/DOM/console/axe/代码锚点的最低组合。需要把 gstack 的证据规则与项目既有规则合并到报告模板。
6. **没有评分/严重度的统一定义**：现有两个技能都只写 P0–P3 单词；`impeccable-critique` 还写“Score key journeys 0–10”但没有评分带、维度权重、n/a 处理与分母。建议统一采用 impeccable 的 P0–P3 定义 + Nielsen 0–4×10（或只报告 P 计数，禁止无分母分数）。
7. **没有去重与 issue 拆分规则**：两个技能都没有“一个根因一条 finding/issue”“已有 issue 检索”“父 issue/子 issue”“验收标准”。gstack review 的 one root cause、证据化 blocker gate，以及项目 `AGENTS.md` 的父/子 issue 约定可以直接引入。
8. **缺少工具链映射**：没有写明 `npm run lint`（含 `check-design-gates` / `check-ux-gates`）、`@axe-core/playwright`、Playwright 视口测试、视觉基线、Lighthouse 等如何使用；也没有说明项目 E2E 是异步非阻塞参考，以及本地不跑全量测试的约束（`AGENTS.md` §4）。
9. **组件/视觉回归位置缺失**：项目没有 Storybook/Chromatic（`package.json` 依赖中无 `storybook`/`chromatic`），现有视觉基线是 `e2e/parity/visual.spec.ts` 的 Playwright 像素快照，且 `playwright.config.ts:55` 在远程或 CI 时忽略视觉 spec；基线由 Windows 生成、非跨平台。组件级的“空/加载/错误/hover/focus”视觉回归覆盖不足。
10. **Lighthouse 基线不可信**：`lighthouse-baseline.json` 的 `runtimeError` 为 `CHROME_INTERSTITIAL_ERROR`（目标页 `chrome-error://chromewebdata/`），是失败样本；`package.json` 也没有 Lighthouse 脚本（仅有依赖与性能 spec）。不能把它当性能达标基线；需要重新采集或明确仅作探索工具。

### 3.3 项目现有自动化盘点（本次只读核对）

| 资产 | 覆盖 | 证据/缺口 |
|---|---|---|
| `e2e/a11y.spec.ts` | 12 个页面用 axe 扫描；代码按 `critical`/`serious` 过滤并断言（[a11y.spec.ts:22-38, 99-102](../../../e2e/a11y.spec.ts#L99-L102)）；注释称只阻断 critical（第 6 行）与代码不一致 | 覆盖初始/空数据 fixture，不覆盖弹层打开、错误态、交互后状态；未附带完整 axe 结果 artifact |
| `e2e/a11y-contrast.spec.ts` | light/dark 各 5 页，axe `color-contrast`=0 + computed 对比度 + 5 主题档冒烟（文件头注释，[FIVE_PAGES](../../../e2e/a11y-contrast.spec.ts#L23-L44)） | 覆盖页面/主题有限；`soft`/`dark-hc`/auto 及状态内对比度仍未全量覆盖 |
| `e2e/design-system-audit.spec.ts` | 390×844 与 1280×800；5 条核心路由零横向溢出、流式标题尺寸（[design-system-audit.spec.ts:2-34](../../../e2e/design-system-audit.spec.ts#L2-L34)） | 路由仅为 `/`, `/campaigns`, `/offers`, `/reports/clicks`, `/trends`；缺 320/768/1024/1440/1920；标题尺寸是项目自定义阈值，不是 WCAG |
| `e2e/parity/visual.spec.ts` | 固定 fixture、1280×720 全 P0 路由 + 核心 5 页 1440×900，`maxDiffPixelRatio: 0.015`（[visual.spec.ts](../../../e2e/parity/visual.spec.ts)） | `playwright.config.ts:55` 在 REMOTE/CI 下 testIgnore；基线来自 Windows，非跨平台；只覆盖 light 主题 |
| `e2e/performance.spec.ts` | 用 Navigation Timing / paint entries 检查 TTFB/FCP/DOM/load（[performance.spec.ts:6-58](../../../e2e/performance.spec.ts#L6-L58)） | 不是 Lighthouse；阈值与项目其他目标需对齐；没有关键 Web Vitals 全量（LCP/CLS/INP 的实验室/字段数据） |
| `npm run lint` | `eslint` + `prettier` + `check-design-gates` + `check-ux-gates` + `check-backend-gates`（[package.json:35](../../../package.json#L35)） | 这些是静态门禁，不能替代浏览器评审或真实交互验证 |
| Lighthouse | 依赖存在，`lighthouse-baseline.json` 为失败样本；无 npm script（检索可见） | 需重新采集并明确目标/口径，不能引用现有 JSON 作为达标证据 |
| Storybook / Chromatic | 依赖与目录均未发现 | 若需要组件级快照/多浏览器视觉回归，需要评估引入；当前 runbook 以 Playwright 为主、可选补 Chromatic |
| E2E 定位 | CI 主流程仅跑 `--project=core`；外围/视觉为异步参考（AGENTS.md 2026-12-15 决策；`playwright.config.ts:18-29, 122-127`） | 评审结论不能把“E2E 未阻塞”写成“全部通过”；自动化结果须注明 project/命令 |

---

## 4. 推荐给 keitaro-benchmark-cf 的“前端全面评审 Runbook”

### 4.0 原则与角色

- **只读评审**：评审阶段不改源码；结论写入 `docs/reviews/<date>-<scope>/`，修复另开 issue/PR。若需要修复，必须遵守仓库的模块交付/证据/门禁契约（`AGENTS.md` §4/§5）。
- **两条线并行但要汇总**：A 线（视觉/布局/主题，以渲染证据为主）+ B 线（交互逻辑/状态/键盘/无障碍，以可操作证据为主）；参考 impeccable 的双评估结构，A 完成后才把确定性扫描结果纳入合成，避免锚定（[impeccable critique](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/critique.md#L7-L10)）。
- **先自动后人工，先渲染后源码**：机械检查先跑但不替代人工；视觉判断先看渲染/截图，再用源码锚点定位根因（gstack design-review 在审计阶段“不读源码”，修复阶段才读源码；本项目评审可采用同样分层，避免实现细节干扰视觉判断）（[design-review](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md#L763-L768)）。
- **一个根因一条 finding、一个 issue**；同根因的兄弟点合并并在 finding 中列 secondary anchors（[gstack blocker-gate](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/review/references/blocker-gate.md#L52-L58)）。
- **没有证据的结论只能是“未验证”**；不得把模拟/推断写成已复现。

### 4.1 阶段 0 — 基线、范围与输入

1. 记录基线：worktree 路径、`git rev-parse HEAD`、分支/PR、日期、`git status --short`（确认评审期间不产生源码改动）。
2. 读项目设计/契约文件：`AGENTS.md`（证据四要素、评审放置、父子 issue）、`web/src/styles.css`（`--tc-*` token 与 light/soft/dark/dark-hc）、`web/src/lib/theme.ts`（主题档位）、`web/src/router.tsx`（路由）、共享组件（`TcDataTable` / `MantineEntityList` / `EntityEditor` / `AppShell`）。
3. 合并已有输入：读取 `docs/reviews/2026-12-15-frontend-review/findings-dashboard-reports.md`、`findings-shell-settings.md` 等分稿，建立“已发现 ID/位置/严重度”索引；本次评审不得重复提交同一根因，须在 finding 的“关联/去重”中引用。
4. 检索已存在 issue：用 `gh issue list --state open --search "<关键词/路由/组件>"`（只读）；与已有 issue 关系写进 finding（父项/重复/已修复/部分覆盖）。
5. 范围裁剪：明确本次评审的路由/弹层/流程清单；首次全面评审建议覆盖全部路由（按 4.2 矩阵），后续回归可只做“受影响路由 + 相关流程 + 回归基线”。任何未覆盖路由写入“未测试/局限”。

### 4.2 阶段 1 — 页面/元素/状态清单

建立评审台账（Markdown 表格或 JSON，建议落在同一评审目录）：

- **路由**：按 `web/src/router.tsx` 列出（包含实体列表/编辑器、弹层入口、settings/maintenance 子页、404、登录）。
- **页面内区域/元素**：页面标题、主任务 CTA、筛选栏、表格/卡片、列设置/弹窗、表单、通知/Toast、图表、分页、空态/错误态、侧栏/顶栏/菜单、登录/权限守卫。
- **交互流程**：至少覆盖 Dashboard 健康总览、Campaign/Offer 列表→编辑→保存→返回、Flow 创建/关联、Report 创建→运行→导出、Logs 筛选/分页、Settings 保存/重置、Users/Integrations 关键操作、登录/退出/深链回跳。每个流程写清入口、前置数据、成功判据、失败判据（gstack QA 的 charter 思路）。
- **矩阵**：视口（2.3）× 主题（light/soft/dark/dark-hc + auto 系统适配）× 状态（默认/加载/空/错误/权限/只读/全量/长内容）× 输入方式（鼠标/键盘/触屏/200% 缩放/reduced motion）。不需要笛卡尔积全部组合，但必须**逐项声明抽样规则**，保证核心流程和高风险页覆盖关键组合；未覆盖组合写入台账的“未测”。

### 4.3 阶段 2 — 自动化门禁（先跑、留痕）

| 检查 | 命令/入口 | 预期与记录 |
|---|---|---|
| 静态设计/UX 门禁 | `npm run lint` | 退出码、失败详情；注意包含 `check-design-gates`/`check-ux-gates`（`package.json:35`） |
| 类型/静态契约（如需） | `npm run typecheck` | 不作为视觉评审替代；只记录相关结果 |
| 无障碍扫描 | `npx playwright test e2e/a11y.spec.ts`；必要时对目标路由扩展/手写扫描；使用 `@axe-core/playwright` 的 `withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa'])` 或项目规则 | 记录 critical/serious/moderate/minor 与 incomplete；每个交互后状态单独扫描；附 axe JSON（Playwright test attachment 或保存为证据）；项目现有注释与代码过滤条件不一致需在评审中说明 |
| 对比度 | `npx playwright test e2e/a11y-contrast.spec.ts`；补充交互后/弹层/图表/disabled/placeholder/soft/dark-hc 的 computed 检查 | 记录视口/主题/状态；不能只看初始页面 |
| 响应式布局 | `npx playwright test e2e/design-system-audit.spec.ts`；补 320/768/1024/1440/1920 与更多路由（评审临时脚本不提交源码，证据保存在评审目录） | `document.documentElement.scrollWidth <= window.innerWidth + 1`；同时检查固定宽/最小宽元素；不要只依赖 5 条路由 |
| 视觉基线 | 本地按需 `npx playwright test e2e/parity/visual.spec.ts`（注意 CI/远程模式忽略）；记录是否执行、是否因平台基线跳过 | 变更需显式 `--update-snapshots` 并说明原因；本项目基线来自 Windows，不宜把 CI Linux 失败直接当回归 |
| 性能 | 可用 `e2e/performance.spec.ts`；Lighthouse 仅作探索/补充（先修复/重采 `lighthouse-baseline.json`，当前是 `CHROME_INTERSTITIAL_ERROR` 失败样本） | 记录工具、设备/网络节流、URL、commit；不要把 Lighthouse 分数当 WCAG 或可访问性完整结论 |
| 浏览器控制台/网络 | 评审脚本中对每个页面/操作采集 `page.on('console')`、`page.on('pageerror')`、失败请求 | 任何新 console error/failed request 作为缺陷证据（gstack QA `CONSOLE_ERRORS` 模式） |
| 视觉/无障碍外部工具（可选） | Accessibility Insights for Web（人工 guided assessment）、IBM Equal Access checker（补充规则集） | 记录工具版本/浏览器/规则集；不取代仓库内自动化 |

**预算与节奏**（参考 gstack QA）：探索阶段给每个流程明确探针上限（例如 5 分钟或 12 个交互步骤），防止无限扩展；发现候选问题后按“精确重放”确认再纳入报告；超时未完成的覆盖在“未测”中列出（[gstack exploratory](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/sections/exploratory.md#L20-L74)）。

### 4.4 阶段 3 — 逐页/逐元素评审（布局、主题、响应式、内容）

按 4.2 的台账逐页执行，记录每个 finding 的证据：

1. **第一印象/层级**：截图看 3 秒内是否知道页面用途和主操作；Trunk Test（什么站点/什么页面/主要区域/选项/当前位置/如何搜索）可作页面可理解性检查（[gstack design-review](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md#L509-L511)）。
2. **布局**：阅读顺序、分组、节奏、结构、密度、适配、极端状态；渲染证据 + 必要时源码检查（impeccable layout 7 组问题）。
3. **视觉/主题**：light/soft/dark/dark-hc 的 token、对比、焦点环、浏览器表面、图表、原生控件；按 2.3 主题矩阵记录每个组合；任何硬编码颜色列为 token 漂移候选（[styles.css](../../../web/src/styles.css) 的 token 规则、gstack 颜色清单）。
4. **响应式**：320/375/390/768/1024/1280/1440/1920；200% 缩放、320px reflow、文本间距；横向溢出、固定宽、图片/图表、表格列、抽屉/筛选栏；触控目标与 safe-area。
5. **内容与数据极端值**：用 worst-case 值表覆盖长名/CJK/RTL/emoji/长 URL/空/0/1/多/大数/负数/缺失字段；检查截断是否可找回完整值（title/详情/复制），空态/错误态是否可恢复。
6. **i18n**：中英文页面、硬编码文案、翻译展开 30%、日期/货币/时区（TimezoneSelect、报表日期）、RTL 若支持。
7. **一致性**：跨页面的按钮、表格、卡片、筛选器、标题/面包屑/导航、文案与交互模式；AI slop 规则只作为“模板化/装饰干扰 Operate 效率”的线索，不要机械套用营销页规则（gstack 的 Operate 规则更适用：[App UI rules](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md#L817-L845)）。

### 4.5 阶段 4 — 交互流程与状态评审

对每条关键流程逐项走查：

- **状态**：default/hover/focus-visible/active/disabled/loading/empty/error/success/selected/read-only/无权限。每个控件至少抽检风险状态；表格/表单/弹窗/图表单独列项。
- **反馈与恢复**：异步操作有 loading/禁用/进度；失败有具体原因+重试且保留输入；空态有下一步；成功有确认或撤销；不用 toast 作为唯一状态提示。
- **键盘/焦点**：Tab 顺序符合视觉顺序；focus-visible 清晰；焦点不被 sticky header/浮层遮挡；modal focus trap 与关闭后焦点返回；Esc 关闭、Enter/Space 激活；下拉/菜单方向键/Esc；hover-only 功能有键盘/触屏替代。
- **浮层**：portal/`dialog`/popover/`position: fixed` 逃出 overflow；不被表格/卡片/侧栏裁剪；z-index 与 toast/sidebar 不冲突；短视口/移动端可滚动，底部操作可达；滚动锁与 `overscroll-behavior: contain`；点击外部/Esc/关闭按钮策略一致。
- **表单与破坏性操作**：标签/描述/必填/错误关联；校验时机与错误位置；保存/取消/未保存离开提醒；删除/批量操作确认或 undo；禁用/重复提交；权限不足/只读说明。
- **导航/URL 状态**：筛选、tab、分页、排序、展开面板在 URL；刷新/后退/前进/深链恢复；跨页跳转保留上下文；登录守卫与 redirect。
- **边界**：并发/快速点击/旧响应覆盖新响应；网络慢/断网/超时；长文本输入/粘贴；1000 行列表；多标签页/刷新中；手势/拖拽中断（若适用，按 impeccable harden/adapt 的输入方式证据说明）。

### 4.6 阶段 5 — 证据归档

- 目录约定：`docs/reviews/2026-12-15-frontend-review/` 下新增本报告和 `evidence/`（截图、axe JSON、console/network 日志、playwright trace 或报告链接、DOM/ARIA snapshot）。若截图含敏感数据，按项目安全规则脱敏，不提交 token/完整请求体。
- 每条 finding 必须填写 2.3 证据矩阵；自动测试通过与否以命令、退出码、artifact 路径记录；无法复现或只在特定数据/环境出现的，标记 `UNVERIFIED` 并写触发条件。
- 修复类 finding 需 before/after 截图与复验结果；CSS-only 与 JS 行为缺陷区分是否需要回归测试（参考 gstack design-review Phase 8e.5 与 QA 的“先红后绿”要求）。

### 4.7 阶段 6 — 分级、去重与 issue 拆分

**严重度（推荐统一为项目技能的 P0–P3，定义取 impeccable）：**

- **P0 Blocking**：完全阻断核心任务/数据丢失或损坏/安全或隐私暴露/核心应用对全部用户不可用。立即修。
- **P1 Major**：显著困难或困惑；核心/主要任务无绕过；WCAG AA 级无障碍障碍；发布前修。
- **P2 Minor**：有绕过但明显烦扰/任务受损；下个 pass 修。
- **P3 Polish**：无实际用户影响，时间允许再修。
- 参考：如果用户会为此联系支持，至少 P1（[impeccable critique](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/critique.md#L231-L238)）。gstack QA 的 critical/high/medium/low 可按上面的映射使用，但报告中只能选一套口径并注明映射。

**评分（可选，但不要无分母打分）：**

- 若要量化：用 impeccable critique 的 Nielsen 十条 0–4，记录 `total/max`（如 24/40）、`n/a` 条目与原因、评分带、覆盖范围；不要在没有全部评分时写“/40”。或只报告 P0–P3 计数与覆盖率，禁止伪精确分数。
- 视觉健康分/Design Score 仅在需要纵向趋势时保留，并且同一覆盖与同一工具版本才可比较（参考 gstack baseline 的 `targetSet`/`engine` 校验思路，[design-review baseline](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md#L709-L753)）。

**去重规则：**

1. 同一根因（同一代码机制/同一组件/同一状态缺失）跨页面出现 → 一条 finding，列全部受影响 route/URL，并在正文写“主锚点 + secondary anchors”。
2. 同一页面不同根因（如列宽状态 bug 与列设置弹窗不可 Esc 关闭）→ 分开 finding；不要用“列设置有 3 个问题”合并。
3. 与已有分稿/Issue：按“现象 + 路由 + 组件 + 根因”搜索 `docs/reviews/2026-12-15-frontend-review/findings-*.md` 与 `gh issue list --state open --search ...`；已有则只补新证据/影响，不新建重复 issue；部分重叠则在 finding 的“关联”写清差异。
4. 同一根因既影响无障碍又影响布局时，归入主类别、其他类别在 body 中标注，避免两处重复扣分（参考 gstack QA 的 primary category + no double deduction，[qa-patterns](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/sections/qa-patterns.md#L161-L167)）。

**issue 拆分/原子化写法：**

- 一个 issue = 一个可独立复现、可独立验收、可独立回退的根因；一个 PR 可以只修一个 issue，避免“顺手重构”。
- 父 issue（本次评审总览，含范围/基线/覆盖矩阵/严重度统计/子 issue 清单）+ 按维度或模块拆的 sub-issues（`AGENTS.md` §8.5：“分维度作 Sub-issues”）。
- 标题用“用户可观察现象 + 条件/页面”，避免“优化 xx”“重构”；正文模板见 4.10。
- 验收标准必须可测（检查项/命令/截图/DOM 断言），且说明“不包含”的范围；同一 issue 内不要混合多个无关验收条件。
- 修复 issue 的验证必须回引 evidence 与 commit；未验证的 finding 不能标为已修复。

### 4.8 阶段 7 — 报告输出与复验

报告固定结构（建议保存为 `docs/reviews/2026-12-15-frontend-review/<scope>-report.md`，与本文件同级）：

1. 元信息：日期、基线 SHA、分支/PR、评审者/方法、限制与未验证项。
2. 范围与覆盖矩阵：路由 × 视口 × 主题 × 状态，明确 sampled/not tested。
3. 自动化结果：命令、退出码、artifact 路径、失败/跳过原因。
4. 严重度统计：P0/P1/P2/P3 数量、按类别/模块分布。
5. Findings（按 P0→P3，每条 4.10 模板）。
6. 评分（可选，注明分母与 n/a）。
7. 关联/去重：与既有 issue/分稿的映射。
8. 复验结果与遗留风险。
9. 原始链接/证据索引。

**完成定义（建议）：** 所有声明覆盖的路由/状态都有记录；每条 finding 有可复现步骤和至少一项硬证据；自动化命令和退出码留痕；与已有 issue 去重；每个可执行项有验收标准；未覆盖/未验证明确列出。不要用“整体通过/已修复”替代具体证据。

**PR/报告摘要一行式**（参考 gstack）：`Design review found N issues (P0/P1/P2/P3), fixed M, health/score X → Y (coverage: …)`；没执行/没覆盖的不要填数字。

### 4.9 命令速查（项目现状）

```bash
# 只读基线
git rev-parse HEAD
git status --short
gh issue list --state open --search "<route/component/keyword>"

# 静态门禁（设计/UX gate 已包含在 lint 中）
npm run lint

# 现有 Playwright 自动化（按需运行相关 spec，不在本地跑全量 e2e；遵守 AGENTS.md §2/§4）
npx playwright test e2e/a11y.spec.ts
npx playwright test e2e/a11y-contrast.spec.ts
npx playwright test e2e/design-system-audit.spec.ts
npx playwright test e2e/parity/visual.spec.ts

# Lighthouse 仅作补充；先确认服务器可用，不用当前失败基线
# npx lighthouse <url> --only-categories=accessibility,performance --output=json --output-path=<evidence>/lighthouse.json
```

> 说明：项目 `AGENTS.md` 规定本地不再跑全量 unit/e2e/qa，全量矩阵由 GitHub Actions CI 执行；E2E 在 2026-12-15 后为异步参考、不阻塞合并/部署。评审命令应聚焦相关 spec，并把 CI 结果作为证据而不是宣称“本地全绿”。

### 4.10 Finding / Issue 模板

```markdown
### F-<AREA>-NN [P0|P1|P2|P3] <一句话现象>

- **位置**：<route> / <component> / <path:line>（主锚点）；secondary：...
- **环境**：commit <sha>；视口 <w×h>；主题 <light|soft|dark|dark-hc>；语言 <zh-CN|en-US>；角色 <...>；数据/fixture <...>
- **复现**：
  1. ...
  2. ...
  3. 观察：...
- **期望**：...
- **实际**：...
- **影响**：为什么是此严重度（频率/影响/持久性；是否阻断、是否有绕过）
- **证据**：
  - 截图：<before/after 或 step 截图路径>
  - DOM/ARIA snapshot：<路径/片段>
  - Console/Network：...
  - 自动结果：<命令 + 退出码 + artifact（axe violation/incomplete、viewport 测试）>
  - 代码锚点：<path:line + 原文片段（如适用）>
- **修复建议**：<最小改动/可选方案>
- **验收标准**：
  - [ ] <可测条件 1，例：320/375/390 视口下 documentElement.scrollWidth ≤ innerWidth + 1>
  - [ ] <可测条件 2，例：light/soft/dark/dark-hc 下对比度 ≥ 4.5:1 / 图形 ≥ 3:1>
  - [ ] <回归：相关 e2e / 手工复验>
- **关联/去重**：已有 issue #... ；相关 finding ...；不包含 ...
- **状态**：CONFIRMED | UNVERIFIED | FIXED（需 before/after 证据）
```

**Issue 拆分示例（针对本项目）：**

- 例：`EntityEditor` 保存按钮在 320px/720px 高度下被遮挡 → 一条 issue，验收包含 320/375/390 与短视口。
- 例：下拉菜单在表格 `overflow: auto` 容器内被裁剪 + 无 Esc → 拆分：裁剪/portal 一个 issue（视觉/浮层），Esc/焦点返回一个 issue（键盘交互）；若二者共享同一根因（组件没有 portal/focus 管理）则合并为一个，避免过度拆分。
- 例：所有页面标题硬编码英文（i18n）为一类根因 → 一个跨路由 issue（列出页面清单），不要每页一个重复 issue；某个页面独有漏 key 才单独开。

---

## 5. 直接可落地的检查项（可转成 Issue 验收标准）

> 以下每条都可直接作为 issue 的验收标准；`依据` 标注主要来源。数值阈值需与项目已有约束对齐（如项目触控目标采用 36px 下限/44px 建议，而 WCAG AA 2.5.8 为 24px、AAA 44px：见 [WebAIM](https://webaim.org/standards/wcag/checklist) 与 [impeccable audit](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/audit.md#L50-L51)）。

### A. 布局与响应式

| ID | 检查项与通过标准 | 依据 |
|---|---|---|
| A1 | 所有评审路由在 320/375/390/768/1024/1280/1440 视口下 `document.documentElement.scrollWidth <= window.innerWidth + 1`；确需水平滚动的表格/图表应封装在自身容器并明确标注 | 现有 `design-system-audit.spec.ts` 只覆盖 2 视口 5 路由；gstack/WebAIM 320 reflow |
| A2 | 320 CSS px（或 1280 宽 400% 缩放）下无内容/功能丢失，不出现页面级横向滚动；表格/图表等例外在 issue 说明 | [WebAIM 1.4.10](https://webaim.org/standards/wcag/checklist) |
| A3 | 200% 文本缩放、WCAG 1.4.12 文本间距（行高 1.5、段距 2×、字距/词距）后内容不被裁切、不重叠、不丢功能 | WebAIM 1.4.4/1.4.12；impeccable adapt 要求 200% 测试 |
| A4 | 文本容器有 `max-width`/正确行宽（正文约 60–75ch）；长 URL、ID、UA、CJK/emoji 使用 `overflow-wrap: anywhere` / `truncate` / `line-clamp`，不覆盖相邻元素，且可访问完整值 | 现有技能与 gstack typography 清单；[Vercel content handling](https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/command.md#L71-L76) |
| A5 | 无未处理固定宽度/最小宽度导致窄屏挤压（如 `w-[464px]`、`grid-cols-[211px_374px]`）；Flex/Grid 子项文本设置 `min-w-0` 并正确换行 | 现有 gstack-design-review 第 3 条；Vercel |
| A6 | 页面布局通过“眯眼测试”：主次层级与分组仍可辨认；主任务/CTA 在首屏 3 秒内可识别；阅读顺序与 DOM/焦点顺序一致 | [impeccable layout](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/layout.md#L17-L24) |
| A7 | 表格：表头粘性/对齐/可扫描；列宽调整、列显隐、横向滚动不破坏布局；操作按钮不被裁剪；空/加载/错误状态下表格结构稳定 | 项目 `TcDataTable` 与现有技能 “Sticky headers / no clipped dropdowns” |
| A8 | 骨架屏尺寸与真实内容匹配；加载完成无布局跳动（CLS 不超项目阈值）；图片有尺寸 | gstack category 10；Vercel images |
| A9 | 侧栏/筛选栏/抽屉在 390/768/1024 下正确折叠/展开；不遮挡主内容与操作；导航可用键盘/触屏 | gstack responsive checklist；impeccable adapt |
| A10 | 全屏/弹层/底部栏在短视口（如 568/667 高）和 200% 缩放下可滚动，底部操作可达 | gstack QA 与项目 `entity-modal-short-height.spec.ts` 场景 |

### B. 视觉、主题与 token

| ID | 检查项与通过标准 | 依据 |
|---|---|---|
| B1 | light/soft/dark/dark-hc 下普通文本对比度 ≥ 4.5:1、大文本 ≥ 3:1；覆盖标题、说明、placeholder、disabled、hover/focus 状态 | gstack 颜色清单；impeccable audit；WebAIM |
| B2 | 图标、控件边界、focus ring 等非文本元素 ≥ 3:1；自定义组件在各状态（hover/focus/active）均满足 | WebAIM 1.4.11；impeccable audit |
| B3 | 状态/错误/成功/链接不只靠颜色区分（有文字、图标或形状）；链接可从周围文本辨认 | WebAIM 1.4.1；A11y Project |
| B4 | 主题切换：`tc-theme` 持久化；`auto` 随系统 `prefers-color-scheme` 切换；首帧无主题闪烁；`color-scheme` 正确；原生 select/滚动条等不违背主题 | 项目 `theme.ts`/`styles.css`；Vercel dark mode；gstack |
| B5 | 使用 `--tc-*` / token，不在组件内新增硬编码颜色、字号、间距；偏离需有 DESIGN/token 依据或开 issue | 项目 `styles.css` 注释与 `token-contrast` 测试；gstack 设计系统校准 |
| B6 | 图表/数据可视化：系列颜色不只用于文字（文字用可读前景色）；图例、tooltip、坐标轴标签、空数据/错误态在四个主题档下可读；有文本/表格替代路径（如适用） | 项目 `a11y-contrast.spec.ts` 已暴露的图表图例问题；WebAIM/Primer |
| B7 | 不出现装饰性噪声/模板化干扰 Operate 效率的视觉问题（如无层级卡片堆叠、无意义装饰、过度渐变）；与产品风格一致 | gstack Operate rules、impeccable operate |
| B8 | 浏览器表面（selection、caret、scrollbar、focus ring、链接下划线）按主题有意设计或至少不破坏可读性 | gstack 第 5 类；Vercel |

### C. 交互状态与恢复

| ID | 检查项与通过标准 | 依据 |
|---|---|---|
| C1 | 每个交互控件具备 default/hover/focus-visible/active/disabled 状态；点击后可见反馈 | gstack 第 5 类；Vercel hover/focus |
| C2 | 异步操作有 loading/禁用/进度或骨架；防止重复提交；请求结束后状态清除 | impeccable operate/polish；Vercel forms |
| C3 | 空态：说明为什么空 + 可执行下一步（不是仅“No items”）；不把错误态伪装成空态 | gstack 第 5/8 类；impeccable operate |
| C4 | 错误态：具体错误原因 + 可恢复操作（重试/修正），保留用户输入；错误关联到字段/控件 | WebAIM 3.3.3；Vercel forms；项目已有 error fixtures |
| C5 | 成功态：操作结果明确（toast/状态/页面反馈）；必要时提供撤销；不依赖瞬时 toast 作为唯一确认 | impeccable polish；gstack |
| C6 | selected/checked/expanded/collapsed/read-only/权限不足状态可区分；不可用控件不伪装为可点击 | impeccable operate；Vercel |
| C7 | hover 提供的信息/操作有键盘与触屏等价路径；hover 效果仅在 `@media (hover: hover) and (pointer: fine)` 生效，避免触摸粘滞 | gstack 检测规则；Vercel/adapt |
| C8 | Tooltip/popover：hover 与 focus 都可触发；可 Esc 关闭；可移动到内容不消失（WCAG 1.4.13） | WebAIM 1.4.13；Vercel |
| C9 | 并发/竞态：快速重复点击、旧请求晚到不覆盖新结果；筛选/搜索切换不会出现旧数据闪烁或错配 | gstack QA/robustness；impeccable harden |
| C10 | 破坏性操作（删除/批量/清空）有确认或 undo；确认文案明确对象与后果；危险操作不与普通操作混淆 | Vercel; impeccable operate; gstack QA |
| C11 | 表单未保存变更在导航/关闭标签时提醒（`beforeunload`/路由守卫）；dirty 状态随保存/重置正确清除 | Vercel forms；impeccable harden；项目已有 `entity-dirty-leave.spec.ts` 场景 |
| C12 | Toast/banner 等瞬态文本满足可读时长（gstack：至少 `max(4s, wordCount*400ms+2s)`）或需用户手动推进/关闭；不阻塞关键操作 | gstack QA transient UI |
| C13 | 所有失败路径都有用户可理解的恢复；不向用户直接显示原始异常/堆栈/内部状态 | gstack QA taxonomy；impeccable have |

### D. 浮层、弹窗、菜单

| ID | 检查项与通过标准 | 依据 |
|---|---|---|
| D1 | 下拉/筛选/列设置/日期选择器等浮层不被 `overflow: hidden/auto` 的表格/卡片/抽屉裁剪；使用 portal/`<dialog>`/popover API/`position: fixed` 或等效方案 | impeccable operate；gstack 第 3/5 类；项目已有 findings |
| D2 | Modal/drawer：打开后焦点进入并限制在内部；Tab/Shift+Tab 不穿透遮罩；Esc 可关闭；关闭后焦点返回触发控件 | A11y 清单；Storybook/Shopify 组件规则；项目已有 findings |
| D3 | 打开浮层时背景滚动被锁（或按设计控制），移动端不出现底层滚动/overscroll 穿透；关闭后恢复滚动 | Vercel `overscroll-behavior: contain`；impeccable operate |
| D4 | 对话框有 `role="dialog"` / `aria-modal`（或原生 `<dialog>`）、可访问名称（`aria-labelledby`/标题）；无标题的确认框必须有可读名称 | WebAIM 4.1.2；A11y Project；项目已有 `aria-required-attr` 类缺陷 |
| D5 | 浮层层级不被 sticky header/sidebar/toast 盖住；多个浮层叠加时焦点/关闭顺序正确 | gstack z-index/QA 清单 |
| D6 | Popover/menu 的 `transform-origin` 指向触发器（非居中缩放）；动画遵循 motion 规则且可被中断/reduced-motion 关闭 | gstack motion table；Vercel animation |
| D7 | 点击外部关闭策略一致并符合场景（表单选择器不应误关/丢失输入）；菜单支持键盘导航与 Esc；不可用项 disabled 且不可误触 | gstack QA/交互；Vercel |
| D8 | 短视口（如 568 高）、200% 缩放、移动端键盘弹出时，弹窗内容可滚动且底部操作/关闭按钮始终可达 | gstack QA；项目短视口测试场景 |

### E. 导航、URL 状态、表单与数据

| ID | 检查项与通过标准 | 依据 |
|---|---|---|
| E1 | 筛选、tab、分页、排序、列显隐、展开面板等可分享状态进入 URL；刷新/直接打开深链/前进后退可恢复 | Vercel URL state；项目已有 audit-frontend 场景；gstack |
| E2 | 跨页入口保留上下文（如实体编辑器 → Logs/相关详情）且返回路径合理 | 现有 `impeccable-critique` 第 3 条；项目既有 `Log` 跳转 |
| E3 | 未登录/会话过期访问受保护页面时跳登录并带回跳；登录后恢复目标；无循环重定向 | 现有 auth e2e 场景；Vercel |
| E4 | 表单标签可见且与控件关联；必填/错误/说明与控件关联（`aria-describedby`）；校验时机一致、错误定位到字段；不阻断粘贴 | Vercel; WebAIM 3.3.1-3.3.3; 项目 findings |
| E5 | 保存/取消/重置语义明确；异步保存中状态正确；失败不丢输入；只读/权限不足有解释 | impeccable operate/polish；gstack |
| E6 | 移动端不用 `autoFocus` 恶搞；输入类型/`inputmode`/`autocomplete` 合理；避免输入法/IME 组合输入误提交 | Vercel；A11y Project；impeccable harden |
| E7 | 无死按钮/死链；链接用真实 `<a href>`（保留 Cmd/Ctrl+点击/中键）；无目标控件禁用；404 有返回路径 | Vercel；A11y Project；gstack QA |
| E8 | 空/错误/部分数据/权限不足状态与真实数据状态一致；加载失败不伪装为“0 条/无数据” | 项目已有 findings（GeoDbs/Optimization 等）；gstack QA taxonomy |
| E9 | 列表/表格：分页或虚拟化承载 500+ 行；筛选/排序结果与后端契约一致；无法展示的错误可恢复 | impeccable harden；gstack QA |
| E10 | 表单/报表时间、时区、日期格式、数字/货币格式正确；i18n 文案不混入硬编码英文 | 项目已有 findings（UTC 截断/硬编码）；Vercel locale；WebAIM/Dates |

### F. 无障碍与键盘

| ID | 检查项与通过标准 | 依据 |
|---|---|---|
| F1 | 评审路由 + 关键交互状态（打开菜单/弹窗/加载/错误）axe violations 的 critical/serious 为 0；moderate/minor 有处置记录；`incomplete` 经人工复核并记录 | axe/Playwright 文档；项目 `a11y.spec.ts`（代码实际拦 critical+serious） |
| F2 | 键盘可完成核心任务：Tab 顺序符合视觉；焦点清晰可见且不被 sticky/浮层遮挡；无键盘陷阱（除模态内合理 trap） | gstack；WebAIM 2.1.1/2.4.3/2.4.11；impeccable audit |
| F3 | 语义正确：按钮用 `button`、导航用 `a`、控件有可访问名称；图标按钮有 aria-label；装饰图形 `aria-hidden`；无 `div onClick` 充当控件 | Vercel；A11y Project；Proj findings |
| F4 | 每页一个 h1；标题层级连续；landmark（header/nav/main/footer）正确；提供可见 skip link（聚焦时可见） | Primer checklist；A11y Project；Vercel |
| F5 | 表单错误与提示由读屏器可感知（关联/`aria-live`/`role=alert`）；状态消息不被聚焦也能播报 | WebAIM 3.3.1/4.1.3；Vercel；gstack QA |
| F6 | 图片 alt 语义正确（装饰 `alt=""`）；表格 `th`/`scope`/caption 合理；复杂图表/图形有文本替代；无仅靠图形的信息 | A11y Project；Primer；WebAIM |
| F7 | 视野内隐藏的可聚焦元素不存在（关掉的菜单/遮罩下内容）；模态外内容 inert/不可聚焦 | A11y Project；WebAIM 1.4.13/2.4.3 |
| F8 | 颜色不是唯一信息载体；错误/成功/状态/链接有非颜色线索 | WebAIM 1.4.1；A11y Project |
| F9 | `prefers-reduced-motion: reduce` 有合理替代（不粗暴全局 0.01ms 抹掉反馈）；无自动播放 >5s 内容无控制；无闪烁/多余动效 | gstack motion；WebAIM 2.2.2/2.3.1；impeccable audit |
| F10 | 触控目标 ≥ 项目约定（项目现状 36px 下限/44px 建议；WCAG AA 最低 24px 有例外、AAA 44px）；目标间距足够，不误触相邻控件 | 项目现有 findings；WebAIM 2.5.5/2.5.8；impeccable audit |
| F11 | 登录/会话超时：可调整/延长或提示，数据不丢失（如适用） | WebAIM 2.2.1/2.2.6；A11y Project |
| F12 | 至少对 3 条核心流程做屏幕阅读器/键盘手工冒烟并记录工具、浏览器、版本与未测部分；模拟≠真实设备 | Playwright/Accessibility Insights 文档；impeccable adapt |

### G. 数据、内容、i18n、边界

| ID | 检查项与通过标准 | 依据 |
|---|---|---|
| G1 | 最坏数据表覆盖：超长姓名/文案/URL/邮箱、CJK、RTL、emoji、组合字符、0/1/多/大数/负数/超 100%、缺失/null；所有值可读、可复制/可查看完整、不溢出/不崩溃 | gstack `worst-case-values.md`；impeccable harden |
| G2 | 数字/货币/日期/时区/复数用 `Intl`/平台 i18n；与用户时区一致；不出现 UTC 显示错一天、`[object Object]`、把对象当字符串渲染 | 项目已有 findings；Vercel locale；gstack worst-case |
| G3 | 所有可见文案有 zh/en（或项目支持的语言）key；不混语言；翻译变长 30% 不破版；缺失 key 不显示 key 本身 | 项目已有 i18n findings；impeccable harden |
| G4 | 空/加载/错误/部分失败/权限拒绝/离线/慢网/超时/限流/500 都有正确 UI；错误可恢复；不泄露栈/内部 ID（如必须显示则说明） | impeccable harden；gstack QA |
| G5 | 刷新/返回/多标签页/会话失效后，筛选/草稿/表单状态按设计保留或明确重置；不丢用户输入 | Vercel URL state；impeccable harden；项目已有 findings |
| G6 | 大数据（列表 500+、选项 50+）可用；虚拟化/分页/搜索；长操作有进度/取消 | impeccable harden；gstack QA |
| G7 | 输入/粘贴/IME/特殊字符不阻塞；服务端校验存在（客户端校验不代替）；管理端权限边界正确 | gstack QA；impeccable harden；Vercel forms |
| G8 | 文本截断（如保留）可通过 title/详情/复制恢复完整值；关键信息不靠截断隐藏 | gstack worst-case；Primer（截断通常是 a11y 反模式） |

### H. 性能与动效

| ID | 检查项与通过标准 | 依据 |
|---|---|---|
| H1 | 关键路由在约定环境/网络下满足项目性能阈值（现有 `performance.spec.ts`：TTFB<600ms、FCP<1.8s、DOM 交互/加载阈值；CLS<0.1、LCP<2.5s 等目标需与项目验收契约对齐）；记录方法、设备/网络、样本 | 项目 `performance.spec.ts`；`AGENTS.md` 证据口径 |
| H2 | 动效仅用 transform/opacity（或允许的裁剪/滤波器），不用 `transition: all`；控件 150–250ms、弹层不超过项目约定；可中断；`prefers-reduced-motion` 生效 | gstack motion table；Vercel animation |
| H3 | 无布局抖动/布局读取循环/大范围 blur/filter/shadow 掉帧；大列表虚拟化；图片有尺寸、懒加载、合适格式 | gstack 第 10 类；impeccable audit/performance |
| H4 | 字体 `font-display: swap`/关键字体预加载；无明显字体闪变；图标/资源不阻塞首屏 | gstack 第 10 类；Vercel |
| H5 | 动效不阻塞任务/焦点/阅读；操作频繁的控件（命令面板/列表导航）不做入场动画；无弹窗/菜单动画延迟 | gstack motion `Gate` 规则；Vercel |

### I. 流程与证据（每条 finding/issue 都适用）

| ID | 检查项与通过标准 | 依据 |
|---|---|---|
| I1 | 报告含基线 SHA、日期、分支/PR、范围、覆盖矩阵、未测/未验证项 | 项目 `AGENTS.md` §5/§8；gstack QA 模板 |
| I2 | 每条 finding 有复现步骤 + 截图/DOM/console/自动结果/代码锚点中适用的最低组合 | gstack 证据规则；impeccable 报告要求 |
| I3 | 自动化测试记录了命令、退出码、artifact；没有“未执行却写通过” | 项目 `AGENTS.md` §5；gstack QA |
| I4 | 根因去重完成；与已有 issue/分稿的重复/关联写明；不重复 issue | gstack blocker-gate/dedup；项目 `AGENTS.md` §8 |
| I5 | 每个 issue 原子化（一个根因/可独立验收/可独立回退），有可真实验收的 checklist；父/子 issue 关系明确 | gstack review/TODOS；项目 `AGENTS.md` §8.5 |
| I6 | 严重度使用统一定义（P0–P3），评分注明覆盖、分母、n/a；修复项有 before/after 与复验结果 | impeccable critique；gstack design-review/QA |
| I7 | 评审阶段不修改源码；如做修复，另走仓库交付/评审/证据/门禁流程 | 项目 `AGENTS.md` §4/§5 |

---

## 6. 原始链接索引（按类别）

**技能/指南仓库与文件**

- gstack: [repo](https://github.com/garrytan/gstack) · [design-review](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/SKILL.md) · [craft-audit](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/sections/craft-audit.md) · [motion-review](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/design-review/sections/motion-review.md) · [qa](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/SKILL.md) · [qa-patterns](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/sections/qa-patterns.md) · [issue-taxonomy](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/references/issue-taxonomy.md) · [worst-case-values](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/references/worst-case-values.md) · [qa-report-template](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/qa/templates/qa-report-template.md) · [review](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/review/SKILL.md) · [review checklist](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/review/checklist.md) · [design-checklist](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/review/design-checklist.md) · [blocker-gate](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/review/references/blocker-gate.md) · [TODOS-format](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/review/TODOS-format.md) · [plan-design-review](https://github.com/garrytan/gstack/blob/377f6f7b56c9d53cb248f4936cd2af74a99b14eb/plan-design-review/SKILL.md)
- impeccable: [repo](https://github.com/pbakaus/impeccable) · [SKILL.src.md](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/SKILL.src.md) · [critique](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/critique.md) · [critique-rubric](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/critique-rubric.md) · [audit](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/audit.md) · [operate](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/operate.md) · [mode-operate](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/mode-operate.md) · [layout](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/layout.md) · [polish](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/polish.md) · [harden](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/harden.md) · [adapt](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/adapt.md) · [component-review](https://github.com/pbakaus/impeccable/blob/acf8ea246360e9ef8cedd82adb4f9be82c1867e1/skill/reference/component-review.md)
- Vercel: [agent-skills web-design-guidelines](https://github.com/vercel-labs/agent-skills/blob/18e8440f8e9eebe072fe1617bf19af957e942a97/skills/web-design-guidelines/SKILL.md) · [web-interface-guidelines](https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/command.md)
- Anthropic: [frontend-design](https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/frontend-design/SKILL.md) · [webapp-testing](https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/webapp-testing/SKILL.md)
- OpenAI: [skills repo](https://github.com/openai/skills/tree/49f948faa9258a0c61caceaf225e179651397431/skills/.curated) · [playwright skill](https://github.com/openai/skills/blob/49f948faa9258a0c61caceaf225e179651397431/skills/.curated/playwright/SKILL.md)

**标准、工具与官方文档**

- [axe-core](https://github.com/dequelabs/axe-core/blob/96d3e6fc9368bb243ca9db3ca7dafe15dd11c375/README.md) · [axe rule descriptions](https://github.com/dequelabs/axe-core/blob/develop/doc/rule-descriptions.md)（分支文档，未固定到 commit）
- [Playwright accessibility testing](https://playwright.dev/docs/accessibility-testing) · [Playwright repo](https://github.com/microsoft/playwright)
- [Accessibility Insights for Web](https://github.com/microsoft/accessibility-insights-web) · [Accessibility Insights docs](https://accessibilityinsights.io/docs/web/overview/)
- [Storybook accessibility tests](https://storybook.js.org/docs/writing-tests/accessibility-testing) · [Storybook visual tests](https://storybook.js.org/docs/writing-tests/visual-testing) · [Storybook repo](https://github.com/storybookjs/storybook)
- [Chromatic CLI](https://github.com/chromaui/chromatic-cli) · [Chromatic viewports](https://www.chromatic.com/docs/modes/viewports/) · [Chromatic visual tests addon](https://www.chromatic.com/docs/visual-tests-addon/)
- [Lighthouse repo](https://github.com/GoogleChrome/lighthouse) · [Lighthouse accessibility score docs](https://developer.chrome.com/docs/lighthouse/accessibility/scoring?hl=en)
- [The A11y Project checklist](https://www.a11yproject.com/checklist/) · [repo](https://github.com/a11yproject/a11yproject.com)
- [WebAIM WCAG 2 checklist](https://webaim.org/standards/wcag/checklist)
- [IBM Equal Access](https://github.com/IBMa/equal-access) · [IBM Equal Access Toolkit](https://ibm.com/able/toolkit)
- [GitHub Primer accessibility](https://primer.style/accessibility/) · [Primer Designer Checklist](https://primer.style/accessibility/tools-and-resources/checklists/designer-checklist/) · [primer/design repo](https://github.com/primer/design)
- [Shopify apps accessibility](https://shopify.dev/docs/apps/build/accessibility) · [Shopify themes accessibility](https://shopify.dev/docs/storefronts/themes/best-practices/accessibility) · [Shopify Polaris web components](https://shopify.dev/docs/api/polaris/using-polaris-web-components)
- [NN/g 10 usability heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) · [NN/g severity ratings](https://www.nngroup.com/articles/how-to-rate-the-severity-of-usability-problems/)

**本项目内部引用**

- 技能：[gstack-design-review SKILL.md](../../../.agents/skills/gstack-design-review/SKILL.md)、[impeccable-critique SKILL.md](../../../.agents/skills/impeccable-critique/SKILL.md)
- 路由与主题：[router.tsx](../../../web/src/router.tsx)、[theme.ts](../../../web/src/lib/theme.ts)、[styles.css](../../../web/src/styles.css)
- 测试：[a11y.spec.ts](../../../e2e/a11y.spec.ts)、[a11y-contrast.spec.ts](../../../e2e/a11y-contrast.spec.ts)、[design-system-audit.spec.ts](../../../e2e/design-system-audit.spec.ts)、[visual.spec.ts](../../../e2e/parity/visual.spec.ts)、[performance.spec.ts](../../../e2e/performance.spec.ts)、[playwright.config.ts](../../../playwright.config.ts)
- 评审分稿（输入，本次不改）：[findings-dashboard-reports.md](findings-dashboard-reports.md)、[findings-shell-settings.md](findings-shell-settings.md)
- 仓库契约：[AGENTS.md](../../../AGENTS.md)（§2 命令、§4 变更流程、§5 证据四要素、§8 文档治理）

---

## 7. 局限与后续建议

- 本文件是“方法调研”，不替代本次对每个页面的实际评审与证据；第 4/5 节的 Runbook 和检查项需要在真正的评审中逐条产出截图/DOM/自动结果，才能形成可执行 issue。
- 建议把第 5 节的检查项拆成 issue 时，优先为本次评审已确认的高严重度问题（尤其是现有分稿中的浮层/焦点/i18n/错误恢复/主题/触控问题）建立可验收子 issue；其他“尚无实测证据”的项只作为评审任务，不预先开成缺陷 issue。
- 若后续要长期做组件级视觉/无障碍回归，建议评估 Storybook + `@storybook/addon-a11y` + Chromatic（或 Playwright 组件测试）覆盖现有 109 个 e2e 之外的组件状态；引入前先确认许可证、CI 成本和基线维护策略。
- 本次未创建、未修改任何 GitHub issue；未修改项目源码；只写入了本文件。
