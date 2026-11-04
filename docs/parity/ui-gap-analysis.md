# UI / 交互对标差距分析（截图实测底稿）

> 日期：2026-11-04 · 来源：M6 UI 对标子代理（只读）+ 人工核对
> 依据：`keitaro-shots/*.png|txt`、`docs/keitaro-recon-settings.md`、`web/src/**`、`e2e/**`
> **M6.0 复核（2026-11-04）**：已补拍 live demo 的 25 条路由、对象创建弹层、登录页、Status/Filters/Postback/黑白名单；几何与 computed styles 见 `docs/parity/reference-baseline.md`、`docs/parity/ui-tokens.md`。本文件仍保留“旧截图底稿”的原始判断，**冲突处以后两份 M6.0 文档为准**。
> **M6.2 交付（2026-11-04）**：报表线 5 页已实现并回归，§3 对应行的“我们现状”与剩余等级已更新；完整契约、验收证据与差距见 `docs/parity/cards/m6.2-reports.md`。
> **M6.3 交付（2026-11-04）**：对象线 7 个列表/编辑器已实现并回归；Groups/模板/高级字段等 F7 差距见 `docs/parity/cards/m6.3-objects.md`。

---

## 1. 证据质量问题（M6.0 已处理）

| 问题 | M6.0 状态 |
|---|---|
| `offers-list.png`、`landings-list.png` 内容区全空 | 已重拍 `tmp/parity-baseline/shots/offers.png`、`landings.png`（demo 可能为空态） |
| `traffic-source-editor.png` 与 `traffic-sources-list.png` 文件相同 | 已重拍真实 `source-editor.png`（Create Source 弹层） |
| `campaign-postback-modal.png` 实际是左栏内联面板，不是弹窗 | 已确认：S2S postbacks 是 campaign 左栏内联 tab；Flow 是弹层 |
| `maintenance-status.png` 是带遮罩的居中浮层，txt URL 却是 `#!/settings/main` | 已确认：**Status 是 800px 居中弹层**，不是独立路由 |
| 无参考图：Create report、Conversion log、Login、独立 Flow、Exported reports、Black and White Lists | 已补拍（`create-report`、`conversions-log`、`login`、`campaign-flow-modal`、`exported-reports`、`black-white-lists`） |
| 无状态图：loading/error/toast/未保存提示/删除确认 | **仍缺**；需在自建数据上补，不阻塞 M6.1 |

**结论（更新）**：M6.0 已能定义 P0 的“布局/控件基线”；六态中的 toast/未保存/删除确认仍未取证，相关交互先按 Brief §8 的六态要求实现并补脚本，不能声称已由参考系统证明。

---

## 1.1 M6.0 关键修正（覆盖旧值）

| 项 | 旧底稿 | live 实测 |
|---|---|---|
| 侧栏 | 239px | **240px**（`240×676`，y=44） |
| 顶栏搜索 | 390×28 | **384×32**，x=463.5，`#424242` |
| 内容标题 | 28px / 600 | **28px / 500**，line-height 30.8 |
| 链接色 | `#1E93EB` | **`#1E88E5`** |
| 表头底色 | `#F5F5F5` | **`#FAFAFA`**；`#F5F5F5` 是激活块 |
| Campaign tabs | 6 个（含 Integrations） | **5 个**：General/Tracking/Parameters/S2S postbacks/Notes；Integrations 是一级导航 |
| 对象编辑器 | 独立页面 | **居中弹层**（约 800px；黑白名单 500px） |
| 输入高 | 未记 | **36.8px / radius 6 / padding 6px 12px** |

---

## 2. 全局框架

| 项 | Keitaro（M6.0 实测） | 我们（代码） | 差异 |
|---|---|---|---|
| 顶栏 | 全宽深色 44px，`#2C2C2E`；汉堡 + 品牌 + 居中搜索 **384×32** `#424242` + 帮助/铃铛/头像 | 内容区白 header 56px；无搜索/通知/账户 | P0 |
| 侧栏 | 顶栏下方，**240px**，白底，边框 `#E0E0E0`，padding `16px 8px`；13 个一级项 + 24px 图标 + chevron；3 个可展开组 | 240px，从 y=0 开始；4 个文字分组；无图标/二级 | P0 |
| 导航项 | `223×40`，padding 8，radius 6，字号 14；激活底 `#F5F5F5` | `slate-900` 实心黑底白字；行高约 32 | P0 |
| 内容区 | 白底，标题 x=256（左留白 16），全宽流体 | `slate-50` 背景，`p-6` 24px | P0 |
| 标题 | 28px / **500** / line-height 30.8 | 24px（`text-2xl`）/ 600 | P0 |
| 主色 | 绿 `#65C367`；链接 `#1E88E5`；表头 `#FAFAFA` | 黑色主按钮；`blue-600`；`slate-50` | P0 |
| KPI 色板 | 7 块纯色：`#417DDC` `#8B53E5` `#E24B71` `#E5BE00` `#DE6100` `#0EB0A8` `#22A4D4` | 白底描边卡 | P0 |
| 圆角 | 输入/按钮 6px；表格近直角 | 卡片 12px；控件 6px | P1 |
| 暗色 | 无证据 `[未验证]` | 全站 `dark:` | 不作为验收项 |

---

## 3. 逐页差距（摘要）

| 页面 | Keitaro 结构 | 我们现状 | 等级 |
|---|---|---|---|
| Dashboard | 7 KPI + 24h 双轴图 + Campaign/Landing/Offer/Source 面板 + Recent Clicks + 拖拽/列配置 | **已实现** 7 KPI（含 Cost/Profit/ROI）+ 7 序列双轴图 + 四面板 + Recent Clicks；拖拽/列配置与图归一化待补 | P1（剩余） |
| Campaigns 列表 | Create/Groups/All Sources/All Groups/All States/时间/Refresh/Metrics/Actions/统计表 | **已实现** 两行工具条 + 12 列统计表 + 搜索/状态过滤/分页/列设置/CSV；Groups/批量/服务端分页待补 | P1（剩余） |
| Campaign 编辑器 | 名称 + 保存状态 + **5 tabs**（General/Tracking/Parameters/S2S postbacks/Notes）+ 左 400/右 640 双栏 + Flow 行（Filters/Timetable/权重）；对象编辑器为弹层 | **已实现** 整页 400/余宽分栏 + 5 tabs + 右栏 Flows/Create Flow；Domain/Alias/Group/Source/成本等 F7 字段未采集 | P1（剩余） |
| Flows | 不是一级导航；在 Campaign 右栏管理，Create Flow 为弹层（Main/Schema/Filters/Monitoring/Notes） | **已实现** Campaign 右栏 + Create Flow 弹层；`/flows` 保留兼容入口；Schema/Filters/Monitoring/Position 等未采集 | P1（剩余） |
| Offers | 统一列表模板：统计列 + 行级导出 + 筛选；Create 为 800px 弹层（Main/Settings/Values/Notes） | **已实现** 10 列统计表 + 800px tabs 弹层；Group/Network/Redirect/Settings/Values 未采集 | P1（剩余） |
| Landings | Local/Redirect/Preload/Action + 预览/报表；Create 为弹层 | **已实现** 10 列统计表 + 800px 弹层（Name/Campaign/Type/HTML）；Group/ZIP/Folder/预览未采集 | P1（剩余） |
| Sources | Create/搜索/状态/时间/统计列/合计/分页/Export；Create 为弹层（模板/Name/Traffic loss/S2S/Parameters） | **已实现** 10 列统计表 + 800px 弹层（Name/Type/Parameters JSON）；模板/Traffic loss/S2S 行未采集 | P1（剩余） |
| Networks | 同一列表模板 + 统计/CR/Export；Create 为弹层（Template/Name/Offer parameters/Postback URL） | **已实现** 列表模板 + 800px 弹层（Name/Status/Notes）；network 未进 AE，统计列 `—`；模板/参数/Postback 未采集 | P1（剩余） |
| Domains | Add/Groups/Search + 状态/DNS/Features/HTTPS/Index page；Add 为弹层 | **已实现** 6 列表格 + Add 弹层（Domain/Campaign/Primary）；Group/Crawlers/HTTPS/Index/DNS 未采集 | P1（剩余） |
| Create report | 默认页已补拍；维度/度量选择器展开态仍缺 `[未验证]` | **已实现** 5 个 Grouping + 9 度量 + 过滤 chip + 分页/Export；保存报表/IP/Connection/Params 禁用 | P1（剩余） |
| Click log | Filters/Today/刷新/齿轮 + 68 列（默认 20）+ 服务端排序 + 25/100 分页 + Export | **已实现** 20 列 + Filters（含 sub_id）+ 复合游标分页 + 列设置/CSV；服务端排序、总数、5 个未采集列待补 | P1（剩余） |
| Conversion log | 已补拍默认页；列清单需转 Parity Card；排序/导出未录 | **已实现** 9 默认 + 14 可选列 + Filters + 游标分页 + CSV；Subid/服务端排序待补 | P1（剩余） |
| Trends | Months/Weekdays/Days/Hours + 双轴图 + 9 度量表 + 分页/Export | **已实现** 四段切换 + 双轴图 + 10 列表 + 分页/CSV；Filters 禁用待补 | P1（剩余） |
| Settings | 9 个二级页 + 左标签右输入 + 右上 Save + 38 槽位别名 | **已实现** 9 页 IA/几何、8 个设置键 D1 持久化、37 槽位别名、Custom metrics/Conversion types/Geo profiles CRUD、Postback URL 弹层、Branding 上传（KV + 壳层/登录页即时生效）、Archive 软删除/恢复/永久删除已实现；第三方账户连接待补 | P0（剩余 F7） |
| Maintenance | 7 入口；**Status 已确认是 800px 弹层** | **已实现** Geo profiles/Logs/Archive 路由 + Status 弹层（真实计数/组件）；Archive 已接软删除/恢复/永久删除/清空；日志清理、导入/模拟/删除统计待补 | P0（剩余 F7） |
| Users | 列表 + 角色 + 语言/时区 + API keys；Create 为弹层（Account/Access） | **已实现** 当前管理员列表；多用户/角色/ACL/API keys 未实现（F6，issue #5） | P0（剩余 F6） |
| Integrations | 一级导航；卡片（Google Ads/TikTok/Facebook Cost/Facebook Conversion/Cloudflare/Namecheap）+ Suggest integration | **已实现** 6 卡目录 + 详情 IA；账户连接/成本拉取/转化回传未实现（F7，issue #8） | P0（剩余 F7） |
| Login | 背景 `#F5F5F5`；卡片约 `443×270`；Welcome! + 两输入 + 绿色整宽按钮 | 居中卡片 + JWT | 待基线 |

---

## 4. 交互模式差距

| 模式 | Keitaro | 我们 | 处理 |
|---|---|---|---|
| 行点击 | 整行进编辑器 | 仅第一列文字是链接 | 整行可点 + 键盘 Enter/Space |
| 标签页 | Campaign **5 tabs**（General/Tracking/Parameters/S2S postbacks/Notes）；Trends 分段按钮 | 无 tab | 建 Tab 组件 |
| 弹窗 | Status 是居中浮层；postback 是内联面板 | 原生 `window.confirm` | 建 Modal/Drawer；区分内联 |
| 保存 | 页头右上 + Saved/Saving/未保存状态 | 表单底部，保存后跳列表 | 页头保存 + 脏检查 |
| 未保存提示 | `[未验证]` | 无 | 路由/关闭拦截 + E2E |
| 反馈 | Toast `[未验证]` | 无 | 非阻塞反馈组件 |
| 分页 | 底部 25/100 + 区间 + Export | EntityList 无；日志“加载更多” | 统一分页壳 |
| 筛选 | 工具栏按钮/下拉 | 标签 + 输入 + 应用/重置 | 工具栏式 + Filters 面板 |
| 批量 | checkbox + Actions | 无 | 全选 + 批量条 |
| 列设置 | 表头拖拽 + 齿轮 + 宽度 + hash | `<details>` checkbox + localStorage | 统一 Popover + URL |
| 导出 | 右下 Export 分裂按钮 | 顶部单按钮 | 右下 + 范围选择 |
| 排序 | 表头，状态进 hash | 仅 Click log 本地排序 | 服务端排序 + URL |
| URL 状态 | `?s=~(...)` 全量 | 仅 Trends/CreateReport | 可读 search params 等价 |
| 快捷键 | `alt+n/r/←/→` + 帮助菜单 | 无 | 至少 4 个 + 帮助浮层 |

---

## 5. 视觉 token 实测（M6.0 修正）

> 完整表见 `docs/parity/ui-tokens.md`；以下为差异摘要。

| 项 | Keitaro 实测 | 我们 |
|---|---|---|
| 顶栏 | 44px / `#2C2C2E` | 56px / 白 |
| 侧栏 | **240px** / 白 / 边框 `#E0E0E0` | 240px / 边框 slate-200 |
| 激活底 | `#F5F5F5` | `#0F172A` |
| 主按钮 | `#65C367` / 白字 / 36.8px 高 | `#0F172A` / ~32px |
| 链接 | `#1E88E5` | `#2563EB` |
| 内容标题 | 28px / **500** / line-height 30.8 | 24px / 600 |
| 内容留白 | 16px / 白底 | 24px / `slate-50` |
| 表头 | ~37px / `#FAFAFA` / 13px `#6D7174` | 36px / `slate-50` |
| 行高 | 36px | 36px（已对齐） |
| 输入 | 36.8px / radius 6 / padding 6px 12px | 约 36px / radius 6 |
| 表单 | 左标签 ~115px + 右输入 ~346px（整块 588px） | 标签在上 |
| Campaign 两栏 | 400 / 640，分隔线 `#E0E0E0` | 无 |
| Modal | 800px（黑白名单 500px） | 无 Modal 组件 |

---

## 6. 最高影响的前 10 项

1. 全局壳层与信息架构（顶栏/侧栏/13 项导航/二级树/搜索/账户）。
2. Campaign 编辑器两栏 + tabs + Flow 面板 + 保存状态。
3. 统一数据网格（checkbox/统计列/合计/分页/Export/列设置/整行点击）。
4. Campaign 列表“活动 + 统计”表。
5. Dashboard 七 KPI + 时序 + 多面板 + Recent Clicks。
6. Settings/Maintenance/Users/Integrations 页面与二级树。
7. Click/Conversion log 完整字段、过滤、服务端排序、分页、导出。
8. Trends/Create report 的度量、周期、双轴、表格、保存/导出。
9. 对象专属编辑器（Domain/Source/Offer/Landing/Network）的字段与分组。
10. 视觉系统与反馈（token、Toast、确认框、未保存、快捷键、图标）。

---

## 7. 现有测试的陷阱

- `e2e/shell.spec.ts` 锁 h1 文案；`e2e/click-log.spec.ts` 锁 13/13 列与“加载更多”；`e2e/crud.spec.ts` 锁扁平表单流程。
- 这些断言锁定的是**当前实现**，不是 Keitaro 行为；对齐时必须同步重写，否则“全绿”会掩盖偏差。
- 已安装但未使用：`@tanstack/react-table`、`react-hook-form`（`package.json`），可直接用于列系统与表单，不新增依赖。

---

## 8. 品牌风险

`index.html`、`AppShell.tsx` 仍出现 `keitaro-benchmark-cf` 字样。对外 UI 不使用 Keitaro 名称/字标/logo/受版权保护素材；改用自有中性品牌与等价线性图标。
