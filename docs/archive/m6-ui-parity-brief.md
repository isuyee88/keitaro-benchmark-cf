# M6 Brief：Keitaro 后台「功能 + 页面布局」100% 对齐（深版）

> 📦 **已归档**：历史快照，保留原文与当时证据，不再维护、不再作为当前事实来源。归档策略与旧→新映射见 [archive/README.md](README.md)。

> 文档类型：**需求 Brief**（不是实施计划，不锁定技术方案）
> 版本：v1.0 · 2026-11-04 · 状态：待用户确认
> 来源：重写用户 2026-11-04 需求「后台页面与对标对象完全对不上，先 100% 对齐功能和布局，再逐步优化；按业务逻辑、外观布局与交互逻辑两条线派子代理；每个功能做深版四问」。

---

## 0. 需求重写（原文 → 规范化）

| 用户原话 | 规范化需求 |
|---|---|
| 「页面设计跟对标对象完全对不上号，交互逻辑、页面布局都对不上」 | R1：以冻结版 Keitaro 后台为**唯一**视觉与交互基准，逐页建立差距清单；不得以“我们的设计更好”为由偏离。 |
| 「百分之百先对齐功能和页面布局，后面再逐步优化」 | R2：本轮只交付**功能等价 + 布局/交互等价**；性能、SSR、视觉美化、组件抽象优化全部后置。 |
| 「安排子代理：1 业务逻辑；2 外观布局和交互逻辑」 | R3：两条工作流并行，各自产出可验收工件（矩阵、卡片、脚本），不是口头建议。 |
| 「每一个功能都要再深入挖掘，做对标」 | R4：每个页面/功能必须有 **Parity Card**；深度 = 状态机、字段、边界、口径、权限、失败态、证据链，不是增加页面数量。 |
| 「四问的更深版本，不是更大版本」 | R5：每个功能回答四问（见 §9），并给出本功能的原始证据，不允许只引用二手 recon 文档。 |
| 「修改我的题目或需求，使其完全符合上述要求」 | R6：本 Brief 即重写后的需求；P0/P1/P2 范围、验收口径、子代理交付物全部显式化。 |

**“深”与“大”的定义（本里程碑的硬约束）**

- **深**：同一功能挖到「谁在什么条件下做什么 → 系统状态如何变化 → 失败/空/权限/并发如何表现 → 数字口径是什么 → 用什么证据证明」。
- **大**：新增更多页面/模块但每页只做皮毛。**本轮禁止用“大”冒充“深”**；范围表之外的模块一律不接。
- 判定：一张 Parity Card 若缺少 §8 的任一必填项，视为未完成，不得进入开发。

---

## 1. 一句话目标

在冻结的 Keitaro 参考版本上，把 P0+P1 范围内的每一个后台页面做到：**同样的信息架构、同样的区域布局、同样的控件与字段、同样的操作步数与状态反馈、同样的业务结果**；并由独立评审与用户任务脚本双重证明，而不是由实现者自证。

---

## 2. 问题陈述（有证据，不泛化）

当前实现是“通用 Tailwind 管理台”，不是 Keitaro 的信息架构。已核对的差异：

| 区域 | Keitaro 实测 | 我们现状 | 证据 |
|---|---|---|---|
| 全局框架 | 深色顶栏 **44px**（全宽）：汉堡菜单 + 品牌 + 居中全局搜索 + 帮助/通知/账户；其下浅色 **240px** 图标导航；内容白底、左留白 16px | 顶栏在内容区内部、白色、56px、无全局搜索/通知/账户；侧栏纯文字分组（概览/报表/对象/系统），从 y=0 开始 | `keitaro-shots/dashboard.png`；`web/src/components/AppShell.tsx:13-37,66-124` |
| 导航层级 | Dashboard / Campaigns / Landing Pages / Affiliate Networks / Offers / Traffic Sources / Reports（可展开）/ Trends / Domains / Users / Settings（可展开）/ Maintenance（可展开）/ Integrations | 分组与顺序均不同；Reports 子项平铺为 4 条；无 Landing Pages / Users / Maintenance / Integrations 入口 | 同上 vs `router.tsx:98-118` |
| Dashboard | 7 张高饱和 KPI 色块（Clicks / UC / Conv. / Cost / Revenue / Profit / ROI）+ 24h 曲线 + Campaign/Landing 两个统计表（带合计行） | 6 张中性描边卡片 + 单维度柱图 + 明细表；无 Cost/Profit/ROI；无 24h 曲线 | `keitaro-shots/dashboard.png` vs `web/src/pages/Dashboard.tsx:29-100` |
| Campaign 编辑器 | 顶部整行名称输入 + 保存状态 + Log/更多菜单；General/Tracking/Integrations/Parameters/S2S postbacks/Notes 标签页；左 399px 表单 / 右 640px Flow 列表；S2S postbacks 是**内联面板不是弹窗**；绿色主按钮 | 通用实体表单页，无标签页、无双栏、无 Flow 内嵌面板、无保存状态 | `keitaro-shots/campaign-general-edit.png`、`campaign-postback-modal.png` vs `web/src/pages/EntityEditor.tsx` |
| Click log | 标题 + Filters 按钮 + Today 下拉 + 刷新 + 齿轮；默认 20 列/68 列可开关、可拖拽/排序/调宽；行高 36；底部每页 25/100 + 区间 + Export | 自研网格，工具栏/列设置/分页/导出位置与形态不同 | `keitaro-shots/reports-clicks-log.png` vs `web/src/pages/ClickLog.tsx` |
| 视觉语言 | 深色顶栏、绿色品牌色、彩色 KPI、紧凑表格、图标化导航 | 中性 slate 色、无品牌色、卡片化、行高更松 | 截图 vs `web/src/styles.css`、各页面 className |

> 以上是**结构性差异**，不是“再美化一下”能解决的；结论：**页面壳、导航、页面模板需要重写**，数据层与 API 可复用。

### 2.1 业务侧已核实的前置缺口（阻断「功能 100%」）

以下不是 UI 问题，但会让“功能对齐”名不副实；均已在代码中核实：

| # | 事实 | 证据 | 影响 |
|---|---|---|---|
| F1 | 运行时没有跟踪链接/token 签发入口；`clickId` 直接取自 token 载荷，同一链接复用会重复 | 原 `src/routes/click.ts:45,72-73`；`docs/m2-plan.md:124` 要求“每击动态生成” | **已修复（2026-11-04）**：点击每击生成 UUID；出站 token 作为 `subid`；新增 `POST /api/admin/tracking-links` 与 campaign 编辑器签发 UI；单测覆盖同链两击不同 clickId。云端冒烟待部署验证 |
| F2 | 点击写入时 `sourceId` 恒为空串 | 原 `src/routes/click.ts:77`；`src/lib/ae.ts` 写 b5 | **已修复（2026-11-04）**：`source_id` / `source` / `utm_source` → AE b5，限长 128；单测覆盖优先级与写入。云端冒烟待部署验证 |
| F3 | 点击链路不读取 Flow/Landing，只按 token 的 offer 直接 302 | `src/routes/click.ts:52-55,100`；`flows` 表不参与决策；`LANDING_PAGE_CACHE` 预留未用 | Flow 轮换/过滤器/拆分测试、Landing 展示均无运行语义，页面只能是空壳 |
| F4 | 维度报表只有 clicks/uniques，转化/收入/成本仅全局汇总 | `src/lib/report.ts:54-67,102-110,114-126`；`web/src/pages/Dashboard.tsx:56-62` | 无法回答“哪个 campaign/offer 赚钱”，Dashboard/Trends 无法对齐 Keitaro 指标 |
| F5 | 转化模型过窄：两状态桶、无货币、无成本、`is_unique` 从不写入，收入硬编码 `$` | `src/lib/conversion.ts:5-12`；`migrations/0002_conversions.sql`；`Dashboard.tsx:60` | Revenue/Payout/Cost/ROI/EPC 口径无法对齐 |
| F6 | 单管理员账号，无 users/角色/Campaign ACL/API key | `src/routes/auth.ts`、`src/lib/auth.ts` | Users 页面与“按权限看报表”无法实现 |
| F7 | Click log 13 列/3 过滤、前端本地排序与服务端固定排序冲突；Settings/Maintenance/Integrations 无业务页面 | `src/lib/clicks.ts:63-83`；`ClickLog.tsx:62-73,130-146`；`Settings.tsx` | 排障、对账、运维、集成入口无法对齐 |

**结论**：若只重写 UI 而不补 F1–F7，只能称为「界面结构与布局对齐」，**不能称为「功能 100% 对齐」**。本 Brief 要求两者都做，但允许 UI 与业务闭环并行推进（见 §6.4、§12）。

### 2.2 UI 侧已核实差距（截图实测 + 代码对照）

| 区域 | Keitaro 实测（1280×720，M6.0 复核） | 我们现状 | 差距等级 |
|---|---|---|---|
| 全局壳 | 全宽 44px 深色顶栏（`#2C2C2E`）+ 居中搜索 **384×32** + 帮助/铃铛/头像；其下 **240px** 浅色侧栏，13 个一级项、24px 图标、3 个可展开二级树、`#F5F5F5` 激活块（223×40） | `AppShell` 是侧栏品牌 + 内容区白 header 56px；4 个文字分组、无图标/二级树/搜索/账户 | P0 |
| Dashboard | 7 块纯色 KPI（Clicks/UC/Conv./Cost/Revenue/Profit/ROI）+ 24h 双轴图 + Campaign/Landing/Offer/Source 面板 + Recent Clicks | 6 张白底卡 + 单维度柱图 + 4 列表；无 Cost/Profit/ROI/时间序列/Recent Clicks | P0 |
| Campaign 编辑器 | 页头名称 + `Saved a year ago` + **5 个 tab**（General/Tracking/Parameters/S2S postbacks/Notes，无 Integrations）+ 左 400/右 640 两栏 + Flow 行（Filters/Timetable/权重）+ 内联 S2S postbacks | 4 字段扁平表单，`max-w-2xl`，无 tab/两栏/Flow/保存状态 | P0 |
| 列表模板 | 工具栏（Create/搜索/文档）+ 状态/分组/时间筛选 + checkbox + 统计列 + 表底合计 + 25/100 分页 + 右下 Export + 整行点击 | 标题 + 新建 + 普通表格；无统计/筛选/批量/分页/导出；仅第一列可点 | P0 |
| Click log | Filters/Today/刷新/齿轮 + 68 列（默认 20）+ 服务端排序 + 分页 + 表底 + Export | 13 列、3 个过滤、顶部导出、加载更多、客户端排序 | P0 |
| Trends | Months/Weekdays/Days/Hours 四段式 + 双轴图 + 9 个度量表 + 分页/Export | 时间范围/桶下拉 + 单折线图；无表格/度量/导出 | P0 |
| Settings | 9 个二级页（Main/System/Privacy/...）+ 左标签右输入 + 右上 Save + Global aliases 38 槽位 | 只读诊断卡；无表单/保存/二级页 | P0 |
| 对象编辑器 | Offer/Landing/Source/Network/Domain/User/Flow 均为 **800px 居中弹层**（黑名单 500px），带 tabs/分段控件 | 独立整页通用表单 | P0（交互形态不同） |
| 缺失页面 | Maintenance（7 入口，Status 为 800px 弹层）、Users、Integrations、Domains 运维字段 | 无路由/无导航/字段极简 | P0/P1 |
| 视觉 token | 主按钮绿 `#65C367`、链接蓝 `#1E88E5`、表头 `#FAFAFA`、边框 `#E0E0E0`、标题 28px/500、内容左留白 16px、输入高 36.8px、表格行高 36px | slate 单色、黑色主按钮、标题 24px、留白 24px、卡片圆角 12px | P0 |

> 已对齐或接近的点：表格行高 36px、CreateReport/Trends 有 URL 状态；侧栏宽度旧值 240 vs 239 已按实测修正为 **240**。其余按上表重做。

### 2.3 证据缺口（M6.0 状态）

| 问题 | M6.0 状态 |
|---|---|
| `offers-list.png`、`landings-list.png` 内容区全空 | 已重拍（demo 可能仍为空态） |
| `traffic-source-editor.png` 与 `traffic-sources-list.png` 文件相同 | 已重拍真实 Source 弹层 |
| `campaign-postback-modal.png` 实际是左栏内联面板，不是弹窗 | 已确认，按内联 tab 实现 |
| `maintenance-status.png` 是带遮罩的居中浮层，但 txt 记录 URL 为 `#!/settings/main` | 已确认 **Status = 800px 弹层** |
| 无参考图：Create report、Conversion log、Login、独立 Flow、Exported reports、Black and White Lists | 已补拍，见 `docs/parity/reference-baseline.md` |
| 无状态证据：loading/error/toast/未保存提示/删除确认样式 | **仍缺**；不阻塞 M6.1，但 M6.5 前必须在自建 staging 数据上补 |

**结论（更新）**：P0 的布局/控件基线已建立，M6.1 可开工；六态与存量编辑态仍是“100%”声明的未闭环项，列入 M6.5 前置。

> 完整底稿已于 2026-11-12 由 `docs/platform-capability-parity-plan-2026-11-12.md` 取代（旧 business/ui gap 底稿删除）。原文：两份底稿是 §2 的证据来源，实施时逐条转成 Parity Card。



---

## 3. 目标与非目标

### 3.1 目标

- G1：P0 范围内每个页面达到 §11 的全部验收指标。
- G2：P1 范围（Keitaro 后台完整可用面）在同一口径下清零差距。
- G3：每个功能有一张可追溯的 Parity Card，证据来自**实时参考系统**而非二手笔记。
- G4：交互可用键盘完成主路径；控制台 error=0；关键页 axe 无 critical。
- G5：业务数字与参考系统在同一份 fixture 下口径一致（时区、唯一、收入、成本、ROI）。
- G6：交付后，用户不看文档也能完成 10 条标准任务（§11 PA-10）。

### 3.2 非目标（本轮明确不做）

- 不复制 Keitaro 的商标、Logo、图标资产、文案原文；用等价占位与自有品牌。
- 不做 SSR、不做性能重构、不做组件库重写；只保留现有质量门禁不退步。
- 不实现与 Cloudflare 架构冲突的能力：PHP 落地页、服务器磁盘/CPU 面板、Keitaro 自更新/上传安装包。
- 不做移动端像素级适配；桌面优先（1280×720、1440×900 两档），最低可用宽度 1024。
- 不扩展到参考后台不存在的“自创功能”。自创功能只能进 backlog，不能进本轮 UI。

---

## 4. 对标基准与冻结协议

### 4.1 基准

- 系统：Keitaro demo 后台（`https://demo.keitaro.io/admin/`）。
- 版本：recon 实测 `11.1-beta.5`，Build `11.2.0-beta.76-2026-03-20-00:41:03`（见 `docs/keitaro-recon-settings.md`）。
- **M6.0 参考冻结已完成（2026-11-04）**：`docs/parity/reference-baseline.md`（路由/页面/弹层/缺失证据）+ `docs/parity/ui-tokens.md`（computed 几何/色彩/控件）；原始截图/DOM/HAR 在 `tmp/parity-baseline/`（gitignored）。六态/存量编辑态证据延至 M6.5。
- 现有二手材料：`keitaro-shots/`（2026-11-03 截图）与 `docs/keitaro-recon-settings.md`。
- **优先级**：实时参考系统 > M6.0 DOM/样式/HAR > 旧截图 > 旧 recon 笔记。旧材料只用于定位，不作为实现依据。

### 4.2 冻结与漂移

- M6.0 抓取已完成：参考版本、抓取时间、路由清单、截图/DOM/HAR 位置记录在 `docs/parity/reference-baseline.md`；token 记录在 `docs/parity/ui-tokens.md`。
- 实现期间参考系统若升级：**不跟随**；记录差异，等本轮验收后再评估。
- 所有截图/抓取物只存测试用 fixture，不入生产包、不提交含 PII 的数据。HAR 含 demo 登录 query，**禁止入库**。

### 4.3 抓取协议（每个页面必做）

1. 路由与导航：从侧栏逐项点击，记录 URL/hash、菜单层级、展开状态、面包屑。
2. DOM 与几何：记录主要区域 bounding box、侧栏/顶栏尺寸、表格行高、间距、断点。
3. 计算样式：取背景色、文字色、字号、字重、边框、圆角、阴影、KPI 色板（取色值，不靠肉眼）。
4. 控件清单：按钮、下拉、输入、复选、标签页、分页、列设置、导出、弹窗、确认框。
5. 状态矩阵：默认/加载/空/错误/无权限/禁用/校验失败/保存中/保存成功。
6. 交互录制：主路径的点击序列、网络请求（HAR）、URL 状态变化。
7. 可访问性树与键盘路径：Tab 顺序、焦点样式、可读名称。
8. 视口：1280×720 与 1440×900 各一张全页截图（含动态数据遮罩说明）。

---

## 5. 范围矩阵（P0 / P1 / P2）

> 最终“100% 对齐”= **P0 + P1 全部通过**。P2 为明确不做或映射替代，必须在验收报告中逐条列出理由，禁止静默省略。

### 5.1 P0（第一批交付，日常运营主路径）

| # | 页面/功能 | 参考路由/入口 | 关键交付 |
|---|---|---|---|
| P0-1 | 全局框架 + 登录 | 所有页面 / login | 深色顶栏、全局搜索、图标侧栏、可展开分组、账户菜单 |
| P0-2 | Dashboard | `#!/dashboard` | KPI 色块条、时间/对象选择、24h 曲线、Campaign/Landing 统计表 |
| P0-3 | Campaigns 列表 | `#!/campaigns` | 统计列、状态/分组/来源过滤、时间区间、批量操作、行内报表 |
| P0-4 | Campaign 编辑器 | `#!/campaigns/{id}` | General/Tracking/S2S postbacks/Notes 标签页、保存状态、双栏 Flow 面板 |
| P0-5 | Flow 编辑 | Campaign 内 | 流程行、过滤器、Landing/Offer 分配、权重、启停、删除 |
| P0-6 | Offers 列表/编辑 | `#!/offers` | 统计列、状态、URL、payout、货币、国家、分组 |
| P0-7 | Landing Pages 列表/编辑 | `#!/landings` | 统计列、URL、类型、分组、预览入口 |
| P0-8 | Traffic Sources 列表/编辑 | `#!/sources` | 统计列、参数模板、成本模型、postback 设置 |
| P0-9 | Affiliate Networks 列表/编辑 | `#!/networks` | 列表、postback、状态、offer 关联 |
| P0-10 | Domains 列表/编辑 | `#!/domains` | 域名、默认 campaign、状态、错误说明、SSL 状态映射 |
| P0-11 | Create report | `#!/reports/create` | 维度×度量构建器、分组、过滤器、保存/导出 |
| P0-12 | Clicks log | `#!/clicks/log` | 列拖拽/排序/调宽/显隐、Filters、时间、分页、Export |
| P0-13 | Conversions log | `#!/conversions/log` | 同网格规范、状态/收入列、过滤、导出 |
| P0-14 | Trends | `#!/trends` | 时间维度切换、度量选择、表格/图表、导出 |
| P0-15 | Settings 核心 | `#!/settings/*` | Main、System（可映射子集）、Postback URL、Custom metrics、Conversion types |
| P0-16 | Maintenance 核心 | `#!/maintenance/*` | Status（映射 CF 指标）、Logs（审计/运行日志） |

### 5.2 P1（完整后台面，P0 后同口径交付）

| # | 页面/功能 | 说明 |
|---|---|---|
| P1-1 | Campaign Integrations / Parameters 标签页 | 参数、占位符、集成配置 |
| P1-2 | Reports：Exported reports / Black and White Lists | 导出任务与黑白名单 |
| P1-3 | Users | 用户列表、角色、权限、状态 |
| P1-4 | Settings：Bot lists / Privacy / Branding / Geo DBs | 能映射的映射，不能映射的给替代说明 |
| P1-5 | Maintenance：Archive / Import conversions / Simulate traffic / Delete statistics | 危险操作必须二次确认 + 审计 |
| P1-6 | Integrations | Facebook / Google Ads / TikTok 的账户连接与成本/转化同步入口 |

### 5.3 P2（本轮不做，验收报告逐条说明）

| 项 | 处理 |
|---|---|
| PHP in local landing pages | 不适用：Cloudflare 运行时无 PHP；UI 不出现该开关 |
| Keitaro 版本升级/上传安装包 | 不适用：平台托管升级；状态页显示我们的版本与部署信息 |
| 磁盘/CPU/RAM/MySQL/ClickHouse 面板 | 映射为 Workers/D1/AE/KV 的可观测指标；不伪造同类数值 |
| Geo profiles / Geo DBs 的底层管理 | 若无法提供同等数据源，页面标注“由 Cloudflare 地理头提供”，不放假入口 |
| MCP / 第三方开发者扩展 | 移入 backlog |

---

## 6. 业务逻辑对齐要求（子代理 A 负责）

### 6.1 对象模型（必须与参考一致）

- Campaign 1→N Flow；Flow 1→N Landing/Offer 分配；Offer 归属 Affiliate Network；Traffic Source 归属 Campaign；Domain 关联 Campaign；User 拥有角色与可见范围。
- 每个对象必须有：状态、分组、备注、创建/更新时间、统计列（clicks / UC / conversions / cost / revenue / profit / ROI，按参考页实际列取舍）。
- 对象编辑器的字段顺序、必填/选填、默认值、帮助文案位置与参考一致；不得用“我们后端字段更少”作为少显示字段的理由——缺字段先补后端。

### 6.2 必须对齐的业务行为

| 领域 | 要求 |
|---|---|
| 列表 | 搜索、时间区间、状态过滤、分组过滤、来源过滤、排序、分页、每页条数、批量选择/批量动作、行点击进入编辑器、行内统计与状态 |
| 编辑器 | 标签页、字段分组、保存/另存/取消、未保存离开提示、保存状态（Saving/Saved/失败重试）、克隆、删除二次确认 |
| Campaign | 流量轮换（position-based / weight-based）、成本模型、S2S postback、参数与占位符、Filters、Landing/Offer 拆分测试、统计刷新 |
| 报表 | 维度/度量白名单、时间粒度、时区、过滤条件、合计行、CSV 导出列=可见列、保存报表 |
| Click log | 事件字段全集（按参考默认可见列）、sub_id 多槽位、IP/UA 等字段的权限控制、过滤、排序、分页、导出 |
| Conversion log | 状态（approved/rejected/trash/pending）、收入/payout/货币、转化时间与点击时间、归因字段、导出 |
| 归因/口径 | unique 定义、转化窗口、时区（参考默认 UTC，需可配）、revenue/payout/currency、cost 来源、profit/ROI 公式；全部写进 Parity Card 并由后端测试锁定 |
| 权限 | 未登录跳转、角色可见范围、危险操作二次确认、审计记录；不得出现“页面可见但接口 403”的割裂 |
| 状态机 | 每个对象列出允许的状态与转换；非法转换必须被后端拒绝，UI 显示参考同义错误 |

### 6.3 数据/API 依赖

- 每张 Parity Card 必须列：所需 API、请求/响应字段、D1 表/索引、AE 查询、缓存 TTL、权限。
- 缺 API 的功能先补后端，不允许前端用假数据“先对齐”。允许用 fixture 做视觉验收，但功能验收必须打真接口。
- 现有 `/api/report/range`、`/api/admin/clicks`、`/api/stats/summary` 等可复用；字段不足则扩展现有契约，不另造平行接口。

### 6.4 功能闭环前置（P0-F，与 UI 并行）

| # | 必须达成的结果 | 验收（命令/断言） |
|---|---|---|
| F1 | 可签发跟踪链接；每次点击生成新的 clickId，不复用 token 内预签值 | 同一链接请求两次 → AE/明细中 clickId 不同；单测 + 云端冒烟 | **代码+单测完成**；云端冒烟待部署 |
| F2 | 点击写入真实 sourceId（来自链接/参数/配置），Sources 报表有数据 | 带 source 的点击 → AE b5 非空 → `/api/report/range?dim=sourceId` 可见 | **代码+单测完成**；云端冒烟待部署 |
| F3 | Flow/Landing 进入点击决策：过滤器、轮换/权重、Landing 展示或跳转 | 固定流量 fixture 的分配比例符合权重；过滤条件命中/不命中用例；LP 路由 200 |
| F4 | 维度级 conversions/revenue/cost；Dashboard/Trends 可下钻 | API 返回每行指标；与 D1 对账 SQL 一致；指标字典评审通过 |
| F5 | 转化模型补齐 currency、cost、状态类型、`is_unique`；去掉硬编码 `$` | migration + 单测；不同币种/状态展示正确 |
| F6 | Users/角色/Campaign ACL/API key | 权限 E2E：A 用户看不到 B 的 campaign；无效 key 401 |
| F7 | Click log 字段/过滤/服务端排序；Settings/Maintenance 有业务页面 | 字段清单对齐；排序跨页正确；运维页可执行回填/状态查询 |

> 每项都必须有单测/集成/E2E 与生产冒烟，**不允许只用 fixture 通过功能验收**。F1 是既有正确性缺陷，应优先修复，不等待 UI 排期。

---

## 7. 外观布局与交互逻辑对齐要求（子代理 B 负责）

### 7.1 全局框架（硬指标）

| 元素 | 要求 |
|---|---|
| 顶栏 | 全宽，高度 **44px**；深色背景（实测 `#2C2C2E`）；左侧汉堡；品牌位；**居中全局搜索 384×32**；右侧帮助/通知/账户 |
| 侧栏 | 宽度 **240px**（旧文档 239 为像素取样误差）；浅色背景；24px 图标 + 文本；当前项 `#F5F5F5` 高亮、223×40、radius 6；Reports/Settings/Maintenance 可展开；顺序与参考一致 |
| 内容区 | 页面标题 **28px / 500**（line-height 30.8）；内容白底、左留白 **16px**；工具栏右对齐；全宽流体，不设 `max-w`；背景色与卡片色分离 |
| 表单 | 输入高 **36.8px**、radius 6、padding 6px 12px；标签在左（约 115px + 输入约 346px）；聚焦边框 `#64B5F6` |
| 品牌 | 使用自有名称/标识；**不得**使用 Keitaro 商标、Logo、版权图标 |
| 响应式 | 1280×720 / 1440×900 为验收视口；≤1024 时侧栏折叠，核心操作仍可用 |

### 7.2 页面模板（参考实测归纳）

1. **列表页**：标题 + 主操作按钮（绿）+ 过滤/时间/刷新/设置工具条 + 密集表格 + 底部批量栏 + 分页 + 导出。
2. **编辑器页**：整行名称 + 保存状态 + 次要操作（链接/Log/更多）+ 标签页 + 左表单/右列表面板（Campaign 类）。
3. **报表页**：标题 + Filters + 时间选择 + 刷新 + 列设置 + 网格 + 底部区间/每页条数 + Export。
4. **Dashboard**：彩色 KPI 条 + 主图 + 多面板统计表；面板可排序/可配置列（参考行为）。
5. **Settings/Maintenance**：左侧子导航或标签页 + 分组表单 + 保存；危险操作独立区域。
6. **状态页**：指标卡/组件表 + 刷新时间 + 异常高亮。

### 7.3 网格规范

- 表头：列名 + 拖拽手柄 + 排序箭头；列可显隐、可调宽；状态持久化。
- 行：紧凑行高；首列可点击进详情；状态/国家用图标+文本，不只靠颜色。
- 底部：每页条数选择、`x - y of z`、上一页/下一页；右侧 Export 分裂按钮。
- 空/载/错：骨架或明确文案；错误可重试；不得整页白屏。

### 7.4 表单与反馈

- 标签在左、输入在右（参考编辑器布局）；必填标识、帮助图标、行内错误。
- 保存中禁用按钮并显示状态；成功有明确反馈；失败保留输入并可重试。
- 未保存离开必须拦截；危险操作二次确认；批量操作显示影响条数。
- URL 保存筛选/分页/排序/标签页状态；刷新和分享可复现。

### 7.5 视觉 token

- 从参考系统**取色/量距**，形成 `docs/parity/ui-tokens.md`：顶栏色、侧栏色、内容背景、卡片、边框、主色（绿）、KPI 七色、文字层级、字号、行高、圆角、阴影、间距刻度。
- 未取到的值标 `[待实测]`，不得凭感觉填。
- 允许替换字体为系统字体栈；字重/字号/行高按参考对齐。

### 7.6 可访问性与键盘

- 所有交互控件有可读名称；Tab 顺序符合视觉顺序；焦点可见。
- 弹窗焦点 trapped；Esc 关闭；表格排序/分页可键盘操作。
- axe 无 critical；对比度不低于 WCAG AA（品牌色块上的文字需实测）。

---

## 8. Parity Card（每个功能必填）

存放：`docs/parity/cards/<module>-<feature>.md`。**一个页面至少一张；页面内每个独立功能（如 Campaign 的 S2S postbacks、Click log 的列设置）各一张。**

必填字段（缺一即未完成）：

1. 功能名 / 所属页面 / 优先级（P0/P1）。
2. 用户任务：谁、在什么场景、要达成什么、成功定义。
3. 入口与前置条件；出口与后续动作。
4. 参考行为：逐步操作序列 + 截图/DOM/HAR/官方文档链接 + 参考版本。
5. 布局区域树：从上到下、从左到右的区域与控件清单。
6. 字段/列清单：名称、类型、默认值、必填、校验、排序、可见性。
7. 状态机：状态、允许转换、非法转换的提示。
8. 空/载/错/无权限/禁用/保存中 六态表现。
9. 数据契约：API、请求/响应、D1/AE、缓存、权限。
10. 指标口径：点击/唯一/转化/收入/成本/ROI 的定义与边界（时区、窗口、货币）。
11. 验收脚本：Playwright 步骤 + 断言 + 截图对比 + 业务 fixture。
12. 四问答案（见 §9），每条给证据。
13. 差距与决策：保留/改造/重写；与参考不一致处必须写理由和用户批准记录。

**示例卡片（Click log，节选）**

- 用户任务：投手在 30 秒内定位某 campaign 今天某 sub_id 的点击，并导出当前可见列。
- 参考步骤：Reports → Clicks log → 时间选 Today → Filters 选 campaign/sub_id → 排序 Date and time → 底部设 25/页 → Export。
- 布局：标题行；工具条（Filters、Today、刷新、齿轮）；网格；底部（每页条数、区间、翻页、Export）。
- 关键交互：列拖拽/调宽/显隐持久化；行内 Event id 复制；时间列可排序；导出列=可见列。
- 验收：E2E 走完 6 步；导出 CSV 表头与可见列完全一致；刷新后列配置与筛选保留。

---

## 9. 四问深版（领域级答案 + 每功能必答）

> 四问不是文案题：每个功能的卡片里都要有**本功能**的答案；下面是领域级基线，供子代理对照。

### 9.1 业务逻辑轴

**Q1：顶尖从业者会做哪些用户没要求的事？**

- 把 Campaign→Flow→Offer/Landing 建成显式状态机与版本，而不是一张表单。
- 定义并锁定指标口径（unique、归因窗口、时区、货币、成本来源、rejected/trash 是否计收入）。
- 为每个写操作设计幂等、审计、回滚/克隆；为批量操作设计预览与影响范围。
- 做数据质量监控：迟到数据、异常转化率、postback 失败重试、成本缺失。
- 做权限与可见范围，避免“能看页面不能看数”。
- 做导入/导出/保存报表/定时报表，而不是只做屏幕展示。
- 用真实投放数据回放验证，而不是只测空库 CRUD。

**Q2：他们会从哪些最原始材料入手？**

- 实时参考系统本身（DOM、网络请求、URL 状态、表单校验、权限行为），不是二手 recon。
- Keitaro 官方文档与 release notes（`docs.keitaro.io`），按功能页逐条对照。
- 广告平台官方 postback/成本 API 文档（Facebook/Meta、Google Ads、TikTok）。
- 真实点击/转化/成本样本（脱敏 fixture），以及现网 API 的真实响应。
- 竞品（RedTrack/Voluum/Binom）的同功能行为，用于判断哪些是行业惯例、哪些是 Keitaro 特性。

**Q3：他们会用哪些具体方法和工具？**

- 事件风暴/状态机建模；决策表覆盖边界；golden dataset 回放；契约测试；属性测试（唯一性、幂等）。
- CDP/Playwright 抓取参考行为；HAR 对比请求；数据库对账 SQL；日志与审计回溯。
- 数据对账：同一 fixture 下参考系统与我们系统的 clicks/uniques/conversions/revenue 逐项比对。

**Q4：除了用户和你，什么能证明结果正确？**

- 参考系统本身作为 oracle：同一输入产生同一业务结果。
- 独立评审代理（干净上下文、只读）按 rubric 出 APPROVED/CHANGES_REQUIRED。
- 自动化对账报告（数字逐项相等/差异有解释）。
- 第三方工具：axe、Lighthouse、Playwright trace、数据库一致性检查。
- 用户按脚本独立完成任务（不看实现说明），以及一位未参与实现的同事复跑。

### 9.2 外观/交互轴

**Q1：顶尖从业者会做哪些用户没要求的事？**

- 先建立参考基线（截图、DOM、token、交互录制），再写一行 UI 代码。
- 把布局做成可测量的规格（区域几何、间距刻度、字号阶梯），而不是“看着像”。
- 建视觉回归与交互回归，纳入 CI；每次改动都有 diff 证据。
- 覆盖六态（空/载/错/无权限/禁用/保存中）与键盘路径。
- 保留参考的密度与信息层级，不擅自“现代化”成卡片流。
- 为动态数据设计遮罩/稳定 fixture，避免截图 diff 噪声。

**Q2：他们会从哪些最原始材料入手？**

- 实时后台的 computed style、DOM 树、可访问性树、字体/图标清单。
- 多视口全页截图与交互录制（不是单张静态图）。
- 网络 HAR 与 URL 状态序列化，理解“操作→状态→请求”的因果。
- 官方文档截图与变更记录，确认哪些是稳定结构、哪些是临时样式。

**Q3：他们会用哪些具体方法和工具？**

- Playwright/CDP 抓取与回放；`getComputedStyle` 批量取 token；HAR 记录。
- 视觉回归：pixelmatch / Playwright `toHaveScreenshot`；动态区域遮罩。
- 结构断言：区域 bounding box、控件清单、Tab 顺序、URL 状态。
- axe/Lighthouse/键盘脚本；浏览器多视口矩阵。

**Q4：除了用户和你，什么能证明结果正确？**

- 像素 diff 报告与几何断言（第三方工具产出，不是实现者口述）。
- 独立评审代理逐页对照参考截图与 DOM 清单。
- 用户按任务脚本操作，记录步数与卡点。
- 视觉回归基线在 CI 中持续跑，后续改动无法悄悄偏离。

### 9.3 每功能落地规则

- 每张 Parity Card 的 Q1 至少 2 条“参考系统有/行业有但我们当前没有”的能力；Q2 必须给出本功能的原始证据链接；Q3 必须列出实际使用的抓取/验证工具；Q4 必须指定至少一个**非实现者**的证明来源。
- 回答不能复制领域级模板；必须写本功能的字段、状态、边界。

---

## 10. 子代理分工与工作流

| 工作流 | 子代理 | 交付物 | 完成判据 |
|---|---|---|---|
| A 业务逻辑 | 业务对标代理（只读分析 → 实施代理） | 模块对照表、业务差距清单、每功能 Parity Card 的业务字段/状态/口径、API 缺口 | 所有 P0/P1 功能卡片业务项齐全；golden fixture 对账通过 |
| B 外观布局/交互 | UI 对标代理（抓取 → 实施代理） | 参考基线、token、区域树、控件清单、交互录制、视觉回归基线 | 所有页面卡片 UI 项齐全；截图 diff/几何断言通过 |
| C 验收工具 | 测试代理（可由 A/B 兼任，但脚本独立） | `e2e/parity/*.spec.ts`、`ops/scripts/dev/parity-diff.mjs`、fixture | 一条命令跑完 P0/P1 对账 |
| D 独立评审 | 独立 reviewer（干净上下文、只读） | `VERDICT: APPROVED / CHANGES_REQUIRED` + 逐页问题清单 | 未 APPROVED 不得宣布完成 |

**执行顺序（强制）**

1. M6.0 抓取与冻结 → 产出基线；**未冻结不得开工**。
2. 为 P0 每页写 Parity Card → 评审卡片本身（避免做错方向）。
3. 先壳（顶栏/侧栏/token/路由），再页面模板，再单页。
4. 每完成一页：视觉 diff + 结构断言 + 业务 fixture + 六态截图。
5. 全部 P0 通过后，按同一模板做 P1。
6. 独立评审 + 用户任务验收；未通过回到差距清单，不进入“优化阶段”。

**并行约束**：A/B 可并行，但共用同一份参考基线与 Parity Card 模板；任何一方不得单方面改模板或降低验收阈值。

---

## 11. 验收与度量（缺一不可）

| # | 指标 | 方法/命令 | 阈值 |
|---|---|---|---|
| PA-1 | 路由与导航对齐 | Playwright 遍历侧栏与子菜单，断言 URL/顺序/展开状态 | 参考清单 100% 覆盖；顺序一致 |
| PA-2 | 区域几何 | 读取主要区域 bounding box | 顶栏 44±1px、侧栏 240±1px；主要区域位置/宽度偏差 ≤4px（1280×720） |
| PA-3 | 视觉回归 | Playwright `toHaveScreenshot` + pixelmatch，遮罩动态数据 | 每页 diff ≤1.5%；无缺失区域；基线入库 |
| PA-4 | 控件清单 | 对照卡片逐项断言存在/标签/顺序 | 100% 存在；标签与顺序一致 |
| PA-5 | 交互脚本 | 每功能一条 Playwright 主路径 + 关键分支 | 步数与参考一致（±0）；URL 刷新可复现 |
| PA-6 | 业务对账 | 同一 fixture 调参考系统与我们 API，逐项比对 | clicks/uniques/conversions/revenue 完全相等；时区/货币差异有书面解释 |
| PA-6b | 功能闭环 F1–F7 | §6.4 对应脚本 + 生产冒烟 | 7/7 通过；无 fixture-only 通过项 |
| PA-7 | 六态覆盖 | 空/载/错/无权限/禁用/保存中 截图与断言 | 六态均有；无白屏 |
| PA-8 | 可访问性 | `npx playwright test e2e/parity/a11y.spec.ts`（axe） | 无 critical；主路径键盘可达 |
| PA-9 | 质量门禁 | `npm run typecheck` / `npm test` / `npm run build` / `npm run test:e2e` | 全 exit 0；控制台 error=0；现有 bundle 门禁不退化（如需调整须书面批准） |
| PA-10 | 用户任务验收 | 10 条标准任务脚本，用户独立完成 | 10/10 完成，无需求助；卡点记录并修复 |
| PA-11 | 独立评审 | 独立 reviewer 逐页对照 | `VERDICT: APPROVED`，最多 3 轮 |

**“100% 对齐”的判定**：PA-1 至 PA-10 全部通过，且 PA-11 APPROVED；任何一项未过，只能称“部分对齐”，不得在文档/汇报中使用“已对齐”。

---

## 12. 里程碑

| 里程碑 | 交付物 | 退出判据 | 状态 |
|---|---|---|---|
| M6.0 参考冻结 | `reference-baseline.md`、`ui-tokens.md`、截图/DOM/HAR、路由清单 | 参考版本与抓取时间锁定；P0 页面全部有原始证据；§2.3 的无效/缺失截图已补拍（六态/存量编辑态除外，延至 M6.5） | **部分完成 2026-11-04**（参考冻结完成；§2.3 六态/存量编辑态证据延至 M6.5） |
| M6.0b 业务闭环 | F1–F7 的接口/表/测试/冒烟 | §6.4 全部通过；F1 优先单独修复并回归 | 状态截至 main `9c8b76c`：F1/F2 代码+单测完成，云端冒烟待部署（#1/#2）；F3 过滤器/加权轮换/LP 路由代码落地，监控与可视化编辑器未做，云端冒烟待部署（#11）；F5 币种/成本/唯一标记/转化类型已落地，换汇、成本同步与云端 migration 待办（#12）；F4 维度指标已由 M6.2 补齐；F6/F7 剩余项见各卡 §12 与 GitHub |
| M6.1 全局壳 | 顶栏/侧栏/搜索/账户/路由/设计 token | 壳的 PA-1/2/3 通过；所有 P0 路由可达 | **部分对齐 2026-11-04**：PA-1/2 通过（E2E 几何断言），PA-3 像素 diff 待 M6.5；Parity Card `docs/parity/cards/m6.1-shell.md` |
| M6.2 报表线 | Dashboard、Trends、Create report、Clicks/Conversions log | 对应卡片与 PA-1~PA-7 通过 | **部分对齐 2026-11-04**：五页主路径/布局/导出/分页/六态已实现；typecheck 0、176 单测、build 0、bundle 0、E2E 66 passed/1 skipped；PA-1/2/4/5/7 有脚本证据，PA-3 像素 diff 与 PA-11 评审留 M6.5。Parity Card `docs/parity/cards/m6.2-reports.md`，差距见其 §12 |
| M6.3 对象线 | Campaigns/Flows/Offers/Landings/Sources/Networks/Domains | 同上；CRUD 与统计闭环 | **部分对齐 2026-11-04**：7 对象列表模板/搜索/状态过滤/分页/列设置/CSV/统计列、800px 编辑弹层、Campaign 整页分栏 + Create Flow、CRUD 闭环已实现；typecheck 0、176 单测、build/bundle 0、E2E 70 passed/2 skipped（`object-line` 4 条）。Groups/模板/高级字段等 F7 差距见 Parity Card `docs/parity/cards/m6.3-objects.md` §12；PA-3/PA-11 留 M6.5 |
| M6.4 设置/维护/用户 | Settings、Maintenance、Users、Integrations | 同上；危险操作审计 | **部分对齐 2026-11-04**：Settings 9 页（8 键 D1 持久化 + 37 别名）、Postback/Status 800px 弹层、Maintenance 3 页、Users 单管理员、Integrations 6 卡 + 详情已实现；typecheck 0、188 单测（M6.4 收口快照）、build/bundle 0、E2E 97 passed/3 skipped（`settings` 14 条，收口快照）。Branding/Archive/账户连接/黑白名单/批量导入等 F7 差距见 Parity Card `docs/parity/cards/m6.4-settings-users.md` §12；PA-3/PA-11 留 M6.5 |
| M6.5 清零与验收 | 差距清单归零、评审报告、用户任务记录 | PA-11 APPROVED + PA-10 10/10 | 已立项（#13），验收产物未开始：验收工具链 #13（PA-3/7/10/11） |

> **GitHub 跟踪（2026-11-04）**：`M6.0b 业务闭环` 与 `M6.5 清零与验收` 已建 Milestone；Issue 按 `p0/p1/p2`、`area/*`、`debt/ops`、`status/needs-verification`/`status/partial` 归类；父 Issue #3/#4/#8 已拆为 15 个子 Issue。工作项状态以 GitHub 为准，本文只保留里程碑判据与差距证据。

---

## 13. 约束、风险与红线

| 项 | 约束 |
|---|---|
| 品牌/版权 | 不复制 Keitaro Logo、商标、图标资产、帮助文案；布局可对齐，素材用自有或开源等价物 |
| 参考漂移 | 冻结版本；升级不跟随，记录后另开任务 |
| 数据 | 只用 demo/脱敏 fixture；不抓取真实用户 PII；截图中的真实 IP/邮箱需遮罩 |
| 后端缺口 | 不得用假数据通过功能验收；缺 API 先补后端，卡片标注依赖 |
| 质量 | 现有 typecheck/test/build/E2E/bundle 门禁不得退步；控制台 error=0 |
| 部署 | 仍走 `node ops/run.mjs deploy prod`；禁止裸 `wrangler deploy` |
| 仓库 | 不写本机绝对路径、secret、真实 token；不手改 `@generated` |
| 范围 | P2 不得偷偷实现；新增需求进 backlog，不扩本轮范围 |

**主要风险**

- 参考系统页面数量大、状态多 → 用模板化 Parity Card 与页面原型收敛，不为每页发明新结构。
- 像素级对齐与响应式冲突 → 先锁定两档桌面视口，移动端只保可用。
- 后端字段缺失导致 UI 无法 1:1 → 卡片前置 API 缺口清单，按页面切片补后端。
- 视觉回归噪声（动态数据/字体渲染）→ 固定 fixture、遮罩动态区、统一浏览器与字体。
- 包体增长（图标/图表/表格能力）→ 允许申请调整预算，但必须以实测与批准为依据；不在本轮做性能优化。
- **现有 E2E 锁定的是旧 UI 行为**（h1 文案、13 列、加载更多、扁平表单），对齐时必须同步重写断言；否则“测试全绿”会掩盖偏差。此项列为 M6.0 的必查项。

---

## 14. 非阻塞假设（需用户默认同意）

1. 品牌使用自有名称与标识，不出现 Keitaro 商标。
2. 本轮桌面优先，验收视口 1280×720 与 1440×900；移动端仅保证可用。
3. “100% 对齐”覆盖 P0+P1；P2 按 §5.3 明确不做或映射替代，并逐条报告。
4. 后端缺失字段允许按页面切片补齐；不因后端现状缩减 UI 字段。
5. 视觉基线首次建立时允许 diff 阈值从 3% 收紧到 1.5%（先建基线，再硬门禁）。
6. **功能对齐包含 F1–F7 业务闭环**；若只做 UI，则交付说明必须写“界面结构对齐”，不得使用“功能 100% 对齐”。

> 如以上任一项与用户预期不符，请在开工前指出；否则 M6.0 按本 Brief 执行。

---

## 15. 本 Brief 的验收（对“需求重写”本身的验收）

- [ ] 用户确认 P0/P1/P2 范围与“100%”定义。
- [ ] 用户确认品牌替换与桌面优先假设。
- [ ] 两条子代理工作流的交付物与判据无歧义。
- [ ] 四问在领域级与功能级都有落点，且 Q4 指定了非实现者证明。
- [ ] 每个功能都有可执行的验收脚本，不依赖主观“看起来像”。
