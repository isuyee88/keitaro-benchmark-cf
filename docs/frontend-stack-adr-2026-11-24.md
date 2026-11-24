# ADR: 前端基座与表格方案选型（2026-11-24）

状态：**Accepted — Mantine 9 + Mantine DataTable 9（2026-11-24 用户裁决：直接采用）**
关联：#554（吸顶/冻结）、#539（分页）、#555（表格体验 Epic）

## 背景

当前 20 个表格消费方均为自研：`ObjectList` 约 1.5k 行、`Pagination` 仅上下页、表头 `static`、无冻结列、列宽上限 600 且名称链写死 `max-w-[130px]`。用户明确要求停止手写，迁入成熟开源方案，并参考其配色、PC/移动适配与主题。

现有约束：
- React 19.3.1 + Vite + Tailwind 4 + React Router 8 + TanStack Query 5；`@tanstack/react-table@9.3.1` 已安装但 **全仓 0 使用**。
- 自定义 token：5 主题（light/soft/dark/dark-hc/auto）× 3 accent；样式集中在 `web/src/styles.css`。
- 规模：49 个组件 / 29 个页面 / 组件+页面约 17.9k 行 / 64 个 e2e spec / 1138 处 testid 引用。
- 首屏 entry gzip 预算 200KB；实体/报表页均路由级 lazy chunk（表格库可落 lazy 块）。
- 目标含 Keitaro 对标细节与既有 e2e，**大爆炸式换 UI 的回归面极大**。

## 候选（仓库/包元数据实测，2026-11-24）

| 方案 | 许可证 | 规模/维护 | React 19 | 表格内建 | 主题/响应式 | 迁移面 |
|---|---|---|---|---|---|---|
| **Mantine 9 + Mantine DataTable 9** | MIT | 31.9k★ / 1.26k★，均 2026-11-23 活跃 | ✅ core peer `^19.2`；DataTable peer `>=19` | 分页（page/recordsPerPage/totalRecords/edges/页大小）、排序、批量选择、`pinFirstColumn`/任意列 pinnable、列宽拖拽、异步加载、暗色；Mantine Table 原生 `stickyHeader` | 完整组件库；light/dark/auto、颜色主题、响应式 props | 高（UI 全面换装），但一栈解决 |
| **shadcn/ui + TanStack Table v9** | MIT | 128.9k★ / TanStack 28.6k★，活跃 | ✅ TanStack peer `>=18` | TanStack v9 提供排序/分页/显隐/列序/尺寸/pinning 状态；UI 需复制官方 data-table 组件并补 sticky/pin CSS；服务端分页需 manualPagination | Tailwind + CSS 变量，最贴近现有 token | 低-中（保留设计/testid，仍要组装） |
| **Ant Design 6 + Ant Design Pro** | MIT | 39.0k★，2026-11-20 活跃 | ✅ antd 6.7.2 peer `>=18` | Table 原生 sticky/固定列/分页（页码/跳转/页大小/总数）/选择/展开；列宽拖拽非开箱 | 组件库 + Pro 模板；README 称 Tailwind v4 + antd-style、responsive | 最高（设计语言/页面/主题/e2e 全换） |
| Refine 5 + 适配器 | MIT | 36.1k★ | ✅ peer 18/19 | 依赖 UI 适配器（AntD/MUI/Mantine） | 取决于适配器 | 高（路由/数据/CRUD 框架级重写） |
| React Admin 5 | MIT | 27.0k★ | ✅ peer 18/19 | MUI Datagrid（分页/排序/筛选/选择） | MUI 主题/响应式 | 高（MUI + dataProvider 体系） |
| AG Grid Community | MIT（Enterprise 另购） | — | — | 纯数据网格最强，但非整套 UI | 主题 API | 中（只换表，两套表格体系） |
| DataTables | MIT | — | jQuery 生态 | 分页/排序/筛选 | 弱 | 不适用 |

## 推荐

**首选：Mantine 9 + Mantine DataTable 9（先做单页 spike，再决定全量）。**

理由：
1. 唯一同时满足“完整 UI 库 + 成熟表格 + 主题/暗色 + 响应式 + React 19 原生 + MIT”的组合；表格直接覆盖 #539/#554/#551 的核心诉求（分页 edges/页大小、`pinFirstColumn`、暗色、列宽拖拽、批量选择）。
2. 相比 Ant Design Pro：不绑定模板页面，迁移可按路由灰度；DataTable 是专门的数据表组件而非通用 Table 拼装。
3. 相比 shadcn/TanStack：不需要再自写 sticky/pin/分页 UI 与状态机，正好回应“自己写各种问题”。
4. 相比 Refine/React Admin：不重写路由/数据层/CRUD 框架，业务 API、i18n、Cloudflare 逻辑保持不动。

**次选（最低迁移风险）：shadcn/ui + TanStack Table v9。** 保留 Tailwind/现有 token 与 testid，表格能力使用 TanStack v9 + 官方 data-table 复制件；代价是 sticky/pin/分页 UI 仍需组合，服务端分页需手写 manualPagination。

**仅在愿意整体换设计语言时考虑：Ant Design 6 + Ant Design Pro。** 页面最“现成”，但 49 组件/29 页/64 e2e/1138 testid 的迁移与视觉回归最大。

**不建议**：Refine/React Admin（框架级重写，收益不在表格 UI）、AG Grid（只解决表格，形成两套体系）、DataTables（jQuery 时代）。

## Spike（1 个路由，1-2 天）

在隔离 worktree 新建 `/#/spike/campaigns-mantine`（或独立 route），仅复制 Campaigns 列表数据与列定义，实现：
- MantineProvider + 主题映射（至少 light/dark + 现有 accent）。
- DataTable：服务端分页（page/recordsPerPage/totalRecords）、`pinFirstColumn`（勾选列 + 名称）、sticky header、列宽拖拽、名称全文 title/复制链接/报表/复制三动作。
- 1440 与 390 截图；bundle gzip（该 route lazy chunk）；a11y axe；与现表对照的交互清单。

评分（满分 5）：视觉一致性、移动可用性、表格能力覆盖、迁移改动面、bundle、a11y。≥4 才进入下一阶段。

## 迁移阶段（若选 Mantine）

1. **P0 Spike**：Campaigns 单页 + 评分。
2. **P1 共享层**：`DataTable` 封装（分页/列显隐/列序/列宽/pinning/空错态/选择）+ theme 映射；Campaigns 列表灰度（feature flag，可回退旧实现）。
3. **P2 对象列表**：Offers/Landings/Networks/Sources/Domains/Groups 迁移；行级三动作与批量动作随迁。
4. **P3 日志/报表**：Clicks/Conversions/Exports/Trends/CreateReport；服务端分页/排序/筛选适配。
5. **P4 壳层与其余页面**：AppShell/表单/弹窗/设置页；Tailwind 自定义组件逐步退场。
6. **P5 清理**：删除旧 `ObjectList/Pagination/ColumnPicker` 等孤本；e2e 选择器统一。

## 风险与回滚

- 风险：视觉/Keitaro 对标回归、i18n 文案丢失、e2e 选择器大面积失效、主题 token 双轨、lazy chunk 变大、Mantine CSS 与 Tailwind 冲突、自定义 Flow/编辑器组件迁移成本。
- 回滚：路由级 feature flag 保留旧实现；不涉及后端/schema；每阶段独立可回退。
- 度量：每阶段记录 churned files、e2e 通过率、route chunk gzip、axe serious、1440/390 截图。

## 事实边界

- Mantine DataTable 的 sticky 行为基于 Mantine Table 能力与作者说明，具体 prop 需 spike 实测；第三方对比表曾误标 pinning ❌，已由官方文档 `pinFirstColumn`/`pinnable` 纠正。
- Ant Design Table 列宽拖拽、React 19 细节以 spike/官方示例为准。
- 本文未实测各库的最终 bundle；spike 必须记录 gzip 实测值。

## 来源

- Mantine DataTable: https://icflorescu.github.io/mantine-datatable/（pinning/pagination/columns）
- Mantine Table stickyHeader: https://mantine.dev/core/table
- shadcn/ui: https://github.com/shadcn-ui/ui（MIT，data-table examples）
- TanStack Table: https://github.com/TanStack/table（MIT，v9.3.1）
- Ant Design Pro: https://github.com/ant-design/ant-design-pro（MIT，responsive/theming）
- Refine: https://github.com/refinedev/refine；React Admin: https://github.com/marmelab/react-admin
- 包元数据：`npm view <pkg> version peerDependencies`（2026-11-24）

---

## 实施记录（2026-11-24，竖切）

分支：`feat/mantine-table-base`（origin/main 815cc4b；隔离 worktree `D:/suyee/affiliate/track-mantine`）
路由：`/campaigns-mantine`（旧 `/campaigns` 未动，供回退与 e2e 稳定）

已完成：
- MantineProvider + data-theme 同步；CSS layer 导入；DataTable token 桥接。
- 服务端分页：`page/recordsPerPage/totalRecords`，页码 1/2，首/末页 `« »`，页大小 25/50/100/250。
- 吸顶表头（scrollTop=400 后 th top 198→198）；名称列冻结（scrollLeft=218 后 left 301→301）；列宽拖拽手柄 21 个。
- 名称列 320px 桌面（移动端 200、不冻结），长名称 60 字符换行全文（cell 高 79），title 全文。
- 名称旁三动作：复制链接（campaign 22 → `https://p.isuyee.com/c/22`）、报表、复制；未激活 campaign 禁用复制链接。
- 筛选：搜索/State/Group/Source；选择；错误 Alert；移动端 390 无页面横向溢出，筛选自动换行。
- 包体：entry gzip 189.03/200KB PASS；`CampaignsMantine` lazy chunk gzip 89.17KB。
- 验证：typecheck/lint/build 全 0；截图 `tmp/mantine-campaigns-final.png` / `-mobile.png` / `-dark.png` / `-longname.png`。

切换主路由前仍需：
- 批量动作条（Assign/Replace Domain）、列显隐/列序（ColumnPicker）、导出 CSV、Σ 合计行、日期范围、盈利红绿、帮助/内联创建、i18n。
- 服务端 `MAX_LIMIT=250`，页大小 500/1000 需同步放宽（#539）。
- e2e 选择器（`entity-table`/`data-col-key`/`row-*`）迁移；axe；390 分页位置/表高。
- 其余 5 个对象列表 + 日志/报表表格分阶段迁移；旧组件清理。

## Cutover record（2026-11-24）

- `/campaigns` 已默认渲染 Mantine 页；`?ui=legacy` 或 `localStorage.campaigns.ui=legacy` 回退 ObjectList。
- `/campaigns-mantine` 保留为深链别名。
- 页大小 500/1000 启用；服务端 `MAX_LIMIT` 250→1000（含 1000 接受/1001 拒绝测试）。
- Campaign 专属 e2e 25/25；全量 e2e 迁移：column-order 的 header-drag 用例改测 /offers；object-line 固定到 legacy 回退；column-picker-responsive/parity states/user-tasks/visual/route-recovery 更新到 Mantine 锚点并重建基线。
- 已知缺口：header 拖拽列序未实现（列显隐/列宽/冻结已交付）；数据表未做虚拟化，日志大表继续服务端分页。
