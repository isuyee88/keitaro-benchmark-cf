# Mantine 全站迁移完成路线（2026-11-25）

> 本文件是路线图，不是逐任务执行计划。每个里程碑另起一份可执行计划。

**目标：** 在保持入口包体 ≤200KB、legacy 回退可用、无 schema 变更的前提下，把剩余报表/日志、页面模块与主题统一到 Mantine 9，直至全站页面模块完成迁移。

**当前基线：** PR #558（head db2058b）已交付 Campaigns/Offers/Landings/Sources/Networks/Groups/Domains；定向 61/61、全量 633 passed/5 skipped/0 failed、单测 4998+16、bundle 189.47/200KB、独立评审 APPROVED。

## 硬约束

- 入口 189.47/200KB；`AppShell`/`Login`/`NotFound`/`RequireAuth` 是入口 chunk，Mantine 不得提升到入口。
- 其余页面均为路由级 `lazy`；Mantine provider/table 必须在页面 chunk 内，共享代码由 Vite 抽成 lazy shared chunk。
- 不新增依赖；继续使用 `@mantine/core` 9 + `mantine-datatable` 9。
- 迁移期保留 legacy 回退：列表类页面 `?ui=legacy` 或 `localStorage <name>.ui=legacy`；报表/日志先以现有 DOM 兼容锚点过渡，再删旧表格。
- 无 D1/Worker 协议变更；报表 URL/游标/排序契约不变。
- 每批交付前：typecheck、focused eslint、单测、定向 e2e、bundle、axe 0 critical/serious、独立 reviewer APPROVED。

## 里程碑

### M3.1 报表与日志（已完成，独立计划）

范围：ClickLog、ConversionLog、ExportedReports、CreateReport、Trends、Dashboard 表格；共享 `TcMantineProvider`、`MantinePager`、列状态 hook。

状态：**已完成**（commits 1e7f949..dba4acd；CLI 测试与独立评审 APPROVED；最终全量 643 passed/5 skipped/0 failed）。

退出判据：
- 日志表吸顶表头、首列冻结、390 视口可用；游标分页/排序/筛选/CSV 顺序契约不变。
- 报表 `ReportGrid` 使用 Mantine Table + 吸顶 + 首列冻结，totals/列序/列宽/CSV 契约不变。
- 所有上述页面在 light/soft/dark/dark-hc 下 axe 0 critical/serious；视觉基线更新。
- 入口 gzip 不上涨超过 1KB；报表/日志 lazy chunk 记录体积。

### M3.2 剩余页面模块（表单/设置/维护）

范围：Settings 11 页、Maintenance 5 页、Users、Integrations/IntegrationDetail、Login、NotFound、EntityEditor/EntityList legacy 壳层。

退出判据：
- 页面级 Mantine 组件（Table/TextInput/Select/Button/Modal/Tabs）与共享主题一致。
- 现有表单/校验/权限/e2e 契约不变；390/dark/axe 全绿。
- 删除已无消费方的旧组件/样式（清理清单附证据）。

### M3.3 壳层与主题统一

范围：AppShell 导航/顶栏/帮助/语言/主题切换、全局排版与间距、Mantine theme 与 CSS token 对齐。

退出判据：
- 单一 `TcMantineProvider` 主题源；accent 三色系、soft/dark-hc 档位在 Mantine 组件与 legacy 组件一致。
- 入口包体仍 ≤200KB；若迁移 AppShell 需先证明分包方案（lazy layout）可行，否则只做 token/样式统一并记录取舍。
- shell/theme/visual/性能 e2e 全绿。

### M3.4 全站收口

- 全量 e2e、单测、bundle、axe、视觉基线全绿。
- 清理清单：旧 `tc-table`/自研分页/重复 provider/未引用样式。
- 路线图与 ledger 标记完成；独立评审 APPROVED。

## 批次顺序与依赖

1. M3.1 报表/日志（先做：共享 provider/pager/列状态是后续页面的基础）。
2. M3.2a Settings/Maintenance/Users/Integrations（表单密集，先复用 M3.1 组件）。
3. M3.2b EntityEditor/Login/NotFound。
4. M3.3 壳层/主题（最后做，避免每批都改全局视觉基线）。
5. M3.4 收口。

## 回滚

- 每批独立 commit/PR；报表/日志保留旧组件文件直至该批验收通过。
- 壳层迁移若分包失败，回退到 token/样式统一，不触碰入口结构。
- 无数据迁移；D1/Worker 无变更。