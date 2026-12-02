# 全站外观设计、逻辑交互、Mantine 主题与 Cloudflare 最佳实践评审及实施计划

- **日期**：2026-12-02
- **评审视角**：资深外观设计师（Visual / Design Systems）+ 资深逻辑交互设计师（UX / Interaction Architecture）+ Cloudflare Workers 全栈架构师
- **评审基准**：
  - W3C WCAG 2.2 AA（对比度 `1.4.3` / `1.4.11`、重排 `1.4.10`、Bypass Blocks `2.4.1`、Focus Visible `2.4.7`、Target Size `2.5.8`）
  - WAI-ARIA Authoring Practices Guide (APG)（Combobox、Menu Button、Dialog、Disclosure/Popover）
  - Modern CSS / Tailwind v4 Cascade Layers & Design Tokens 单一事实源原则
  - Cloudflare Workers / Static Assets / Cron / KV / Cache API / Durable Objects (SQLite) / D1 / Analytics Engine 生产最佳实践
- **文档定位**：本文件为**评审结论与分阶段实施计划**，不替代模块验收或生产发布门禁。

---

## 一、总览：核心诊断与技术债根因

当前项目在“1:1 对齐 Keitaro v11 像素”与“引入 Mantine 9 + Mantine DataTable 9”之间处于半迁移状态，形成**多套设计语言、多套组件原语、双轨路由与巨型单体文件并存**的格局：

1. **包依赖与表格实现三重冗余**：
   - `package.json` 声明 `@tanstack/react-table`，但 `web/src/` 全仓 **0 处引用**。
   - 表格分别由 `mantine-datatable`（`MantineEntityList`、`MantineLogTable`、`ExportedReports`）、`@mantine/core` `Table`（`ReportGrid`）以及手写 `<table>`（Settings / Maintenance / Users / EntityEditor 内嵌表 / 旧 `ObjectList`）三套实现承担。
2. **双轨路由与重复样式文件**：
   - `web/src/router.tsx` 同时维护 `CampaignsRoute.tsx`（包装 `CampaignsMantine.tsx`）、`MantineEntityRoute.tsx` 与旧版 `EntityList.tsx` / `ObjectList.tsx`（1,639 行）+ `Pagination.tsx`。
   - `MantineEntityList.css`、`CampaignsMantine.css` 与 `MantineLogTable.css` 存在重复的 DataTable token 桥接与硬编码色值。
3. **巨型单体文件阻碍横向治理**：
   - `web/src/pages/EntityEditor.tsx` 超过 3,500 行，`MantineEntityList.tsx` 超过 1,700 行，`ObjectList.tsx` 超过 1,600 行，导致统一交互规范（如未保存离开、确认弹窗、字段错误映射）难以一次收口。

---

## 二、分维度评审发现与依据

### A. 外观设计与视觉系统规范（WCAG 2.2 / Design Tokens）

| 编号 | 问题与源码证据 | 违反规范 / 行业共识 | 改进方案 |
|---|---|---|---|
| **V-01** | **主按钮、链接与辅助文本对比度不足**：`web/src/styles.css` 中 `--tc-primary: #65c367` 配白字（~2.20:1）；浅色 `--tc-link: #1e88e5`（~3.68:1）；`--tc-text-muted: #9e9e9e`（~2.68:1）被用于可读辅助文本（如 `SettingsShell.tsx`、`KpiCards.tsx`）。 | WCAG 2.2 SC 1.4.3（正常文本 ≥ 4.5:1）。placeholder 色不可兼作可读辅助文本 token。 | 将实底主按钮 `--tc-primary` 深化至 ≥ 4.5:1 白字对比（如 `#1b7a3d`）；统一 `--tc-link` 为 `#1565c0`；将 `--tc-text-muted` 提升至 `#595d62`（> 6:1），纯占位符独立使用 `--tc-placeholder`。 |
| **V-02** | **KPI 卡片对比度与窄屏截断**：`web/src/components/KpiCards.tsx` 直接以图表系列色（含黄底 `#e5be00`）作为实色背景配反白字（~1.79:1），且 `h-[52px]` + `truncate` 在窄屏或开启对比差值时截断数值。 | WCAG 2.2 SC 1.4.3；金融/投放后台核心 KPI 数字禁止截断省略。 | 保留 `chart-palette.ts` 原色板用于顶部/左侧 3px 语义色条，卡片本体使用 `--tc-surface` 底 + `--tc-text` 正文；容器改为 `flex-wrap` + `min-w-[136px]`，移除数值与标签 `truncate`。 |
| **V-03** | **Integrations 深色对比失效**：`web/src/pages/Integrations.tsx` TikTok 卡片硬编码 `text-[#111111]`，在 `dark`（`#2a2a2e`）下 ~1.32:1、`dark-hc`（`#141416`）下 ~1.03:1。 | WCAG 2.2 SC 1.4.3；禁止在多主题页面硬编码十六进制前景色。 | 替换为语义变量 `text-[var(--tc-text-strong)]`。 |
| **V-04** | **Login 页脱离主题系统**：`web/src/pages/Login.tsx` 硬编码 `slate-300 / slate-600 / slate-900 / blue-600`，绕过 `--tc-*` Token，在 `soft` 与 `dark-hc` 档位视觉割裂。 | Design Tokens 单一事实源。 | 全面改用 `--tc-surface` / `--tc-surface-muted` / `--tc-border` / `--tc-muted` 及 `.tc-input` / `.tc-btn-primary` / `.tc-link`。 |
| **V-05** | **减弱动态效果与门禁缺口**：全仓 CSS 缺少 `@media (prefers-reduced-motion: reduce)`；`e2e/a11y.spec.ts` 仅阻断 `critical` 违规，放行属于 `serious` 的对比度/ARIA 问题。 | WCAG 2.3.3 / CSS Motion 规范；自动化门禁覆盖 AA 级阻断项。 | `styles.css` 增加全局 `prefers-reduced-motion: reduce` 降级规则；`e2e/a11y.spec.ts` 升级为阻断 `critical` + `serious`。 |
| **V-06** | **数字等宽与页头一致性**：`MantineEntityList`、`MantineLogTable` 数值列未统一 `tabular-nums`；`Trends.tsx` 使用 `sr-only` 隐藏 `<h1>` 标题，与全站其余页面页头节奏不一致。 | 企业级表格纵向扫读规范；页面标题可见性与信息层级一致。 | 右对齐数值与 ID 列统一施加 `tabular-nums`；`Trends.tsx` 恢复可见 `.page-title`。 |

### B. Mantine 9 主题架构专项评审

| 编号 | 现状与问题 | 改进方案 |
|---|---|---|
| **M-01** | **Provider 与多档主题/Accent 断联**：`TcMantineProvider.tsx` 仅将 `data-theme` 粗粒度折叠为 `"light" | "dark"`，硬编码 `primaryColor: "blue"`，未同步 `soft`、`dark-hc` 与 `data-accent`（`blue`/`green`/`violet`）。 | 监听 `<html>` 的 `data-theme` 与 `data-accent` 属性，通过 Mantine `CSSVariablesResolver` 将 `--mantine-color-body`、`--mantine-color-text`、`--mantine-color-dimmed`、`--mantine-color-anchor`、`--mantine-color-default-border`、`--mantine-primary-color-filled` 直接映射至 `--tc-*`。 |
| **M-02** | **CSS Cascade Layer 顺序未显式声明**：Tailwind v4 `@import "tailwindcss"` 与懒加载导入的 `@mantine/core/styles.layer.css`、`mantine-datatable/styles.layer.css` 未在全局入口声明 `@layer` 优先级顺序。 | 在 `styles.css` 顶部显式声明 `@layer` 顺序（确保 `mantine` / `mantine-datatable` 不覆盖 Tailwind utilities 与 `.tc-*` 语义覆写）。 |
| **M-03** | **桥接样式重复与主题割裂**：`MantineEntityList.css` 与 `CampaignsMantine.css` 重复定义且硬编码链接色 `#1565c0`/`#8ac2ff`；Settings/Maintenance/EntityEditor 仍完全在 Mantine 之外手写表单控件。 | 删除冗余 `CampaignsMantine.css`，`MantineEntityList.css` 改用 `var(--tc-link)`；按 `2026-11-25-mantine-completion-roadmap.md` 逐步将表单密集页收口至 Mantine。 |

### C. 逻辑交互与 WAI-ARIA APG 规范

| 编号 | 问题与源码证据 | 违反规范 / 行业共识 | 改进方案 |
|---|---|---|---|
| **I-01** | **全局搜索缺少 Combobox 键盘导航**：`GlobalSearch.tsx` 与 `SearchObjectHits.tsx` 声明 `role="listbox"` / `role="option"` 但 `aria-selected` 恒为 `false`，仅支持 `Escape` 与回车直达首项，无法用上下键选择非首项。 | WAI-ARIA APG Combobox Pattern。 | 为输入框补充 `role="combobox"`、`aria-autocomplete="list"`、`aria-expanded`、`aria-controls`、`aria-activedescendant`，统一索引动作与异步对象命中，支持 `ArrowDown`/`ArrowUp`/`Home`/`End`/`Enter`。 |
| **I-02** | **顶栏菜单键盘与语义缺陷 + 缺少 Skip Link**：`AppShell.tsx` `HeaderMenu` 缺方向键与 `Escape` 焦点回还；Notifications 无菜单项却使用 `role="menu"`；壳层无跳转主内容区链接。 | WAI-ARIA APG Menu Button；WCAG 2.4.1 Bypass Blocks。 | `HeaderMenu` 补齐 `ArrowDown`/`ArrowUp`/`Home`/`End`/`Escape` 归还触发器焦点；Notifications 改用 `role="region"`；顶部增加 `Skip to main content` 并指向 `#main-content`。 |
| **I-03** | **HelpTip 语义误用与边缘裁切**：`HelpTip.tsx` 对点击固定的 Toggletip 使用 `role="tooltip"`，且定位写死 `left-0 top-full w-72`，易在视口右/下缘裁切。 | WAI-ARIA Tooltip vs Disclosure/Popover；WCAG 1.4.10。 | 改为 `role="region"` + `aria-controls`；渲染时检测触发器边界自动向左上翻转并限制 `max-w-[calc(100vw-24px)]`；Esc 关闭归还焦点。 |
| **I-04** | **原生 `window.confirm()` 泛滥**：全仓 15+ 处删除/高危确认使用浏览器阻塞弹窗，无法区分危险等级且破坏暗色主题。 | 现代 Web 非阻塞交互规范。 | 封装统一 `<ConfirmDialog>`（支持 `default` / `danger` 变体、busy 防连击、Esc 取消），分批替换全仓 `window.confirm()`。 |
| **I-05** | **Modal 死文本与短视口裁切**：`Modal.tsx` 页头含无点击行为的 `Documentation` 文本，关闭按钮 `aria-label` 硬编码中文；短视口下外层定位易裁切底部操作栏。 | 一致性、i18n 与短屏可用性。 | 移除死文本，关闭按钮接入 `t()`；Modal 外层改为 `flex-col` + `max-h-[calc(100dvh-1rem)]` + 内容区独立 `overflow-y-auto`。 |
| **I-06** | **列宽调整无键盘路径 & 全选竞态**：`MantineEntityList` / `MantineLogTable` / `ReportGrid` 的 `.tc-col-resize` 仅支持指针拖拽；`MantineEntityList` 异步全选期间切换筛选存在旧结果回填竞态；标题栏残留 `Mantine 9 · DataTable 9` 研发徽章。 | WCAG 2.1.1 Keyboard；异步状态代数一致性。 | `.tc-col-resize` 增加 `tabIndex={0}`、`aria-valuenow/min/max` 与 `ArrowLeft`/`ArrowRight` ±16px 步进；引入 `selectionGenRef` 代次校验；移除研发徽章。 |

### D. Cloudflare 各功能模块最佳实践评审

| 模块 | 源码/配置位置 | 现状与亮点 | 风险与改进建议 |
|---|---|---|---|
| **Static Assets & Host Policy** | `wrangler.jsonc` (`assets`)、`src/app.ts` | `not_found_handling: "single-page-application"` + `run_worker_first: true` 确保所有 Host 安全策略生效，显式通过 `env.ASSETS.fetch()` 兜底。 | 纯静态指纹产物（`/assets/*`、`/icons/*`）每次请求均触发 Worker 执行。建议在 `requestLogger` / `createHostPolicyMiddleware` 入口对纯静态资源做零 D1/KV 往返的 fast-path 放行，并核验 `Cache-Control: immutable`。 |
| **Workers Cron** | `wrangler.jsonc` (`triggers.crons`)、`src/cron.ts` | 单 Cron 入口归并维护任务，`ROLLUP_LOOKBACK_HOURS = 3` 幂等重算吸收 AE 迟到数据。 | ① 9 个任务全部串行 `await`，第 7 分钟叠加对账与外部域名探测时存在逼近 Cron 时限风险；应为独立子任务加 `Promise.race` 超时保护并按依赖分组并发；② 日志混用 `console.log({...})` 与 `console.log(JSON.stringify(...))`，需统一为单行 JSON；③ 更新 `wrangler.jsonc` 过时注释（实际为 `* * * * *`）。 |
| **KV + Cache API 分层缓存** | `src/lib/live-config-cache.ts` | `isolate memo -> Cache API -> KV -> D1` 阶梯合理，版本号 memo 降低 KV 读频次，`#622` 三态定向失效防止误清或漏清。 | 点击热路径上非 `await` 的 Cache API / KV 冷填充若未显式包裹 `executionCtx.waitUntil(task)`，响应返回后 isolate 可能提前挂起丢弃写入；需审计全部调用链确保异步写回均接入 `waitUntil`。 |
| **Durable Objects (SQLite)** | `src/durable/ClickContextShard.ts`、`GlobalUniqueShard.ts`、`UniqueShard.ts` | 采用 SQLite-backed DO、N=16 一致性哈希分片、`withKeyQueue` 内存串行化与分页 `alarm()` 清理。 | ① `GlobalUniqueShard` 对每次点击计算 SHA-256，热点分片高并发下增加单线程 CPU 耗时；② `ClickContextShard` 的 `alarm()` 武装强依赖 `CLICK_CONTEXT_CLEANUP_ENABLED === "true"`，需确保 `prod` / `previews` 与部署校验均强制核验该变量，防止达上限后持续返回 `capacity`。 |
| **D1 & Analytics Engine** | `src/lib/ae.ts`、`wrangler.jsonc` | `writeClickDataPoint` 非阻塞不 await；D1 保持 expand-only 迁移与 ≤99 binds 分块；`prod` 与 `previews` 资源物理隔离。 | AE 超长字段会降级为 `not_projected`，需保持报表 UI 对“未投影 vs 真实空值”的明确提示；持续保持 `previews` 块与生产绑定的结构同步检查。 |

---

## 三、分阶段实施步骤（Roadmap）

### 阶段 1（P0）：设计 Token 收敛、对比度修复与 A11y 门禁升级
1. **语义 Token 与减弱动效**：修改 `web/src/styles.css`（`--tc-primary`、`--tc-link`、`--tc-text-muted`、`@media (prefers-reduced-motion: reduce)`）与 `@layer` 声明。
2. **高对比度与多主题页面修复**：更新 `KpiCards.tsx`（色条化 + 窄屏换行 + 去截断）、`Integrations.tsx`（TikTok 语义文本色）、`Login.tsx`（接入 `--tc-*`）。
3. **Mantine 全主题同步**：在 `TcMantineProvider.tsx` 接入 `data-theme` + `data-accent` 监听与 `CSSVariablesResolver`。
4. **壳层跳转与门禁升级**：`AppShell.tsx` 增加 `Skip to main content` 与 `#main-content`；`e2e/a11y.spec.ts` 升级为阻断 `critical` + `serious`。

### 阶段 2（P1）：WAI-ARIA APG 交互规范化与弹窗体系收敛
1. **全局搜索与顶栏菜单**：改造 `GlobalSearch.tsx` + `SearchObjectHits.tsx`（Combobox 键盘模型）与 `AppShell.tsx` `HeaderMenu`（方向键 + Esc 归还焦点 + Notifications `role="region"`）。
2. **HelpTip 与 Modal 改造**：升级 `HelpTip.tsx`（`role="region"` + 视口边界翻转）与 `Modal.tsx`（移除死文本 + i18n 关闭标签 + 短视口弹性滚动）。
3. **统一确认弹窗**：新建 `ConfirmDialog.tsx`，分两批替换全仓 `window.confirm()`（先替换 Settings/Maintenance/Reports 等独立页，再替换 `EntityEditor.tsx` 与 `MantineEntityList.tsx` 内的调用）。

### 阶段 3（P2）：技术栈去冗余、巨型组件拆分与竞态修复
1. **依赖与双轨路由清理**：从 `package.json` 移除 `@tanstack/react-table`；删除冗余 `CampaignsMantine.css`，合并 `MantineEntityList.css`；核对 `?ui=legacy` 退出条件后下线 `ObjectList.tsx` / `EntityList.tsx` / `Pagination.tsx` 及无消费方的 `.tc-table` 旧样式。
2. **表格体验统一**：为 `MantineEntityList`、`MantineLogTable`、`ReportGrid` 补齐 `tabular-nums` 与列宽手柄键盘步进（`ArrowLeft`/`ArrowRight`），移除研发徽章，并修复 `MantineEntityList` 异步全选代次竞态（`selectionGenRef`）。
3. **拆分 `EntityEditor.tsx`**：按职责拆分为 `EntityFormBody`（统一 `useUnsavedGuard`、Tab 错误红点、左框右文 Checkbox）、`CampaignFlowsSection`、`LandingEditorSection`、`DomainBatchSection`。

### 阶段 4（P3）：Cloudflare 后端加固、i18n 治理与全量验收
1. **Cloudflare 模块加固**：`src/cron.ts` 统一 JSON 日志格式并为外部探测/对账子任务增加超时隔离；审计 `live-config-cache.ts` 冷填充写路径的 `executionCtx.waitUntil` 绑定；评估静态资产 fast-path。
2. **i18n 语义化重构**：将 `en-US.json` / `zh-CN.json` 中的 `_1`..`_N` 自动提取键替换为语义键，清理 `Trends.tsx` 等页剩余硬编码中文，对齐 `Trends` 可见页头。

---

## 四、验收标准与门禁矩阵

- **静态与包体门禁**：`npm run typecheck`、`npm run lint`、`npm run build`、`npm run check:bundle`（入口 chunk ≤ 200 KB gzip）全部 exit 0。
- **单测与对比度**：`npm test` 全绿（含 `conditional-format.test.ts` 与 `chart-palette.test.ts` 全部对比度断言）。
- **E2E 与无障碍**：`e2e/a11y.spec.ts` 在 `light` / `soft` / `dark` / `dark-hc` 主题下 `critical` + `serious` 违规数为 **0**；`e2e/keyboard.spec.ts`、`e2e/theme.spec.ts`、`e2e/parity/visual.spec.ts`（含 `390px` 与 `1440px` 快照）全绿。
- **Cloudflare 运行态**：`npm run test:cloudflare` 与 `src/cron.test.ts` / `src/lib/live-config-cache.test.ts` / `src/durable/*.test.ts` 全绿；`wrangler.jsonc` 环境变量与 `previews` 绑定核验一致。
