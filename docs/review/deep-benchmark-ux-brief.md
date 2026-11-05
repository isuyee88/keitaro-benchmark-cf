# Brief · 深度对标 + 体验拓展（v2，替代 /docs/review/end-to-end-benchmark.md 的后续执行）

- 状态：**已定案**（2026-11-05 人工裁决：轨道 B2 = 集成现成 headless 库；参考站 = Keitaro）
- 参考站：Keitaro `11.1-beta.5` / build `11.2.0-beta.76-2026-03-20`（对"Canva"理解，见文末待确认）
- 本 brief 目标：在**不完全对标**的前提下（对标是基线，不是上限），把交互、布局、功能、数据闭环做深、做好用。
- 冲突判定：与设计规范冲突 → `待人工裁决`。
- 铁律：不臆测、不美化、覆盖不到写"未覆盖"；只收可复现问题；对标差异/不符合设计计划逐一提 GitHub issues。

---

## 1. 结合子分析与需求澄清

- 用户反馈映射的评审盲区（上一轮如实承认未覆盖）：
  1. 时间/日历下拉、关联链接未逐帧点开对照；
  2. 表格组件未评估排序/过滤/文字搜索/聚合；
  3. 颜色语义（ROI 红绿、趋势箭头）与对比度未审计；
  4. 未沿业务运营流程纵向对照；
  5. **无主题体系**（全仓硬编码 `bg-white`/`#212121`/`#2C2C2E`/`#F5F5F5`，无明暗/自定义/配色方案）——用户点名新增轨道 C。
- 隐含需求（讲出 6 成，追出 4 成）：用户要的**不是"更像 Keitaro"的零和加深，而是"更好用、更现代化、能支撑真实运营流程"**。基准站只是锚，目标是**超越**。
- 命中职能面：技术轴（前端表格架构/显示组件选型/主题系统、平台基建 120kB 门限）+ 业务轴（指标口径/UI 语义/运营流程/配色合规）。轨道 C 主题系统技术上归前端**主题架构**、业务上贴合运营配色偏好。
- 已明确差异（不得声称"已对齐"）：PA-3/PA-8/PA-10/PA-11（M6.5）未关闭 → 当前仅"部分对齐"。

## 2. 四问深清单（本 brief 的评审/设计起点）

**(1) 顶尖从业者会做哪些没被要求的事**
- 把表格当 BI 产品而非表单列表：多列排序、列固定(Pin)/拖换/密度(紧凑/舒适)、**可见行的 Σ 聚合尾行**、Σ 随筛选/分页联动。
- 交互状态以 **URL 为唯一真源**（刷新/分享可复现）；排序、筛选、搜索全入 queryKey。
- 条件格式**可访问**：ROI/profit 亏损红、盈利绿，但**不以色为唯一通道**，配 ▲▼ 箭头 + 数字方向；文字对比度 ≥4.5:1（WCAG AA），避开纯红/绿（色盲友好）。
- 数据量大时**虚拟滚动 + 服务端分页 + 服务端排序/过滤**，不做全量客户端排序。
- 六态全枚举（空/载/错/无权限/禁用/保存中/筛选后）逐帧截图与断言。
- **性能预算入库**：TTFB + 表格重渲染时间公开度量、设趋势基线，不靠断言。

**(2) 会从哪些原始材料入手（非我已整理材料）**
- **参考站实机录制**：每控件 idle→hover→focus→open→选择后→数据态的截图序列，存 vault 可回放，而非静态卡。
- **指标字典本身**：ROI/EPC/CR/approved vs confirmed revenue 的权威口径与换算，供业务对账。
- **真实运营流程脚本**：沿"看 Campaign ROI→钻 Source→查 Click log→调 Flow→验 Conversion"逐链路。
- **现成表格组件生态官方文档**（支持什么以文档为准）：TanStack Table / TanStack Virtual、MUI X Data Grid、AG Grid、Grid.js 等。
- **无障碍/设计规范**：WCAG 2.2、各 token 对比度实测。

**(3) 具体方法与工具**
- Playwright **行为捕获矩阵**：同 fixture，参考侧与我们侧逐帧截图，屏蔽动态数据，批量 pixel diff（每帧 ≤ 阈值）。
- **表组件选型矩阵**：按"过滤/多列排序/文字搜索/列 Pin·ReSize·拖换/虚拟滚动/a11y/主题化/体积"打分；**体积须实测**（对照我们 120kB entry 硬门限 & 懒加载预算），禁凭印象。
- axe（无 critical）+ **对比度断言自动化**（对每一 text-on-bg token 对跑比值）。
- 条件格式（红/绿/箭头）抽**纯函数**，穷举单测（profit/roi 边界、0、null、货币/百分比格式）。
- 参考截图 vault 入库，作审计轨迹 + 回归靶。

**(4) 除你我之外谁能证明正确**
- 逐帧截图 vault 的**自动 diff**（参考已录、我们回放）——结构性/像素级双证。
- 对**指标字典**的业务对账（同一 fixture 双侧比对，时区/货币差异书面解释）。
- **CI 自动化**：axe + 对比度 + 表格交互 spec + 性能基线，非人工断言。
- **组件厂商文档** 作为"该库支持 X"的出处。
- 真实用户任务会话（PA-10 10/10）+ `user-tasks.spec.ts` 断言。
- 独立 reviewer（隔空上下文 + vault）`VERDICT: APPROVED`，最多 3 轮。

## 3. 双轨范围

### 轨道 A · 深度逐帧对标（基线做深）
- A1 **时间/日历与下拉控件**：把 Create report 的 Calendar、各筛选下拉、弹层内下拉，逐帧点开对照（参考 vs 我们）——用户点名项。
- A2 **关联链接链路**：Clicks/Conversions log 与 Create report 间跳转、行级报表入口，逐动作截图对照。
- A3 **六态矩阵**：每页每控件的 空/载/错/无权限/禁用/保存中 + 筛选后，逐一截图 + 断言。
- A4 **业务运营流程**：纵向脚本化主干路径（Campaign ROI→Source→Click→Flow→Conversion），步数 ±0，URL 刷新可复现。
- 交付：**截图 vault 入库** + 每项差异提 Issue。

### 轨道 B · 体验拓展（比对标更深，用户要求）
- B1 **数据展示现代化**：Σ 聚合尾行、列 Pin/拖换/密度、鼠标悬停行/列高对比、空态/加载态更科学；数字显示分级（千分位/货币/百分比一致化）。
- B2 **表组件选型【已定案：集成现成 headless 库】**：评估 TanStack Table（+ Virtual）/ MUI X Data Grid / AG Grid 等以支持"直接筛选、反向多列排序、文字过滤/查找、虚拟滚动"。**决策 gate**：官方文档驱动的选型矩阵 + 实测体积（对照 120kB entry & 懒加载预算）+ ObjectList/ReportGrid 迁移成本；**结论以厂商文档为出处**，冲突写明妥协。
- B3 **颜色标注**：ROI/profit<0 红、≥0 绿；整行/整列数值加 ▲▼ 升降标识；**不以色为唯一通道**（配符号 + 对比度达标）。
- B4 **对比度优化**：表头加深（现状过浅）、行 hover/active 焦点态增高对比、文字/背景 token 全部测 ≥4.5:1；举一反三到所有数据表。
- 交付：每项能力 = 验收脚本（§5 指标一一对应），无脚本不成项。

### 轨道 C · 主题系统（明暗/自定义/配色，用户新增 2026-11-05）
用户明确要"有颜色配置方案"，而不只是浅色硬编码。现状：`AppShell.tsx` 等多处硬编码 `bg-white`/`bg-[#2C2C2E]`/`text-[#212121]`/`#F5F5F5`，无主题层。
- C1 **日夜切换**：顶栏太阳/月亮图标切换明/暗；支持**自动**（跟随系统 `prefers-color-scheme`）+ 手动覆盖；选择持久化（localStorage + D1 设置可回写）。明/暗两套 token 均过对比度门槛（§5）。
- C2 **主题自定义（Settings）**：用户可选"明→暗 / 对比度鲜艳或浅色"的样式档（如 `light`/`dark`/`high-contrast`/`soft` 等 presets），至少两档，成体系增扩。
- C3 **配色方案**：支持红/橙/绿配色系；集成**流行开源、适合数据图表密集控制面板**的现成配色方案（评估如 Palx/tailwindshades、Radix Colors、Chromatic、图表专用 palette 库）；选型矩阵 + 以文档为出处，禁凭印象。
- 架构约束：**把硬编码色值抽为 CSS 变量/token 层**（现有 `bg-[#…]`/`text-[#…]` 迁到语义 token，主题只换 token 不换组件）；条件格式（轨道 B3）红/绿须在明暗下都达标且不以色为唯一通道；120kB 门限照旧（配色库懒加载）。
- 交付：日夜切换 E2E + 主题档切换截图 + 对比度断言；配色方案评估矩阵 + 出处。

## 4. 里程碑链与判据

- M-B0：vault 与录像基线（轨道 A 基础设施）+ 现状六态快照。
- M-B1：**表组件选型定案**（决策 gate：矩阵/体积/迁移成本 → GO 或 自研增强）+ **配色方案选型定案**（轨道 C3 矩阵）——继续/调整/终止判据在此卡点。
- M-B2：B3+B4 条件格式与对比度落地（纯函数 + 单测 + a11y 断言）。
- M-B3：B2 所选方案的筛选/排序/搜索接入 + URL 状态统一。
- M-B4：**C 主题系统落地**（token 化 + 日夜切换 + 主题档 + 配色）+ 全量截图走明/暗两套对照。
- M-B5：回归门禁 + 独立评审 APPROVED。
- 假设清单：参考站可稳定复录；120kB 门限可放宽前须书面批准；VAE/D1 读性能支持所选交互；用户选择持久化表结构增补前先过数据库变更评审。

## 5. 验收与度量（缺一不可；新增为 PA 扩展门）

| 指标 | 方法/命令 | 阈值 |
|---|---|---|
| 逐帧对照 | vault 回放 + pixel diff（`npx playwright test e2e/parity/deep-*.spec.ts`） | 每帧 diff ≤ 阈值；结构性断言全过 |
| 表格筛选/反向排序/文字搜索 | 交互 spec（每能力 ≥3 分支） | 全过；刷新/分享可复现（URL 状态） |
| 聚合 Σ | 可见行合计与筛选/分页联动断言 | 与逐行数值一致 |
| 颜色语义 | 条件格式纯函数单测 + a11y（axe 无 critical）+ 色盲模拟 | 红/绿 + 符号双通道；无 critical |
| 对比度 | 逐 token 对比度断言脚本 | 文本 ≥4.5:1；大文本/UI ≥3:1；**明+暗两套**各测 |
| 日夜切换 | 太阳/月亮图标 E2E + localStorage/D1 持久化断言 + `prefers-color-scheme` 跟随 | 明↔暗切换即时生效；刷新后保持；自动/手动覆盖均可 |
| 主题档/配色 | 档位切换截图（明/暗/高对比）+ 配色方案套用断言 + 选型矩阵出处 | 每档对比度达标；配色库体积过 check:bundle 预算 |
| 性能 | TTFB + 表格重渲染测时（dev/prod） | 建立趋势基线；p95 进 benchmark-targets.md |
| 门禁 | typecheck / test / build / check:bundle / test:e2e | 全 exit 0；`check:bundle` 体积不退化（放宽须书面） |
| M6.5 验收 | PA-3/PA-8/PA-10/PA-11 | 全过才可称"已对齐" |

## 6. 已裁决（fork 关闭）

- **Fork B2（已裁决：集成现成 headless 库）**：不保留自研增强。选型矩阵 + 实测体积 + 迁移成本在 M-B1 关闸；未过 gate 可回退自研（判据写入决策纪录）。当前 42 测试文件/Playwright/bundle 是迁移时必须保住或书面豁免的资产。
- **参考站（已裁决：= Keitaro 参考）**：按既有离线基准推进，不做新对标实体。
- **轨道 C（新增需求，主题系统）**：日夜/自定义/配色方案并入 brief 为轨道 C；清单见 §3-C，验收见 §5，里程碑并入 M-B4。

## 7. 关联 Issue（现状）

- 已开：`#35 #36 #37 #39 #40 #41 #42 #43 #44 #45`（#38 撤案）。轨道 B 新发现将随验收新增 Issue（可检索、带标签、含复现/影响/验收）。
- M6.5 整体验收仍归 `#13`；未满足之前不宣称"已对齐"。

---

## 8. 参考站实机逐帧对标证据（MaxConv 2026-11-05，CDP 只读驱动）

> 数据来源：`tmp/parity-maxconv/{dom,shots}/`（Playwright connectOverCDP 只读驱动，不点 Create/Archive/Delete）。逐编辑每条给出证据文件与关键值；无法目验的标 `[未验证]` 并附验证方法。**铁律：以下全部是实测，非推断。**

### 8.1 页面级清单（walk-*.json：每页表头/工具按钮/输入框）

| 页面 | 列集要点 | 工具按钮 | 备注 |
|---|---|---|---|
| Flows | Flow/Visits/Clicks/Convs/Cost/Revenue/Profit/ROI/CTR/EPV | Refresh/Create/Edit/Report/Archive/**Duplicate**/Columns | 流量分组对象页 |
| Landers | Lander/Url/Visits/Clicks/CTR/Convs/Cost/Revenue/Profit/ROI/EPV | +**Replace Domain** | 双搜索框（ID/域名）+ daterange |
| Offers | Offer/Url/Affiliate Network/Offer Payout/Visits/…/EPC | +**Replace Domain** | `EPC` 列 |
| Traffic Sources | Traffic Source/ID/Visits/CPV/EPV/Cost/Suspicious%/Uniq%/Clicks/TTB Avg./Convs/Uniq Click%/Revenue/Profit/ROI/Update/Update Value | +Duplicate | 含 `TTB Avg.`/`Update` 运维列 |
| Affiliate Networks | Affiliate Network/ID/Workspace/Visits/…/Tags/Offer URL Suffix/EPC/Clicks | +Duplicate | 含 `Tags`/`Workspace` |
| Campaigns | 20 列（见 8.3） | Refresh/Create/Edit/Report/Archive/**Clear**/Columns | 最重的对象页 |
| Convs(Conversions) | Timestamp/Click ID/Transaction ID/Campaign/Revenue/Offer/Token 1-5/ISP/Affiliate Network/User ID/Email/… | Refresh/Export/**Upload**/**Delete**/Columns | 日志型，含 `Upload`/`Delete` |
| Postbacks | Timestamp/Click ID/Campaign/Offer/…/Payload/Status/Response | 仅 Refresh | 无 Create；上有 Summary 卡（Total/Success/Failed/Unposted） |
| Errors(Logs) | Timestamp/Message/Campaign/Url/IP/User-Agent/Referer | 仅 Refresh | 无 Create |
| Events | Event Time/Event Name/Visitor ID/…/25 列 | Refresh/Export/Columns | 最大列集 |
| Integrations | ID/Name/Workspace/Platform/Account/Postback URL/Last Updated/Action | Add Integration/Archive/Restore/Terminate | 独立管理页，含 Generate |
| B/W List | Black/White List/Category/Created/Action | Add New/Archive/Restore | **带货描述**（"place you manage list data…used in flow rules"） |
| Rules | Rule/Logical/Metrics/Action | Add New/Archive/Restore | demo 描述 |

- 规律：**所有指标对象页共享同一套工具条动词**（Refresh/Create-Add/Edit/Report/Archive/Columns），对象页几乎都支持 daterange + 全文搜索输入框 + `Refresh`；Catalog 型（Postbacks/Errors）只给 Refresh，无 Create——与我们"对象页工具条一致性"方向一致。
- 监控页（Events/Errors/Convs）都带 `Rows` 数与分页 `X / page`。

### 8.2 时间/日历组件（A1 实机证据）

- **触发形态**：单个 range 输入框，值 `YYYY-MM-DD HH:mm - YYYY-MM-DD HH:mm`（`campaigns-diag.json dateInputs[1]`：`2026-11-05 00:00 - 2026-11-05 23:59`，占位空、`mcui-input`）。下方另有 `Start date`/`End date` 两个单日输入（`dateInputs[2..3]`）。
- **展开日历**：双月并排 `Nov2026 / Dec2026`（`campaigns-daterange-calendar.json panels[0] cls=mcui-picker-dropdown-range…bottomRight`，664×382），**星期日为一周首日**（weekdays `Su,Mo,…,Sa,Su`），today 高亮。
- **快捷预设** 8 项：`Today / Yesterday / Last 3 days / Last 7 days / Last 14 days / Last 30 days / This month / Last month`。
- **显式确认**：底部 `Cancel / Apply` 双按钮。
- 设计参考挂账：**双月并排 + 8 预设 + 显式 Apply/Cancel + 输入可含时间** 应进入我们日历组件（现单体单月、预设少、无显式确认）。
- 输入定位说明：CDP 驱动下 `locator.filter({hasValue:…})` 会误中 readonly search 框，须用 JS 按 `value` 匹配日期。

### 8.3 Campaigns 表组件（B1/B3/B4 母版证据）

- **20 列、表宽 2100px、视口 1440px** ⇒ 必然横向滚动（`campaigns-diag.json rows[0] w=2100`）。列集含 `Suspicious % / Bots / Client Libraries / DataCenters / Moderators` 等反作弊列与 `CPV / EPV / CV / CPA`。
- 行高 38px；`tbody tr` 首行是零高 spacer（`h:0`），数据从 `nth(1)` 起 38px。
- **zebra**：`mcui-table-row … pl-even`（奇数/偶数带）。
- **行 hover**（`campaigns-row-log.json hover`）：`td` 背景 `rgb(253,247,220)`（琥珀/米色），**无 boxShadow**，行高亮落在单元格级。对比强度可观，但列应用一体全列高亮（非单列）。
- **列 resize**：非排序列 `th` 内带 `react-resizable-handle`（`sortableIcons[1..]`）⇒ **逐列可拖拽改宽**；排序列为 `mcui-table-column-sorters` + 上/下双箭头（`sorter-full`）⇒ 支持正/反排序列 UI。
- **Σ 聚合尾行 / sticky**：表尾合计行 `212 / 73.11% / $21.764 / $34.440 / 58.24% / $12.676 / 25 / … / $0.871`（`campaign-detail.json` bodySnippet；Revenue `$34.440`、ROI `58.24%`、Profit `$12.676`）。**胶合在表格底/滚动可见**——这就是 B1 要的"可见行 Σ 聚合尾行"的参考形态。
- **分页**：`1-20 of 597 items` + 页码 `1 2 3 ••• 30` + `20 / page`（`campaign-detail.json`）。**597 条服务端分页**。
- **筛选条**：`Text | All domains | All sources | All countries | Today: Active` ⇒ 全文框 + object 维度下拉 + 状态段（`campaign-detail.json` filterbar）。

### 8.4 颜色与排序语义（B3/B4 关键差异化证据）

- `cell-colors.json` 直方图：30 个非空 `td` 文本色**全部** `rgb(22,25,31)`，**无 ROI/Profit 红绿、无 ▼▲ 箭头、无负值染色**。⇒ 红/绿 ROI + ▲▼ 是我们**差异化优势，不是对齐缺口**（与 brief §3-B3 目标一致）。
- 表头 `rgb(82,100,169)`（indigo #5264A9）实底 + 白色 14px/500 文本（`tokens.json th`），`borderRadius 2px`。对比表头白字 on indigo 为强对比——反衬我们"表头过浅"是明确待改项。
- 悬停行琥珀 `rgb(253,247,220)` on 白底对比强；**我们须保持 or 超过**该 4.5:1（文本切换、行态含 `active`）。
- 排序 `f06/f07`：账户今天全 0（`SORT1/SORT2` 头 4 行均 `0.00%`），**升/降肉眼不可辨** ⇒ 排序行为 `[未验证]`。验证法：改非零 daterange 再点 ROI 两次，或断言 `mcui-table-column-sorter-up/down` 的 active class 翻转。

### 8.5 Nav / 工具条 / 空态

- 导航激活态 = indigo 文字 + indigo 下划线，无 pill（`tokens.json navActive` color `rgb(82,100,169)`）。
- 次级按钮（Columns/Refresh）ghost：indigo 文字 14px、`borderRadius 2px`、高 32（`tokens.json secondaryBtn`）。
- Offers/BWlist/Rules 等页在列下直接渲染 `No Data` 空态行（`walk-*.json bodyText` 尾部）。
- 字体：Roboto 400/500/700/900 全载。
- **行双击 f10**：双击行 `url` 仍为 `/app/campaigns`、`headings:[]` ⇒ MaxConv **无行双击下钻**（我们可做但非缺口的参考事实）。

### 8.6 取优点 → 应用映射（轨道挂账）

| 优点（实测） | 挂账轨道 | 我们的动作 |
|---|---|---|
| 双月并排 + 8 预设 + 显式 Cancel/Apply 的 range 日历 | A1 | 日历组件升级至同形态 |
| 逐列 resize handle + 正反排序列 UI | B1 | ReportGrid/OjbectList 加列宽拖拽 + 明确排序列图标态 |
| sticky Σ 聚合尾行（含 `58.24%` ROI/`$12.676` Profit） | B1 | 我们已有 Σ 基线须含 ROI/Profit 列、随筛选/分页联动 |
| 服务端分页 `597 > 20` | B1 | 维持服务端分页，别改全量客户端 |
| 全文框 + object 维度下拉 + 状态段筛选条 | B1 | 筛选条组件化（Text/维度/状态） |
| amber 高对比行 hover | B4 | 保持/超过 4.5:1 行态 |
| indigo 表头 + 白字（强对比） | B4 | 反衬我们"表头过浅"必须加深 |
| **无** ROI 红绿 + 无趋势箭头 | B3 | 差异化：我们做红/绿 + ▲▼，不以色为唯一通道 |
| 对象页统一动词工具条（Refresh/Create/Edit/Report/Archive/Columns） | B1 | 校验我们对象页工具条动词一致性 |
| 监控页统一 Export/分页 | B1 | 校验 Events/Convs 一致性 |

---

## 9. Keitaro v11 实机逐帧对标证据（demo.keitaro.io 2026-11-05，CDP 只读驱动）

> 数据来源：`tmp/parity-keitaro/{dom,shots}/`（Playwright connectOverCDP 只读；登录页凭据为官方 demo 预填，仅提交 Enter）。25 张帧 + 24 份 DOM 清单。**全部实测。**

### 9.1 站点结构与导航

- 侧栏 25 项分组：Dashboard / Campaigns / Landing Pages / Affiliate Networks / Offers / Traffic Sources / **Reports 组**（Create report、Clicks log、Conversions log、Exported reports、B&W Lists）/ **Trends** / Domains / Users / **Settings 组**（Main、Bot lists、System、Privacy、Branding）/ **Maintenance 组**（Custom metrics、Conversion types、Geo DBs、Geo profiles、Logs、Archive）/ Integrations（`dashboard.json navLinks`）。
- 顶栏深色 `#2C2C2E` + 绿 logo + 全局 Search + 帮助/通知铃/头像；侧栏白底、激活项浅灰 pill `#F5F5F5` 圆角 6px（`tokens.json navActive`）。
- 全局动作：New（通用创建）、Postback URL、Maintenance（**Import conversions / Simulate traffic / Delete statistics**）、Status。
- 上下文 onboarding：Campaigns/Domains/Custom metrics/Conversion types 页头均有 **"How to work with X?"** 帮助链接。

### 9.2 决定性发现：URL 即全量 grid 状态

每个列表页 URL `?s=~(...)` 携带**完整可分享状态**（walk-log.json 各 frame url）：
- `sort`（列+方向）、`filters`、`columns`（**~100 个列的可见性映射**，含 `profitability` 恒为首列）、`resized_columns`、`range`（`interval 'today` + `timezone 'UTC'`）、`filter_builder`、`grouping`、`limit`（25/50/100）、`offset`。
- Clicks log 默认 `interval '1_month_ago'` limit 25；Conversions log 默认 `1_month_ago` limit 50（对 #41 的参考事实）。
- 对比：我们 ObjectList 已持久化 q/state/group/source/network/page/size/sort/order，但 **range 固定 `useState("24h")` 不进 URL**（ObjectList.tsx:200 刷新丢失）；列显隐/序/宽走 localStorage（跨设备不可分享，设计取舍需记录）。

### 9.3 关键能力证据

| 能力 | Keitaro 实证 | 我们的差距 |
|---|---|---|
| **Σ 聚合尾行** | Campaigns 网格底部合计行 `5 / 0 / 0 / 0.00% / $0.00 / $0.0000`（walk-campaigns.png） | ObjectList/ReportGrid 均无 totals（grep 无） |
| **Profitability 列** | 全部对象页 columns 映射首列恒 `profitability~1`（walk-log.json）——盈利率着色列 | B3 未落地 |
| **Custom metrics Highlighting** | custom_metrics 表列：ID/Name/**Formula**/Format/Decimals/**Highlighting**（walk-custom_metrics.json）——每指标可配高亮规则 | custom-metrics.ts 无 highlight |
| **Conversion types 状态机** | 列：Name/Parameter values/Include in conversions/Include in revenue/Send postback to TS/Offer capacity/**Next statuses**；类型 Sale/Lead/Rejected/Trash/Registration（walk-conversion_types.json） | 我们编辑器无 next_status 图 |
| **Domains 健康监控** | 列：Status(OK 绿字)/**next_check_at/error_description/error_solution**/Registrar/DNS Provider/Features 徽章(HTTPS Only/Dashboard)/SSL redirect/Cloudflare proxy（walk-domains.png+URL state） | 我们 domains 仅 active/paused 静态枚举 |
| **Dashboard 对比区间** | dashboard.json inputs：**两组** range 控件（hidden ISO+date+select+number ×2）= 主区间+对比区间 | 单 range select |
| **Trends 页** | Months/Weekdays/Days/Hours 四粒度 tab（walk-trends.json） | 已有 reports/trends（对齐） |
| **列拖拽把手** | 表头 ⠿ 六点把手（walk-campaigns.png） | 已有 DragHandle（#4 已关） |
| **分页/导出** | 底部 ‹ › + 页大小 25/100 + `1 - 2 of 2` + **Export ▾ 分裂按钮** | 已有 Export 分裂按钮（#24） |
| **Users** | 列：Username/Role/Language/Time zone/**API keys** | 单管理员（◪ #6 在案） |

### 9.4 视觉 token（tokens.json，Campaigns 页实测）

- 主按钮绿 `rgb(101,195,103)` 白字、radius 6px；正文 `rgb(51,51,51)`；td 行高 ~49px（比 MaxConv 38px 更宽松）；字体 Roboto。
- 表头白底灰字（`th` 未取到实色——v11 用 div 网格，原生 `<th>` 不存在）；排序/拖拽把手在表头内联。
- KPI tile 配色：Clicks `#417DDC` / UC `#8B53E5` / Conv `#E24B71` / Cost `#E5BE00` / Revenue `#DE6100` / Profit `#0EB0A8` / ROI `#22A4D4`——与我们 KpiCards 完全一致（基准即它）。

### 9.5 覆盖缺口（如实标注）

- Reports「Create report」页分组芯片已录（Source/Flow/GEO/Connection/Device/IP），但下拉展开帧 `k20-reports-dropdown-0.png` 内容空白（点击触发导航）——**报告页下拉交互 [未覆盖]**，补录方法：直接 goto `#!/reports/build` 后点分组芯片。
- Campaigns 排序/行 hover/行点击交互步因 v11 非 `<table>` DOM（div 网格）而超时未截——**交互帧 [未覆盖]**，补录方法：以 `[class*=row]` 网格选择器重试。
- Dashboard 日期控件未点开（daterange-target 未命中预设文案）——**日历帧 [未覆盖]**，补录方法：点击 `2026-11-03 – 2026-11-03` 输入框。

### 9.6 三方差异 → Issue 挂账（2026-11-05 开单）

| # | 差异点 | 参考证据 | 严重级 |
|---|---|---|---|
| N1 | Σ 聚合尾行缺失 | Keitaro footer + MaxConv sticky Σ | p2 |
| N2 | 对象列表 range 不进 URL（刷新丢失） | Keitaro `?s=` 含 interval+timezone | p2 |
| N3 | 自定义指标无 Highlighting（条件格式可配置化） | Keitaro custom_metrics 列 | p2 |
| N4 | Conversion types 无状态机（Next statuses 等） | Keitaro conversion_types 列集 | p2 |
| N5 | Domains 无健康监控字段 | Keitaro domains 列集 | p2 |
| N6 | Dashboard 无对比区间 | Keitaro 两组 range 控件 | debt |
| N7 | 无上下文 onboarding 链接 | Keitaro "How to work with X?" | debt |
| N8 | 日历组件无双月/预设/显式确认 | MaxConv 双月+8 预设+Apply/Cancel | p2 |
| N9 | B3 红绿 ROI+▲▼ / B4 对比度（表头/hover） | MaxConv 无红绿（差异化）；Keitaro profitability 列；MaxConv indigo 表头+amber hover | p1 |

查重处置：Clicks/Conversions log 默认区间证据 → 追评 #41；Users Role/API keys → 追评 #6；其余未与 #35–#45 重叠。

---
*本 brief 替代上一轮 `docs/review/end-to-end-benchmark.md` 作为后续执行依据；其六项交付物仍有效（作为基线），全部对标结论继续适用。§8 为 2026-11-05 MaxConv 实机逐帧证据，§9 为 Keitaro v11 实机逐帧证据，暂存档于 tmp/（gitignored），正式结论按 §5 迁入 vault。*

---

## §10 配色系选型矩阵（#59，M-B1 gate，2026-11-05）

Issue #59 要求对开源数据面板色系做选型（候选：Radix Colors / Open Color / Tailwind 色板 / Datawrapper 图表色板），评分维度六项，结论以官方文档为出处。四源官方材料核录如下。

### 10.1 候选核查（官方文档出处）

| 维度 | Radix Colors（radix-ui.com/colors） | Open Color（yeun.github.io/open-color，v1.9.1） | Tailwind v4 色板（栈内既有） | Datawrapper 色指南（blog.datawrapper.de/colorguide） |
|---|---|---|---|---|
| 色阶完整性 | 26 hue × 12 步 + alpha 变体 + global 变体 | 13 hue × 10 步（0–9） | 22 hue × 11 步（50–950） | 无色阶（工具/原则目录，非 token 体系） |
| 明暗双主题 | ✅ 内建：容器加类即切，官方“Dark mode Just Works” | ❌ 无暗色机制（仅原始步阶） | ✅ `dark:` 变体（本仓 #57 已绑 `data-theme`） | n/a |
| 无障碍保证 | ✅ 官方声明：文本色对相应背景**保证达标**（APCA 算法，P3 色域） | ❌ 无任何对比度声明 | ❌ 步阶无语义角色、无保证 | ✅ 色盲模拟器内建 + 色盲三篇系列 |
| 图表专用 guidance | ❌ UI 导向，无图表章节 | ❌ 无 | ❌ 无 | ✅✅ categorical ≤7、灰为数据可视化最重要色、categorical vs gradient 二分 |
| 体积 | 新依赖（CSS 变量包按 hue 计 KB 级） | 新依赖 | 0（已在栈） | n/a |
| 文档质量 | ✅ 12 步逐档角色注释（1–2 背景/3–5 交互/6–8 边框/9–10 实底/11–12 文本） | △ 纯色卡，无角色注释 | ✅ | ✅ |

### 10.2 选型结论（含妥协）

**采纳（方法论，非依赖）：**
1. **Radix 的 step-role 分层 + 对比度保证模型**——作为语义 token 层（#56 已建 26 token × 4 主题档）的方法论对标与新增取值的校验框架。本项目以 WCAG 4.5:1（文本）/3:1（图形）断言脚本化替代其 APCA 目标（断言见 `conditional-format.test.ts` / `chart-palette.test.ts`，WCAG 阈值比 APCA 更严于小字号场景，可接受）。
2. **Datawrapper 图表用色原则**——7 序列 categorical 上限（KPI 7 色恰好贴线）、tick 文本 ≥4.5、网格装饰化（低对比）。
3. **Keitaro v11 实测 7 序列（§9.4）作为 light 图表色板**——「与基线一致性不得退化」由字面量相等断言锁定（`chart-palette.test.ts`），非主观对照。

**妥协（写明代价）：**
- **不引入 `@radix-ui/colors` 运行时依赖**：① 与 Tailwind v4 `--color-*` 命名空间构成双 CSS 变量体系，覆盖顺序将成为长期维护负担；② entry gzip 已贴 120 kB 门限（check:bundle 硬门）；③ Radix 12 步角色模型在我们 4 档主题（含 soft/dark-hc 两个非 Radix 档）上无法直接套用，仍需自维护映射。代价：失去其 alpha 变体与 P3 色域，换取零依赖与单一 token 体系。
- **Open Color 落选**：无对比度保证、无暗色机制、无图表 guidance——六维度中三项空缺，引入无增益。
- **light 主题图表 chrome（网格 #EEEEEE / 轴线 #E0E0E0）基线冻结豁免**：轴线对白底仅 ~1.3:1，低于 3:1 图形门；但 light 档为 Keitaro 视觉 parity 冻结区（41/41），改值即退化对标基线。处置：仅 dark/dark-hc 档（无 parity 约束）按 3:1/4.5:1 设计并断言；light 档值以字面量相等断言防回归。若后续 parity 解冻可再达标化。
- **light accent/link 达标化调整**（不在 parity 冻结范围：`--tc-accent` #22a4d4→#1d94c4 图形门 2.87→3.45；`--tc-link` #1e88e5→#1565c0 文本门 3.47→5.74）：#59 全检硬门要求，代价为链接/焦点色观感略深。

### 10.3 实施落点（与代码对照）

| #59 范围项 | 落点 |
|---|---|
| 图表色板 token 化 | `web/src/lib/chart-palette.ts`（TS 真源；recharts SVG 属性不支持 `var()`，故不走 CSS token）+ `KpiCards/DashboardChart/DimensionChart/TimeSeriesChart` 经 `useChartTheme()` 运行时取值 |
| 语义散色收编 | 16 文件 24 处调色板类（text-red-700/600、text-amber-700、bg-red-50/border-red-200 面板、健康徽章实底点）→ 语义 token；#58 的 `--color-red-50/-200/-700/-amber-700` 迁移性 override 删除（死代码） |
| `--tc-success` 悬空修复 | 5 处引用（AppShell OK 按钮/GeoDbs/StatusModal/PostbackModal/PrivacySettings）原引用未定义 token，#59 补定义（=primary #65c367） |
| accent 可切换 ≥3 套 | `theme.ts`（tc-accent 存储 + ACCENT_VALUES 真源）+ `styles.css [data-accent]` 块 + Appearance 页 Accent 段（蓝/绿/紫）+ index.html 首帧脚本 |
| 断言脚本化 | `chart-palette.test.ts`（基线相等 + 图形门 + tick 门 + chrome）+ `conditional-format.test.ts`（danger 面板/warning/徽章/accent 三系全档） |