# Web / 移动 UI 与交互评审行业标准研究

> **评审基线**：`origin/main` @ `1602dc269020f7fd260f8f7fb57db0b16778d223`（worktree `keitaro-dense-toolbar`）  
> **研究与抓取日期**：2026-12-15（Asia/Shanghai）  
> **范围**：管理台 Web（React / Mantine）在桌面端与移动端的 UI、交互、可访问性、性能与主题评审标准；不评审业务逻辑与后端实现。  
> **约束**：只读研究，仅新增本文件；未修改源码、未创建 GitHub Issue。  
> **证据政策**：规范数字与条款优先引用 W3C 规范正文（TR），Understanding 页仅作解释性佐证；第三方文档只作为建议，不冒充 WCAG 强制项；拿不到原文之处标记 **未验证**。

## 0. 结论摘要

1. **核心阈值必须分开记**：WCAG 2.2 **2.5.8（AA）是 24×24 CSS px 最小目标**，含"间距/等效控件/行内/UA/必要"例外；**2.5.5（AAA）才是 44×44 CSS px**，且没有间距例外。Apple HIG 的 **44×44 pt** 与 Material 的 **48×48 dp** 是平台/设计系统建议，不是 WCAG AA。
2. **WCAG 2.2 与 2.1 的区别要写进评审依据**：目标尺寸 AA（2.5.8）、拖拽替代（2.5.7）、焦点不被完全遮挡（2.4.11 AA / 2.4.12 AAA）属于 WCAG 2.2。仓库现有 `docs/mobile-checklist.md` 写"WCAG 2.1 AA + 48px 推荐"并不准确，应改为 WCAG 2.2 AA 24px（含间距例外）；移动端再按平台建议向 44/48 px 目标努力。
3. **APG 不是规范，不产生符合性**：W3C 官方明确 APG 是 informative guidance、没有 conformance model；WCAG 与 ARIA 才是 W3C 规范。APG 也没有 Drawer、Popover、Toast 三种 pattern：应按实际语义映射到 Dialog (Modal) / Alert Dialog / Menu / Listbox / Combobox / Disclosure / Tooltip / Alert，不得生造"APG Drawer/Popover/Toast"。
4. **可访问性基线不是只看对比度**：键盘可达（2.1.1）、焦点顺序与可见（2.4.3/2.4.7）、焦点不被 sticky 头部/浮层完全遮住（2.4.11）、焦点指示器 3:1 非文本对比（1.4.11）、错误可识别且可纠正（3.3.1/3.3.3）、状态消息可被辅助技术感知（4.1.3）同样必须纳入验收。
5. **重排与缩放要用不同测试**：文本缩放到 200%（1.4.4）、文本间距覆盖（1.4.12）、以及 320 CSS px 宽 / 256 CSS px 高等效于 1280 宽 400% 缩放的重排（1.4.10）分别验收。表格本身允许在 1.4.10 下二维滚动（Note 2），但页面其他部分不能因此整体横向滚动。
6. **深色模式没有单独的 WCAG 数字标准**：WCAG 只在任何主题下要求同样的对比度（1.4.3/1.4.11）、可见焦点（2.4.7）和不能仅靠颜色（1.4.1）。Apple/Primer 的 Dark Mode 指引要求明暗两套外观分别验证；`prefers-color-scheme` 是系统偏好检测，不是自动合规证明。
7. **平台/设计系统建议只能作参考**：Apple HIG、Material 3、Carbon、Polaris、Primer 的数值与交互模式可作为实现目标，但除合同/平台审核外不产生 WCAG 符合性；Nielsen 启发式是"rules of thumb"，不是可测试的合规条款。ISO 9241-110 / ISO 25010 全文本次被 403 阻挡，标记 **未验证**。
8. **移动端评审以触控与视口为中心**：目标尺寸与间距、`prefers-reduced-motion`、安全区（`env(safe-area-inset-*)` + `viewport-fit=cover`）、虚拟键盘（`interactive-widget`）、滚动锁定（`overscroll-behavior`）、横屏不锁定（1.3.4）、320px 重排、以及 Core Web Vitals 的 P75 移动/桌面分组是必测项。

---

## 1. 证据等级与阅读方式

本文件用以下标签区分来源性质，评审结论中必须保留该区分：

| 标签 | 含义 | 示例 | 是否可直接作为"违反标准"结论 |
|---|---|---|---|
| **〔规范〕** | W3C 规范（WCAG 2.2 SC、WAI-ARIA） | WCAG 2.2 §2.5.8（AA） | 是（按所声明的 A/AA/AAA 级别） |
| **〔信息性指导〕** | W3C APG 等解释性/模式性材料 | APG Dialog (Modal) | 否；APG 自述不是 normative standard，无 conformance model |
| **〔平台建议〕** | Apple HIG、Material Design 3 | HIG 44pt、M3 48dp | 否；属于平台/设计建议，除非平台审核或合同另有要求 |
| **〔设计系统〕** | IBM Carbon、Shopify Polaris、GitHub Primer | Primer 24px AA + 建议 44px AAA | 否；作为产品体验与实现参考 |
| **〔启发式/指标〕** | Nielsen 10 Heuristics、Google Web Vitals | LCP ≤2.5s | 否；用于发现和度量，不替代 WCAG |
| **〔本仓口径〕** | 仓库既有评审定义、验收指标与约束 | `docs/reviews/audit-2026-12-10/BRIEF.md` | 仅对本仓评审有效 |

> **规范正文与解释页的区别**：WCAG 2.2 的规范性要求以 [WCAG 2.2 TR](https://www.w3.org/TR/WCAG22/) 为准；[Understanding 文档](https://www.w3.org/WAI/WCAG22/Understanding/) 是信息性解释，不能单独作为符合性依据。  
> **APG 的定位**：[APG Introduction](https://www.w3.org/WAI/ARIA/apg/about/introduction/) 明确写明 "APG is Not a Normative Standard"、"does not have a conformance model"；但其模式中传达的 ARIA 要求与 WCAG 要求仍应遵守，偏离时需自行证明满足 ARIA 与 WCAG。

---

## 2. 标准 / 规范总表

| 来源 | 适用平台与范围 | 性质 / 级别 | 关键要求（附条款） | 链接 |
|---|---|---|---|---|
| **WCAG 2.2** | Web（含移动 Web）；桌面与移动浏览器 | **〔规范〕** A / AA / AAA 成功准则；声称 AA 须满足全部 A+AA | 目标尺寸：2.5.8 AA 24×24 CSS px（含间距例外）、2.5.5 AAA 44×44；对比度：1.4.3 文本 4.5:1/3:1、1.4.11 非文本 3:1；键盘：2.1.1；焦点：2.4.3、2.4.7、2.4.11 AA、2.4.12 AAA；错误：3.3.1、3.3.3、3.3.4；名称/角色/值：4.1.2；状态消息：4.1.3；重排/缩放：1.4.10、1.4.4、1.4.12；悬停/焦点内容：1.4.13；拖拽/手势/指针取消：2.5.7、2.5.1、2.5.2；方向：1.3.4；动态内容：2.2.2、2.3.3；不只靠颜色：1.4.1 | [WCAG 2.2 TR](https://www.w3.org/TR/WCAG22/) · [2.5.8](https://www.w3.org/TR/WCAG22/#target-size-minimum) · [2.5.5](https://www.w3.org/TR/WCAG22/#target-size-enhanced) · [1.4.3](https://www.w3.org/TR/WCAG22/#contrast-minimum) · [1.4.11](https://www.w3.org/TR/WCAG22/#non-text-contrast) · [2.4.11](https://www.w3.org/TR/WCAG22/#focus-not-obscured-minimum) · [Understanding](https://www.w3.org/WAI/WCAG22/Understanding/) |
| **WAI-ARIA + APG** | Web 控件/复合控件；ARIA 适用于 HTML | ARIA：**〔规范〕** W3C Recommendation；APG：**〔信息性指导〕**，无 conformance model | APG 模式：Dialog (Modal)、Alert Dialog、Combobox、Listbox、Menu & Menubar、Menu Button、Tabs、Disclosure、Tooltip、Alert；**无 Drawer / Popover / Toast 模式的 APG pattern**。键盘与焦点语义见 §5 | [APG Patterns](https://www.w3.org/WAI/ARIA/apg/patterns/) · [APG Introduction](https://www.w3.org/WAI/ARIA/apg/about/introduction/) · [Dialog](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/) · [Alert Dialog](https://www.w3.org/WAI/ARIA/apg/patterns/alertdialog/) |
| **Apple Human Interface Guidelines (HIG)** | Apple 平台（iOS/iPadOS/macOS/tvOS/visionOS/watchOS）；其中 44pt 等数值是平台建议，可用于 Web 借鉴但非 Web 强制 | **〔平台建议〕** | 触控：Buttons 页"hit region 至少 44×44 pt（visionOS 60×60）"；Accessibility 页列平台默认/最小控制尺寸（iOS/iPadOS 44/28pt、macOS 28/20pt 等）与 12/24pt 间距建议；Dynamic Type 至少支持 200% 放大；Modality/Sheets/Sidebars/安全区/Reduce Motion/Alert/Popover 指引 | [HIG Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons) · [HIG Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility) · [HIG Modality](https://developer.apple.com/design/human-interface-guidelines/modality) · [HIG Sheets](https://developer.apple.com/design/human-interface-guidelines/sheets) · [HIG Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars) · [HIG Typography](https://developer.apple.com/design/human-interface-guidelines/typography) · [HIG Layout](https://developer.apple.com/design/human-interface-guidelines/layout) |
| **Material Design 3 (M3)** | Android / Web 的平台设计指导 | **〔平台建议〕** | 触控目标至少 48×48 dp（图标 24dp 置于 48dp 目标内；推荐 7–10mm）；Dialog "禁用所有 app 功能"且慎用；Modal bottom sheet 仅用于移动端；Menu 为临时选项面；Color roles（primary/secondary/tertiary/error/surface/outline 与 on-* 配对）；State layers（固定透明度，仅一层）；Focused 状态适用于所有交互组件；间距/密度不降低 48px 目标；断点 compact <600dp / medium 600–839dp / expanded 840–1199dp / large 1200–1599dp / extra-large 1600dp+ | [M3 Accessibility designing](https://m3.material.io/foundations/designing/structure) · [M3 Dialogs](https://m3.material.io/components/dialogs/overview) · [M3 Bottom sheets](https://m3.material.io/components/bottom-sheets/overview) · [M3 Menus](https://m3.material.io/components/menus/overview) · [M3 Color roles](https://m3.material.io/styles/color/roles) · [M3 States](https://m3.material.io/foundations/interaction/states/state-layers) · [M3 Breakpoints](https://m3.material.io/foundations/layout/breakpoints/overview) |
| **IBM Carbon Design System** | IBM 产品/Web 设计系统 | **〔设计系统〕** | 当前核心组件：Modal（非 Dialog 组件名）与 Dialogs 模式（modal/non-modal）；Modal 焦点陷阱、初始焦点、Esc/关闭按钮、body 滚动；DataTable（行尺寸、排序键盘、aria-sort、可访问名称、溢出菜单在触屏设备上持久显示）；Forms（可见标签、非 placeholder 替代、inline error、校验时机与错误聚焦）；Menu buttons 含 Overflow menu；2x Grid 断点 320/672/1056/1312/1584px；Accessibility "Never suppress the focus indicator"；无核心 Drawer 组件（shell 有 left/right panel，社区模式有 side panel） | [Carbon Modal](https://www.carbondesignsystem.com/building-blocks/core/components/modal/guidelines) · [Carbon Dialogs pattern](https://www.carbondesignsystem.com/building-blocks/core/patterns/dialogs) · [Carbon Data table](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/usage/) · [Carbon Menu buttons](https://www.carbondesignsystem.com/building-blocks/core/components/menu-buttons/guidelines) · [Carbon Forms](https://www.carbondesignsystem.com/patterns/forms-pattern/) · [Carbon 2x Grid](https://www.carbondesignsystem.com/elements/2x-grid/overview/) · [Carbon Accessibility](https://www.carbondesignsystem.com/guidelines/accessibility/overview/) |
| **Shopify Polaris / Shopify App Design** | Shopify 管理端与 App UI（当前 Polaris 文档已迁至 `shopify.dev/docs/api/polaris`；旧 `polaris.shopify.com` 链接 301） | **〔设计系统〕** | Web Components 内置语义、键盘、ARIA、焦点管理与对比度；表单必须设置 `label`/`error`，可用 `labelAccessibilityVisibility` 隐藏视觉标签但保留可访问性；Modal 不得嵌套、居中、内容超长时内部滚动、仅用户触发；当前 Table 组件在小屏渲染为列表、大屏渲染为表格；App 可访问性指引要求视口缩放不禁用、不要正 `tabindex`/`autofocus`、导航不用 `role=menu`、表单错误应可被读屏尽快感知 | [Polaris Using web components](https://shopify.dev/docs/api/polaris/using-polaris-web-components) · [Polaris Modal](https://shopify.dev/docs/api/app-home/latest/web-components/overlays/modal) · [Polaris Table](https://shopify.dev/docs/api/app-home/latest/web-components/layout-and-structure/table) · [Shopify App accessibility](https://shopify.dev/docs/apps/build/accessibility) · [Shopify App Design](https://shopify.dev/docs/apps/design) |
| **GitHub Primer** | GitHub 产品/Web 设计系统；公开文档包含明确 WCAG AA 承诺 | **〔设计系统〕** | Primer Accessibility 明确遵守 WCAG A+AA；Overlay 可访问性：焦点移入、关闭返回触发元素、Escape 可关闭、隐藏控件不可聚焦/不可被读屏读出、目标至少 24×24px、200% 不裁剪、320×256 可读可操作、`aria-haspopup="dialog"`、简单确认对话框用 `aria-describedby`；Color：默认 Day/Night 两套主题都须满足 WCAG 对比、APCA 当前不是 WCAG 规范、不得仅靠颜色、Dark Dimmed 是用户主动选择的低对比子主题；Theming：day/night/auto 与 light/dark/dark_dimmed 方案、避免硬编码颜色；Responsive：最小 320×256、24px AA / 建议移动端 44px AAA、不要依赖 hover；DataTable 有 condensed/normal/spacious 密度；Forms 有标签、错误、焦点与校验时机指引 | [Primer Accessibility fundamentals](https://primer.style/accessibility/foundations/accessibility-fundamentals/) · [Primer Overlay accessibility](https://primer.style/product/components/overlay/accessibility/) · [Primer Focus management](https://primer.style/accessibility/design-guidance/focus-management/) · [Primer Color considerations](https://primer.style/accessibility/design-guidance/color-considerations/) · [Primer Theming](https://primer.style/product/getting-started/react/theming/) · [Primer Responsive](https://primer.style/product/getting-started/foundations/responsive/) · [Primer DataTable](https://primer.style/product/components/data-table/) · [Primer Forms](https://primer.style/product/ui-patterns/forms/) |
| **Nielsen 10 Usability Heuristics** | 通用交互设计启发式 | **〔启发式/指标〕** | 10 条：系统状态可见、贴合现实世界、用户控制与自由、一致性与标准、错误预防、识别而非回忆、灵活与高效、美学与极简、帮助用户识别/诊断/恢复错误、帮助与文档。NN/g 自述是 "broad rules of thumb and not specific usability guidelines" | [NN/g 10 Usability Heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) |
| **ISO 9241-110:2020** | 人-系统交互的交互原则（原"对话原则"） | **国际标准（自愿采用；合同/法规引用时生效）** | 标题、版本与"interaction principles (formerly dialogue principles)"可由公开目录/预览确认；**具体原则列表与条款未取到原文（iso.org 403）→ 未验证** | [ISO 9241-110:2020 目录页](https://www.iso.org/standard/75258.html) |
| **ISO/IEC 25010:2023** | 系统与软件产品质量模型 | **国际标准（自愿采用）** | IEC Webstore 摘要称产品品质模型由九项特性组成；**可用性/交互能力子特性全文未获取（iso.org 403）→ 未验证，不在本文件引用具体条款** | [ISO 25010:2023 目录页](https://www.iso.org/standard/35733.html) · [IEC Webstore 摘要](https://webstore.iec.ch/en/publication/90024) |
| **Google Web Vitals** | 全 Web；实验室与真实用户（field） | **〔启发式/指标〕** Google 定义的 Web 体验指标，不是 W3C 规范 | 当前 Core Web Vitals：LCP ≤2.5s、INP ≤200ms、CLS ≤0.1 为 good；按移动/桌面分段看第 75 百分位；Lighthouse 实验室无法测 INP，可用 TBT 作为代理；建议 RUM | [web.dev Web Vitals](https://web.dev/articles/vitals) |
| **W3C Media Queries Level 5 + MDN** | Web CSS / 设备能力与用户偏好 | Media Queries 5 为 **〔规范〕** W3C 草案/规范文本；MDN 为 **〔平台/浏览器文档〕** | `prefers-reduced-motion`（no-preference/reduce）、`prefers-color-scheme`（light/dark）、`hover`/`pointer` 及 `any-*`、`prefers-contrast`、`forced-colors`；不要设计成"必须 hover 才可用" | [W3C Media Queries 5](https://www.w3.org/TR/mediaqueries-5/) · [MDN prefers-reduced-motion](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion) · [MDN prefers-color-scheme](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-color-scheme) |

---

## 3. 关键数值口径：禁止混用对照表

| 来源/条款 | 数值 | 性质与关键限定 | 一手来源 |
|---|---|---|---|
| **WCAG 2.2 §2.5.8 Target Size (Minimum)，AA** | 目标至少 **24×24 CSS px** | 适用于**所有指针输入**（鼠标、触控、笔等），不只看触控；<br>例外：间距（24px 直径圆不相交）、等效控件、行内文本、UA 控制、必要；<br>不因页面缩放而改变目标要求（按 CSS px 计） | [WCAG 2.2 §2.5.8](https://www.w3.org/TR/WCAG22/#target-size-minimum) · [Understanding](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) |
| **WCAG 2.2 §2.5.5 Target Size (Enhanced)，AAA** | 目标至少 **44×44 CSS px** | 无"间距"例外；例外：等效控件、行内文本、UA 控制、必要。**不是 AA 要求** | [WCAG 2.2 §2.5.5](https://www.w3.org/TR/WCAG22/#target-size-enhanced) |
| **Apple HIG Buttons** | 按钮 hit region 一般至少 **44×44 pt**；visionOS **60×60 pt** | **平台建议**；原文写的是"as a general rule ... whether fingertip, pointer, eyes, or remote"；不等于 WCAG 2.5.8 | [HIG Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons) |
| **Apple HIG Accessibility 平台控制尺寸表** | iOS/iPadOS 默认 44×44、最小 28×28 pt；macOS 默认 28×28、最小 20×20 pt；tvOS 66/56；visionOS 60/28；watchOS 44/28 | **平台建议**；表头是 "Default control size / Minimum control size"，与"hit region"概念不同；间距建议：有 bezel 控件约 12pt、无 bezel 约 24pt | [HIG Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility) |
| **Material Design 3** | 触控目标至少 **48×48 dp**；推荐触屏目标 **7–10 mm**；图标本身可 24×24dp 但目标区域应补足到 48×48dp；即使提高密度，触控目标仍至少 48px | **平台建议**；页面写 "For most platforms, consider making touch targets at least 48 x 48dp"；不是 WCAG 标准 | [M3 Accessibility designing](https://m3.material.io/foundations/designing/structure) · [M3 Use Material Density on the Web](https://m3.material.io/blog/material-density-web) |
| **GitHub Primer** | 达到 AA：最小 **24px**；建议移动端做到 **44px AAA**；文中举例：medium button 视觉高度 32px 不满足 AAA，移动端应改用 large 或增大目标 | **设计系统建议**（Primer 明确追求 WCAG AA；AAA 为建议） | [Primer Responsive](https://primer.style/product/getting-started/foundations/responsive/) · [Primer Overlay accessibility](https://primer.style/product/components/overlay/accessibility/) |
| **Carbon / Polaris 目标尺寸** | 本次抓取的 Carbon 核心可访问性页与 Polaris 当前 Web Components 文档未给出统一的"最小目标尺寸"数字 → **未验证** | 不要把 Material 48dp / HIG 44pt 反向归到 Carbon/Polaris | [Carbon Accessibility](https://www.carbondesignsystem.com/guidelines/accessibility/overview/) · [Polaris Using web components](https://shopify.dev/docs/api/polaris/using-polaris-web-components) |
| **WCAG 2.2 §1.4.3 / §1.4.11** | 文本正常 **4.5:1**、大文本（≥18pt 或 ≥14pt 粗体）**3:1**；UI 组件、状态与图形对象 **3:1**；作者自绘焦点指示器需满足 3:1（结合 2.4.7） | 非活动/禁用组件在对比度条款中豁免；但不应据此放弃可读性；焦点可见性仍是 2.4.7 的要求 | [WCAG 2.2 §1.4.3](https://www.w3.org/TR/WCAG22/#contrast-minimum) · [§1.4.11](https://www.w3.org/TR/WCAG22/#non-text-contrast) |
| **WCAG 2.2 §1.4.10 Reflow** | 垂直滚动内容在 **320 CSS px 宽**、水平滚动内容在 **256 CSS px 高** 等效视口下，不得要求二维滚动（必要条件例外） | 320 CSS px ≈ 1280px 宽视口在 400% 缩放；**数据表格本身**属于 1.4.10 Note 2 二维布局例外，但页面整体仍须重排 | [WCAG 2.2 §1.4.10](https://www.w3.org/TR/WCAG22/#reflow) |
| **WCAG 2.2 §1.4.4 Resize Text** | 文本可放至 **200%**，不丢失内容或功能（字幕/文本图片除外） | 与 1.4.10 的 400% 页面缩放不是同一测试；不能以 1.4.10 通过代替 1.4.4 | [WCAG 2.2 §1.4.4](https://www.w3.org/TR/WCAG22/#resize-text) |
| **WCAG 2.2 §1.4.12 Text Spacing** | 行高≥1.5、段后≥2倍、字距≥0.12倍、词距≥0.16倍时，内容和功能不丢失 | 不是要求作者必须使用这些值，而是用户覆盖这些值时不得破坏内容 | [WCAG 2.2 §1.4.12](https://www.w3.org/TR/WCAG22/#text-spacing) |

> **对现有文档的纠偏**：`docs/mobile-checklist.md` 顶部写"按 WCAG 2.1 AA 标准 + 移动端最佳实践"，并把"触摸目标尺寸 ≥40px"称为"接近 WCAG 48px 推荐"。WCAG 没有 48px 的 AA 推荐；正确写法是：**WCAG 2.2 AA §2.5.8 要求 24×24 CSS px（可含间距例外）；WCAG 2.2 AAA §2.5.5 为 44×44；Material 建议 48dp；Apple HIG 一般 hit region 44pt**。WCAG 2.2 才新增了 2.5.8（AA）与 2.5.7（AA），不能写成 WCAG 2.1。

---

## 4. 桌面端评审清单

> 测试基线建议（评审模板，不是标准规定）：普通桌面视口 1440×900、1280×800；同时测试浏览器 200% 缩放、320px 重排、200% 文本缩放、文本间距覆盖、256px 高度；鼠标、键盘、触控板/触屏均可；浅色与深色；`prefers-reduced-motion: reduce`。

### 4.1 布局、信息密度与重排

- [ ] **DES-L1 重排（320 / 400% 缩放）**：页面主要内容在等效 320 CSS px 宽下不需要二维滚动，信息与功能不丢失；数据表格本身按 1.4.10 Note 2 可以二维滚动，但不得让整页（导航、工具栏、表单、卡片）一起横向溢出。来源：[WCAG 2.2 §1.4.10](https://www.w3.org/TR/WCAG22/#reflow)（含 Note 2）。
- [ ] **DES-L2 文本缩放（200%）**：仅放大文本至 200% 后，标题、按钮、表头、表单标签、错误信息不截断、不重叠、不丢失功能；优先使用 `rem`/相对单位，Primer 明确建议使用相对浏览器默认字号的 token。来源：[WCAG 2.2 §1.4.4](https://www.w3.org/TR/WCAG22/#resize-text)；[Primer Responsive](https://primer.style/product/getting-started/foundations/responsive/)。
- [ ] **DES-L3 文本间距覆盖**：应用 1.5 行高、2 倍段后、0.12em 字距、0.16em 词距后，无内容裁切或控件重叠。来源：[WCAG 2.2 §1.4.12](https://www.w3.org/TR/WCAG22/#text-spacing)。
- [ ] **DES-L4 焦点不被遮挡**：键盘聚焦到 sticky header、固定工具栏、底部操作条、表格固定列/行时，组件不得被作者创建的 sticky/固定内容**完全**遮住（AA）；AAA 还要求任何部分都不被遮住。来源：[WCAG 2.2 §2.4.11](https://www.w3.org/TR/WCAG22/#focus-not-obscured-minimum)、[§2.4.12](https://www.w3.org/TR/WCAG22/#focus-not-obscured-enhanced)。
- [ ] **DES-L5 方向与适配**：桌面窗口缩放/设备旋转不导致内容不可用或强制单一方向；布局随可用空间重排。来源：[WCAG 2.2 §1.3.4](https://www.w3.org/TR/WCAG22/#orientation)；[HIG Layout](https://developer.apple.com/design/human-interface-guidelines/layout)（"Design a layout that adapts gracefully and consistently"）。
- [ ] **DES-L6 目标尺寸**：工具栏图标、表格行内操作、checkbox/radio、关闭按钮、分页按钮等，按指针目标至少 24×24 CSS px；不满足大小时必须验证 24px 间距圆不相交等例外。不要用视觉图标大小代替实际可点击区域。来源：[WCAG 2.2 §2.5.8](https://www.w3.org/TR/WCAG22/#target-size-minimum)。
- [ ] **DES-L7 Hover 不是唯一入口**：鼠标悬停才出现的信息/操作（tooltip、hovercard、行内操作）必须有键盘聚焦或点击/触屏可达的等价方式；布局不得依赖 hover 才能使用。来源：[WCAG 2.2 §1.4.13](https://www.w3.org/TR/WCAG22/#content-on-hover-or-focus)、[§2.1.1](https://www.w3.org/TR/WCAG22/#keyboard)；[Media Queries 5 §7.2](https://www.w3.org/TR/mediaqueries-5/#hover)（"design layouts that do not depend on hovering to be fully usable"）；[Primer Responsive](https://primer.style/product/getting-started/foundations/responsive/)。
- [ ] **DES-L8 密度不等于缩小目标**：紧凑表格/工具栏可以降低行高、间距与图标视觉尺寸，但可点击目标仍需满足 24px AA（移动端另按平台提升到 44/48）；M3 明确"无论密度如何，触控目标至少 48px"，用外部 padding 补足目标。来源：[M3 Accessibility designing](https://m3.material.io/foundations/designing/structure)、[M3 Density](https://m3.material.io/blog/material-density-web)；[WCAG 2.2 §2.5.8](https://www.w3.org/TR/WCAG22/#target-size-minimum)。

### 4.2 键盘、焦点与导航

- [ ] **DES-K1 全功能可键盘操作**：所有链接、按钮、菜单、下拉、表单、表格排序、分页、关闭与提交均可不依赖鼠标完成；不得要求特定按键时序（底层功能本身依赖路径输入的例外除外）。来源：[WCAG 2.2 §2.1.1](https://www.w3.org/TR/WCAG22/#keyboard)；[Primer Focus management](https://primer.style/accessibility/design-guidance/focus-management/)。
- [ ] **DES-K2 焦点顺序符合意义与操作**：Tab 顺序按视觉/逻辑阅读顺序；避免为正 `tabindex` 重排；动态插入内容、删除行、关闭弹窗后焦点落到合乎逻辑的位置。来源：[WCAG 2.2 §2.4.3](https://www.w3.org/TR/WCAG22/#focus-order)；[APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)；[Primer Focus management](https://primer.style/accessibility/design-guidance/focus-management/)（删除/新增/模态打开关闭的焦点指引）。
- [ ] **DES-K3 焦点可见**：任何键盘可操作界面都有可见焦点模式；不要移除 outline 而不提供替代；焦点指示器与相邻背景至少 3:1 对比。来源：[WCAG 2.2 §2.4.7](https://www.w3.org/TR/WCAG22/#focus-visible)、[§1.4.11](https://www.w3.org/TR/WCAG22/#non-text-contrast)；[Carbon Accessibility](https://www.carbondesignsystem.com/guidelines/accessibility/overview/)（"Never suppress the focus indicator altogether"）；[Primer Focus management](https://primer.style/accessibility/design-guidance/focus-management/)。
- [ ] **DES-K4 无键盘陷阱**：除模态对话框按模态语义限制页面外，任何组件不得把键盘焦点永久困住；Escape 应能关闭可关闭的浮层并返回触发元素。来源：[APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)；[WCAG 2.2 §2.1.1](https://www.w3.org/TR/WCAG22/#keyboard)（功能可达性）；[Primer Overlay accessibility](https://primer.style/product/components/overlay/accessibility/)。
- [ ] **DES-K5 复合控件键盘模型**：Menu 使用上下方向键、Enter/Space 激活、Escape 关闭并返回；Tabs 使用左右方向键、Home/End，Tab 进入/离开面板；Combobox 保留焦点在输入框并用方向键/Enter/Escape；Listbox 用方向键、Home/End、type-ahead、Space 选择。来源：[APG Menu & Menubar](https://www.w3.org/WAI/ARIA/apg/patterns/menubar/)、[Menu Button](https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/)、[Tabs](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/)、[Combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/)、[Listbox](https://www.w3.org/WAI/ARIA/apg/patterns/listbox/)、[Disclosure](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/)。
- [ ] **DES-K6 导航与下拉语义**：导航下拉可用 Disclosure 语义（`aria-expanded`、`aria-controls`，Enter/Space 打开、Tab 进入菜单项、Esc 收起并返回触发控件），不要给导航使用 `role=menu`；`aria-current` 标记当前位置。来源：[Shopify App accessibility](https://shopify.dev/docs/apps/build/accessibility)（Drop-down menu navigation / Navigation）；[APG Disclosure](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/)。
- [ ] **DES-K7 跳过重复内容与标题层级**：提供 skip link 与语义化 heading 层级，主区块使用可聚焦的 `<main>`/landmark；焦点进入页面时可快速跳过导航。来源：[Shopify App accessibility](https://shopify.dev/docs/apps/build/accessibility)（Skip link、headings）；[Primer Accessibility fundamentals](https://primer.style/accessibility/foundations/accessibility-fundamentals/)。

### 4.3 状态：hover / focus / disabled / loading / empty / error

- [ ] **DES-S1 Hover 与 focus 状态可区分且不破坏可读性**：hover/focus 应有可感知视觉变化，但不得使控件本身与相邻背景失去 3:1 对比；仅作者自绘的状态视觉变化如属于识别控件/状态所必需，需满足 §1.4.11；hover 效果本身不强制 3:1，但不可导致控件/焦点失去对比。来源：[WCAG 2.2 §1.4.11 Understanding](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)（Hover states）；[§2.4.7](https://www.w3.org/TR/WCAG22/#focus-visible)。
- [ ] **DES-S2 Disabled 状态**：禁用控件在 1.4.3/1.4.11 中被豁免，但仍应让用户明白"不可用及原因"；不要仅用低对比灰度表达禁用；重要表单不要用"提交按钮 disabled"掩盖用户不知道缺失哪些必填项。来源：[WCAG 2.2 §1.4.3](https://www.w3.org/TR/WCAG22/#contrast-minimum)、[§1.4.11](https://www.w3.org/TR/WCAG22/#non-text-contrast)（inactive 例外）；[Carbon Forms](https://www.carbondesignsystem.com/patterns/forms-pattern/)（短表单可禁用提交，长表单不建议禁用，因为错误与按钮可能不同屏）。
- [ ] **DES-S3 Loading**：异步操作应有可见进度/忙碌反馈，且状态变化可被辅助技术感知；按钮 loading 时防止重复提交并保留已填内容；不要仅靠颜色/动画表达状态。来源：[WCAG 2.2 §4.1.3](https://www.w3.org/TR/WCAG22/#status-messages)、[§2.2.2](https://www.w3.org/TR/WCAG22/#pause-stop-hide)（自动更新内容需可暂停/停止/频率可控）；[Carbon Modal](https://www.carbondesignsystem.com/building-blocks/core/components/modal/guidelines)（loading 蒙层、按钮 disabled）；NN/g #1 系统状态可见。
- [ ] **DES-S4 Empty**：空状态说明"为什么空"以及下一步；首次使用、用户操作后、暂时为空、错误/加载失败要区分文案；提供主操作（如新建），错误类空状态给帮助或重试；空间不足时简化图形、优先文字；装饰图对读屏隐藏。来源：[Primer Empty states](https://primer.style/product/ui-patterns/empty-states/)、[Carbon Empty states](https://www.carbondesignsystem.com/patterns/empty-states/)。
- [ ] **DES-S5 Error**：输入错误被自动检测时，指出出错项并用文本描述（3.3.1）；有已知修正建议时给出建议（3.3.3）；法律/财务/数据修改类提交需可逆、经校验或可确认（3.3.4）；错误消息关联字段（如 `aria-describedby`/`aria-invalid`），必要时把焦点移到错误摘要或首个无效字段。来源：[WCAG 2.2 §3.3.1](https://www.w3.org/TR/WCAG22/#error-identification)、[§3.3.3](https://www.w3.org/TR/WCAG22/#error-suggestion)、[§3.3.4](https://www.w3.org/TR/WCAG22/#error-prevention-legal-financial-data)、[§4.1.3](https://www.w3.org/TR/WCAG22/#status-messages)；[Primer Forms](https://primer.style/product/ui-patterns/forms/)、[Carbon Forms](https://www.carbondesignsystem.com/patterns/forms-pattern/)；NN/g #9。
- [ ] **DES-S6 状态不只靠颜色**：成功/失败/警告/选中/焦点不能仅靠红绿颜色差异，需配文本、图标、图形或位置线索；图表需标签/图例/纹理等辅助。来源：[WCAG 2.2 §1.4.1](https://www.w3.org/TR/WCAG22/#use-of-color)；[Primer Color considerations](https://primer.style/accessibility/design-guidance/color-considerations/)（"Don't rely on color alone"）；[Carbon Data table](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/usage/)（排序状态图标 + aria-sort）。

### 4.4 弹窗 / 下拉 / 抽屉（桌面端补充，完整清单见 §6）

- [ ] **DES-O1 模态语义一致**：阻断背景的弹层具备 dialog 语义、可访问名称、焦点进入与循环、Esc/关闭按钮、关闭后返回触发元素；背景不可交互且不进入 Tab 顺序。来源：[APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)、[Primer Overlay accessibility](https://primer.style/product/components/overlay/accessibility/)；[WCAG 2.2 §2.4.3](https://www.w3.org/TR/WCAG22/#focus-order)、[§2.4.7](https://www.w3.org/TR/WCAG22/#focus-visible)。
- [ ] **DES-O2 不要滥用模态**：短期、聚焦、非高频任务才用 modal；需要参考页面上下文、复杂数据表或长流程时改用侧板/抽屉（非模态）或独立页面；不要在一个 modal 里再启动另一个 modal。来源：[Carbon Dialogs pattern](https://www.carbondesignsystem.com/building-blocks/core/patterns/dialogs)（"Don't nest modals"、"Don't make modals full page"）；[HIG Modality](https://developer.apple.com/design/human-interface-guidelines/modality)；[Polaris Modal](https://shopify.dev/docs/api/app-home/latest/web-components/overlays/modal)。
- [ ] **DES-O3 下拉菜单与 Tooltip**：操作菜单用 Menu Button/Menu 语义；Tooltip 仅显示简短、不可交互、非关键信息，Escape 可关闭，hover 出现时可移到 Tooltip 上而不消失，焦点触发时焦点留在触发元素；不要让 Tooltip 成为唯一信息载体。来源：[WCAG 2.2 §1.4.13](https://www.w3.org/TR/WCAG22/#content-on-hover-or-focus)；[APG Tooltip](https://www.w3.org/WAI/ARIA/apg/patterns/tooltip/)（注意：该页标注为 work in progress、尚未有 task force consensus）；[APG Menu Button](https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/)。
- [ ] **DES-O4 抽屉的两种语义**：带遮罩且阻断背景的抽屉按 Modal Dialog 验收；无遮罩、允许与页面并行操作的侧板按非模态 dialog/landmark 验收，不设置 `aria-modal=true`。来源：[APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)；[Carbon Dialogs pattern](https://www.carbondesignsystem.com/building-blocks/core/patterns/dialogs)（Non-modal dialogs）；[APG Alert Dialog](https://www.w3.org/WAI/ARIA/apg/patterns/alertdialog/)（仅真正阻断时才可标 modal）。
- [ ] **DES-O5 嵌套与自动关闭**：不要让一个 modal 触发另一个 modal；popover 一次只显示一个、不要层叠；不要自动关闭包含用户输入的内容；危险操作确认需明确说明后果。来源：[Polaris Modal](https://shopify.dev/docs/api/app-home/latest/web-components/overlays/modal)（"Don't nest modals"）；[HIG Modality](https://developer.apple.com/design/human-interface-guidelines/modality)（避免多个模态层叠）；[HIG Popovers](https://developer.apple.com/design/human-interface-guidelines/popovers)（"Show one popover at a time"）；[Carbon Dialogs pattern](https://www.carbondesignsystem.com/building-blocks/core/patterns/dialogs)。

### 4.5 表格

- [ ] **DES-T1 语义与名称**：数据表格使用原生 `<table>` 或等价 ARIA table/grid；有标题/可访问名称；表头用 `th` 并标注 `scope`（列/行），复杂表用 `aria-label`/`aria-labelledby`/`caption`；排序状态用 `aria-sort` 同步。来源：[Carbon DataTable accessibility](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/accessibility)（aria-sort、可访问名称）；[Shopify App accessibility](https://shopify.dev/docs/apps/build/accessibility)（caption、th、scope）；[APG Table](https://www.w3.org/WAI/ARIA/apg/patterns/table/)、[Grid](https://www.w3.org/WAI/ARIA/apg/patterns/grid/)。
- [ ] **DES-T2 键盘可操作**：可排序列头可 Tab 到达并用 Space/Enter 排序；行内交互控件（checkbox、按钮、输入）在 Tab 顺序内并有正常键盘行为；可展开行等价于 accordion 行为。来源：[Carbon DataTable accessibility](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/accessibility)；[APG Accordion](https://www.w3.org/WAI/ARIA/apg/patterns/accordion/)。
- [ ] **DES-T3 密度与可读性**：密集数据表提供清晰行高与 hover 行高亮；可按场景选 condensed/normal/spacious（Primer）或 Carbon 行尺寸；保持表头、分页、批量操作条与行高对齐；不要让密度设置降低目标可点击性。来源：[Primer DataTable](https://primer.style/product/components/data-table/)（Table cell density）；[Carbon DataTable](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/usage/)（五种行尺寸、行 hover、批量操作条）；[M3 Accessibility designing](https://m3.material.io/foundations/designing/structure)（密度不降低 48px 触控目标）。
- [ ] **DES-T4 溢出与行操作**：表格工具栏只放全局操作；较少用的行操作进 Overflow menu（Carbon 建议：少于 3 个操作时保留内联；超过 3 个时考虑收进 overflow）；overflow 菜单必须有可访问名称，hover 才显示的菜单在触控设备上应持续可见。来源：[Carbon Menu buttons](https://www.carbondesignsystem.com/building-blocks/core/components/menu-buttons/guidelines)、[Carbon Data table](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/usage/)（overflow 菜单在触控设备上持久显示）。
- [ ] **DES-T5 响应式策略**：移动端可采用"列表化"或"关键列 + 横滚"；Shopify 当前 Table 在小屏渲染为列表、大屏为表格；选择器/列设置等拖拽交互必须提供点击替代（WCAG 2.5.7）；表格主体可横滚不代表整页可横滚（1.4.10 Note 2 只豁免表格等二维内容）。来源：[Shopify Table](https://shopify.dev/docs/api/app-home/latest/web-components/layout-and-structure/table)、[WCAG 2.2 §2.5.7](https://www.w3.org/TR/WCAG22/#dragging-movements)、[§1.4.10](https://www.w3.org/TR/WCAG22/#reflow)；[Primer DataTable](https://primer.style/product/components/data-table/)（列宽、行操作、分页）。
- [ ] **DES-T6 横向滚动与固定列**：如果采用横向滚动，保证滚动容器可键盘聚焦/可滚动，滚动时不被 sticky 列遮挡焦点；固定列不遮挡焦点内容（2.4.11）；在 320px 宽度下检查最关键列/操作仍可达。来源：[WCAG 2.2 §2.4.11](https://www.w3.org/TR/WCAG22/#focus-not-obscured-minimum)、[§1.4.10](https://www.w3.org/TR/WCAG22/#reflow)；[Carbon Data table](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/usage/)。

### 4.6 表单

- [ ] **DES-F1 标签可见且与控件关联**：每个输入有可见标签（或经确认的可访问隐藏标签）；placeholder 不能替代标签；必填项在标签/说明中标明（全必填可用模式说明，但需一致）；使用原生 `<label for>`/可访问名称。来源：[Primer Forms](https://primer.style/product/ui-patterns/forms/)、[Carbon Forms](https://www.carbondesignsystem.com/patterns/forms-pattern/)、[Shopify App accessibility](https://shopify.dev/docs/apps/build/accessibility)（label、for、required）；[WCAG 2.2 §3.3.2](https://www.w3.org/TR/WCAG22/#labels-or-instructions)。
- [ ] **DES-F2 校验时机**：不要在用户完成输入前就报错；建议在字段失焦（或首次校验后进入无效状态再随输入）时提示；服务端错误需显示与字段/页面关联的 inline 消息；错误摘要中的链接应把焦点送到对应字段。来源：[Primer Forms](https://primer.style/product/ui-patterns/forms/)（校验时机、错误摘要、不要用 live region 做表单校验）、[Carbon Forms](https://www.carbondesignsystem.com/patterns/forms-pattern/)（失焦时客户端校验、错误信息与下一步）。
- [ ] **DES-F3 错误可理解、可修复、可预防**：错误文本说明发生了什么与如何修正；提供已知修正建议；对财务/数据修改等提交提供确认、校验或可逆机制；提交后保留用户输入。来源：[WCAG 2.2 §3.3.1](https://www.w3.org/TR/WCAG22/#error-identification)、[§3.3.3](https://www.w3.org/TR/WCAG22/#error-suggestion)、[§3.3.4](https://www.w3.org/TR/WCAG22/#error-prevention-legal-financial-data)；[Carbon Forms](https://www.carbondesignsystem.com/patterns/forms-pattern/)。
- [ ] **DES-F4 状态与关联通知**：保存/校验/提交结果通过可访问状态消息或焦点管理通知；不要让读屏用户错过错误/成功；不要滥用 live region 读整表或重复字段错误。来源：[WCAG 2.2 §4.1.3](https://www.w3.org/TR/WCAG22/#status-messages)、[§4.1.2](https://www.w3.org/TR/WCAG22/#name-role-value)；[Primer Forms](https://primer.style/product/ui-patterns/forms/)、[Shopify App accessibility](https://shopify.dev/docs/apps/build/accessibility)（错误消息与 aria-live）。
- [ ] **DES-F5 危险操作**：删除、批量停用、覆盖数据等操作需要有语义明确的确认文案（说明对象与后果）；不要用模糊的 OK/Yes 作为主要动作标签；确认与取消可键盘操作且焦点初始位置合理。来源：[HIG Alerts](https://developer.apple.com/design/human-interface-guidelines/alerts)（具体动词、Cancel、危险操作）；[Carbon Modal](https://www.carbondesignsystem.com/building-blocks/core/components/modal/guidelines)（danger modal、按钮标签）；[WCAG 2.2 §3.3.4](https://www.w3.org/TR/WCAG22/#error-prevention-legal-financial-data)；[APG Alert Dialog](https://www.w3.org/WAI/ARIA/apg/patterns/alertdialog/)。

### 4.7 主题与性能（桌面端）

- [ ] **DES-M1 明暗两套均验**：在浅色与深色主题下分别检查文本/背景、控件边界、焦点指示器、状态色、图表与图片文本；不要假设"深色主题对比度看起来够"即可。来源：[WCAG 2.2 §1.4.3](https://www.w3.org/TR/WCAG22/#contrast-minimum)、[§1.4.11](https://www.w3.org/TR/WCAG22/#non-text-contrast)；[HIG Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（"check the minimum contrast in both light and dark appearances"）；[Primer Color considerations](https://primer.style/accessibility/design-guidance/color-considerations/)。
- [ ] **DES-P1 性能证据**：以真实用户（field）的 P75、移动/桌面分组看 LCP/INP/CLS；实验室 Lighthouse 只能作为补充（Lighthouse 无法直接测 INP，可用 TBT 代理）；不得用实验室分数替代真实用户指标。来源：[web.dev Web Vitals](https://web.dev/articles/vitals)；本仓验收目标：管理台已登录 Lighthouse 四类原始分 >90，CWV P75 LCP ≤2.5s / INP ≤200ms / CLS ≤0.1（[BRIEF.md](../audit-2026-12-10/BRIEF.md#L25-L31)）。
- [ ] **DES-P2 交互动效反馈**：加载/提交/切换有及时反馈（NN/g #1），但非必要动画不应阻塞操作；减少动态效果偏好必须生效（见 §6.8 与 §7）。来源：NN/g #1；[WCAG 2.2 §2.3.3](https://www.w3.org/TR/WCAG22/#animation-from-interactions)、[§2.2.2](https://www.w3.org/TR/WCAG22/#pause-stop-hide)；[MDN prefers-reduced-motion](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion)。

---

## 5. 移动端评审清单

> 视口基线建议（本仓测试矩阵，非标准数值）：**320 CSS px** 最小宽度（WCAG 1.4.10）、**375×667 / 375×812** 与 **390×844** 常见手机视口；另测 200% 文本缩放、桌面 400% 缩放等效 320px、横屏 **844×390**；真机至少 iOS Safari + Android Chrome 各一。

### 5.1 触控目标、手势与悬停

- [ ] **MOB-T1 最小目标与间距**：所有指针目标至少 24×24 CSS px；若目标更小，验证 24px 直径圆互不相交且不碰相邻目标，或使用等效控件/行内/必要例外；不要只按视觉图标大小验收。来源：[WCAG 2.2 §2.5.8](https://www.w3.org/TR/WCAG22/#target-size-minimum)。
- [ ] **MOB-T2 平台目标增强**：以 **44×44 CSS px（WCAG AAA 2.5.5）** 为移动端优先目标；若面向 Material 平台，触控目标至少 **48×48 dp**；Apple 平台一般 hit region **44×44 pt**（并注意 HIG 的平台默认/最小控制尺寸表与 12/24pt 间距建议）。这些是不同层级，不得写成"WCAG AA 要求 44/48"。来源：[WCAG 2.2 §2.5.5](https://www.w3.org/TR/WCAG22/#target-size-enhanced)；[HIG Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons)、[HIG Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)；[M3 Accessibility designing](https://m3.material.io/foundations/designing/structure)；[Primer Responsive](https://primer.style/product/getting-started/foundations/responsive/)（建议移动端 44px AAA）。
- [ ] **MOB-T3 拖拽与手势替代**：列重排、拖拽排序、滑块拖动、地图/图表平移等使用拖拽的功能必须能用单指针、不拖拽完成（2.5.7）；多点或路径手势必须能用单指针替代（2.5.1）；按下即执行的操作需要可取消/可撤销或改为抬起触发（2.5.2）。来源：[WCAG 2.2 §2.5.7](https://www.w3.org/TR/WCAG22/#dragging-movements)、[§2.5.1](https://www.w3.org/TR/WCAG22/#pointer-gestures)、[§2.5.2](https://www.w3.org/TR/WCAG22/#pointer-cancellation)；[HIG Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（"Offer alternatives to gestures"）；[Shopify App accessibility](https://shopify.dev/docs/apps/build/accessibility)（多指手势应有单击替代）。
- [ ] **MOB-T4 不要依赖 hover**：触屏没有可靠 hover；信息/操作需通过点击、聚焦、常显或独立入口可达；tooltip/hovercard 不是唯一路径；不要仅用 `(hover: hover)` / `(pointer: fine)` 来隐藏关键功能（不能假设设备只有单一输入）。来源：[WCAG 2.2 §1.4.13](https://www.w3.org/TR/WCAG22/#content-on-hover-or-focus)；[Media Queries 5 §7.2–7.3](https://www.w3.org/TR/mediaqueries-5/#hover)；[Primer Responsive](https://primer.style/product/getting-started/foundations/responsive/)（"pointing device media queries ... are unreliable"；hover 信息需有其它入口）；[Shopify App accessibility](https://shopify.dev/docs/apps/build/accessibility)（不依赖 hover）。
- [ ] **MOB-T5 目标与安全区/边缘**：底部导航、悬浮按钮、侧滑抽屉、底部弹层的操作区避开系统手势区/刘海/Home indicator；用 `env(safe-area-inset-*)` 并设置 `viewport-fit=cover`，并给不支持 `env()` 的浏览器提供 fallback。来源：[MDN env()](https://developer.mozilla.org/en-US/docs/Web/CSS/env)（safe-area-inset-* 与示例）；[HIG Layout](https://developer.apple.com/design/human-interface-guidelines/layout)（safe area 必须遵循）；[WCAG 2.2 §2.5.5](https://www.w3.org/TR/WCAG22/#target-size-enhanced)（接近屏幕边缘/顺序任务的目标更应大）。

### 5.2 视口、缩放、重排与文本

- [ ] **MOB-V1 320px 重排**：在 320 CSS px 宽（等效 1280px @400%）下，页面无整页横向滚动、不丢信息、不丢功能；数据表格可横滚但应有明确的滚动容器与可达操作。来源：[WCAG 2.2 §1.4.10](https://www.w3.org/TR/WCAG22/#reflow)；[Primer Responsive](https://primer.style/product/getting-started/foundations/responsive/)（最小 320×256）。
- [ ] **MOB-V2 375/390 与 200% 文本**：在 375/390 视口下，200% 文本缩放不截断、不重叠，按钮仍可点击，表单仍可填写；不要禁用视口缩放（不要 `maximum-scale`、`user-scalable=no`）。来源：[WCAG 2.2 §1.4.4](https://www.w3.org/TR/WCAG22/#resize-text)；[Shopify App accessibility](https://shopify.dev/docs/apps/build/accessibility)（"viewport zoom is enabled"、"shouldn't use maximum-scale and user-scalable=no"）；[HIG Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（支持放大至至少 200%）。
- [ ] **MOB-V3 文本间距**：在移动端字距/行高/段距覆盖下，卡片、表格单元格、按钮、菜单不截断。来源：[WCAG 2.2 §1.4.12](https://www.w3.org/TR/WCAG22/#text-spacing)。
- [ ] **MOB-V4 横屏与方向**：不强制竖屏（除非方向本身必不可少）；横屏下不出现侧栏遮住内容、底部操作被裁切、弹层超出视口；iOS/Android 真机旋转验证。来源：[WCAG 2.2 §1.3.4](https://www.w3.org/TR/WCAG22/#orientation)；[HIG Layout](https://developer.apple.com/design/human-interface-guidelines/layout)（旋转/窗口缩放要优雅适配）；[HIG Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars)（适配旋转与窗口尺寸）。
- [ ] **MOB-V5 虚拟键盘**：输入聚焦时页面布局必须适应键盘或保证输入框/主操作不被键盘遮挡；明确 `viewport` meta 的 `interactive-widget` 行为：默认 `resizes-visual` 只缩 visual viewport，`resizes-content` 缩 layout viewport，`overlays-content` 两者都不缩；验证返回键/收起键盘后的滚动位置与 fixed 元素。来源：[MDN Viewport meta](https://developer.mozilla.org/en-US/docs/Web/HTML/Viewport_meta_tag)（interactive-widget / viewport-fit）；[MDN env()](https://developer.mozilla.org/en-US/docs/Web/CSS/env)（virtual keyboard 相关 env）；[WCAG 2.2 §1.4.10](https://www.w3.org/TR/WCAG22/#reflow)（可缩放/不遮挡的底线）。浏览器支持未逐版本验证。
- [ ] **MOB-V6 滚动锁定与滚动链**：弹层/底部抽屉打开时，背景页面不应继续滚动或触发下拉刷新；用 `overscroll-behavior: contain/none` 阻断滚动链、必要时管理 body 滚动（并记录滚动位置）；背景交互需真正被模态语义与视觉遮罩阻断。来源：[MDN overscroll-behavior](https://developer.mozilla.org/en-US/docs/Web/CSS/overscroll-behavior)（contain/none 与 dialog 示例）；[APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)（背景 inert）。

### 5.3 抽屉、底部弹层与移动导航

- [ ] **MOB-O1 模态抽屉/底部弹层**：若阻断背景：按 Modal Dialog 语义实现，焦点进入并循环、关闭返回触发元素、背景不可 Tab/不可被读屏访问、Esc/关闭按钮/遮罩关闭策略一致；若只是补充内容（M3 standard bottom sheet 无 scrim）：不得阻断背景，不设 `aria-modal=true`。来源：[APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)；[M3 Bottom sheets](https://m3.material.io/components/bottom-sheets/overview)（modal vs standard；modal bottom sheets 仅移动端）；[Carbon Dialogs pattern](https://www.carbondesignsystem.com/building-blocks/core/patterns/dialogs)（modal vs non-modal）。
- [ ] **MOB-O2 底部 Sheet 细节**：若采用 Apple 风格 sheet：支持 medium/large detent（内容少/可渐进披露时）与 grabber，支持下滑关闭，但有未保存修改时先确认；一次只显示一张 sheet；使用 Cancel/Done/Back 清晰路径。来源：[HIG Sheets](https://developer.apple.com/design/human-interface-guidelines/sheets)；[HIG Modality](https://developer.apple.com/design/human-interface-guidelines/modality)；[HIG Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（避免时间限制界面）。
- [ ] **MOB-O3 导航抽屉/侧栏**：窄屏优先用 tab bar/底部导航或可适配的侧栏替代占空间的固定 sidebar；侧栏可隐藏；层级不超过两级（更多层级用 split view）；横屏/窗口变化时自动适配。来源：[HIG Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars)（"A sidebar requires a large amount of vertical and horizontal space"；隐藏、两层限制、自适应）；[HIG Layout](https://developer.apple.com/design/human-interface-guidelines/layout)。
- [ ] **MOB-O4 安全区**：底部操作栏、Sheet、Toast、悬浮按钮、侧滑关闭按钮不被安全区/键盘遮挡；使用 `env(safe-area-inset-bottom)` 等并设置 `viewport-fit=cover`；不把关键操作放在不可预测的屏幕最底边。来源：[MDN env()](https://developer.mozilla.org/en-US/docs/Web/CSS/env)；[HIG Layout](https://developer.apple.com/design/human-interface-guidelines/layout)（safe area）；[MDN Viewport meta](https://developer.mozilla.org/en-US/docs/Web/HTML/Viewport_meta_tag)（viewport-fit=cover）。
- [ ] **MOB-O5 响应式表格与操作**：375/390 下优先把表格变为列表/卡片（Shopify 当前 Table 在小屏渲染为列表），或明确设计横滚容器；不隐藏关键列/关键操作而无等价入口；hover 才显示的溢出菜单在触控设备上必须持久显示。来源：[Shopify Table](https://shopify.dev/docs/api/app-home/latest/web-components/layout-and-structure/table)；[Carbon Data table](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/usage/)（触控设备持久 overflow）；[WCAG 2.2 §1.4.10](https://www.w3.org/TR/WCAG22/#reflow)。

### 5.4 移动性能与一般交互

- [ ] **MOB-P1 Core Web Vitals**：P75、按移动/桌面分段：LCP ≤2.5s、INP ≤200ms、CLS ≤0.1；INP 只能在真实用户/有交互的测试环境评估，Lighthouse 实验室无法直接测 INP，可用 TBT 代理；建议接入 RUM。来源：[web.dev Web Vitals](https://web.dev/articles/vitals)；本仓验收锚点同上（[BRIEF.md](../audit-2026-12-10/BRIEF.md#L25-L31)）。
- [ ] **MOB-P2 低端设备与慢网络**：在低性能设备/慢网络下验证首屏、滚动、打开弹层与提交表单仍可用；不要以桌面成绩替代移动端；GitHub Primer 将"低性能设备与慢连接也要可用"列为响应式要求。来源：[Primer Responsive](https://primer.style/product/getting-started/foundations/responsive/)（Device power）；[web.dev Web Vitals](https://web.dev/articles/vitals)（P75 分段）。
- [ ] **MOB-P3 触控反馈与防误触**：按下/抬起有明确反馈；危险操作不因误触立即执行（确认/撤销）；操作按钮之间留足间距；HIG 建议有 bezel 控件约 12pt、无 bezel 约 24pt 间距；WCAG 2.5.8 间距例外、2.5.2 抬起取消。来源：[WCAG 2.2 §2.5.2](https://www.w3.org/TR/WCAG22/#pointer-cancellation)、[§2.5.8](https://www.w3.org/TR/WCAG22/#target-size-minimum)；[HIG Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（控件间距）。
- [ ] **MOB-P4 动效与自动更新**：合理响应 Reduce Motion；自动轮播/自动刷新/长于 5 秒的自动移动内容提供暂停/停止/隐藏或频率控制；避免闪烁/快速移动动画。来源：[WCAG 2.2 §2.2.2](https://www.w3.org/TR/WCAG22/#pause-stop-hide)、[§2.3.3](https://www.w3.org/TR/WCAG22/#animation-from-interactions)；[MDN prefers-reduced-motion](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion)；[HIG Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（Reduce Motion）。

---

## 6. 弹层 / 浮层专门清单

### 6.1 语义映射（先选对模式，再谈样式）

| UI 形态 | 正确语义 / APG 映射 | 是否模态 | 关键行为 | 来源 |
|---|---|---|---|---|
| **Modal dialog** | `role="dialog"` + `aria-modal="true"`（仅当背景真正 inert）；`aria-labelledby`/`aria-label` 提供名称；可选 `aria-describedby` | 是 | 焦点进入并限制在内部；Tab/Shift+Tab 循环；Esc 关闭；关闭后返回触发元素或逻辑后继 | [APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)；[APG Alert Dialog](https://www.w3.org/WAI/ARIA/apg/patterns/alertdialog/) |
| **Alert dialog** | `role="alertdialog"` + `aria-modal="true"`；`aria-labelledby` 或 `aria-label`；`aria-describedby` 指向警报正文 | 是 | 键盘交互同 Modal Dialog；破坏性确认初始焦点避免落在危险按钮上 | [APG Alert Dialog](https://www.w3.org/WAI/ARIA/apg/patterns/alertdialog/)；[APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)（初始焦点建议） |
| **Drawer（阻断式）** | **APG 无 Drawer pattern**；按 Modal Dialog 语义实现 | 是 | 若遮罩+阻断背景，就按 dialog 验收；不要仅写 `role="dialog"` 而没有焦点陷阱 | [APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)；[Carbon Dialogs pattern](https://www.carbondesignsystem.com/building-blocks/core/patterns/dialogs) |
| **Side panel / 非模态抽屉** | 非模态 dialog/landmark/region（视内容）；不要 `aria-modal=true` | 否 | 页面仍可交互；不抢走全页焦点；可移动/可关闭；不要做成"看不见的模态" | [Carbon Dialogs pattern](https://www.carbondesignsystem.com/building-blocks/core/patterns/dialogs)（Non-modal）；[HIG Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars) |
| **Popover** | **APG 无 Popover pattern**；按内容选：Menu（操作列表）、Listbox/Combobox（选项）、Dialog（需聚焦/复杂交互）、Disclosure（显示/隐藏内容） | 取决于内容 | 小量信息/少数任务；不与模态/另一个 popover 层叠；点外部/选项/关闭按钮的真实行为稳定 | [APG Patterns](https://www.w3.org/WAI/ARIA/apg/patterns/)；[Primer Overlay](https://primer.style/product/components/overlay/accessibility/)（role 为 dialog 或 menu）；[HIG Popovers](https://developer.apple.com/design/human-interface-guidelines/popovers) |
| **Dropdown / Select** | 可编辑或仅选择：Combobox（select-only 或 editable）+ Listbox popup；操作型菜单：Menu Button/Menu；导航下拉：Disclosure，不用 `role=menu` | 否（除非含 dialog popup） | Tab 只停在 Combobox 本身，弹出选项不进入 Tab；方向键打开/移动；Enter 接受；Esc 关闭；菜单用方向键、Tab 离开并关闭 | [APG Combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/)、[Listbox](https://www.w3.org/WAI/ARIA/apg/patterns/listbox/)、[Menu & Menubar](https://www.w3.org/WAI/ARIA/apg/patterns/menubar/)；[Shopify App accessibility](https://shopify.dev/docs/apps/build/accessibility)（导航 dropdown 用 aria-expanded/aria-controls；不用 role=menu） |
| **Tooltip** | `role="tooltip"`；触发元素用 `aria-describedby` 关联 | 否 | 不接收焦点；Esc 可关闭；hover 触发时鼠标能移入 tooltip；触发失去焦点/移出时关闭；不包含交互控件 | [APG Tooltip](https://www.w3.org/WAI/ARIA/apg/patterns/tooltip/)（work in progress 标注）；[WCAG 2.2 §1.4.13](https://www.w3.org/TR/WCAG22/#content-on-hover-or-focus) |
| **Toast / Snackbar / 状态提示** | **APG 无 Toast pattern**；紧急重要消息可用 Alert pattern（`role="alert"`）；一般状态消息使用状态消息语义/`status` live region | 否 | 不抢占焦点；重要消息不要自动消失；避免高频打断；不遮挡当前任务 | [APG Alert](https://www.w3.org/WAI/ARIA/apg/patterns/alert/)；[WCAG 2.2 §4.1.3](https://www.w3.org/TR/WCAG22/#status-messages)；[WCAG 2.2 §2.2.2](https://www.w3.org/TR/WCAG22/#pause-stop-hide)；[HIG Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（避免定时消失） |
| **Bottom sheet** | **APG 无 Bottom Sheet pattern**；阻断式按 Modal Dialog 语义；标准非阻断按非模态处理 | 是 / 否 | 模态：焦点约束、背景 inert、滚动锁；标准：不阻断背景；移动端按 M3 仅用于模态 bottom sheet；Apple sheet 支持 detent/grabber/下滑关闭 | [M3 Bottom sheets](https://m3.material.io/components/bottom-sheets/overview)；[HIG Sheets](https://developer.apple.com/design/human-interface-guidelines/sheets)；[APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/) |

### 6.2 打开与关闭

- [ ] **OV-1 用户触发**：模态/弹层应由用户动作触发，不在页面加载、定时器或自动流程中突然弹出；Carbon 明确"Dialogs should be user initiated"、HIG 避免 app 启动时显示 alert、Polaris Modal 限制"只能由用户交互打开，不能 programmatically on page load"。来源：[Carbon Dialogs pattern](https://www.carbondesignsystem.com/building-blocks/core/patterns/dialogs)、[HIG Alerts](https://developer.apple.com/design/human-interface-guidelines/alerts)、[Polaris Modal](https://shopify.dev/docs/api/app-home/latest/web-components/overlays/modal)（Limitations）。
- [ ] **OV-2 初始焦点**：打开时焦点移入 dialog；一般放在第一个可聚焦元素/标题/首段（内容含语义结构时可用 `tabindex="-1"` 静态元素）；表单聚焦第一个字段；纯交易/危险确认避免默认聚焦最危险操作；按内容选择最合理初始焦点。来源：[APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)（初始焦点说明）；[Carbon Modal](https://www.carbondesignsystem.com/building-blocks/core/components/modal/guidelines)（form 首字段/transactional 主按钮）；[Primer Overlay](https://primer.style/product/components/overlay/accessibility/)（`initialFocusRef`）。
- [ ] **OV-3 焦点约束与返回**：模态打开时 Tab/Shift+Tab 在内部循环，焦点不得移到被遮挡的背景；关闭后焦点返回触发元素；触发元素已不存在时返回逻辑后继（如新增行完成后进入新行/新单元格；删除后进入下一项或上一个合理位置）。不要在模态内保留不可见/被遮挡的可聚焦内容。来源：[APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)；[Primer Overlay](https://primer.style/product/components/overlay/accessibility/)；[Primer Focus management](https://primer.style/accessibility/design-guidance/focus-management/)（删除/新增/模态）。
- [ ] **OV-4 关闭方式**：至少有一个键盘可关闭方式；建议在 Tab 顺序中包含可见关闭按钮；Esc 关闭模态；点击遮罩是否关闭取决于风险语义（Carbon passive modal 支持点击外部/Esc/x；transactional 需主操作/取消/x/Esc，不把点击外部作为关闭）；有未保存修改时，关闭/下滑前确认。来源：[APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)（Escape、可见关闭按钮）；[Carbon Dialogs pattern](https://www.carbondesignsystem.com/building-blocks/core/patterns/dialogs)；[HIG Sheets](https://developer.apple.com/design/human-interface-guidelines/sheets)；[HIG Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（避免自动消失）。
- [ ] **OV-5 背景真正 inert**：`aria-modal="true"` 只能用于真正阻断背景的 dialog；若只是视觉遮挡但背景仍可交互，不能标 modal；同时确保背景内容对读屏不可读、不可聚焦（可用 `inert`/ARIA 等实现，但需验证）。来源：[APG Alert Dialog](https://www.w3.org/WAI/ARIA/apg/patterns/alertdialog/)（"mark a dialog modal only when..."）；[APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)；[Primer Overlay](https://primer.style/product/components/overlay/accessibility/)（隐藏时读屏不可读出）。

### 6.3 滚动、层级与裁剪

- [ ] **OV-6 滚动锁定**：模态/抽屉打开时阻断背景滚动链，避免"弹层滑到底后背景开始滚"或移动端下拉刷新；用 `overscroll-behavior: contain/none`（MDN 明确给出 dialog 场景），并处理 body 滚动与滚动位置恢复；关闭后恢复原位置。来源：[MDN overscroll-behavior](https://developer.mozilla.org/en-US/docs/Web/CSS/overscroll-behavior)（scroll chaining 与 dialog 示例）；[APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)（背景 inert）。
- [ ] **OV-7 弹层内部滚动**：弹层 body 超出视口时应内部垂直滚动，头部/底部操作可固定可见；不要出现水平滚动（Carbon：modal 不应横向滚动，内容过长用更大尺寸或独立页面）；移动端要处理键盘/安全区。来源：[Carbon Modal](https://www.carbondesignsystem.com/building-blocks/core/components/modal/guidelines)；[Polaris Modal](https://shopify.dev/docs/api/app-home/latest/web-components/overlays/modal)（内容超出时 modal 内滚动）；[HIG Sheets](https://developer.apple.com/design/human-interface-guidelines/sheets)（resizable sheet/grabber）。
- [ ] **OV-8 z-index / Portal / 裁剪（工程实践，非 WCAG 数字）**：没有标准规定 z-index 数值；验收看结果：弹层不被 `overflow: hidden`/`transform` 祖先裁剪、不被 sticky 头部/其他浮层遮挡、焦点顺序与视觉层级一致、关闭后不残留拦截点击的遮罩。常用实现是挂到 body/顶层级或使用浏览器 top layer；需在表格、卡片、滚动容器内逐处验证。可验证条款：[WCAG 2.2 §2.4.3](https://www.w3.org/TR/WCAG22/#focus-order)、[§2.4.11](https://www.w3.org/TR/WCAG22/#focus-not-obscured-minimum)；[APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)。
- [ ] **OV-9 嵌套浮层**：设计系统普遍建议避免 modal 套 modal（Carbon/Polaris/HIG），popover 一次只显示一个且不层层嵌套（HIG）。若业务上必须：只有最上层可交互，Esc 关闭最上层，关闭后焦点回到上一层触发点；需要测试层叠时背景与读屏顺序。来源：[Carbon Dialogs pattern](https://www.carbondesignsystem.com/building-blocks/core/patterns/dialogs)（"Don't nest modals"）；[Polaris Modal](https://shopify.dev/docs/api/app-home/latest/web-components/overlays/modal)（"Don't nest modals"）；[HIG Modality](https://developer.apple.com/design/human-interface-guidelines/modality)、[HIG Popovers](https://developer.apple.com/design/human-interface-guidelines/popovers)（一次一个 popover）。
- [ ] **OV-10 移动端键盘与安全区**：弹层内输入聚焦时用 `interactive-widget`/滚动与 padding 调整，确保输入框与主操作可见；底部操作区加 `env(safe-area-inset-bottom)`；验证 iOS Safari 与 Android Chrome 真机。来源：[MDN Viewport meta](https://developer.mozilla.org/en-US/docs/Web/HTML/Viewport_meta_tag)（interactive-widget）；[MDN env()](https://developer.mozilla.org/en-US/docs/Web/CSS/env)；[HIG Layout](https://developer.apple.com/design/human-interface-guidelines/layout)（safe area）。

### 6.4 动画与减少动态效果

- [ ] **OV-11 交互动画可关闭**：由交互触发的动效（展开、缩放、视差等）在 `prefers-reduced-motion: reduce` 下应被移除/替换为低刺激效果（如淡入替代缩放），除非是功能必需；不要仅用动画传达状态。来源：[WCAG 2.2 §2.3.3](https://www.w3.org/TR/WCAG22/#animation-from-interactions)（AAA）；[MDN prefers-reduced-motion](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion)；[Media Queries 5 §12.1](https://www.w3.org/TR/mediaqueries-5/#prefers-reduced-motion)；[HIG Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（Reduce Motion 下减少自动/重复动画、缩放、外围运动）。
- [ ] **OV-12 自动内容与 Toast 时间**：自动更新/自动移动/闪烁/滚动内容持续 >5 秒且与其他内容并行时，提供暂停/停止/隐藏或频率控制（除非活动必需）；重要提醒不应自动消失；避免高频打断。来源：[WCAG 2.2 §2.2.2](https://www.w3.org/TR/WCAG22/#pause-stop-hide)；[APG Alert](https://www.w3.org/WAI/ARIA/apg/patterns/alert/)（避免自动消失、频率考虑）；[HIG Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（minimize time-boxed UI）。
- [ ] **OV-13 关闭动画不困住焦点**：关闭动画期间隐藏/退出的内容不应仍可聚焦或被读屏读出；关闭后焦点及时回到触发元素（不要把焦点留在已移除节点上）。来源：[Primer Overlay](https://primer.style/product/components/overlay/accessibility/)（隐藏内容不可聚焦/不可读出）；[APG Dialog (Modal)](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)（焦点返回）；[WCAG 2.2 §2.4.3](https://www.w3.org/TR/WCAG22/#focus-order)。

---

## 7. 明暗主题专门清单

- [ ] **TH-1 明暗同标准**：浅色与深色下，所有文本/文本图片分别检查 4.5:1（正常）/3:1（≥18pt 或 ≥14pt 粗体）；不要因为深色背景而放宽；禁用/非活动组件的对比豁免不等于可以不可读。来源：[WCAG 2.2 §1.4.3](https://www.w3.org/TR/WCAG22/#contrast-minimum)；[HIG Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（light/dark 都检查）；[Primer Color considerations](https://primer.style/accessibility/design-guidance/color-considerations/)（Day/Night 默认主题均须满足 WCAG）。
- [ ] **TH-2 非文本对比**：输入框/按钮边界、复选框/单选/开关、滑块轨道、选中/聚焦状态、图表中的关键线条/图形/符号，在两种主题下对相邻颜色至少 3:1；不要让 hover 效果削弱控件或焦点 3:1 对比。来源：[WCAG 2.2 §1.4.11](https://www.w3.org/TR/WCAG22/#non-text-contrast)；[WCAG 2.2 Understanding §1.4.11](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)（focus indicator 与 hover states 说明）。
- [ ] **TH-3 焦点环在两者都清晰**：自绘 focus ring 相对相邻背景至少 3:1（1.4.11 + 2.4.7），且在浅色/深色、不同表面（页面、卡片、表格行、弹层、品牌色按钮）上均可见；不要只用颜色变化作为焦点指示（优先 ring/outline）。来源：[WCAG 2.2 §2.4.7](https://www.w3.org/TR/WCAG22/#focus-visible)、[§1.4.11](https://www.w3.org/TR/WCAG22/#non-text-contrast)；[Primer Focus management](https://primer.style/accessibility/design-guidance/focus-management/)（高对比/暗/亮模式都要检查焦点指示器）；[Carbon Accessibility](https://www.carbondesignsystem.com/guidelines/accessibility/overview/)。
- [ ] **TH-4 颜色角色与层级**：优先使用语义化颜色角色（如 M3 的 primary/secondary/tertiary/error/surface/outline 与配对 on-*）；文本/图标使用对应 on-* 角色；表面层级用 surface/container/边框/层级分隔表达，不要硬编码品牌色到组件；自定义主题需重新验证。来源：[M3 Color roles](https://m3.material.io/styles/color/roles)；[Primer Theming](https://primer.style/product/getting-started/react/theming/)（`useColorSchemeVar`、避免硬编码 #aaa）；[Primer Color considerations](https://primer.style/accessibility/design-guidance/color-considerations/)（design tokens）。
- [ ] **TH-5 状态色不只靠颜色**：成功/警告/错误/选中/未读/禁用等状态在明暗主题中都需文本/图标/图案/形状辅助；图表使用标签、纹理、形状或图例，不能只用红绿；色觉缺陷用户可辨。来源：[WCAG 2.2 §1.4.1](https://www.w3.org/TR/WCAG22/#use-of-color)；[Primer Color considerations](https://primer.style/accessibility/design-guidance/color-considerations/)（"Don't rely on color alone"；charts labels/patterns）；[Carbon Data table](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/usage/)（排序箭头）。
- [ ] **TH-6 图表、图像与嵌入内容**：图表轴/网格/数据线/图例在两种主题下校验对比；图片中的文本按 1.4.3（若为图片文字）；不能把功能性 UI 伪装成"logo"规避对比；图表/图像需要替代文本或等价数据表（如适用）。来源：[WCAG 2.2 §1.4.3](https://www.w3.org/TR/WCAG22/#contrast-minimum)、[§1.4.11](https://www.w3.org/TR/WCAG22/#non-text-contrast)、[§1.1.1](https://www.w3.org/TR/WCAG22/#non-text-content)（非文本内容替代）；[Primer Color considerations](https://primer.style/accessibility/design-guidance/color-considerations/)。
- [ ] **TH-7 主题切换与持久化**：默认可用 `prefers-color-scheme` 跟随系统（light/dark）；提供显式切换时，控件需可键盘操作、有可访问名称、状态可感知；用户选择应持久化并避免刷新时闪烁/SSR 不一致；支持高对比/强制颜色模式（`prefers-contrast`、`forced-colors`）更佳。来源：[MDN prefers-color-scheme](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-color-scheme)；[Media Queries 5 §12.5](https://www.w3.org/TR/mediaqueries-5/#prefers-color-scheme)；[Primer Theming](https://primer.style/product/getting-started/react/theming/)（day/night/auto；light/dark/dark_dimmed；SSR mismatch）；[Primer Responsive](https://primer.style/product/getting-started/foundations/responsive/)（prefers-contrast、forced-colors、颜色偏好）。
- [ ] **TH-8 深色模式层次细节（设计系统建议）**：避免仅靠阴影表达层级（暗背景上阴影不可见），用 surface 层级、边框、分隔线、文本层级与状态层；不要用纯黑/纯白硬编码；品牌深色/浅色方案需用对比度计算器复核。来源：[M3 Color roles](https://m3.material.io/styles/color/roles)（surface/on-surface/outline 等角色）；[M3 States](https://m3.material.io/foundations/interaction/states/state-layers)（state layer 用内容色/固定透明度）；[Primer Color considerations](https://primer.style/accessibility/design-guidance/color-considerations/)（tokens、high contrast）；[M3 Breakpoints](https://m3.material.io/foundations/layout/breakpoints/overview)（仅作为布局，不用于对比度）。
- [ ] **TH-9 主题相关说明**：WCAG 没有单独的 "dark mode" 成功准则，也没有规定最小对比度以外的深色配色表；Primer 的 Dark Dimmed 是用户主动选择的低对比子主题，而默认 Day/Night 必须满足对比，不要将"可选低对比主题"当作默认主题免检理由。来源：[Primer Color considerations](https://primer.style/accessibility/design-guidance/color-considerations/)（Default theme、Dark Dimmed、high contrast）；[WCAG 2.2 §1.4.3](https://www.w3.org/TR/WCAG22/#contrast-minimum)、[§1.4.11](https://www.w3.org/TR/WCAG22/#non-text-contrast)。

---

## 8. 严重度分级建议（结合本仓定义）与验收标准模板

### 8.1 本仓严重度定义（原文）

来源：[docs/reviews/audit-2026-12-10/BRIEF.md §1](../audit-2026-12-10/BRIEF.md#L33-L40)：

| 级别 | 本仓判据（原文） |
|---|---|
| **P0** | 数据错误、资金口径错误、安全漏洞，或与行业硬共识冲突，**必须立即修** |
| **P1** | 显著弱于同类主流功能，直接影响投放决策或客户选型 |
| **P2** | 体验 / 效率 / 成本差距，影响长期竞争力 |
| **P3** | 打磨项 |

### 8.2 将 UI 发现映射到 P0–P3 的建议（不替代本仓定义）

> 先区分 **WCAG 符合性** 与 **项目优先级**：任何未通过 WCAG 2.2 A/AA 的项都会阻止"WCAG 2.2 AA 合规"声明；但 P 级描述的是"修复优先级"。不要把全部 AA 问题都称为 P0，也不要把 P3 当作"可以不修"。

| 级别 | 建议纳入的 UI 情形（示例） | 不应误判 |
|---|---|---|
| **P0** | 核心任务不可完成或结果可被数据错误影响：模态/弹窗打开后无法用键盘关闭或关闭后焦点丢失导致后续操作不可达；焦点陷阱把用户困在无关区域；主表单提交/确认导致误改数据且无确认/撤销；背景仍可交互而 `aria-modal` 却阻断读屏；核心任务控件完全不可操作（非边缘装饰） | 不要把单个非关键图标对比度不足、AA 24px 边缘间距问题升级为 P0；不要因"axe 报一条"就升 P0 |
| **P1** | 不阻断任务但**显著弱于主流**或直接损害投放决策/客户选型：核心数据表的排序列、筛选、行操作、分页无法键盘完成；移动端核心流程在 390px/虚拟键盘下操作困难；深色主题核心表格/表单文字低于 4.5:1 或焦点环不可见；关键 24×24 AA 目标在核心流程中不达标且间距例外不成立；危险按钮误触风险高 | 可完成但有变通的小目标问题通常不到 P1；不要把 AAA 44px 建议直接当 P1 普遍失败 |
| **P2** | 体验/效率/成本差距，影响长期竞争力：移动端目标未达 HIG 44pt/M3 48dp 但可用；text spacing/200% 文本下局部换行不佳；非核心动效不响应 Reduce Motion；数据表密度/响应式策略不统一导致效率低；暗色层级、状态色可辨性不足但不阻断 | 不要为了 AAA 打磨把整个评审堵住 |
| **P3** | 打磨项：图标/间距/文案一致性、非关键动画曲线、次要 hover 反馈、轻微视觉层级优化 | 不能以 P3 为由忽略 WCAG AA 失败 |

**定级输入建议**：用户影响（无法完成/易出错/仅不便）× 影响面（核心流程/全站/边缘）× 持续性（每次/特定设置/罕见）× 是否有等价替代/规避路径 × 是否涉及数据/资金/安全 × 是否有合同/平台审核/已声明的 WCAG 级别。建议把"标准级别（A/AA/AAA）"与"本仓优先级（P0–P3）"分两列记录。

### 8.3 验收标准模板

```markdown
### F-UI-<编号>：<一句话标题>

- 严重度（本仓 P0–P3）：P?
- 标准级别/来源：〔规范〕WCAG 2.2 §<SC>（A/AA/AAA）｜〔平台〕...｜〔设计系统〕...｜〔本仓〕...
- 类别：布局重排 / 键盘焦点 / 触控目标 / 弹层浮层 / 表格 / 表单错误 / 主题对比 / 空加载状态 / 性能
- 影响范围：路由/页面、组件、主题、视口、输入方式
- 证据：
  - 代码/契约：`path:line`（如适用）
  - 复现环境：commit、浏览器版本、视口、缩放、主题、reduced-motion、键盘/触屏
  - 现象：截图/录屏、控制台、axe/Lighthouse 原始文件、键盘/读屏记录
- 一手依据：<标准号 + URL>（平台/设计系统建议另行标注，不冒充规范）
- 期望行为（可观察、可复现）：
- 验收步骤（Given / When / Then）：
  1. Given ...
  2. When ...
  3. Then ...（包含标准条款对应的可观察结果）
- 自动化/人工验收：
  - 自动化：<现有 Playwright / 组件测试 / axe 等；不替代键盘/读屏/缩放人工检查>
  - 人工：对照本文件清单项编号 <DES-x / MOB-x / OV-x / TH-x>
- 回归范围：<相关页面/组件/主题/视口/输入方式>
- 风险与回滚：<改动风险、可回退方式>
- 工作量：S / M / L / XL
- 关闭条件：验收步骤全部通过 + 证据归档 + 无未声明的静默缺口
```

**验收最小测试矩阵（建议直接作为每个 UI 发现的关闭条件）**：

- **环境**：精确 commit；桌面 1440×900 / 1280×800；移动 390×844、375×667、320×568；横屏 844×390；浏览器 200% 文本缩放；1280px @400% 缩放（等效 320px 宽）；文本间距覆盖；键盘-only；触控/鼠标；浅色与深色；`prefers-reduced-motion: reduce` 与默认；至少一个窄屏真机（iOS Safari / Android Chrome）。
- **弹层**：打开方式、初始焦点、Tab/Shift+Tab 循环、Esc、关闭按钮、遮罩点击（若适用）、关闭后焦点返回、背景 inert、背景滚动链、内部滚动、移动键盘与安全区。
- **表格**：表头语义与可访问名称、排序键盘与 `aria-sort`、行内控件 Tab、行操作 overflow 菜单、触控下 hover-only 操作是否可见、320px/移动端策略、焦点不被固定列/表头遮挡。
- **表单**：可见标签、必填标识、错误识别/建议/关联、校验时机、错误摘要/首错聚焦、提交 loading/防重复、成功/失败状态消息、键盘顺序、危险操作确认。
- **主题**：文本/图标/控件边界/焦点环/图表在明暗两套主题、不同表面与品牌色上的对比度；主题切换键盘操作与持久化；强制颜色/高对比可选检查。
- **证据**：标准 URL + 章节号；问题截图/录屏；自动化脚本与原始结果；手动检查清单勾选；修复前后对比；不得仅凭 `axe` 通过或"看起来正常"关闭键盘/焦点/重排类问题。

---

## 9. 本仓现状对齐与使用注意

1. **严重度口径**：本轮文件目录中未发现新的定级说明，因此采用最近一次全平台评审简报 [BRIEF.md §1](../audit-2026-12-10/BRIEF.md#L33-L40) 的 P0–P3 定义；如 lead 在本轮另有更具体的 UI 定级规则，以 lead 的规则为准并保留"标准级别/来源"列。
2. **本仓既有验收锚点**：[BRIEF.md](../audit-2026-12-10/BRIEF.md#L25-L31) 记录"管理台已登录 Lighthouse 四类原始分 >90"、"CWV P75 LCP ≤2.5s、INP ≤200ms、CLS ≤0.1"，可作为性能相关发现的验收线；它们属于本仓口径，不等同于 WCAG。
3. **现有移动清单需要纠偏**：[docs/mobile-checklist.md](../../mobile-checklist.md) 顶部"WCAG 2.1 AA + 48px 推荐"及"触摸目标尺寸 ≥40px（接近 WCAG 48px 推荐）"应更新为 **WCAG 2.2 §2.5.8 AA = 24×24 CSS px（含间距例外）；AAA = 44×44；Material = 48dp；HIG = 一般 hit region 44pt**。该文件同时已包含 200% 字体、横屏、虚拟键盘、滚动/焦点的手动检查项，可作为真机记录的载体。
4. **表格原语约束**：[AGENTS.md](../../../AGENTS.md) 要求前端不得引入第二套表格/状态原语，表格使用共享 `TcDataTable`、列顺序只有一个状态源；本文件关于表格的建议应在现有共享原语上落实，不另建第二套 DataTable。
5. **本轮定位**：本文件只提供标准与方法，不构成具体代码缺陷清单；具体 UI 发现由同目录其他评审文件给出，引用时请同时标出"规范/平台/设计系统/本仓"来源级别，避免把 HIG/M3/Carbon/Polaris/Primer 建议写成 WCAG 强制项。

---

## 10. 未验证项与后续核对

| 项 | 状态 / 原因 | 后续动作 |
|---|---|---|
| ISO 9241-110:2020 全文与原则清单 | **未验证**：iso.org 对自动抓取返回 403；仅确认标题/版本/公开预览主题 | 需购买或通过机构访问核对原则编号与条款后再引用 |
| ISO/IEC 25010:2023 全文与可用性/交互相关子特性 | **未验证**：同上；仅 IEC Webstore 摘要提及九项特性 | 同上 |
| Material 3 页面正文（SPA） | 部分页面（如 state layers 正文、dialog/bottom sheet 正文）直接 HTTP 抓取只返回壳；本文件引用的核心事实来自 M3 官方页面检索摘要、M3 页面可访问内容与 Material Web 官方 token 源；**具体完整段落未逐字验证** | 需要时用真实浏览器渲染后复核；本文件已明确标注来源与数值性质 |
| Material state layer 精确百分比 | M3 规范正文本次未取到完整数值；Material Web `v0_192` token 文件显示 hover 0.08、focus 0.12、pressed 0.12、dragged 0.16（**组件库实现 token，不是 WCAG 要求**） | 以实际采用的 Mantine/Material 版本与设计 token 为准；不要把旧 8%/10%/10%/16% 记忆值写成规范 |
| HIG "44pt" 与 HIG 平台默认/最小控制尺寸表的关系 | 两页口径不同：Buttons 讲 hit region 一般至少 44×44pt（visionOS 60），Accessibility 表为平台默认/最小 control size（如 iOS/iPadOS 44/28、macOS 28/20） | 评审判定"违反"时须区分是 hit region 建议、平台控制尺寸指引还是可访问性建议；不要简化成"Apple 所有控件必须 44pt" |
| APG Tooltip | APG Tooltip 页面自述 **work in progress，尚无 task force consensus** | 可以参考其 role/aria-describedby/Esc 交互，但标注为信息性、非最终共识 |
| APG 无 Drawer / Popover / Toast pattern | 依据 [APG Patterns](https://www.w3.org/WAI/ARIA/apg/patterns/) 列表核对；不存在名为这些的 APG pattern | 评审发现中使用"按 Dialog/Menu/Listbox/Alert 等语义映射"，不要引用不存在的 APG pattern |
| Polaris 当前组件与旧路径 | polaris.shopify.com 旧路径 301 到 shopify.dev/docs/api/polaris；当前文档为 Web Components；未发现通用核心 Drawer 组件；Sheet 文档存在于 checkout/customer-account 等 surface | 如评审依赖旧 Polaris React 组件，需另核对对应版本源码/文档并标注历史性 |
| Polaris/Carbon 具体最小目标尺寸 | 本次抓取的当前官方页面未给出统一数字 | 不引用具体数值；以 WCAG 24 / 平台 44/48 为准，若产品内部规范另有要求需注明 |
| Carbon "Side panel" | 当前核心组件列表无 Drawer；有 UI shell left/right panel 与社区 create-flows 的 side-panel 模式（约 480px、无 overlay、非聚焦模式） | 若引用 side panel 需区分核心组件 vs 社区模式；不要把社区模式当 Carbon 核心组件 |
| Carbon overflow menu vs Menu buttons | 当前文档将 overflow menu 作为 Menu buttons 的三种变体之一（menu button / combo button / overflow menu） | 评审写"Carbon Overflow menu"时应指向 Menu buttons 文档 |
| MDN Viewport `interactive-widget` 浏览器支持 | 机制已核对（默认 resizes-visual；resizes-content 调 layout viewport；overlays-content 不调）；**各浏览器/版本支持矩阵未验证** | 真机测试 iOS Safari / Android Chrome；不支持时用滚动/布局兜底，不要假定字段已生效 |
| Web Vitals "poor" 阈值 | 本文件只引用 web.dev 当前页明确给出的 "good" 阈值（LCP ≤2.5s、INP ≤200ms、CLS ≤0.1，P75、移动/桌面分段）；未引用 poor 阈值 | 如需分级阈值，另抓 web.dev 阈值定义页核对 |
| 仓库现有 `docs/mobile-checklist.md` 的 WCAG 版本与 48px 表述 | 已核对文档原文，存在与 WCAG 2.2 不一致的表述（见 §3/§9） | 建议后续单独修订该文档；本轮按约束不修改其他文件 |

---

## 11. 参考来源（一手链接汇总，抓取日期 2026-12-15）

### 11.1 W3C / WCAG / APG

- WCAG 2.2: https://www.w3.org/TR/WCAG22/
- WCAG 2.2 Understanding: https://www.w3.org/WAI/WCAG22/Understanding/
- Target Size (Minimum) 2.5.8: https://www.w3.org/TR/WCAG22/#target-size-minimum · https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html
- Target Size (Enhanced) 2.5.5: https://www.w3.org/TR/WCAG22/#target-size-enhanced · https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html
- Contrast (Minimum) 1.4.3: https://www.w3.org/TR/WCAG22/#contrast-minimum · https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html
- Non-text Contrast 1.4.11: https://www.w3.org/TR/WCAG22/#non-text-contrast · https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html
- Focus Visible 2.4.7: https://www.w3.org/TR/WCAG22/#focus-visible · Focus Order 2.4.3: https://www.w3.org/TR/WCAG22/#focus-order
- Focus Not Obscured (Minimum) 2.4.11: https://www.w3.org/TR/WCAG22/#focus-not-obscured-minimum · (Enhanced) 2.4.12: https://www.w3.org/TR/WCAG22/#focus-not-obscured-enhanced
- Keyboard 2.1.1: https://www.w3.org/TR/WCAG22/#keyboard
- Error Identification 3.3.1: https://www.w3.org/TR/WCAG22/#error-identification · Error Suggestion 3.3.3: https://www.w3.org/TR/WCAG22/#error-suggestion · Error Prevention 3.3.4: https://www.w3.org/TR/WCAG22/#error-prevention-legal-financial-data
- Name, Role, Value 4.1.2: https://www.w3.org/TR/WCAG22/#name-role-value · Status Messages 4.1.3: https://www.w3.org/TR/WCAG22/#status-messages
- Reflow 1.4.10: https://www.w3.org/TR/WCAG22/#reflow · Resize Text 1.4.4: https://www.w3.org/TR/WCAG22/#resize-text · Text Spacing 1.4.12: https://www.w3.org/TR/WCAG22/#text-spacing
- Content on Hover or Focus 1.4.13: https://www.w3.org/TR/WCAG22/#content-on-hover-or-focus · Dragging Movements 2.5.7: https://www.w3.org/TR/WCAG22/#dragging-movements · Pointer Gestures 2.5.1 / Pointer Cancellation 2.5.2: https://www.w3.org/TR/WCAG22/#pointer-gestures · https://www.w3.org/TR/WCAG22/#pointer-cancellation
- Orientation 1.3.4: https://www.w3.org/TR/WCAG22/#orientation · Pause, Stop, Hide 2.2.2: https://www.w3.org/TR/WCAG22/#pause-stop-hide · Animation from Interactions 2.3.3: https://www.w3.org/TR/WCAG22/#animation-from-interactions · Use of Color 1.4.1: https://www.w3.org/TR/WCAG22/#use-of-color
- APG Patterns: https://www.w3.org/WAI/ARIA/apg/patterns/
- APG Introduction (not normative): https://www.w3.org/WAI/ARIA/apg/about/introduction/
- APG Dialog (Modal): https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/ · Alert Dialog: https://www.w3.org/WAI/ARIA/apg/patterns/alertdialog/
- APG Combobox: https://www.w3.org/WAI/ARIA/apg/patterns/combobox/ · Listbox: https://www.w3.org/WAI/ARIA/apg/patterns/listbox/ · Menu & Menubar: https://www.w3.org/WAI/ARIA/apg/patterns/menubar/ · Menu Button: https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/
- APG Tabs: https://www.w3.org/WAI/ARIA/apg/patterns/tabs/ · Disclosure: https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/ · Tooltip: https://www.w3.org/WAI/ARIA/apg/patterns/tooltip/ · Alert: https://www.w3.org/WAI/ARIA/apg/patterns/alert/ · Accordion: https://www.w3.org/WAI/ARIA/apg/patterns/accordion/ · Table: https://www.w3.org/WAI/ARIA/apg/patterns/table/ · Grid: https://www.w3.org/WAI/ARIA/apg/patterns/grid/

### 11.2 Apple HIG

- Buttons: https://developer.apple.com/design/human-interface-guidelines/buttons
- Accessibility: https://developer.apple.com/design/human-interface-guidelines/accessibility
- Modality: https://developer.apple.com/design/human-interface-guidelines/modality
- Sheets: https://developer.apple.com/design/human-interface-guidelines/sheets
- Sidebars: https://developer.apple.com/design/human-interface-guidelines/sidebars
- Typography: https://developer.apple.com/design/human-interface-guidelines/typography
- Layout: https://developer.apple.com/design/human-interface-guidelines/layout
- Alerts: https://developer.apple.com/design/human-interface-guidelines/alerts
- Popovers: https://developer.apple.com/design/human-interface-guidelines/popovers
- Menus: https://developer.apple.com/design/human-interface-guidelines/menus

### 11.3 Material Design 3

- Accessibility designing (target sizes): https://m3.material.io/foundations/designing/structure
- States overview: https://m3.material.io/foundations/interaction/states/overview
- State layers: https://m3.material.io/foundations/interaction/states/state-layers
- Applying states (focus): https://m3.material.io/foundations/interaction/states/applying-states
- Dialogs: https://m3.material.io/components/dialogs/overview
- Bottom sheets: https://m3.material.io/components/bottom-sheets/overview
- Menus: https://m3.material.io/components/menus/overview
- Color roles: https://m3.material.io/styles/color/roles
- Breakpoints: https://m3.material.io/foundations/layout/breakpoints/overview
- Use Material Density on the Web: https://m3.material.io/blog/material-density-web
- Material Web state tokens (v0_192): https://github.com/material-components/material-web/blob/main/tokens/versions/v0_192/_md-sys-state.scss

### 11.4 IBM Carbon

- Modal guidelines: https://www.carbondesignsystem.com/building-blocks/core/components/modal/guidelines
- Dialogs pattern: https://www.carbondesignsystem.com/building-blocks/core/patterns/dialogs
- Data table usage: https://www.carbondesignsystem.com/building-blocks/core/components/data-table/usage/
- Data table accessibility: https://www.carbondesignsystem.com/building-blocks/core/components/data-table/accessibility
- Menu buttons guidelines: https://www.carbondesignsystem.com/building-blocks/core/components/menu-buttons/guidelines
- Menu buttons accessibility: https://www.carbondesignsystem.com/building-blocks/core/components/menu-buttons/accessibility
- Forms pattern: https://www.carbondesignsystem.com/patterns/forms-pattern/
- 2x Grid: https://www.carbondesignsystem.com/elements/2x-grid/overview/
- Accessibility overview: https://www.carbondesignsystem.com/guidelines/accessibility/overview/
- UI shell right panel: https://www.carbondesignsystem.com/building-blocks/core/components/ui-shell-right-panel/guidelines
- Empty states: https://www.carbondesignsystem.com/patterns/empty-states/
- Community create flows (side panel context): https://www.carbondesignsystem.com/community/patterns/create-flows/

### 11.5 Shopify Polaris / App Design

- Using Polaris web components: https://shopify.dev/docs/api/polaris/using-polaris-web-components
- Modal: https://shopify.dev/docs/api/app-home/latest/web-components/overlays/modal
- Popover: https://shopify.dev/docs/api/app-home/latest/web-components/overlays/popover
- Table: https://shopify.dev/docs/api/app-home/latest/web-components/layout-and-structure/table
- Shopify App accessibility best practices: https://shopify.dev/docs/apps/build/accessibility
- Shopify App Design Guidelines: https://shopify.dev/docs/apps/design
- Checkout UI Sheet docs (surface-specific): https://shopify.dev/docs/api/checkout-ui-extensions/latest/web-components/overlays/sheet
- Customer account UI Sheet docs (surface-specific): https://shopify.dev/docs/api/customer-account-ui-extensions/latest/web-components/overlays/sheet

### 11.6 GitHub Primer

- Accessibility fundamentals: https://primer.style/accessibility/foundations/accessibility-fundamentals/
- Focus management: https://primer.style/accessibility/design-guidance/focus-management/
- Color considerations: https://primer.style/accessibility/design-guidance/color-considerations/
- Overlay accessibility: https://primer.style/product/components/overlay/accessibility/
- Dialog: https://primer.style/product/components/dialog/
- DataTable: https://primer.style/product/components/data-table/
- Forms: https://primer.style/product/ui-patterns/forms/
- Responsive: https://primer.style/product/getting-started/foundations/responsive/
- Theming: https://primer.style/product/getting-started/react/theming/
- Empty states: https://primer.style/product/ui-patterns/empty-states/

### 11.7 启发式、指标、平台与标准

- NN/g 10 Usability Heuristics: https://www.nngroup.com/articles/ten-usability-heuristics/
- Google Web Vitals: https://web.dev/articles/vitals
- MDN prefers-reduced-motion: https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion
- MDN prefers-color-scheme: https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-color-scheme
- MDN overscroll-behavior: https://developer.mozilla.org/en-US/docs/Web/CSS/overscroll-behavior
- MDN env(): https://developer.mozilla.org/en-US/docs/Web/CSS/env
- MDN Viewport meta tag: https://developer.mozilla.org/en-US/docs/Web/HTML/Viewport_meta_tag
- MDN hover media feature: https://developer.mozilla.org/en-US/docs/Web/CSS/@media/hover
- MDN pointer media feature: https://developer.mozilla.org/en-US/docs/Web/CSS/@media/pointer
- W3C Media Queries Level 5: https://www.w3.org/TR/mediaqueries-5/
- ISO 9241-110:2020: https://www.iso.org/standard/75258.html
- ISO/IEC 25010:2023: https://www.iso.org/standard/35733.html · IEC Webstore: https://webstore.iec.ch/en/publication/90024

### 11.8 本仓参考

- 2026-12-10 评审简报（严重度定义与验收锚点）: [docs/reviews/audit-2026-12-10/BRIEF.md](../audit-2026-12-10/BRIEF.md)（§1 第 33–40 行；§0 第 25–31 行）
- 移动端手动检查清单: [docs/mobile-checklist.md](../../mobile-checklist.md)
- 仓库操作契约（前端表格原语约束）: [AGENTS.md](../../../AGENTS.md)
