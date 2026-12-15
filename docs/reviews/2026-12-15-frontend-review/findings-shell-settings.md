# 管理端壳层 / 设置 / 维护 / 用户 / 集成 / 登录评审发现

- 评审日期：2026-12-15
- 评审角色：只读前端评审（未修改源码、未 commit/push、未创建 GitHub Issue；仅写入本文件）
- 工作区：`D:/suyee/affiliate/track/.agents/worktrees/keitaro-dense-toolbar`
- 基线核对：工作树 HEAD 为 `3eafaa4928b920ba7b025c6f360a384fcb2319c2`；`git diff 1602dc269020f7fd260f8f7fb57db0b16778d223..HEAD` 无差异，即内容等于 `origin/main` `1602dc269020f7fd260f8f7fb57db0b16778d223`（PR #1534 合并树）。
- 评审标准：`gstack-design-review`（1440×900 / 1280×800 / 390×844 / 375×812，明暗主题，布局/溢出/换行/对比度/表格/浮层裁剪）与 `impeccable-critique`（状态完整性、浮层/Portal、URL 深链、表单校验、破坏性流程、键盘焦点、移动端侧栏/触控/滚动、打开/收起生命周期）。
- 已读依据：`AGENTS.md`、`docs/acceptance-contract.md`、`docs/mobile-checklist.md`、`docs/industry-benchmark.md`、`ops/scripts/dev/check-design-gates.mjs`、`ops/scripts/dev/check-ux-gates.mjs`、`web/src/styles.css`、`web/src/components/TcMantineProvider.tsx`，以及本次范围内全部页面/组件与相关 e2e 用例。
- 观测口径：静态代码 + 已安装依赖源码 + e2e 用例合同 + **2026-12-15 临时浏览器实测**。实测使用工作树已有 `dist/client` 构建快照（2026-12-15 19:53，晚于 `web/src` 最新 mtime 19:00），由 `%TEMP%` 内临时 Node 静态服务器在 `127.0.0.1:8791` 提供服务；Playwright headless Chromium 通过 `context.route` mock 全部 `/api/**`（不连接真实 Worker/D1/远程资源），设置 token/主题/语言后逐页验证。未修改源码或依赖，未将测试脚本/截图/结果写入仓库；临时静态服务器在验证结束后停止。仍需真实 workerd/D1、完整 e2e 或未覆盖面的项保留 `[未验证]`。详见紧随总览的“运行时验证记录”。

---

## 总览

### 严重度计数（本文件）

| 严重度 | 数量 | 说明 |
|---|---|---|
| P0 | 0 | 未发现直接阻断控件可见/不可恢复的静态证据 |
| P1 | 13 | 设置未保存离开无拦截、Main 输入焦点环几乎被裁剪、Logs 状态/Clean log 对比度、System Mantine 主按钮对比度、提案无法执行、CAPI 草稿驱动可执行状态、移动端侧栏焦点、通知静音键盘不可达、Import 移动布局、共享表格列菜单无勾选项、连接器凭据清除无确认、i18n 主体未抽取等 |
| P2 | 26 | 状态完整性、i18n、URL 深链、移动端语义、弹层/二次确认、负载状态等 |
| P3 | 2 | HeaderMenu 高度/组件细节与 TemplateCombobox 自定义控件语义 |
| 合计 | 41 | 本文件 41 条 finding（新增 F-SETTINGS-15） |

### 结论摘要

1. **壳层整体结构完整，但移动端侧栏是“可打开、不可键盘离开”的边缘流程**：遮罩打开后不锁定背景滚动、不移动焦点、不监听 Esc，主内容未 `inert`，用户点开后 Tab 会继续穿过顶栏进入被遮罩覆盖的页面（F-SHELL-01）。通知面板的静音按钮在键盘路径上不可达（F-SHELL-02）。
2. **设置页已具备 `dirty` 判定和保存按钮禁用，但缺少任何离开拦截**；且 `SettingsPage` 的 `error`/`savedKey` 跨 section 共享，导致失败提示串页（F-SETTINGS-01/02）。`SettingsShell` 与 Main/System/Branding/GeoDbs/CustomMetrics/Monitoring/Audit/Alarm/Optimization 等页面没有使用 i18n（F-I18N-01）。
3. **维护页的主要问题是状态不上 URL、Tab 语义/移动端排布、以及静态伪数据**：Logs/Archive/S2S 的 tab、搜索与筛选刷新即丢（F-MAINT-01，运行时已逐页确认），SSL tab 用当前时间伪造一条 OK 日志（F-MAINT-03，运行时时间戳即测试当时时间），Import 映射区移动端两列挤压（F-MAINT-05，375px 实测 `scrollWidth=380 > 375`、select 仅 44px 宽），Logs 成功状态文本用 `--tc-success` 填充色、Clean log 危险按钮用 `--tc-danger-accent` 文本，浅色对比度分别约 2.20:1 / 3.50:1（F-MAINT-07，运行时计算 + axe serious）。
4. **用户/集成页存在状态与真实流程偏差**：`Integrations` 的启用徽标、Test/Dispatch 可用性由未保存草稿计算，而请求只作用于已保存配置（F-INT-02）；Optimization 提案可 Approve/Reject，但前端从未调用后端已有的 `/proposals/:id/apply`，批准后不会执行（F-SETTINGS-11）；`IntegrationDetail` 是禁用控件 + 空表的占位页，且 CAPI 卡片不再链接到详情页，与 `e2e/settings.spec.ts` 的断言矛盾（F-INT-01）。
5. **多个共享控件有同类问题**：`TcDataTable` 的列显隐菜单运行时**只渲染 “Reset columns” 一个按钮、没有任何列勾选项**（`toggleable` 未设置被过滤；F-COMP-01），修复后还需处理 `withinPortal={false}` 的裁剪风险；`NetworkConnectorPanel`/`SourceCostConnectorPanel` 不处理读取失败状态，且“Clear credential”立即清除无确认（F-COMP-02）。
6. **运行时新增确认的对比度问题**：Settings/System 的 Mantine 默认填充按钮 “Save Rule” / “Scan Zones (24h)” 白字落在 `--tc-accent` `#1d94c4` 上，实测 3.451:1，axe 在 light/dark/soft/dark-hc 均报 serious（F-SETTINGS-15）；Logs 的 “Clean log” 按钮 3.504:1，axe 在 light/soft 报 serious（并入 F-MAINT-07）。其余已测路由（settings/main、geo-dbs、custom-metrics、users、archive、integrations、login）四主题 axe 无 serious/critical；18 条路由 × {375,1280} × {light,dark} 默认态无横向溢出，390/1440 抽查同样无溢出（Import 加载 CSV 后除外）。

### 与已知 Issue 的重复/归并/纠偏

| 现有结论 | 本次核实 | 处理 |
|---|---|---|
| #1526 第 1 项 `Modal` 无 max-h/无 trapFocus/无 returnFocus/无 lockScroll | 已修：`web/src/components/Modal.tsx:21,63-66` 已设置 maxHeight/overflow、lockScroll、trapFocus、returnFocus | **不再重复报告**；旧 issue 行号/描述已过期 |
| #1526 第 8 项设置页无未保存离开拦截 | 仍然存在：`SettingsShell.tsx:16,60-70,80`；全仓仅 EntityEditor 使用 `useBlocker` | 归并到 F-SETTINGS-01 |
| #1526 第 9 项 Main URL 输入无焦点环 | **机制修正但仍未达标**：全局 `:focus-visible` 实际计算出 2px solid 焦点环，但父容器 `overflow-hidden` 把环裁到只剩约 2px×35px 竖条（截图 diff 70 px，bbox x=35–36）；不是“完全无 outline” | 归并到 F-SETTINGS-03（结论保留，原因改为裁剪） |
| #1526 第 10 项 Bot textarea 缺表面 token / 右列首卡 `mt-6` | 仍存在：`BotSettings.tsx:49-55,192` | 归并到 F-SETTINGS-05 |
| #1526 第 11 项 GeoDbs/ConversionTypes/Users 控件与校验 | 仍存在：`GeoDbs.tsx:185-190,450-468`、`ConversionTypes.tsx:66-70,304-310`、`Users.tsx:373-381` | 归并到 F-SETTINGS-08/09、F-INT-05 |
| #1526 第 5/6/7 项 Tab URL、Archive/Logs tab 语义、GeoDbs tab 文案与 `.tc-seg` | 仍存在：`Logs.tsx:146-152`、`Archive.tsx:42,121-138`、`S2SLogs.tsx:57-60`、`GeoDbs.tsx:247-252` | 归并到 F-MAINT-01/02、F-SETTINGS-07 |
| #1195 F7（#1535 P2）Delete statistics 伪入口 | 仍存在：`AppShell.tsx:111,573-587`；而 `shell-i18n.spec.ts:109-119` 反而把死胡同弹层当作契约 | 归并到 F-SHELL-03；修复时须同步改该 e2e |
| #1195 F3 i18n 覆盖不足 | 仍广泛存在，且本范围多数设置/维护页**完全没有 `useTranslation`**（见 F-I18N-01） | 归并并扩大证据清单 |
| #1195 F1“CI 无 Playwright job / e2e 全部空转” | **已过时**：当前已有 `.github/workflows/e2e-report.yml`，2026-12-15 起以 4 shard 异步运行、非阻塞；`ci.yml` 仍不阻塞 e2e | 不再作为“零执行”报告；仅在缺口里说明“非阻塞+无断言门禁” |
| #1195 F10“全仓 TSX 零 `aria-sort` / skip link 硬编码英文” | 部分过时：`ReportGrid.tsx:182,185`、`MantineLogTable.tsx:111` 已有 `scope/aria-sort`；skip link 已走 `shell.skip.title`；顶栏/侧栏触控仍 40px | 仅保留仍成立的触控/移动端项（F-SHELL-05） |
| #1535“实体编辑 `EntityModal` 仍 `lockScroll={false}` / `closeOnEscape={false}`” | 仍在当前代码（`EntityModal.tsx:59-61`），但属于实体编辑器 agent 范围 | 本报告只做交叉引用，不计入本范围 finding |
| #1535/a11y 注释“TimezoneSelect 缺 aria-expanded/controls” | **运行时已确认不再是缺陷**：`/settings/main` 在 light/dark/soft/dark-hc 四主题 axe 均无 serious/critical；`TimezoneSelect.tsx:47` 的 `withExpandedAttribute` 生效。旧注释过时，不应按它派工 | 从 finding 中移除；更新 `e2e/a11y.spec.ts:10-17` 注释 |
| `e2e/settings.spec.ts:325-337`“6 张卡片可进详情” | 与实现矛盾：CAPI 卡片是 `div`（`Integrations.tsx:235-247`），只有静态卡片是 `Link`（`:223-233`） | 归并到 F-INT-01 / F-E2E-01；这是**断言错误/实现回归二选一**，不是已达标 |

---

### 运行时验证记录（2026-12-15，补做）

- **方法**：读取已有 `dist/client`（构建时间 2026-12-15 19:53:09；`web/src` 最新文件 19:00:42，未发现晚于构建的源码改动），用 `%TEMP%/ui-audit-static-server.mjs` 启临时静态服务器（`http://127.0.0.1:8791`，仅 SPA 静态资源），Playwright headless Chromium 运行临时脚本 `%TEMP%/verify-shell-settings.cjs`；`context.route('**/api/**')` 对 auth/bootstrap/settings/users/integrations/logs/archive/ip-dbs/proposals/alarm-rules/rum 等全部 mock，按场景注入 500/延迟/错误数据。测试脚本、结果 JSON 与对比截图仅存 `%TEMP%`，未写入仓库；验证后已停止临时服务器。
- **覆盖面**：60 个唯一场景/路由-主题检查，另含 18 路线 × {375×812, 1280×800} × {light,dark} 的 72 次默认态页面加载、390×844/1440×900 抽查、7 路由 × 4 主题 axe 矩阵，以及节点级 computed style/截图像素 diff。初次运行的 2 个脚本失败是测试选择器/静态服务器掉线，修正后通过，非产品缺陷。
- **边界**：不等同于 workerd/fixture 或真实远端 e2e；mock 数据仅验证 UI 状态机与布局。完整 `npm run test:e2e` 未在仓库内执行（避免产生 test-results/报告产物）。

| 验证主题 | 运行时观察（2026-12-15） | 对应 Finding |
|---|---|---|
| 移动侧栏 | 390×844 打开后焦点仍在“切换侧栏”，`aside.inert=false`、`aside.x=0`、`main` 无 `inert`、`body.overflow=visible`；Esc 后 `aria-expanded=true` 且侧栏仍在原位；遮罩按钮“关闭侧栏” `tabIndex=0`。 | F-SHELL-01 |
| 通知面板 | 3 条通知时 `role=menuitem` 仅 3 个主条目；3 个静音按钮 `role=null`、`aria-label="Mute domain:1"`（中文界面仍英文）；首项按 Tab 菜单关闭、焦点到“账户”；延迟加载期间打开菜单，数据到达后焦点自动移到首个 `menuitem`。 | F-SHELL-02 |
| Help/HeaderMenu | 帮助菜单 14 项总高 522px、起点 y=46；375×400 视口末项 bottom=559 > 400、`overflowY=visible`、`clientHeight=scrollHeight=520` 无法滚动；375×812/390×844 末项 559 可容纳。触发器无 `aria-controls`，菜单无 `aria-labelledby`。 | F-SHELL-06 |
| 壳层 i18n | zh-CN 下侧栏出现英文 `RUM / CWV`；帮助弹层正文为英文（含 “Create a Campaign”）；404 页为英文 “Page not found / This route is not registered…”；账户菜单用户固定 admin（静态代码）。 | F-SHELL-04 |
| 触控尺寸 | 390×844 顶栏按钮实测：切换侧栏 44×44，打开搜索/语言/主题/帮助/通知/账户均 40×40；侧栏链接高 40；Dashboard 工具按钮 36.8；Settings Save 高 36.8。 | F-SHELL-05 |
| 登录 | 375×812 无横向溢出；密码输入 `type=password`，可见按钮只有语言切换与“登录”（无密码显示切换）；点击“返回仪表盘”后 URL 变为 `/login?next=%2F`；提交中（按钮“登录中…”）用户名/密码 input 仍 `disabled=false`。 | F-AUTH-01 |
| Settings dirty/状态 | 修改 URL path 后 Save 可用；点击侧栏“用户”直接跳 `/users`、无 `[role=dialog]`、修改值丢失；dirty 后 `reload()` 无 `beforeunload` dialog。Main 保存 500 显示 “save failed boom”，SPA 切到 `/settings/system` 后同一 alert 仍在。 | F-SETTINGS-01/02 |
| Main 焦点/标签 | URL 输入聚焦后 computed `outline: rgb(100,181,246) solid 2px`，但父容器 `overflow:hidden`，374×37 父截图 diff 仅 70 px（bbox x=35–36, y=1–35，约 2px 竖条），视觉焦点环基本被裁。Report timezone：label `for=settings-report-timezone`，input `id=""`、`aria-label=Timezone`、`role=combobox`；点击 label 后焦点仍为 `main-content`。 | F-SETTINGS-03/04 |
| GeoDbs | `/api/admin/ip-dbs` 500 时表格仍显示合成 “Never” 行、`Retry` 按钮 0、alert “ipdbs failed”；两个 tab `aria-controls=null`/`targetExists=false`，切 settings 后 URL 无变化，reload 回 databases；取消最后代理类 “Tor exit” 后仍 checked 且无提示；`ip_dbs` 成功后 `ip_reputation` 500：`saves=["ip_dbs"]`、同时显示 “Saved” 与 alert “save failed boom”。 | F-SETTINGS-06/07/08 |
| Settings 表单/提案 | ConversionTypes `,,,` 时 Save 可点、点击后 0 PUT、无 alert、弹层仍在；PUT 500 时错误只在 `SettingsShell`（弹层外），弹层内 alert 为空。Proposals 500 显示 “No pending optimization proposals.”、无 Retry/alert；点击 Approve 只发 `POST /api/admin/proposals/p1/review`，无 `/apply`、无 Apply 按钮。Branding 延迟中先显示 “No logo uploaded / No favicon uploaded”，500 后只剩 “branding boom”、无 Retry。Monitoring 500 无 Retry；成功时 10.0% 达标率 computed `rgb(22,101,52)`（`--tc-pos` 绿色）。Alarm 阈值填 999 无 alert 且 PUT `roiBelow:999` 直接发出。 | F-SETTINGS-09/10/11/12/13/14 |
| Maintenance | Logs SSL tab 生成的 “OK” 行时间等于测试当时 UTC 时间（2026-12-15 12:03:02）；切 Received postbacks 后 URL 无 query，reload 回 System，S2S 视图切换后 URL 无 query、reload 后按钮消失/回默认；Archive 500 只有文本无 Retry，切 Offers 后 URL 无变化、reload 回 Campaigns；Import 375×812 加载 CSV 后 `scrollWidth=380 > 375`，映射 grid 两列各 165.5px、每个 select 仅 44px 宽；Clear 后 file input value 仍为 `C:\fakepath\test.csv`；空数据 CSV 错误元素 `role=null`。 | F-MAINT-01/03/04/05/06 |
| Contrast/axe | 浅色计算：`--tc-success` 对 `--tc-surface` = **2.198:1**，`--tc-success-strong` = 5.127:1；`.tc-btn-danger` (#e24b71 on #fef2f2) = **3.504:1**；Mantine primary button 白字 on `#1d94c4` = **3.451:1**。axe（light、dark、soft、dark-hc）：`/settings/system` 的 “Save Rule” 与 “Scan Zones (24h)” 均报 serious `color-contrast`；`/maintenance/logs` 的 “Clean log” 在 light/soft 报 serious；settings/main、geo-dbs、custom-metrics、users、archive、integrations、login 四主题未见 serious/critical。 | F-SETTINGS-15、F-MAINT-07；TimezoneSelect 旧注释已过时 |
| Users/API keys | `/auth/me` 500 后 `/users` 永久显示 “Loading…”、alert/Retry 均为 0；编辑器 Role select `class="tc-input ..."`、密码无 show/hide 按钮、dirty 后点关闭无确认直接关闭；API key 名称输入 `aria-label=null`、无关联 label、仅 placeholder“密钥名称”；创建出明文 key 后点 Dismiss 明文消失且无二次确认（dialog 数仍为 1）。 | F-INT-04/05/06 |
| Integrations/详情 | CAPI 500 时无 Retry、卡片 checkbox disabled；未保存勾选 Facebook enabled 后徽标从“未启用”变“已启用”、Test 按钮从 disabled 变 enabled（Save 未点）；页面只有 3 个 `<a href="/integrations/...">`（facebook-cost/cloudflare/namecheap），点击 Google Ads CAPI 卡片后 URL 仍 `/integrations`；详情页 Add account/Search account disabled、表格只有空态。 | F-INT-01/02/03 |
| 表格列菜单 | 375×812 与 390×844 的 `/users`、`/settings/geo-dbs` 打开列菜单，菜单文本只有 “Reset columns”、`buttonCount=1`，无任何列 checkbox；菜单当前高度 56px 未超出 156px 滚动容器，但一旦渲染 8 列勾选项将明显超过容器高度，`withinPortal=false` 裁剪风险仍在。 | F-COMP-01 |
| 布局矩阵 | 18 条路由（Settings 11 个含 audit/monitoring、Maintenance 4、Users、Integrations/详情）× 375×812/1280×800 × light/dark 默认态全部 `scrollWidth <= innerWidth`；390×844/1440×900 的 6 条核心路由 × 明暗同样无溢出。例外：Import 加载 CSV 后 375px 溢出 5px（F-MAINT-05）。 | F-MAINT-05；其余布局项已核实 |
| e2e 断言 | 768×1024 `/` 不存在 `[role="search"]` 且未打开搜索时 `[role="searchbox"]` 为 0（`mobile.spec.ts:122-126` 断言失效）；Google Ads CAPI 卡片点击不导航（`settings.spec.ts:325-337` 失效）；`settings/main` axe 无 serious/critical（`a11y.spec.ts:13-17` 注释过时）。 | F-E2E-01 |

---

## Findings

> 证据格式：`文件:行号`。除特别标注外，置信度为“高（静态核实）”；本轮运行时已补做 60 个场景/路由-主题检查，未再逐条标 `[未验证]` 的仍属静态核实（残余静态项见“审查缺口”第 4 条）。

### F-SHELL-01 移动端侧栏：打开后无焦点转移/Esc/滚动锁，主内容可被遮罩下 Tab 穿透

- **页面/组件**：Shell / 移动导航（`AppShell.tsx`）
- **严重度**：P1
- **代码证据**：
  - `web/src/components/AppShell.tsx:355-363` 侧栏切换按钮只切换 `aria-expanded`，无 `aria-controls`，无焦点转移。
  - `:425-432` 遮罩是单独的 `<button>`，可被 Tab 聚焦；打开侧栏时主内容未设置 `inert`。
  - `:434-441` 侧栏 `inert={!sidebarOpen}` 仅约束自身；`sidebarOpen` 为 true 时 `main`（`:548-554`）仍可聚焦/滚动。
  - `:310-322` 只在点击链接时关侧栏（`closeMobileSidebar`）；无 `Escape` 监听、无路由 change 自动关闭、无 body 滚动锁。
- **当前行为**：移动端点开后焦点仍在顶栏切换按钮，Tab 走进搜索/语言/主题/帮助/通知/账户等顶栏按钮，再走到遮罩按钮和主内容；遮罩无法用 Esc 关闭，虚拟键盘/触摸滚动可滚动底层页面。浏览器后退或程序化路由变化时侧栏可能保持打开。
- **运行时核实（2026-12-15）**：390×844 点击切换按钮后焦点仍为“切换侧栏”，`aside.inert=false`、`aside.x=0`、`main` 无 `inert`、`body.overflow=visible`；按 Esc 后 `aria-expanded=true` 且 `aside.x=0`；遮罩按钮标签“关闭侧栏”、`tabIndex=0`。与静态结论一致。
- **标准/共识/项目规范**：WCAG 2.2 AA 2.4.3/2.4.7 焦点顺序与可见焦点、2.1.2 键盘可达；`docs/mobile-checklist.md:7-11` 已把“侧栏滑出/遮罩关闭”列为自动化覆盖项，但现有 e2e 只断言 `inert` 属性（`e2e/shell.spec.ts:333-343`），未覆盖焦点/Esc/滚动；impeccable mobile drawer 要求可滚动且不穿透。
- **用户影响**：移动/键盘用户打开导航后无法按 Esc 退出，Tab 会被遮罩后的页面吸走；误触滚动会让底层页面移位。这是高频导航路径的可用性/无障碍缺陷。
- **建议修复**：
  1. 侧栏打开时给 `main`（与页脚/遮罩）设置 `inert`/`aria-hidden`，遮罩按钮 `aria-hidden` 或移出 Tab 顺序；关闭后恢复。
  2. 给侧栏容器 `role` 语义（如需 dialog/trap）或至少把焦点移入侧栏第一个可交互项；关闭时把焦点还给切换按钮。
  3. 监听 `keydown` Escape 关闭；移动端打开时给 `document.body` 加滚动锁（可用 overflow hidden + 保留滚动条宽度）。
  4. 监听 `pathname` 变化自动关闭移动端侧栏（覆盖浏览器前进/后退）。
  5. 切换按钮加 `aria-controls`，侧栏加稳定 id；更新 e2e。
- **验收与测试建议**：375×812/390×844 下用键盘：打开后首个 Tab 在侧栏内，Esc 关闭且焦点回按钮；遮罩打开时 Tab 不进入 `main`；路由后退后侧栏关闭；页面无横向/纵向背景滚动。补 `shell-keyboard` 窄屏用例。
- **关联 issue/去重**：新增；补充 #1195 F10 的移动端项（不重复其触控尺寸条目）。
- **置信度**：高。

### F-SHELL-02 通知面板静音按钮不可键盘到达；静态面板/菜单语义不一致

- **页面/组件**：`NotificationMenu.tsx` + `HeaderMenu.tsx`
- **严重度**：P1
- **代码证据**：
  - `web/src/components/NotificationMenu.tsx:126-138` 静音按钮是普通 `<button>`，无 `role="menuitem"`；主条目在 `:100-109` 才是 `role="menuitem"`。
  - `web/src/components/HeaderMenu.tsx:81-89` 只收集 `[role="menuitem"]` 做 Arrow 循环；`:121-123` 收到 Tab 直接 `setOpen(false)`。
  - `:133` 通知有无数据动态切换 `aria-haspopup`，`:141-149` 菜单无 `aria-labelledby`/`aria-controls`。
- **当前行为**：打开通知后用 ArrowDown 只能在 3 条通知主按钮之间循环，静音按钮无法通过键盘聚焦（Tab 一按即关闭菜单）；鼠标用户才能静音。面板打开且数据加载中时，HeaderMenu 的 MutationObserver 还可能在数据到达后把焦点从触发器移到首个 menuitem（`:64-79`）。
- **运行时核实（2026-12-15）**：3 条通知时 `[role=menuitem]` 只有 3 个主条目；3 个静音按钮 `role=null`、`aria-label="Mute domain:1"`（中文界面仍英文）；首项按 Tab 后菜单关闭且焦点到“账户”，未到达静音；通知延迟 1.2s 时打开菜单（加载中焦点留在触发器“通知”），数据到达后焦点自动移到首个 menuitem。
- **标准/共识/项目规范**：WAI-ARIA APG menu-button 要求所有菜单动作可键盘操作；WCAG 2.1.1 键盘；`shell-keyboard.spec.ts:122-139` 当前的断言只覆盖“静态面板无 menu 语义”，没有静音路径。
- **用户影响**：键盘/屏幕阅读器用户无法静音通知，只能看到无法操作的按钮或被 Tab 关闭面板；读屏用户不知道通知面板的用途和关闭关系。
- **建议修复**：
  1. 把静音按钮改造成 `role="menuitem"` 的菜单项（或改成 panel 内独立可 Tab 动作，并让面板 role 不再是 menu）。
  2. 若保留 `role="menu"`，把“条目跳转 + 静音”作为同一菜单项集合纳入 Arrow/Home/End 导航；避免 Tab 在菜单内直接关闭而丢失动作。
  3. 为 Trigger 增 `aria-controls`、菜单容器增 `aria-labelledby`（触发器 id），通知计数写入触发器 `aria-label` 已有，保留。
  4. 监听数据加载完成时仅在用户尚未主动聚焦其他元素时才把焦点放入菜单（或保持 trigger 焦点，允许 Arrow 进入）。
  5. 补键盘测试：加载态打开、数据到达、静音、Esc 归还、Tab 关闭行为明确。
- **验收与测试建议**：Playwright 在 1440×900 与 375×667 下用键盘打开通知，能聚焦并触发静音；Axe 无 `aria-required-children`/menu 相关 serious；不抢已移至搜索框的焦点。
- **关联 issue/去重**：新增（与 #1195 F10 的键盘/通知中心相关但不重复）。
- **置信度**：高（键盘路径与异步焦点漂移均已在运行时复现）。

### F-SHELL-03 “Delete statistics” 是死胡同伪入口，点击只弹说明 + OK

- **页面/组件**：Shell 导航/动作弹层（`AppShell.tsx`）
- **严重度**：P2
- **代码证据**：
  - `web/src/components/AppShell.tsx:110-112` Maintenance 子项注册 `{ label: "Delete statistics", action: "delete" }`。
  - `:119-128` 只有 delete 的标题/说明 key；`:573-587` 对 `delete` 渲染通用 `Modal`，内容为 `shell.action.delete.description` + 仅关闭的 OK 按钮，没有任何 API/表单。
  - `web/src/locales/en-US.json` / `zh-CN.json` 中 `shell.action.delete.description` 明确写“Deleting statistics is intentionally disabled…”。
  - 现有 `e2e/shell-i18n.spec.ts:109-119` 把这个死胡同弹层作为断言契约。
- **当前行为**：可点击、有绿色 OK 按钮，但不提供任何删除能力，也不告知替代路径（Archive/保留策略）。
- **标准/共识/项目规范**：NN/g 系统状态可见性/防无效动作；仓库已有一等公民 `disabled: true` 分支（`AppShell.tsx:52,515-521`）却未使用；#1195 F7/#1535 P2 已明确要求禁用或真实实现。
- **用户影响**：客户/合规场景会误以为可以删除统计；实际无法完成，且增加伪 IA 覆盖错觉。
- **建议修复**：
  1. 立即把该项改为 `disabled: true`（或仅保留说明文本），通过 Tooltip/帮助文案说明“未开放删除端点，保留策略见 Archive”；
  2. 同步移除 `ACTION_DESCRIPTION_KEYS.delete` 死分支和通用弹层；
  3. 更新 `e2e/shell-i18n.spec.ts:109-119` 的断言，改为检查 disabled + 说明；
  4. 中期如产品需要，定义删除范围（软删 + Cron 物理清理 + 审计 + 二次确认），再恢复入口；
  5. 在 backlog/README 保留需求占位，避免回归。
- **验收与测试建议**：键盘不能触发无效弹层；`app-nav-action-delete` 具有 `aria-disabled`/禁用态且帮助文本可见；现有 i18n spec 更新后通过。
- **关联 issue/去重**：重复 #1195 F7 = #1535 P2；现有 e2e 需要联动更新。
- **置信度**：高。

### F-SHELL-04 壳层 i18n 缺口：`RUM / CWV` 缺 key、帮助正文全英文、404 key 缺失、账户/通知标签硬编码

- **页面/组件**：`AppShell.tsx`、`HelpPanel.tsx`、`Help.ts`、`NotFound.tsx`、`NotificationMenu.tsx`、`LanguageSwitcher.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/components/AppShell.tsx:97` 使用 `labels("RUM / CWV")`，但 `web/src/locales/en-US.json`、`zh-CN.json` 均无 `shell.nav.RUM / CWV`（已用 Node 遍历两份 locale 验证）；中文界面回退英文。
  - `web/src/components/AppShell.tsx:401` 用户名硬编码 `admin`；`:150` HealthBadge 仍在 UI 输出 `checking/unreachable/unknown/ok` 原文。
  - `web/src/components/HelpPanel.tsx:89-93` 只翻译标题，正文来自 `web/src/lib/help.ts:34-171` 的全英文段落；中文帮助弹层正文全英文。`e2e/shell-i18n.spec.ts:7` 自行排除了正文，未覆盖。
  - `web/src/pages/NotFound.tsx:8-13` 使用 `t("notFound.title", "Page not found")` 等，但两份 locale 均无 `notFound.*` key（已验证），中文界面显示英文 fallback。
  - `web/src/components/NotificationMenu.tsx:128-129` `title="Mute"`、`aria-label="Mute <id>"` 未走 i18n；`web/src/components/LanguageSwitcher.tsx:7,19-20` 切换文案硬编码（`Switch to English` / `切换到中文` 固定写死）。
  - `web/src/components/HelpPanel.tsx` 帮助主题标签部分走 `shell.nav.*`，内容不翻译。
- **当前行为**：中文界面出现 `RUM / CWV`、帮助正文、404 文案、Mute 标签等英文；相反英文界面语言切换按钮的可见名/标题是固定切换目标语言文本。
- **运行时核实（2026-12-15）**：zh-CN 侧栏出现英文 `RUM / CWV`（Settings 展开时可见，`/settings/monitoring` 正文也显示）；帮助弹层正文为英文（含 “Create a Campaign…”）；`/no-such-page` 显示英文 “Page not found / This route is not registered…”；通知静音 aria-label 为英文 `Mute domain:1`。
- **标准/共识/项目规范**：WCAG 3.1.1 语言标记；仓库 i18n 约定（#474）要求壳层单语；两份 locale 键集对齐是既有机制（667=667），但存在调用方缺 key。
- **用户影响**：国际团队/中文投手在主壳层和帮助中看到混排语言；屏幕阅读器在中文页读出英文动作名。
- **建议修复**：
  1. 补 `shell.nav.RUM / CWV`、`notFound.*` 两份 locale，并同步键集校验脚本；
  2. 将 `HELP_TOPICS` 正文按主题改为 `help.<topic>.title/paragraphs` 双语 key（或至少 zh-CN 覆盖），`HelpPanel` 用 `t` 渲染；
  3. 通知 Mute、账户名、HealthBadge 状态改为 `t(...)`；用户名来自 `useMe` 而非固定 admin；
  4. `LanguageSwitcher` 用 `t("shell.language.switchTo", { language: ... })`，或明确保留“目标语言”并加 `<span lang>` 语义；
  5. 更新 `shell-i18n.spec.ts` 增加帮助正文与 404 断言。
- **验收与测试建议**：zh-CN 下所有壳层/帮助/404 可见文本无英文残留；en-US 下无中文残留；两份 locale key 对齐。
- **关联 issue/去重**：部分重复 #1195 F3（i18n 覆盖）；代码行号已更新。
- **置信度**：高（除运行时字体/读屏表现外）。

### F-SHELL-05 顶栏/侧栏/设置/维护控件触控高度普遍低于 44px（且门禁发现不了）

- **页面/组件**：`AppShell.tsx`、`HeaderMenu.tsx`、`LanguageSwitcher.tsx`、`GlobalSearch.tsx`、`SettingsShell.tsx`、`S2SLogs.tsx`、`AlarmRulesSection.tsx`、`BotUaCatalog.tsx`、`styles.css`
- **严重度**：P2
- **代码证据**：
  - 顶栏：`AppShell.tsx:270` 主题切换 `h-10 w-10`；`:360` 侧栏按钮 `h-11 w-11`（44 恰好达标）；`HeaderMenu.tsx:136` `h-10 w-10`；`LanguageSwitcher.tsx:18` `h-10 w-10`；`GlobalSearch.tsx:104` `h-10 w-10 md:h-9 md:w-9`。
  - 侧栏项：`AppShell.tsx:458,477,506` 全部 `h-10`（40px）；子动作 `:532` 为 `min-h-[44px] md:min-h-[40px]`（移动端达标，桌面 40）。
  - 设置/维护：`.tc-btn` 固定 `36.8px`（`web/src/styles.css:299-303`），`SettingsShell.tsx:61-69` Save 按钮使用它；`S2SLogs.tsx:88-105,169-183,189` 与 `AlarmRulesSection.tsx:54-72,164,183` 使用 Mantine `size="xs"`（通常约 30px）；`CustomMetrics.tsx:247-256` 规则删除 `tc-link` 无外框小目标。
  - 眼线：`ops/scripts/dev/check-ux-gates.mjs:24-36` 的 TOUCH_MIN_PX=36 只扫 TSX 显式 px；`.tc-btn` CSS 与 Mantine size token 不会进入扫描；`e2e/mobile.spec.ts:76-101` 只断言 40px。
- **当前行为**：移动端/触屏在顶栏、侧栏、保存按钮、通知/告警控制上存在 30-40px 的目标，低于 `docs/mobile-checklist.md:10` 的 40px 基准，低于 Apple HIG 44px / Material 48dp；设置/维护页大量操作按钮为 36.8px。
- **运行时核实（2026-12-15）**：390×844 实测顶栏切换侧栏 44×44；打开搜索/语言切换/主题/帮助/通知/账户均 40×40；侧栏链接高 40；Dashboard 工具按钮（时间范围/刷新/仪表盘设置）36.8；Settings Save 高 36.8。
- **标准/共识/项目规范**：WCAG 2.2 AA 2.5.8 最低 24px（不违规）但 #881/#1535 采用业界的 44px；`docs/mobile-checklist.md:10` 已要求接近 48px；#1535 P0 已知 30px 工具栏问题沿用到 S2S/Alarm 等控件。
- **用户影响**：单手操作易误触，尤其是通知/帮助/设置保存等高频操作；低视力/手部障碍用户目标过小。
- **建议修复**：
  1. 壳层顶栏按钮移动端 `h-11 w-11`（或至少 `h-11 md:h-9`），侧栏项移动端 `h-11`，保留桌面紧凑；
  2. `.tc-btn` 加移动端最小高度（如 `min-height: 44px` on `max-width: 48em`），或 SettingsShell/表格页用 `min-h` 类；
  3. 所有 Mantine `size="xs"` 按钮/输入在移动端改 `size="sm"` 或加 `className="min-h-11"`；
  4. 扩展 `check-ux-gates`/E2E：以计算样式检查交互目标 ≥40（目标 44），覆盖 shell/settings/maintenance；
  5. 更新 `docs/mobile-checklist.md` 的自动化覆盖与 e2e 断言。
- **验收与测试建议**：375×812 下抽检顶栏、侧栏、设置保存、S2S 过滤、Alarm 删除，高度 ≥40（推荐 44）；Axe/视觉无重叠；桌面 1280×800 仍保持单行紧凑。
- **关联 issue/去重**：重复 #1195 F10（触控 40px）并扩展 #1535 P0 范围；不重复 30px 工具栏的具体文件清单。
- **置信度**：高（顶栏/侧栏/设置 Save/工具按钮尺寸已运行时量测；未在本轮逐一量测所有 Mantine `size="xs"` 的渲染高度）。

### F-SHELL-06 HeaderMenu/帮助菜单无最大高度与滚动，短视口/200% 缩放可能截断

- **页面/组件**：`HeaderMenu.tsx`、`HelpPanel.tsx`（帮助菜单 14 项）
- **严重度**：P3
- **代码证据**：`web/src/components/HeaderMenu.tsx:142-149` 下拉容器 `absolute right-0 top-11 z-50 min-w-56 ... py-1`，无 `max-h`/`overflow-y-auto`；`web/src/lib/help.ts:175-190` `HELP_MENU` 14 项；`HelpPanel.tsx:110-126` 每项 `py-2`。
- **当前行为**：375×667 默认字号下 14 项约可容纳；但 200% 字体缩放、横屏或更矮视口下菜单会越出视口且无法滚动；`HeaderMenu` 的 menu 也没有视口边界保护。
- **运行时核实（2026-12-15）**：帮助菜单实测 14 项、总高 522px、起点 y=46；375×812 与 390×844 末项 bottom=559 可完整显示；375×400 短视口末项 bottom=559 > 400，`overflowY=visible`、`clientHeight=scrollHeight=520`，下方 4 项不可达且无法滚动。触发器无 `aria-controls`，菜单无 `aria-labelledby`。
- **标准/共识/项目规范**：impeccable 浮层/Portal 要求不裁剪且可滚动；WCAG 1.4.4/1.4.10 缩放与重排。
- **用户影响**：短屏/大字体用户无法到达下方帮助主题。
- **建议修复**：
  1. 下拉容器加 `max-h-[calc(100dvh-56px)] overflow-y-auto overscroll-contain`；
  2. 或改用 Mantine `Menu`/`Popover`（`withinPortal` + `middlewares`）统一定位与滚动；
  3. 窄屏减少菜单项或改为 Help 弹层内列表；
  4. 加 `role="menu"` 的可访问名称/controls；
  5. 增加 375×667、375×812、200% 缩放 e2e。
- **验收与测试建议**：打开帮助菜单最后一项可见/可滚动到达；菜单不超出视口；Esc 后焦点回触发器。
- **关联 issue/去重**：新增，属于 #1195 F10/移动端收尾。
- **置信度**：高（375×400 短视口已运行时复现；真实 200% 浏览器缩放未单独模拟，见审查缺口）。

### F-AUTH-01 登录页交互完整性不足：返回仪表盘死链、无密码可见性、busy 只禁按钮、错误未绑定

- **页面/组件**：`Login.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/Login.tsx:92-94` 底部 `<Link to="/">Back to Dashboard</Link>`；未登录访问 `/` 会被 `RequireAuth.tsx:10-12` 重定向回 `/login?next=%2F`，形成无意义的往返。
  - `:71-82` 密码输入无 show/hide 按钮，也没有 `aria-describedby`/`aria-invalid`。
  - `:88-90` `busy` 仅禁用提交按钮，输入框仍可编辑；`:83-87` 错误 `<p role="alert">` 没有与字段关联，且输入变化不会清空错误。
  - `:60-82` 使用 `.tc-input` 原生 input，与 Mantine 表单体系（其他页面）不一致；`required` 仅依赖浏览器原生校验。
- **当前行为**：用户点“Back to Dashboard”仍在登录页；无法检查密码；提交中可改输入；错误提示与字段无关联；无“记住我/忘记密码”属于产品范围外。
- **运行时核实（2026-12-15）**：375×812 登录页无横向溢出；密码 `type=password`，页面按钮只有语言切换与“登录”（无密码显示切换）；点击“返回仪表盘”后 URL 变为 `/login?next=%2F`；延迟 1.2s 的登录请求期间按钮显示“登录中…”，但用户名/密码 input 仍 `disabled=false`。
- **标准/共识/项目规范**：WCAG 3.3.1/3.3.3 错误识别与建议、4.1.2 名称/角色/值；项目 #881 收敛 Mantine 控件方向。
- **用户影响**：登录失败时用户难以确认密码是否输错；返回链接造成困惑；移动端键盘/读屏体验不完整。
- **建议修复**：
  1. 未登录时移除/禁用“Back to Dashboard”，或改为站内公开说明/帮助链接；保留 `next` 仅由守卫生成。
  2. 增加密码显示切换按钮（`aria-label` + `aria-pressed`/`type` 切换），移动端 44px。
  3. busy 时禁用输入与语言切换（或提示进行中），提交按钮 loading + `aria-busy`；错误使用 `aria-invalid`/`aria-describedby`，字段变更清空错误。
  4. 改用 Mantine `TextInput`/`PasswordInput`（或至少统一 `.tc-input` 焦点与错误样式），保留现有 i18n key。
  5. 补 e2e：死链不再跳转 `/login?next=%2F`、密码可见切换、提交中禁用、空提交提示、读屏错误关联。
- **验收与测试建议**：375×812 与 1440×900、明暗主题下表单不溢出；Tab 顺序合理；键盘 Enter 提交；失败后 `role=alert` 与字段可被读屏定位。
- **关联 issue/去重**：新增（与 #1195 F10 登录页可访问性相关但未重述）。
- **置信度**：高（死链/密码显示/busy 行为已运行时确认；读屏错误关联为静态推断）。

### F-AUTH-02 RouteErrorBoundary 硬编码英文且非 chunk 错误无恢复/重试入口

- **页面/组件**：`RouteErrorBoundary.tsx`
- **严重度**：P2
- **代码证据**：`web/src/components/RouteErrorBoundary.tsx:18-31` chunk 失败错误页全部英文硬编码（标题/说明/按钮）；`:37-48` 非 chunk 错误只显示 `error.message`（可能暴露内部错误）与英文标题，没有“重试/返回仪表盘/重新加载”按钮，也不走 i18n。
- **当前行为**：chunk 失败时用户可通过 Reload 恢复；运行时/路由错误时用户看到一条原始错误消息，无法恢复，中文用户看到英文。
- **标准/共识/项目规范**：WCAG 3.3.1 错误可恢复；项目 i18n #474；Operate 表面错误态必须提供重试/退出路径（impeccable 状态完整性）。
- **用户影响**：页面崩溃后用户只能手动改 URL 或刷新，且无法复制/报告简单信息；中文界面语言不一致。
- **建议修复**：
  1. 将两套文案（chunk/generic）接入 `t("error.chunk.title"...)` 等双语 key；
  2. generic 分支提供 Reload + Back to Dashboard（若已登录）或登录入口；
  3. 生产环境不直接展示 `error.message` 原文，改为受控摘要 + 可复制 requestId/错误摘要；开发模式可保留；
  4. 为 chunk 失败增加“只重试当前 chunk/路由”或最多一次的自动重试策略（若路由支持）；
  5. 加 e2e 模拟 route lazy import 失败与普通错误，验证按钮与焦点。
- **验收与测试建议**：中英文页面均无硬编码英文；错误页键盘可达；点击重试恢复；不泄露堆栈/内部路径。
- **关联 issue/去重**：新增；i18n 部分可附在 #1195 F3。
- **置信度**：高。

### F-SETTINGS-01 Settings 表单 dirty 后切换页面/关闭标签无任何离开拦截

- **页面/组件**：`SettingsShell.tsx` 及所有带 `dirty` 的设置页（Main/System/Bot/Privacy/GeoDbs 等）
- **严重度**：P1
- **代码证据**：
  - `web/src/pages/settings/SettingsShell.tsx:16,60-70` 接收 `dirty` 只用它禁用 Save；组件内无 `useBlocker`/`beforeunload`。
  - 全仓 grep `useBlocker|beforeunload` 仅命中 `web/src/pages/EntityEditor.tsx`（实体编辑器），设置页没有。
  - `SettingsPage.tsx:105-171` 按 `:section` 渲染子组件，切换 section 会卸载当前草稿组件；侧栏导航点 `/settings/*` 直接跳转。
- **当前行为**：修改 Main 的别名/URL/币种、Bot 的 IP 列表等后，点侧栏其他设置/页面、浏览器后退、关闭标签会直接丢修改，无确认。
- **运行时核实（2026-12-15）**：修改 Main URL path 后 Save 变可用；点击侧栏“用户”直接跳到 `/users`，无 `[role=dialog]`、修改值丢失；dirty 状态下 `reload()` 未触发 `beforeunload` dialog。
- **标准/共识/项目规范**：impeccable #4 表单/破坏性流程“未保存感知”；#1526 第 8 项已提出；Operate 表面长表单误操作成本高。
- **用户影响**：设置页长表单，误点导航导致配置丢失，尤其别名/IP 列表等需重新输入；用户可能误以为未保存内容仍生效。
- **建议修复**：
  1. 在 `SettingsShell` 内基于 `dirty` 注册 `useBlocker(({currentLocation,nextLocation}) => dirty && currentLocation.pathname !== nextLocation.pathname)`，弹 `ConfirmDialog`（留在此页/放弃修改）；
  2. 注册 `beforeunload` 监听，只在 dirty 时提示浏览器离开；
  3. 对各页面的 `onSave` 成功后重新置 dirty 基线；切换 section 时在 blocker 确认前不卸载；
  4. blocker 弹窗复用共享 `ConfirmDialog`，提供“放弃修改/继续编辑”，保留键盘焦点；
  5. 增加 e2e：修改后切换路由出现 blocker，选择留下不丢草稿，选择离开才跳转；刷新/关闭提示可测（Playwright dialog）。
- **验收与测试建议**：所有 Settings 子页 dirty 离开触发；非 dirty 不弹；Save 成功后不再拦；AppShell 内导航与浏览器后退都覆盖。
- **关联 issue/去重**：重复 #1526 第 8 项（仍打开）；行号已更新。
- **置信度**：高。

### F-SETTINGS-02 SettingsPage 的 error/savedKey 不随 section 重置，错误/成功提示串页

- **页面/组件**：`SettingsPage.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/settings/SettingsPage.tsx:53-55` `savingKey/savedKey/error` 位于 SettingsPage 顶层状态；`:57-58` 只对未知 section 重定向或返回 audit；`:103-107` 把同一 `error` 传给所有子页。
  - `:60-80` `save` 只在开始保存时 `setError(null)`；section 变化时无重置逻辑。`savedKey` 同样只在成功保存时更新。
  - React Router 中 `/settings/:section` 为同一路由元素，section 变化时 SettingsPage 组件不卸载，state 保留。
- **当前行为**：例如在 Main 保存失败，切到 System，System 页顶部仍显示 Main 的错误；在 Main 保存成功，切到系统再回到 Main（未重新保存）可能仍显示“Saved”。部分情况下 `saving` 状态也可能在切页瞬间影响新页面。
- **运行时核实（2026-12-15）**：mock Main PUT 500 得到 alert “save failed boom”，SPA 点击侧栏“系统”到 `/settings/system`（h1 “System settings”）后同一 alert 仍显示。
- **标准/共识/项目规范**：状态完整性/界面反馈准确性；错误消息必须与当前表单对应。
- **用户影响**：错误/成功提示误导，用户可能以为当前页保存失败或成功；排查成本增加。
- **建议修复**：
  1. 监听 `section` 变化（`useEffect` 或渲染期比较）时重置 `error`、`savedKey`、`savingKey`，或给子组件加 `key={section}` 强制重置内部状态；
  2. 更稳的做法把 save 状态按 section key 存储（`Record<Section, ...>`），只在当前 section 读取；
  3. 保存开始/成功/失败分别更新对应 section；
  4. 将错误消息用 `formatSettingsError` 统一包装（当前保存失败只用 `(e as Error).message`，`:76`，与加载失败不一致）；
  5. e2e：模拟 Main 保存 500，切 System 断言无错误残留；保存成功后切走再回来断言 Saved 仅代表当前页。
- **验收与测试建议**：错误/成功提示与当前 section 一一对应；请求失败后切换 section 不出现旧错误；测试覆盖 4xx/5xx。
- **关联 issue/去重**：新增（与 #1526 设置问题相关但不重复）。
- **置信度**：高（静态状态流；React Router 复用实例为框架行为）。

### F-SETTINGS-03 Main URL path 组合输入焦点环被父容器 `overflow-hidden` 裁成约 2px 竖条，键盘焦点几乎不可见

- **页面/组件**：`MainSettings.tsx`
- **严重度**：P1
- **代码证据**：
  - `web/src/pages/settings/MainSettings.tsx:72-82` 外层 `div` 只有边框、`overflow-hidden`，无 `bg`/focus-within ring；内部 input `className="w-full border-0 px-3 text-sm outline-none"`。
  - 全局 `:focus-visible`（`web/src/styles.css:293-296`）在 Cascade Layer 中仍生效：运行时 input computed `outline: rgb(100, 181, 246) solid 2px; outline-offset: 2px`（`--tc-focus-ring`），并非“完全无 outline”。
  - 但父容器 `overflow:hidden` 把 ring 裁掉：父节点 374×37 截图对比（设置 caret transparent）仅 70 个像素变化，diff bbox `x=35–36, y=1–35`，即约 2px×35px 的竖条可见；输入框高 34.8、父高 36.8。
- **当前行为**：Tab 到“URL path for landings”时有极窄的一条左侧高亮，四周焦点环被裁剪，不足以形成清晰焦点指示；键盘/低视力用户仍难以定位。
- **标准/共识/项目规范**：WCAG 2.4.7 焦点可见（AA）；#1526 第 9 项已明确要求 `focus-within:ring-2` 与 surface 背景；焦点环可见且不应被容器裁剪。
- **用户影响**：键盘用户无法可靠判断当前焦点是否在该输入上；低视力用户焦点失焦；无障碍合规失败。
- **建议修复**：
  1. 移除父容器 `overflow-hidden`，或把 ring 改为内嵌（`focus-within:ring-2 focus-within:ring-inset focus-within:ring-[var(--tc-focus-ring)]`）并设 `bg-[var(--tc-surface)]`；
  2. 内部 input 去掉 `outline-none` 或保留全局 outline 但同时保证可见；统一由外层 `focus-within` 承担；
  3. 对前缀 `/` 区域与 input 边界做视觉回归，确保四主题下 ring 完整可见（对比度 ≥3）；
  4. 增加 e2e：Tab 聚焦后用截图 diff/边界断言 ring 像素，而不只断言 DOM class；
  5. 同页其他组合输入（Currency/Decimals 等）套用同一模式。
- **验收与测试建议**：light/dark/soft/dark-hc 四主题下焦点环完整可见、对比度 ≥3、无裁剪；键盘走查通过。
- **关联 issue/去重**：重复 #1526 第 9 项（仍开放）；运行时已纠正“完全无 outline”的描述，原因是父容器裁剪。
- **置信度**：高（运行时 computed style + 截图像素 diff 已核实）。

### F-SETTINGS-04 Report timezone 标签 `htmlFor` 指向不存在的 id，标签点击/读屏无法关联控件

- **页面/组件**：`MainSettings.tsx` + `TimezoneSelect.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/settings/MainSettings.tsx:140-147` `SettingsRow label="Report timezone" htmlFor="settings-report-timezone"`。
  - `web/src/components/TimezoneSelect.tsx:48-55` 输入只有 `data-testid={testId}`，没有 `id`；`testId` 不为 `id`。`SettingsRow`（`SettingsShell.tsx:100-111`）因传入 `htmlFor` 渲染 `<label htmlFor="settings-report-timezone">`。
- **当前行为**：可见标签与组合框没有程序化关联；点击标签不聚焦输入，读屏名称只依赖输入自身 `aria-label="Timezone"`（硬编码英文，未走 i18n）。`TimezoneSelect.tsx` 还写死 `aria-label="Timezone"`、placeholder、空态文本（英文）。
- **运行时核实（2026-12-15）**：label `for=settings-report-timezone` 存在，input `id=""`、`aria-label="Timezone"`、`role="combobox"`；点击 label 后焦点仍在 `main-content`，未聚焦输入。`/settings/main` 在四主题 axe 均无 aria 相关 serious/critical（说明旧 a11y 注释的缺 aria-expanded 问题已修复，与本标签关联问题独立）。
- **标准/共识/项目规范**：WCAG 1.3.1/4.1.2；表单标签应关联控件；i18n 表单属性需走翻译。
- **用户影响**：读屏用户听到泛化的 "Timezone"（且中文界面为英文），标签点击无效；可访问名称与可见标签不一致。
- **建议修复**：
  1. 给 `TimezoneSelect` 增加 `id` prop 并透传到 input；`MainSettings` 传 `id="settings-report-timezone"`；
  2. 把 `aria-label`/placeholder/空态文本改成 props 或 `t()` 双语 key；
  3. 检查其他 `SettingsRow` 的 `htmlFor` 指向：Currency/Decimals/UnitInput 已对应，Report timezone 是当前遗漏；
  4. 更新 e2e 用 `getByLabel("Report timezone")` 定位组合框；
  5. 用 Axe/读屏检查 `label` 与 `aria-labelledby` 的最终可访问名。
- **验收与测试建议**：`getByLabelText("Report timezone")` 命中 input；中文界面标签/名称一致；点击标签聚焦；键盘选项选择正常。
- **关联 issue/去重**：新增（与 a11y spec 注释的 TimezoneSelect ARIA 缺陷不同，该注释当前已部分过时）。
- **置信度**：高。

### F-SETTINGS-05 BotSettings：EntryEditor textarea 缺表面/文本 token，右列首卡 `mt-6` 错位，Enter 未处理 IME 组合输入

- **页面/组件**：`BotSettings.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/settings/BotSettings.tsx:49-55` `<textarea className="mb-2 min-h-[77px] w-full rounded-md border border-[var(--tc-border)] p-3 text-sm">` 无 `bg-[var(--tc-surface)]`/`text-[var(--tc-text)]`；暗色下依赖 UA 默认或继承，与相邻 `.tc-input`（`styles.css:375-384` 有明确 surface/text）割裂。
  - `:190-192` 右列第一张卡片 `mt-6`，左列首张 `CheckCard` 无上边距，桌面双列顶部错位 24px（#1526 第 10 项）。
  - `:63-68` input 的 `onKeyDown` 只要 `e.key === "Enter"` 就 `preventDefault` 并 `add()`，未判断 `e.nativeEvent.isComposing` / keyCode 229；中文/日文输入法选词回车会误添加条目。
  - `:49` textarea 与 `:57` input 仍为原生控件，未统一 Mantine。
- **当前行为**：暗色模式输入区表面不一致；桌面视觉错位；输入法用户按 Enter 选词时误触发“添加”。
- **标准/共识/项目规范**：impeccable 表单状态/视觉一致性；#881 控件收敛；Mantine Combobox 自身在 target-props 中明确跳过 `isComposing`（依赖实现可参考 `node_modules/@mantine/core/.../use-combobox-target-props.mjs`），项目自研输入应遵循同样保护。
- **用户影响**：中文/日文投手批量录入 IP/UA 签名时频繁误触发；暗色下可读性与表面层级不一致。
- **建议修复**：
  1. textarea 补 `bg-[var(--tc-surface)] text-[var(--tc-text)]`（并考虑改用 Mantine `Textarea`）；
  2. 移除右列首卡多余 `mt-6`，或用 Grid 统一 `mt-0` + 行间距；
  3. Enter 添加前判断 `event.nativeEvent.isComposing || event.keyCode === 229`，返回不处理；
  4. 原生 input/select 逐步换 Mantine，至少保持 `.tc-input` 与焦点可见；
  5. 增加移动端/暗色/IME 回归用例。
- **验收与测试建议**：暗色下 textarea 计算背景/文字与输入框一致；桌面双列首卡顶对齐；模拟 `compositionstart` 后 Enter 不添加；普通 Enter 添加。
- **关联 issue/去重**：重复 #1526 第 10 项（仍存在）；IME 为新增。
- **置信度**：高（视觉/IME 静态事实；暗色 UA 计算可运行时确认）。

### F-SETTINGS-06 GeoDbs 加载/失败时用合成“Never”行冒充数据，失败无重试

- **页面/组件**：`GeoDbs.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/settings/GeoDbs.tsx:217-225` 当 `q.data` 不存在或 `sources` 为空时，用 `IP_DB_SOURCES` + `neverState()` 构造目录行；`statusOf`（`:85-96`）在无 `lastSuccessAt` 时返回 `never`。
  - `:283-287` `q.error` 仅渲染错误文本，无 Retry；`TcDataTable` 的 `fetching` 只对 `q.isFetching` 生效，但因为已合成非空 `catalog`，不会出现加载骨架（`TcDataTable.tsx:282-285` 只在 `rows.length===0` 时骨架）。
  - `:52-67` `CLOUDFLARE_ROWS` 硬编码 `Cloudflare request.cf` 状态 OK、Bot Management “Not subscribed”，不是服务端返回。
- **当前行为**：首次加载/GET 失败时表格显示所有源为 “Never”，用户会以为数据库从未更新；同时页面又显示错误文本，信息矛盾；无法点重试恢复。
- **运行时核实（2026-12-15）**：`/api/admin/ip-dbs` 500 时表格仍包含合成的 “IPLogs datacenter ASNs / Never / Update” 等行；页面显示 alert “ipdbs failed”，`Retry` 按钮数为 0。
- **标准/共识/项目规范**：impeccable 状态完整性（loading/error/empty 必须可区分，不得把错误显示为空/默认数据）；操作面数据可信度。
- **用户影响**：运营误判 Geo/IP 数据库状态，可能错误触发全量更新；错误态只能切页面/刷新。
- **建议修复**：
  1. `catalog` 派生时区分 `isLoading/isError`：加载中传空行 + skeleton，错误时显示明确错误卡片 + Retry，不合成 “Never”；
  2. `neverState` 仅用于服务端确实返回的源条目；fallback 仅可在 `q.data.sources` 正常返回但为空时使用并标注来源；
  3. 错误态提供 `q.refetch()` 按钮；
  4. `CLOUDFLARE_ROWS` 的能力说明与实时状态分开（“能力/说明”，不要显示未经请求验证的 OK），或从 API 获取；
  5. e2e 模拟 GET 500/延迟，断言不出现 “Never” 伪数据、Retry 可恢复。
- **验收与测试建议**：加载中显示骨架、失败显示错误+重试、成功后才显示源状态；屏幕阅读器错误 alert 可读；无 console error。
- **关联 issue/去重**：新增（GeoDbs 的 #1526 项未涵盖加载伪造）。
- **置信度**：高。

### F-SETTINGS-07 GeoDbs Tabs 仅渲染 `Tabs.List`、无 Panel/ARIA 关联，tab 状态不持久且文案小写

- **页面/组件**：`GeoDbs.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/settings/GeoDbs.tsx:247-252` 只使用 `<Tabs.List>`，下方 `:254,359` 用普通条件渲染，没有 `Tabs.Panel`；Mantine 生成的 tab `aria-controls` 需有对应面板 id。
  - `:249-250` 文案 `databases`/`settings` 全小写；`:36-42` 状态标签等也硬编码英文。
  - `:186` `tab` 为组件 `useState`，刷新/返回丢失（应反映 URL query）。
- **当前行为**：Tab 面板无结构关联；刷新回到 databases；小写标签不符合页面标题规范。
- **运行时核实（2026-12-15）**：两个 tab 的 `aria-controls=null` 且不存在对应 panel 目标；点击 “settings” 后 URL 仍为 `/settings/geo-dbs`（无 query）；reload 后选中项回 “databases”。
- **标准/共识/项目规范**：WAI-ARIA Tabs 模式要求 tab/panel 关联与方向键切换（Mantine Tabs 可能提供键盘支持但需要 panel 树）；深链/刷新项目约定（#1526 第 5/7 项）。
- **用户影响**：读屏用户可能听到无效 `aria-controls`；分享/刷新无法保留“settings”视图；视觉一致性不足。
- **建议修复**：
  1. 使用 `Tabs` 完整结构（或 `Tabs.Panel` 包裹两个内容区），保证 tab/panel id 关联；
  2. 用 `useSearchParams` 把 `tab` 写进 URL（默认 databases，切 tab 用 replace 以保留后退体验）；
  3. 文案改为 `Databases`/`Settings` 或接入 i18n；
  4. 完善方向键/Home/End 键盘支持（优先使用 Mantine 内置）；
  5. e2e：刷新带 `?tab=settings` 保持；Axe 无 tab ARIA 违规。
- **验收与测试建议**：键盘左右方向切 tab；`aria-selected` 与面板可见性一致；URL 深链可用。
- **关联 issue/去重**：重复 #1526 第 7 项（小写文案）；URL 与 Panel 为补充。
- **置信度**：高（运行时已确认 `aria-controls` 缺失、tab 状态不持久）。

### F-SETTINGS-08 GeoDbs 状态一致性：无 prevInitial 同步、最后一项代理分类静默不生效、两键保存可能半成功

- **页面/组件**：`GeoDbs.tsx` + `SettingsPage.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/settings/GeoDbs.tsx:185-190` `baseline` 每次渲染重算，但 `draft` 只在 `useState` 初始化，缺少 MainSettings/BotSettings 使用的 `prevInitial !== initial` 重置模式；外部查询刷新后草稿可能停在旧值。
  - `:451-467` 取消最后一个 `proxyClasses` 时 `next.length ? next : current.proxyClasses` 静默保留原值，无 disabled/提示，用户以为取消成功。
  - `web/src/pages/settings/GeoDbs.tsx:244` 一次保存传两份设置；`SettingsPage.tsx:163-168` 依次 `save("ip_dbs")`、`save("ip_reputation")`，任一第二步失败会出现第一份已保存、第二份失败；`saved` 仍可能显示 true。
- **当前行为**：外部/服务器更新不会同步到 GeoDbs 草稿；最后一个代理分类取消无反馈；保存 Geo/IP 两键非原子，失败后状态不一致。
- **运行时核实（2026-12-15）**：settings tab 取消最后一个 “Tor exit” 后仍为 checked、alert 0；`ip_dbs` 成功而 `ip_reputation` 500 时 `saves=["ip_dbs"]`，页面同时显示 “Saved” 与 alert “save failed boom”（两键半成功状态已复现）；`prevInitial` 外部刷新同步未做专门运行时注入。
- **标准/共识/项目规范**：表单草稿基线一致性；不可撤销/部分成功流程必须明确反馈；#1526 第 11 项。
- **用户影响**：用户以为设置已更新/已取消但实际相反；半保存后无法判断哪些生效。
- **建议修复**：
  1. GeoDbs 加 `prevInitial` 渲染期同步（或 `key` 由父级按数据版本重置），并保持 dirty 比较；
  2. 最后一项代理分类置为 disabled 并显示说明（或允许空并交由校验提示），不要静默；
  3. 将 ip_dbs + ip_reputation 设计为单一后端保存/批量接口；若短期只能两键保存，UI 明确显示两步状态与部分失败恢复按钮，不能用单一 `saved` 归并；
  4. 失败时保留草稿并在页面顶部显示哪一项失败；
  5. 加双键失败 e2e（第一成功第二 500），断言错误提示与重试。
- **验收与测试建议**：外部刷新后草稿与服务器值一致（无未保存改动时）；代理分类无法全部取消有明确原因；部分保存失败可恢复/重试。
- **关联 issue/去重**：重复 #1526 第 11 项（部分）；先保存逻辑为新增。
- **置信度**：高。

### F-SETTINGS-09 ConversionTypes/CustomMetrics：校验边界静默、保存失败提示被模态遮在背后

- **页面/组件**：`ConversionTypes.tsx`、`CustomMetrics.tsx`、`SettingsShell.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/settings/ConversionTypes.tsx:65-79` `values = valuesText.split(",").map(trim).filter(Boolean)`，但 `:308` 仅用 `valuesText.trim() === ""` 禁用保存；输入 `",,,"` 或全角逗号分隔时按钮可点，`commit` 内 `values.length === 0` 静默 `return`，无错误文本。
  - `:65-80` 与 `:190-314`：保存失败时 `persist` 返回 false，`editing` 保持打开，但错误由父级传给 `SettingsShell` 显示在 `:74-78` 页面顶部，被 Modal 遮罩/焦点陷阱隔离，模态内无错误提示。
  - `web/src/pages/settings/CustomMetrics.tsx:49-59,134-293` 同样存在“保存失败错误在 Modal 背后”的问题；Decimals/Highlighting 阈值无本地范围校验（`:183-230`），依赖服务端拒绝；`:123` `aria-label="删除 ..."` 是中文，与其余英文界面混排。
- **当前行为**：非法 values 输入无任何反馈且保存没有发生；保存失败时模态内看不到错误，只看到按钮恢复；CustomMetrics 可提交越界 decimals/阈值后才由服务端报错。
- **运行时核实（2026-12-15）**：ConversionTypes 输入 `,,,` 时 Save 按钮 `disabled=false`，点击后 `saves=0`、无 PUT、无 alert、弹层仍开；PUT 500 时弹层外 alert 为 “save failed boom”，弹层内 `role=alert` 为空。CustomMetrics 的 decimals/阈值越界仅静态核对。
- **标准/共识/项目规范**：impeccable 表单校验时机与错误恢复；#1526 第 11 项（`",,, "`）；#1195 F3（中文 aria-label）。
- **用户影响**：用户以为已保存/已申报错误，浪费操作；中文屏幕阅读器在英文界面读出“删除”。
- **建议修复**：
  1. 抽取 `parsedValues` 派生值，用 `parsedValues.length === 0` 驱动禁用与内联提示（“至少一个值，逗号分隔”）；对 NFKC/全角逗号做归一化或明确拒绝，并补往返测试（遵守 AGENTS 7.1）；
  2. 将保存错误作为 prop 传入 Modal 内容区，用 `role="alert"` 显示在操作按钮附近；失败时不关闭模态、保持焦点可读；
  3. CustomMetrics 为 Decimals（0-6）与阈值加 `NumberInput`/本地校验和 `aria-invalid`；失败消息就地显示；
  4. 修复 `CustomMetrics` 删除按钮 aria-label 为 `t("...", { name })`，并抽取整页文案；
  5. e2e：`,,,` 不可保存且有提示；模拟 PUT 500 模态内可见错误；无效 decimals 被拦截。
- **验收与测试建议**：中英文/明暗主题下模态内错误可见；错误与字段关联；保存中按钮禁用；无静默失败。
- **关联 issue/去重**：部分重复 #1526 第 11 项与 #1195 F3；模态错误可见性为新增。
- **置信度**：高。

### F-SETTINGS-10 OptimizationProposalsSection：列表 loading/error 未处理，失败被显示成“没有待处理提案”

- **页面/组件**：`OptimizationProposalsSection.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/settings/OptimizationProposalsSection.tsx:60-63` 查询 `["optimization-proposals"]` 未传 `retry:false`/错误展示；`:111-115` 只把 `listQuery.data?.items ?? []` 传给列表，未传 `isLoading/isError/refetch`。
  - `:28` `items.length === 0` 时固定输出 “No pending optimization proposals.”；无加载骨架、无错误重试。
- **当前行为**：网络失败/接口 500 时用户看到“没有待处理提案”，误以为没有优化建议；无重试按钮。
- **运行时核实（2026-12-15）**：`/api/admin/proposals` 500 时 section 显示 “No pending optimization proposals.”，无 alert、Retry 0。
- **标准/共识/项目规范**：impeccable 状态完整性（错误不得伪装为空）；#1195 D9 状态覆盖。
- **用户影响**：优化师误判无待处理项，错过止损/扩量时机。
- **建议修复**：
  1. 将 `isLoading/isError/error/refetch` 传入 `ProposalsList`，分别渲染 Loading/错误+Retry/空态；
  2. 列表请求加合理重试策略或错误提示；
  3. 空态与“加载失败”使用不同 `data-testid`，便于 e2e；
  4. `listQuery` 失败时保留扫描/审核操作可用性说明；
  5. 增加 500/超时 e2e。
- **验收与测试建议**：接口失败显示 alert + Retry，重试成功渲染列表；加载时显示骨架/状态文本；空态仅真正 0 条时出现。
- **关联 issue/去重**：新增（#1526 未覆盖）。
- **置信度**：高。

### F-SETTINGS-11 Optimization proposals 可 Approve/Reject 但无法 Apply/Execute：批准后不会执行

- **页面/组件**：`OptimizationProposalsSection.tsx`（后端已有 apply 端点）
- **严重度**：P1
- **代码证据**：
  - `web/src/pages/settings/OptimizationProposalsSection.tsx:79-90` 只调用 `/api/admin/proposals/:id/review`；`:40-45` 仅有 Approve/Reject 按钮，无 Apply/Execute 操作；全仓前端搜索无 `/proposals/:id/apply` 调用。
  - 后端已有 `POST /api/admin/proposals/:id/apply`：`src/routes/proposals.ts:156-199` 调用 `executeApprovedProposal`、更新 executed、写审计并刷新缓存；`:76-96` review 只改状态。
  - e2e `e2e/settings.spec.ts` 无提案执行测试。
- **当前行为**：用户点 Approve 只把提案标记为 approved；要真正暂停/拉黑/扩量/降价必须通过 API/CLI 调 `/apply`，管理台没有入口。页面标题/描述仍写“Propose-Only…manual approval”，用户可能理解为批准即执行，或误以为没有真正生效。
- **运行时核实（2026-12-15）**：点击 Approve 仅发出 `POST /api/admin/proposals/p1/review`（body `{decision:"approved"}`），未发出 `/apply`；section 内按钮只有 Scan Zones (24h)/Approve/Reject，无 Apply/Execute。
- **标准/共识/项目规范**：操作面需完成“审查→执行→结果/审计”闭环；impeccable 状态完整性/破坏性动作确认。
- **用户影响**：优化师批准了止损/改价提案，但投放没有变化，造成错误决策和可能的损失；对系统“人工批准是否生效”失去信任。
- **建议修复**：
  1. 明确产品语义：若批准后需执行，增加 “Execute” 按钮（仅 approved 状态显示）调用 `/proposals/:id/apply`，成功后展示 before/after、写成功提示并刷新列表；
  2. 若执行是破坏性的/影响外部投放，使用 `ConfirmDialog` 展示变更摘要、影响目标和 before/after 预期；
  3. 在列表展示状态（pending/approved/rejected/executed/failed）及 `reviewedBy`、执行错误，避免只查 pending 看不到执行结果；
  4. 后端已有 409/422，用于前端展示可恢复错误；保留重试；
  5. 增加 e2e：approve → execute → 状态变 executed、失败重试、错误分支；API 契约复用现有单测。
- **验收与测试建议**：批准后可执行且只能执行 approved；执行结果可见；重复执行返回 409 有提示；审计日志记录 executor。
- **关联 issue/去重**：新增；后端测试注释提及 #1190，可关联。
- **置信度**：高（后端端点存在且前端无调用；产品预期需 lead 确认“Propose-Only”语义）。

### F-SETTINGS-12 BrandingSettings 加载中显示“未上传”空态，失败无重试

- **页面/组件**：`BrandingSettings.tsx`
- **严重度**：P2
- **代码证据**：`web/src/pages/settings/BrandingSettings.tsx:29` 查询无 loading/error 分支；`:70-74` `assets = q.data?.assets`，`:129-131` 无 asset 即输出 `No {kind} uploaded.`；`:97` 只禁用按钮；`:146-150` `q.error` 只显示 message，无 Retry。
- **当前行为**：请求未完成时用户先看到“No logo uploaded”/“No favicon uploaded”，可能误以为品牌资产丢失并重复操作；网络错误时无法重试，只能刷新。
- **运行时核实（2026-12-15）**：延迟 1.5s、随后 500 时，加载期间先显示 “No logo uploaded.” / “No favicon uploaded.”；失败后只剩 “branding boom”，无 Retry。
- **标准/共识/项目规范**：impeccable 状态完整性；品牌资产对壳层/登录页有实际影响，加载中不应呈现错误空态。
- **用户影响**：误判资产状态，可能在加载中触发上传/删除；错误态不可恢复。
- **建议修复**：
  1. 增加 loading 分支（按钮 loading/骨架/文字），加载中不渲染 “No ... uploaded”；
  2. 错误态显示可读错误 + Retry 按钮（或自动重试）；
  3. 上传/删除成功后显示 `role="status"` 成功反馈；
  4. 抽取所有硬编码英文到 i18n（见 F-I18N-01）；
  5. 补 e2e：延迟 GET 断言不出现空态；500 显示重试并恢复。
- **验收与测试建议**：加载/失败/空/有资产四态可区分；错误可恢复；慢网下无错误空态闪现。
- **关联 issue/去重**：新增（#1526 未覆盖 Branding 状态）。
- **置信度**：高。

### F-SETTINGS-13 AlarmRulesSection 客户端不校验阈值范围/冷却，且创建表单触控/标签较弱

- **页面/组件**：`AlarmRulesSection.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/settings/AlarmRulesSection.tsx:29-39` `buildRulePayload` 直接使用 `threshold`/`cooldownMin`；`:95-137` 创建表单仅 `disabled={busy || !id.trim()}`，未校验 `roiBelow`/conversionDropRate（标签写明 0.05–1.0）/capRatio（0.1–1.0）范围，也未限制阈值为数字/有限值；NumberInput `:113-119` 无 min/max。
  - `:54-72` 使用 `size="xs"` 的 Select/NumberInput；`:183` 删除按钮 size xs；触控目标偏小（见 F-SHELL-05）。
  - 规则列表 `:178` 直接展示 `r.metric`/`r.channel` 原始枚举与英文文案，未 i18n。
- **当前行为**：用户可输入超出标签范围/空/负值阈值，提交后由服务端拒绝（或写入异常值），错误只显示 mutation error；创建按钮仍可触发；规则 ID 可覆盖已有规则且无提示。
- **运行时核实（2026-12-15）**：阈值输入 999 后无 alert 且直接发出 `PUT /api/admin/alarm-rules/roi-loss`，body 含 `{metric:"roi", channel:"feishu", cooldownMs:3600000, roiBelow:999}`；客户端未拦截。
- **标准/共识/项目规范**：impeccable 校验时机与错误恢复；WCAG 3.3.1/3.3.2。
- **用户影响**：创建规则失败率高，尤其移动端误触/输入；误覆盖已有规则可能造成监控缺失。
- **建议修复**：
  1. 在 `buildRulePayload` 前按 metric 校验范围并用 `aria-invalid` + 字段级错误提示；NumberInput 设 min/max/step；
  2. 冷却分钟要求 ≥1 整数；
  3. 规则 ID 已存在时提示将覆盖（PUT）或禁用创建需确认；
  4. 移动端将 size 提升至 sm/44px 目标；
  5. 规则列表展示翻译后的 metric/channel/阈值文案；增加校验与移动端 e2e。
- **验收与测试建议**：越界值就地拦截不发 PUT；合法值可创建；覆盖已有 ID 有明确提示/确认；375px 触控达标。
- **关联 issue/去重**：新增（与 #1526 表单校验主题相关）。
- **置信度**：高。

### F-SETTINGS-14 Monitoring 页错误无重试、达标率恒绿、非 SettingsShell 风格且混合语言

- **页面/组件**：`Monitoring.tsx`（`/settings/monitoring`，路由见 `router.tsx:91-97`）
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/settings/Monitoring.tsx:144-148` 查询 `retry:false`；`:164-167` 错误只渲染文本，无 Retry/刷新按钮；`:162-163` loading 仅文本。
  - `:98-104` 与 `:134` 只要 `goodRatio` 非 null 就使用 `text-[var(--tc-pos)]` 绿色显示，无论达标率 0% 还是 100%，颜色语义误导。
  - `:101,107,127,154-169,180` 中文/英文硬编码混排；页面不使用 `SettingsShell`，标题 `text-xl` 与其它设置页 `page-title` 28px 不一致、无帮助入口。
  - 窗口切换 `WindowToggle` `:62-81` 按钮无 `aria-pressed`/group 语义，激活只靠背景色；触控高度约 30px。
- **当前行为**：接口失败无法重试；低达标率也被渲染成绿色“成功”色；语言/标题/窗口控件语义不统一。
- **运行时核实（2026-12-15）**：`/api/admin/rum/summary?hours=24` 500 时显示中文错误文本，无 Retry；成功数据 `goodRatio=0.1` 时 “10.0%” computed `color: rgb(22,101,52)`（`--tc-pos` 绿色），确认恒绿语义误导。
- **标准/共识/项目规范**：gstack/impeccable 状态完整性与语义色；WCAG 1.4.1 颜色不作为唯一语义（当前虽有百分比文本，但绿色暗示与数值矛盾）；项目 Settings 页面壳层一致性。
- **用户影响**：误读 CWV 达标情况；失败后只能整页刷新；中文界面混排英文/英文界面混排中文。
- **建议修复**：
  1. 错误态加 Retry/刷新按钮，loading 用 skeleton/明确状态；
  2. 达标率根据阈值/比率计算 tone（green/warning/danger），或统一使用中性色 + 文本标签，避免恒绿；
  3. 使用 `SettingsShell` 或统一 `page-title`/帮助主题，抽取全部中英文到 locale；
  4. WindowToggle 改用 Mantine `SegmentedControl`（自带 radiogroup/键盘/触控）；
  5. 增加 e2e：500 重试、窗口切换 URL/请求参数、Axe。
- **验收与测试建议**：三态可区分；低达标率不呈成功色；中英文单语；z-index/布局与 Settings 一致。
- **关联 issue/去重**：新增（#1195 D9 的 RUM 页可能未涵盖 UI 细节）。
- **置信度**：高（错误无 Retry/硬编码语言确定）；语义色产品预期需确认。

### F-SETTINGS-15 Mantine 默认填充主按钮白字对比度不足：System 的 Save Rule / Scan Zones 在四主题均 axe serious

- **页面/组件**：`AlarmRulesSection.tsx`、`OptimizationProposalsSection.tsx`、`TcMantineProvider.tsx`、`styles.css`
- **严重度**：P1
- **代码证据**：
  - `web/src/pages/settings/AlarmRulesSection.tsx:127-136` `<Button fullWidth ...>Save Rule</Button>`（Mantine 默认 filled）；`OptimizationProposalsSection.tsx:101-103` `<Button size="sm" ...>Scan Zones (24h)</Button>`（默认 filled）。
  - `web/src/components/TcMantineProvider.tsx:52` `--mantine-primary-color-filled: var(--tc-accent)`；`web/src/styles.css:120,55` light 下 `--tc-accent: #1d94c4`；Mantine 默认 filled 按钮文字为白色。
  - 运行时（light）computed：Save Rule / Scan Zones 文字 `rgb(255,255,255)`、背景 `rgb(29,148,196)`、font-size 16px/font-weight 400，对比度 **3.451:1**；axe 在 light/dark/soft/dark-hc 四主题均对 `button[data-block="true"]` 与 `[data-testid="proposals-scan-zones"]` 报 `color-contrast` serious。
- **当前行为**：系统设置页中这两个主操作按钮（及其它使用 Mantine 默认 filled 的按钮）文字与背景对比度低于 AA，四主题均不达标；项目既有 `.tc-btn-primary` 用 `--tc-primary` 绿底 + `--tc-on-success` 深字（约 8.95:1），两套按钮体系不一致。
- **标准/共识/项目规范**：WCAG 2.2 AA 1.4.3 普通文本 4.5:1；项目 `styles.css:71-73,100-101` 明确 primary 前景用 `--tc-on-success` 以达 4.5；#881 设计 token/Mantine 组件层收敛。
- **用户影响**：低视力用户/浅色或暗色环境下按钮文字难读；axe 严重违规阻断无障碍合规验收；用户可能误触或无法辨认主操作。
- **建议修复**：
  1. 在 `MantineProvider`/theme 中统一覆盖 Mantine filled Button 颜色变量：使用 `--tc-primary` + `--tc-on-success`（或按 accent 计算达 4.5 的前景/背景对），并覆盖 hover/active/disabled 态；
  2. 或在 `AlarmRulesSection`/`OptimizationProposalsSection` 改用 `.tc-btn tc-btn-primary`；但优先修全局 Mantine 组件层，避免其它页面复发；
  3. 对三套 accent（blue/green/violet）× 四主题（light/soft/dark/dark-hc）计算对比度并加单测/契约测试；
  4. 扩展现有 `a11y-contrast.spec.ts` / 运行时 axe 到 `/settings/system`、Alarm/Proposal 操作区；
  5. 修复后重跑 axe，确保 Save Rule/Scan Zones 在四主题 0 serious。
- **验收与测试建议**：四主题 × 三 accent 下 Mantine filled 按钮文本对比度 ≥4.5；axe color-contrast 0 serious；hover/focus/loading 状态同色系可读。
- **关联 issue/去重**：新增；与 F-MAINT-07 同属对比度收尾（不同 token/组件），关联 #718/#549/#881。
- **置信度**：高（运行时 computed + axe 四主题核实）。

### F-I18N-01 设置/维护/用户/集成大量页面未抽取 i18n（本范围内多数页面 `useTranslation` 为 0）

- **页面/组件**：`SettingsShell.tsx`、`MainSettings.tsx`、`SystemSettings.tsx`、`BrandingSettings.tsx`、`GeoDbs.tsx`、`CustomMetrics.tsx`、`Monitoring.tsx`、`SettingsAudit.tsx`、`AlarmRulesSection.tsx`、`OptimizationProposalsSection.tsx`、`maintenance/*` 全部、`Users.tsx`（部分）、`users/ApiKeysModal.tsx`、`Integrations.tsx`（部分）、`IntegrationDetail.tsx`、`RouteErrorBoundary.tsx`
- **严重度**：P1
- **代码证据**（静态检索 `useTranslation` 结果与本文件行号）：
  - Settings：`SettingsShell.tsx:59,68` 固定英文 `Saved`/`Saving…`/`Save`；`MainSettings.tsx:62-292` 全英文 + 中文提示 `:149,153,157,204`；`SystemSettings.tsx:35-160`；`BrandingSettings.tsx:100-163`；`GeoDbs.tsx:236-485`；`CustomMetrics.tsx:66-296`（且 `:123` 中文 aria-label）；`Monitoring.tsx:101-181`；`SettingsAudit.tsx:22-26,74-106`；`AlarmRulesSection.tsx:17-270`；`OptimizationProposalsSection.tsx:28-105`。
  - Maintenance：`Archive.tsx` 全文（tab/标题/警告/确认文案）；`GeoProfiles.tsx:67-199`（`:142` 中文 aria-label）；`ImportConversions.tsx:341-651`；`Logs.tsx:451-864`；`S2SLogs.tsx:95-305`。
  - Users/Integrations：`Users.tsx:81-82,187-194,351-439`（`useTranslation` 只覆盖少量列标题/API key）；`ApiKeysModal.tsx:33,91-98` 等；`Integrations.tsx:252-256` 混入中文说明；`IntegrationDetail.tsx:21-53` 全英文。
  - 日期格式：`Archive.tsx:37`、`SettingsAudit.tsx:13`、`Users.tsx`/`ApiKeysModal.tsx:146` 使用无 locale 的 `toLocaleString()`，与 `display-timezone.ts` 固定 `en-US` 不一致（#1195 F3 已记）。
  - 结论：本范围内至少 15 个页面/组件没有完整 i18n 抽取，且存在中英混排与硬编码中文 aria-label。
- **当前行为**：切换到 zh-CN 后，设置/维护/用户/集成大量文案仍为英文（或中英混排）；切回 en-US 时中文提示仍出现；日期格式跟随浏览器区域而非界面语言。
- **运行时核实（2026-12-15）**：zh-CN 下 `/settings/main`、`/settings/system`、`/settings/privacy`、`/settings/branding`、`/settings/geo-dbs`、`/settings/custom-metrics`、`/settings/monitoring`、`/settings/audit`、`/maintenance/archive`、`/maintenance/geo-profiles`、`/maintenance/import`、`/maintenance/logs`、`/integrations/google-ads` 的 h1 分别仍为英文 `Main settings`、`System settings`、`Privacy`、`Branding`、`Geo & IP DBs`、`Custom metrics`、`RUM / Core Web Vitals`、`Settings audit`、`Archive`、`Geo profiles`、`Import conversions`、`Logs`、`How to integrate with Google Ads?`；仅 `/settings/bots`、`/settings/appearance`、`/settings/conversion-types`、`/users`、`/integrations` 为中文。
- **标准/共识/项目规范**：WCAG 3.1.1；项目 #474 双语文案契约；#1195 F3 P1 已明确 i18n 覆盖不完整。`docs/acceptance-contract.md:96-103` 要求中英状态一致体验。
- **用户影响**：中文投手在设置/日志/用户管理中看到大量英文；英文用户看到中文，影响可理解性与操作安全（尤其删除确认、错误说明、字段标签）。
- **建议修复**：
  1. 按模块为 Settings/Maintenance/Users/Integrations 建立 locale key 表，先补标题/字段标签/按钮/错误/确认/aria-label；
  2. 统一 `t()` 使用（可引入 `L()` 辅助但在两 locale 均落 key）；移除硬编码中文 aria-label；
  3. 统一 `formatLocale()` 与日期/数字格式，替换无 locale 的 `toLocaleString()`；
  4. 迁移前先补最小 e2e 断言：每个页面 zh/en 各渲染一次标题、主要按钮、空态/错误态；
  5. 将 i18n key 对齐检查纳入 CI（两份 locale 键集检查），并更新 `docs/i18n-implementation-plan.md` 状态。
- **验收与测试建议**：`i18nextLng=zh-CN` 遍历设置/维护/用户/集成主路由，可见文本与 aria-label 无英文残留（品牌/协议名白名单除外）；`en-US` 无中文残留；键集 667+ 对齐。
- **关联 issue/去重**：重复 #1195 F3（扩大证据范围）；与 F-SHELL-04 的壳层缺 key 互补。
- **置信度**：高（检索结果与代码行号核实）。

### F-MAINT-01 Logs/Archive/S2S/GeoDbs 的 Tab 与筛选状态全部在组件 state，刷新/返回/分享全丢

- **页面/组件**：`Logs.tsx`、`Archive.tsx`、`S2SLogs.tsx`、`GeoDbs.tsx`
- **严重度**：P1
- **代码证据**：
  - `web/src/pages/maintenance/Logs.tsx:146-152` `tab/search/level/category/action/window` 全 `useState`；`:469-478` 切 tab 清空筛选；无 `useSearchParams`。
  - `web/src/pages/maintenance/Archive.tsx:42` `tab` `useState`。
  - `web/src/pages/maintenance/S2SLogs.tsx:57-60` `view/draft/filters/cursors` 全 `useState`；`:78-84` 切视图重置。
  - `web/src/pages/settings/GeoDbs.tsx:186` `tab` `useState`。
- **当前行为**：刷新页面回到默认 System/Campaigns/queue/databases；浏览器后退无法恢复用户刚看的 tab/搜索; 复制 URL 无法分享同一筛选结果；S2S 的日期/实体类型/状态筛选也会丢。
- **运行时核实（2026-12-15）**：Logs 切 Received postbacks 后 URL 无 query、reload 回 System；Archive 切 Offers 后 URL 无变化、reload 回 Campaigns；GeoDbs 切 settings 后 URL 无变化、reload 回 databases；S2S 切 Attempt history 后 URL 无 query，reload 后 S2S 按钮随 Logs tab 重置而消失。
- **标准/共识/项目规范**：impeccable #3 URL 状态保持；#1526 第 5 项已明确；项目其它页面（点击/转化日志、报表）已有 URL state 基础设施可复用。
- **用户影响**：运营在日志/归档中跨页排查时刷新/返回丢上下文，需要重新选择；无法给同事发送精确视图。
- **建议修复**：
  1. 定义 URL query schema（如 `tab=logs|archive`、`view=queue|attempts`、`q`、`level`、`category`、`action`、`since`、`until`），用 `useSearchParams` 读写；
  2. 切换 tab/视图用 `replace` 避免污染历史，筛选应用可 `push`；保持默认值不写 URL；
  3. 深链解析做白名单校验（非法值回落默认），避免 XSS/无效请求；
  4. Archive/Logs/S2S/GeoDbs 共用 hook，减少 4 份重复；
  5. 增加 e2e：刷新/后退/直接访问带 query URL 恢复状态。
- **验收与测试建议**：`/maintenance/logs?tab=Received+postbacks&level=error&q=...` 直接打开渲染对应 tab 与筛选；刷新/后退一致；非法 query 安全回落。
- **关联 issue/去重**：重复 #1526 第 5 项（仍开放）；S2S 筛选与 GeoDbs 为补充。
- **置信度**：高。

### F-MAINT-02 Archive/Logs Tab 缺 tablist/tab/aria-selected 与方向键，Archive 9 个 tab 移动端折行

- **页面/组件**：`Archive.tsx`、`Logs.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/maintenance/Archive.tsx:121-138` tab 栏为 `div` 内普通 `<button>`，无 `role="tablist"`/`role="tab"`/`aria-selected`，无 Arrow/Home/End；`flex-wrap gap-6` 在 375px 折 3-4 行，激活底线悬空（#1526 第 6 项）。
  - `web/src/pages/maintenance/Logs.tsx:464-488` 同样普通 button，`flex-nowrap overflow-x-auto` 避免了折行但无 tab 语义/方向键；点击目标高度仅文本+`pb-2`，移动端约 30px。
  - Logs 的筛选 select/input 使用原生控件但标签 aria-label 英文硬编码。
- **当前行为**：读屏用户不知道这是一组 tab/当前选中哪一项；键盘无法用方向键切换；移动端 Archive tab 排布散乱、触控小。
- **标准/共识/项目规范**：WAI-ARIA Tabs 模式；`docs/mobile-checklist.md` 触控/布局；#1526 第 6 项。
- **用户影响**：键盘/读屏操作困难；移动端多行 tab 占据视野并易误触。
- **建议修复**：
  1. 使用 Mantine `Tabs` 或手写完整 `role="tablist"/tab/aria-selected/aria-controls` + 方向键/Home/End；
  2. Archive tab 栏改为 `flex-nowrap gap-4 overflow-x-auto sm:flex-wrap sm:gap-6`，并保证每个 tab 最小高度 44px；
  3. Logs 同理，避免 375px 下只可横向滚动但无滚动提示；
  4. 选中态使用 `aria-selected` 而非仅边框/字重；
  5. 增加键盘与 375px e2e。
- **验收与测试建议**：Tab/Shift+Tab + 左右方向键可切换，焦点与选中一致；375px 单行可横向滚动且激活底线不悬空；Axe 无 tab 违规。
- **关联 issue/去重**：重复 #1526 第 6 项（仍开放）。
- **置信度**：高。

### F-MAINT-03 Logs「SSL」Tab 用当前时间伪造一条 OK 日志

- **页面/组件**：`Logs.tsx`
- **严重度**：P2
- **代码证据**：`web/src/pages/maintenance/Logs.tsx:307-317` 返回一条硬编码对象：`ts: new Date().toISOString()`、`level:"OK"`、`context:"cloudflare"`、message “TLS certificate and renewal are managed by Cloudflare…”。无 API 查询/无证书状态数据；`e2e/settings.spec.ts:366-367` 反而断言这条文本。
- **当前行为**：任意时间打开 SSL tab 都看到一条“刚刚（当前时间）成功”的记录，但实际上没有检查任何证书/域名；用户可能以为有实时证书巡检。
- **运行时核实（2026-12-15）**：打开 SSL tab 表格只有一行，时间 2026-12-15 12:03:02（测试当时 UTC 时间）、Level OK、context cloudflare，文案 “TLS certificate and renewal are managed by Cloudflare…”，确认是按当前时间伪造。
- **标准/共识/项目规范**：不得伪造可操作的运维状态（项目 `AGENTS`/验收要求不虚构管线步骤，`Logs.tsx:12-13` 注释也强调不虚构）；impeccable 状态可信度。
- **用户影响**：投放/运维依赖该页判断 TLS 状态会得到假安全信号；事故排查被误导。
- **建议修复**：
  1. 删除伪造行，改为静态说明卡片（不进入日志表、不作为 OK 记录），或显示“未采集证书状态”；
  2. 若要保留 SSL tab，接入真实证书/Cloudflare 状态 API（需后端契约与测试）；
  3. 明确该 tab 的数据源/更新时间/不可用状态；
  4. 更新 `e2e/settings.spec.ts:366-367` 的断言为真实契约；
  5. 在帮助/文档标注“SSL 维护日志当前未采集”。
- **验收与测试建议**：SSL tab 不再出现凭空 OK 行；空/不可用状态清晰；无伪造当前时间；相关测试更新。
- **关联 issue/去重**：新增（#1195 D9 伪入口/可信度主题相关）。
- **置信度**：高。

### F-MAINT-04 Archive 加载失败只有错误文本，没有重试按钮

- **页面/组件**：`Archive.tsx`
- **严重度**：P2
- **代码证据**：`web/src/pages/maintenance/Archive.tsx:46-52` 查询 `retry:false`；`:149-152` `q.error` 只渲染 `<p role="alert">{(q.error as Error).message}</p>`，未提供 refetch；`:145-148` loading 状态与错误状态互斥但无恢复入口。
- **当前行为**：网络瞬时失败后用户只能刷新整页或切 tab 重新触发；错误详情为原始 message。
- **运行时核实（2026-12-15）**：archive GET 500 时页面仅显示 “archive failed”，无 Retry 按钮；仍保留 tab/说明结构。
- **标准/共识/项目规范**：impeccable 错误可恢复；项目其他页面（GeoProfiles/Logs/SettingsPage）已有 Retry 模式。
- **用户影响**：归档恢复/删除操作入口加载失败后无法一键恢复，增加排查成本。
- **建议修复**：
  1. 在错误块加 `Retry` 按钮调用 `q.refetch()`，并显示 loading/禁用防连点；
  2. 用 `formatSettingsError`/统一错误格式化包装；
  3. 错误时保留 tab 栏与标题，不丢失上下文；
  4. 归档操作 mutation 错误已有 alert，保留；
  5. 补 500/重试 e2e。
- **验收与测试建议**：模拟失败显示 Retry，点击后成功加载表格；重试期间按钮禁用；错误可读且不含堆栈。
- **关联 issue/去重**：新增（Archive 状态完整性）。
- **置信度**：高。

### F-MAINT-05 Import conversions 映射区在 375/390px 仍固定两列，130px 标签挤压 select

- **页面/组件**：`ImportConversions.tsx`
- **严重度**：P1
- **代码证据**：
  - `web/src/pages/maintenance/ImportConversions.tsx:490-520` `div className="mb-6 grid max-w-4xl grid-cols-2 gap-3"`；每个 label `:492` `flex items-center gap-3 text-sm`，内部 label span `:493` `w-[130px] shrink-0`，select `:497-500` `className="tc-select w-full"`。
  - 在 375px 视口 main 可用宽度约 343px（`AppShell.tsx:552` `px-4`），两列每列约 165px；`w-[130px]` + gap 12 只剩约 23px 给 select，select 的 `w-full` 与控件最小内容宽度会撑开/挤压该列。运行时（2026-12-15）实测 grid tracks 165.5px×2、每个 select 宽 44px、`scrollWidth=380 > innerWidth=375`（溢出 5px），已确认。
- **当前行为**：移动端映射每个字段分两列，必填标签与下拉框被压到极窄，可能产生横向滚动/重叠，用户无法可靠映射列。
- **运行时核实（2026-12-15）**：375×812 上传 `click_id,revenue` CSV 后，`documentElement.scrollWidth=380 > innerWidth=375`；映射 grid `gridTemplateColumns="165.5px 165.5px"`；13 个 select 每个宽 44px，label 宽 165.5px，确认挤压与 5px 横向溢出。
- **标准/共识/项目规范**：gstack-design-review 要求 375/390 无横向溢出；`docs/mobile-checklist.md`；impeccable 移动端筛选可达性。
- **用户影响**：移动端导入 CSV 的必经步骤（映射）几乎不可用，用户只能切桌面完成。
- **建议修复**：
  1. 外层改 `grid-cols-1 sm:grid-cols-2`，移动端标签在上、下拉全宽；
  2. 小屏把 `w-[130px] shrink-0` 改为 `sm:w-[130px]`（移动端标签行 `w-full`/block），保证 select 可用宽度；
  3. 给 grid 项 `min-w-0`，避免 flex 子项溢出；
  4. 加 375×812 与 390×844 e2e 测量映射区每个 label 不超出面板/无横向滚动；
  5. 视觉验收明暗主题。
- **验收与测试建议**：375/390 下映射区单列、每个 select 宽度充足、页面 `scrollWidth <= innerWidth`；桌面保持两列。
- **关联 issue/去重**：新增（#1526 未覆盖 Import 响应式）。
- **置信度**：高（375×812 运行时已复现溢出与 44px 控件宽）。

### F-MAINT-06 Import conversions：同文件重选无 change、错误/进度无 ARIA 播报、错误表截断无说明

- **页面/组件**：`ImportConversions.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/maintenance/ImportConversions.tsx:440-447` file input `onChange={(e) => void onFile(e.target.files?.[0])}` 后未清空 `e.target.value`；`:456-475` Clear 按钮只清 React state/`pasteText`，不重置 `fileRef.current.value`。因此用户 Clear 或出错后再次选择**同一文件**时浏览器不会触发 change，页面不响应。
  - `:479-486` 错误 `<p>` 无 `role="alert"`；`:589` progress 无 `role="status"`/aria-live；`:593-638` summary 无 role。
  - `:654-669` 错误表只渲染 `shownErrors.slice(0, 50)`，界面未说明仅展示前 50 条（下载按钮则导出全部）。
- **当前行为**：重复选择同一文件无效；读屏用户听不到校验/导入错误与进度更新；用户误以为错误只有 50 条。
- **运行时核实（2026-12-15）**：选中 test.csv 后 file input value 为 `C:\fakepath\test.csv`，点击 Clear 后仍为同值（未清空）；空数据 CSV 触发 `[data-testid="import-error"]` 文本 “CSV needs a header row and at least one data row.”，但 `role=null`、`aria-live=null`；progress/summary 的 role 仅静态核对。
- **标准/共识/项目规范**：WCAG 4.1.3 状态消息（错误需 alerted）、输入事件生命周期；impeccable 错误/进度状态可见。
- **用户影响**：用户修复文件后重选同文件没有反馈，容易以为页面坏了；长导入读屏无法获知进度；错误报告理解偏差。
- **建议修复**：
  1. input onChange 读取文件后立即 `e.target.value = ""`（或 Clear 时重置 `fileRef.current.value`），允许重复选择；
  2. 错误容器加 `role="alert"`，进度/摘要加 `role="status" aria-live="polite"`，避免频繁播报可用节流；
  3. 错误表头/底部注明“仅展示前 50 条，共 N 条；下载全部”；下载按钮 aria 名称说明；
  4. Cancel/Import 状态在 aria-live 中明确“已暂停/已取消/完成”；
  5. 补 e2e 同文件重选、aria-live 断言与 51+ 错误场景。
- **验收与测试建议**：同文件重选触发解析；错误/进度可被读屏；50 条限制有文案；下载内容与总数一致。
- **关联 issue/去重**：新增（#1526 未覆盖）。
- **置信度**：高。

### F-MAINT-07 Logs 成功/重试文本用 `--tc-success` 填充色（2.20:1）且 Clean log 危险按钮 3.50:1 不达 AA

- **页面/组件**：`Logs.tsx`
- **严重度**：P1
- **代码证据**：
  - `web/src/pages/maintenance/Logs.tsx:758`（表格 Retry / Delivery 列）与 `:830`（详情弹层）`r.retryTone === "ok" ? "text-[var(--tc-success)]"`。
  - `web/src/styles.css:113` `--tc-success: var(--base-green-400)` = `#65c367`；`:73` 注释说明绿色主要用于实底按钮，并专门有 `--tc-success-strong`（`:114,42` `#2e7d32`）作文本色；白色/浅色 surface 上 `#65c367` 对比度约 2.20:1，低于普通文本 4.5:1。
  - `web/src/styles.css:362-370` `.tc-btn-danger` 用 `--tc-danger-bg` `#fef2f2` 底 + `--tc-danger-accent` `#e24b71` 字；运行时计算对比度 3.504:1，Logs “Clean log” 按钮使用 `.tc-btn tc-btn-danger`（`Logs.tsx:597-610`）。
  - `e2e/a11y-contrast.spec.ts:44-50` 只覆盖 Dashboard/Campaigns/Offers/Clicks/Settings Main，未覆盖 `/maintenance/logs`。
- **当前行为**：浅色主题下交付成功状态文本对比度严重不足；虽然 `retryLabel` 另有文本（非纯颜色），但可读性/合规失败。
- **运行时核实（2026-12-15）**：浏览器计算 `--tc-success` = `rgb(101,195,103)` 对 `--tc-surface` `rgb(255,255,255)` 比值 **2.1977**，`--tc-success-strong` = **5.127**；`.tc-btn-danger` 对 `--tc-danger-bg` = **3.504**。axe 在 light/soft 主题对 `/maintenance/logs` 的 `.tc-btn-danger` 报 serious `color-contrast`；dark/dark-hc 未报（Light/soft 需修）。
- **标准/共识/项目规范**：WCAG 2.2 AA 1.4.3 对比度（普通文本 4.5:1）；项目已有 token 约定（`--tc-success` 实底、`--tc-success-strong` 文本，`styles.css:95-101`）；#718/#549 曾修同类问题。
- **用户影响**：浅色环境下成功/重试状态难读，低视力用户受影响；与项目既有对比度达标承诺矛盾。
- **建议修复**：
  1. 将两处文本 token 改为 `var(--tc-success-strong)`（或 `--tc-pos`），保持四主题对比度；
  2. 全仓检查 `text-[var(--tc-success)]` 消费者，统一用 strong 文本 token；
  3. `.tc-btn-danger` 文本改用深红/提高前景对比（例如 `--tc-danger` #e53935 或更深文本），并核对 light/soft 达到 4.5；或按现有 token 约定重新选定危险按钮文本 token；
  4. 补 token 对比度单测/扩展 `a11y-contrast.spec.ts` 覆盖 `/maintenance/logs`（明暗）；
  5. 确认 retryTone 的 `ok` 状态同时有文本/图标语义，不仅颜色，并视觉回归截图。
- **验收与测试建议**：Logs 表与详情在 light/dark/soft/dark-hc 下状态文本对比度 ≥4.5；Axe color-contrast 0 serious/critical。
- **关联 issue/去重**：新增（与 #718/#549 同类，建议作为对比度收尾项）。
- **置信度**：高。

### F-INT-01 IntegrationDetail 是占位页、CAPI 卡片无详情链接，e2e 仍断言“6 张卡片可进详情”

- **页面/组件**：`Integrations.tsx`、`IntegrationDetail.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/Integrations.tsx:221-233` 只有 `StaticCard` 渲染 `<Link to={/integrations/${slug}}>`；`:234-247` `CapiCard` 渲染 `<CapiCardShell>`（`div`），不是链接，Google Ads/TikTok/Facebook conversion 三张 CAPI 卡片无详情页入口。
  - `web/src/pages/IntegrationDetail.tsx:24-54` 只有禁用 `Add account` 按钮、禁用搜索框、空表（`rows={[]}`）和静态“not implemented yet”说明；`NAMES` 支持 6 个 slug，但页面无实际账户/配置能力。
  - `e2e/settings.spec.ts:325-340` 断言点击 `integration-google-ads` 进入 `/integrations/google-ads` 且看到标题；但该卡片是 div，不会导航，测试与当前实现矛盾。
- **当前行为**：用户在集成卡片页看到的 Google Ads/TikTok/Facebook CAPI 卡片可直接配置（CAPI 表单），但没有详情页入口；静态卡片进入占位页，页面上大部分控件禁用；e2e 的“6 张卡片可进详情”会出现失败/假阳性风险。
- **运行时核实（2026-12-15）**：`/integrations` 只有 3 个 `a[href^="/integrations/"]`（facebook-cost、cloudflare、namecheap）；点击 Google Ads CAPI 卡片后 URL 仍为 `/integrations`；直接访问 `/integrations/google-ads` 时 Add account 与 Search account 均 disabled、表格只有空态。
- **标准/共识/项目规范**：impeccable 伪入口/信息架构；操作面不应以占位深页充当功能；#1195 伪入口主题。
- **用户影响**：用户点击静态集成期待账户连接却只能看到禁用控件；CAPI 卡片与详情页 IA 不一致；测试不可信。
- **建议修复**：
  1. 明确每个集成类型的入口语义：若 CAPI 已有配置，详情页应承载/链接到对应 CAPI 配置，或将 CAPI 卡片也做成可进入详情的入口；
  2. 对未实现功能，避免可点击卡片进入禁用页面——改为 disabled 卡片/Tooltip，或把详情页改为文档说明 + 明确的“未实现”状态，不展示禁用假控件；
  3. 修正 `e2e/settings.spec.ts:325-340`：CAPI 卡片断言配置能力/静态卡片断言详情；补充 3 个 CAPI slug 的路由测试；
  4. `IntegrationDetail` 无 i18n，一并迁移；
  5. 若近期不实现，更新导航/卡片标注与帮助文案，避免伪覆盖。
- **验收与测试建议**：集成卡片视觉与可点击性一致；详情页无“disabled 假功能”误导；e2e 通过且断言与真实行为一致；移动端卡片不溢出。
- **关联 issue/去重**：新增；与 #1195 伪入口主题相关（Delete statistics 之外的新实例）。
- **置信度**：高。

### F-INT-02 Integrations CAPI：未保存草稿驱动状态徽标/Test/Dispatch 可用性，操作对象却是已保存配置

- **页面/组件**：`Integrations.tsx`
- **严重度**：P1
- **代码证据**：
  - `web/src/pages/Integrations.tsx:113-119` `config = draft[platform] ?? serverConfig[platform]`（草稿优先）。
  - `:299` `const ready = config.enabled && tokenConfigured;`；`:313-321` 状态徽标使用 `config.enabled`；`:327-335` checkbox 写草稿。
  - `:389-406` Test/Dispatch 按钮的 `disabled` 基于 `ready`/`busy`（草稿状态）；实际 `testMutation`/`syncMutation` 请求 `/api/admin/integrations/capi/...` 使用服务端已保存配置（`lib/integrations-capi.ts` 未传草稿）。
  - Save 按钮 `:380-388` 只要求 `config.enabled && !config.sourceId.trim()`；无 dirty 状态标识。
- **当前行为**：用户把 Enabled 从关闭改为开启但未保存，徽标立即显示“已启用”，Test/Dispatch 立即可点；点击后服务器可能按旧的关闭配置执行或返回错误，用户看到的状态与实际请求不一致；页面刷新后未保存草稿丢失。
- **运行时核实（2026-12-15）**：Facebook 卡片初始徽标“未启用”、Test disabled=true；仅勾选 enabled 不点 Save，徽标变“已启用”、Test disabled=false、Save 仍可用（草稿驱动状态已复现）。
- **标准/共识/项目规范**：impeccable 状态完整性/表单与副作用一致性；操作面不能把草稿当已生效；破坏性/外部副作用（发送转化/测试事件）需明确当前生效配置。
- **用户影响**：运营误以为配置已启用/已保存，可能发出错误测试事件或误判同步结果；支持排障困难。
- **建议修复**：
  1. 明确状态来源：徽标展示 `serverConfig` 的已保存状态，草稿只在表单内显示（可加“未保存”标记）；
  2. 计算 `dirty`（比较 draft 与 serverConfig），有草稿时禁用 Test/Dispatch 或提示“先保存”；Save 按钮根据 dirty 控制；
  3. 或在 Test/Dispatch 请求中显式提交当前草稿并让服务端按草稿校验（需后端契约变更，优先方案 1）；
  4. 切换卡片/离开页面时增加未保存提示（可复用 F-SETTINGS-01 的 blocker）；
  5. 补 e2e：未保存切换 enabled 时徽标不提前变、Test/Dispatch 禁用/提示；保存后才启用。
- **验收与测试建议**：草稿 vs 已保存状态在 UI 上可区分；Test/Dispatch 只对已保存/已启用配置可用；无静默丢草稿；明暗/移动布局正常。
- **关联 issue/去重**：新增（#1526 表单/状态主题的集成页实例）。
- **置信度**：高。

### F-INT-03 Integrations 加载失败无重试且 `loading` 永远为 true（status undefined）

- **页面/组件**：`Integrations.tsx`
- **严重度**：P2
- **代码证据**：`web/src/pages/Integrations.tsx:106-121` `statusQuery` `retry:false`；`loading = status === undefined || statusQuery.isFetching`；`:214-218` `loadError` 仅文本；`:327-354` 及按钮 `:384,393,402` 全部 `disabled={loading}`。
- **当前行为**：CAPI 状态请求失败后 `status` 保持 undefined，`loading` 永远 true，所有输入与按钮一直禁用；只有一条错误文案，无 Retry，无法恢复。
- **运行时核实（2026-12-15）**：CAPI GET 500 时页面显示“集成状态加载失败”，无 Retry，卡片 checkbox disabled=true。
- **标准/共识/项目规范**：impeccable 错误态可恢复；加载态与失败态必须分开。
- **用户影响**：网络临时故障后整个 CAPI 配置区变成死区，只能整页刷新。
- **建议修复**：
  1. 将 `loading` 与 `error` 分离：error 时不再视为 loading，按钮是否可用由 `status`/error 决定；
  2. 错误区提供 `statusQuery.refetch()` Retry；
  3. 保留已缓存 `serverConfig` 时允许只读查看并提示刷新；
  4. 用 `formatSettingsError` 统一错误格式；
  5. 补 500/重试 e2e。
- **验收与测试建议**：失败显示 Retry 且不永久禁用；重试恢复后表单可用；无控制台异常。
- **关联 issue/去重**：新增。
- **置信度**：高。

### F-INT-04 Users 页面在 `/auth/me` 失败时永久 Loading；列表错误无重试

- **页面/组件**：`Users.tsx`、`use-me.ts`
- **严重度**：P2
- **代码证据**：
  - `web/src/lib/use-me.ts:26-37` `loaded = q.isSuccess`，查询 `retry:false`；失败时 `loaded` 永远 false。
  - `web/src/pages/Users.tsx:73` `if (!meLoaded || users.isLoading) return <section data-testid="users-page">Loading…</section>;` → `/api/admin/auth/me` 500/网络失败时 Users 永远显示 Loading，无错误提示。
  - `:74-83` `users.error` 只显示 `Load failed: ...` 无重试按钮。
- **当前行为**：鉴权接口/用户列表接口失败时用户看到永久 Loading 或无法重试的错误；无标题/无页面结构。
- **运行时核实（2026-12-15）**：`/api/admin/auth/me` 500 后等待 1.8s，`/users` 显示 “Loading…”，alert/Retry 均为 0。
- **标准/共识/项目规范**：impeccable 状态完整性/错误恢复；项目 `apiFetch` 对 401 处理但 5xx/网络失败仍需 UI 反馈。
- **用户影响**：管理员无法判断系统故障还是页面卡死，也无法重试。
- **建议修复**：
  1. 暴露 `me` 查询的 `isError/error/refetch`（useMe 返回值扩展或组件单独处理）；
  2. `!meLoaded && meError` 显示错误 + Retry，不进入 Loading；
  3. `users.error` 加 Retry；`users.isLoading` 保留 loading 骨架并显示 h1；
  4. 对 401 仍走现有登录重定向，不覆盖；
  5. 补 e2e 模拟 `/auth/me` 500 与 `/api/admin/users` 500。
- **验收与测试建议**：失败态有明确错误+重试；重试可恢复；加载时页面标题存在；401 仍自动跳登录。
- **关联 issue/去重**：新增。
- **置信度**：高。

### F-INT-05 Users 编辑器缺未保存拦截、密码可见性；Role 使用 `tc-input` 而非 `tc-select`；语言字段为禁用占位

- **页面/组件**：`Users.tsx` / `EditorModal`
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/Users.tsx:302-307` 本地表单状态；`:324-339` 提交/校验；无 dirty/关闭确认；`:342` Modal `onClose` 直接关闭。关闭/遮罩/Esc 会丢弃用户名/角色/权限修改。
  - `:361-370` 密码输入无 show/hide；`:371-382` Role `<select className="tc-input ...">` 而非 `.tc-select`，缺下拉样式/箭头（#1526 第 11 项已指出混用）；`:383-386` Language 固定 disabled "English" 且无时间区编辑，尽管表格列展示 language/timeZone。
  - `:389-426` 权限矩阵为原生 checkbox；`:311-321` 勾选 write 不会自动带 read，读写语义依赖服务端/提示不足。
- **当前行为**：编辑用户后误关模态/切页丢配置；角色下拉视觉与其它表单不一致；语言/时区不可编辑（或未说明原因）；权限矩阵可产生 write 无 read 的组合。
- **运行时核实（2026-12-15）**：Users 编辑器 Role select `class="tc-input mt-1 w-full"`；密码相关按钮数 0（无 show/hide）；修改用户名后点 Modal X 直接关闭、`[role=dialog]` 数为 0，无确认。
- **标准/共识/项目规范**：impeccable 表单校验/未保存感知与控件一致性；#1526 第 11 项；无障碍控件统一。
- **用户影响**：管理员的用户配置易丢失；权限组合语义不清可能造成权限过宽/过窄；表单外观不一致。
- **建议修复**：
  1. 编辑器接入 dirty 确认（Modal 关闭前 ConfirmDialog）或表单统一保存；
  2. 密码加可见性切换，错误字段关联；
  3. Role 改用 Mantine `Select` 或至少 `.tc-select`；
  4. 明确 Language/Time zone 是否可编辑；若后端支持则补齐，否则显示只读原因；
  5. 权限矩阵写联动读（或明确提示 write 隐含 read），并加键盘/读屏标签。
- **验收与测试建议**：dirty 关闭有确认；Role 外观一致；密码可切换；权限勾选结果与提交 payload/服务端一致；375px 模态可滚动。
- **关联 issue/去重**：部分重复 #1526 第 11 项（控件）；未保存拦截/权限语义为补充。
- **置信度**：高（代码事实；后端是否支持 language/timeZone 未在本范围深入验证）。

### F-INT-06 ApiKeysModal：密钥名输入无可访问标签、错误不清理、明文 key 可被 Dismiss/关闭直接丢失

- **页面/组件**：`users/ApiKeysModal.tsx`
- **严重度**：P2
- **代码证据**：
  - `web/src/pages/users/ApiKeysModal.tsx:106-126` 名称输入只有 `placeholder` 与 `data-testid`，无 `<label>`/`aria-label`；Enter 处理器未判断 IME 组合输入（`:113-115`）。
  - `:33` 顶层 error `<p>` 无 `role="alert"`；`:63-78` 成功后未调用 `onError(null)`，旧错误可能残留；创建失败错误显示在顶部而非表单旁。
  - `:90-105` 明文 key 展示区仅“Dismiss”和“Copy”，`onClose` 无确认；`:31` Modal 关闭按钮/遮罩/Esc 可在未复制时直接丢弃唯一一次明文 key；`copyRaw` 只有 `.then` 成功分支，剪贴板不可用/拒绝无错误提示（`:80-86`）。
- **当前行为**：读屏用户难以定位输入；上次错误与成功状态并存；用户误关/点 Dismiss 后无法再取回 API key；剪贴板失败无反馈。
- **运行时核实（2026-12-15）**：API key 名称输入 `aria-label=null`、`labels=[]`、仅 placeholder“密钥名称”；创建后明文 `tc_raw_secret_once_123456` 可见，点击 Dismiss 后明文消失且 dialog 数仍为 1（无二次确认）。
- **标准/共识/项目规范**：WCAG 3.3.1/4.1.2；impeccable 破坏性/一次性信息流程；#468 API key 仅返回一次的服务端合同。
- **用户影响**：可能永久丢失新 API key，需重新创建/撤销；可访问性问题影响管理员操作。
- **建议修复**：
  1. 名称输入加 `<label>`/`aria-label` 与 `onKeyDown` IME 判断；
  2. 创建/撤销错误用 `role="alert"` 并在表单附近显示，成功时清空旧 error；
  3. 明文 key 存在时，关闭/遮罩/Esc/Dismiss 都弹二次确认“尚未复制，确定关闭？”；Dismiss 至少需确认；
  4. 复制失败展示错误并可手动选择复制（已有 code break-all）；可加 `role=status` 复制成功；
  5. 补 e2e：未复制关闭弹确认，复制/取消路径，错误清空。
- **验收与测试建议**：键盘可达/可读；一次明文 key 不会因误操作丢失；错误/成功状态互斥；移动端可滚动。
- **关联 issue/去重**：新增（#468 功能已有，属交互收口）。
- **置信度**：高。

### F-COMP-01 TcDataTable 列显隐菜单无任何列勾选项（仅 “Reset columns”），且 `withinPortal={false}` 仍有裁剪风险

- **页面/组件**：`TcDataTable.tsx`（被 Users/GeoDbs/S2SLogs/BotUaCatalog/Import 使用）
- **严重度**：P1
- **代码证据**：
  - `web/src/components/TcDataTable.tsx:132-147` `decorateColumns` 只补 `sortable`/`resizable`，未设置 `toggleable`；`:175` `ColumnToggleMenu` 只渲染 `.filter((toggle) => toggle.toggleable)` 的项。页面传入的 columns 均未设 `toggleable: true`（Users/GeoDbs/S2SLogs/BotUa/Import/Archive/ConversionTypes/CustomMetrics 全部）。
  - `useDataTableColumns` 对未设 `toggleable` 的列返回 `toggleable: undefined`；运行时菜单只剩 “Reset columns”。
  - `web/src/components/TcDataTable.tsx:166` `<Menu ... withinPortal={false}>`；列菜单渲染在表格顶部工具组，菜单下拉相对其定位、无 portal；使用方把它放在 `overflow-x-auto` 容器内（`Users.tsx:105`、`GeoDbs.tsx:289`、`S2SLogs.tsx:207`、`BotUaCatalog.tsx:140`、`ImportConversions.tsx:528`）。当前因只有 1 个 Reset 按钮（56px 高）未裁剪；一旦恢复 8 列勾选项，菜单高度会超出 156px/352px 滚动容器，裁剪风险仍在。
- **当前行为**：Users/GeoDbs 等使用 `TcDataTable` 的页面打开列菜单只显示 “Reset columns”，没有任何列 checkbox，列显隐功能实际不可用；重置按钮存在但无从勾选。菜单 `withinPortal=false` 是后续修复时的裁剪隐患。
- **标准/共识/项目规范**：impeccable 浮层/Portal 不裁剪；gstack 表格/浮层检查；用户明确要求检查“浮层裁剪”。
- **用户影响**：所有基于 TcDataTable 的列表（Users、GeoDbs、S2S、BotUa、Import、Archive、ConversionTypes、CustomMetrics 等）无法自定义显示列，只看到无用 Reset；管理员无法隐藏次要列提升窄屏可读性。
- **建议修复**：
  1. 在 `decorateColumns` 中为有 accessor 的列默认 `toggleable: true`（或 `ColumnToggleMenu` 不按 undefined 过滤），并确认列隐藏生效；
  2. 将 `Menu` 改为 `withinPortal`（或 `Popover` + `withinPortal` + `middlewares flip/shift`），设置合适 `zIndex` 高于表格容器；
  3. 滚动容器仅包裹 DataTable 本身，工具组移到滚动容器外；移动端可改 Mantine `Drawer`/底部弹层；
  4. 为 TcDataTable 增加列显隐/重置的组件或 e2e 测试（当前 e2e 零覆盖该 testid）；
  5. 修复后重测 375/390/1280 下列菜单完整可见、不被 overflow 裁剪、最后一项可点击。
- **验收与测试建议**：列菜单在 375/390/1280 下全部可见可点击；不被任何 overflow 裁剪；z-index 位于表头之上；滚动时位置正确。
- **关联 issue/去重**：新增（与 #1526 MantineEntityList 列选择器是同类不同组件；与 #1535 z-index 体系建议相关）。需要与实体列表/表格 agent 协调，避免重复修。
- **置信度**：高（375/390 的 Users 与 GeoDbs 菜单只有 Reset columns 已运行时确认；裁剪为修复后的风险预测）。

### F-COMP-02 NetworkConnectorPanel / SourceCostConnectorPanel：配置读取失败/加载中不提示；“Clear credential” 立即清除无二次确认

- **页面/组件**：`NetworkConnectorPanel.tsx`、`SourceCostConnectorPanel.tsx`、`ConnectorSyncPolicyFields.tsx`
- **严重度**：P1
- **代码证据**：
  - `web/src/components/NetworkConnectorPanel.tsx:344-364` `cfgQuery` 未处理 `isLoading/isError`；`form = draft ?? fromConfig(cfgQuery.data?.connector)`，失败时以默认空表单渲染；`onClear={() => save.mutate(true)}`（`:383`，`useConnectorActions` `:232-241`）立即发 PUT `clearCredential:true`；`:337-364` 无 dirty 状态/离开提示。
  - `web/src/components/SourceCostConnectorPanel.tsx:352-372` 同样问题；`:391` `onClear={() => save.mutate(true)}`；`:345-372` 无 loading/error/dirty。
  - `web/src/components/ConnectorSyncPolicyFields.tsx:16-24` 凭证徽标内“Clear”按钮（`tc-link text-xs`）无确认、触控很小；点击后直接清除已存密钥。
  - 两面板输入虽为 label 包裹，但失败时以空值允许再次保存，可能覆盖服务端已有 connector 配置。
- **当前行为**：加载中/读取失败时表单显示空白默认值，用户可能直接点 Save 覆盖原配置；清除已存凭据无确认且立即写入服务端；页面无未保存提示。
- **标准/共识/项目规范**：impeccable 破坏性流程需明确确认；错误/加载状态完整性；项目 secrets 最小影响/不可逆清理需确认（AGENTS 7/6 精神）。
- **用户影响**：误清除 API 凭据会使连接器立即失效，需重新配置；读取失败时覆盖已有配置风险高。
- **建议修复**：
  1. 读取中禁用表单/显示骨架，失败时显示错误 + Retry/只读，不提供编辑/覆盖；
  2. “Clear credential” 使用 `ConfirmDialog` 二次确认并说明影响（如“清除后定时同步失败”）；
  3. 引入 dirty 判定与保存按钮禁用/离开提示；
  4. connector 保存成功/失败用 role=status/alert，失败保留草稿；
  5. 补 500/未加载/清除确认 e2e，并核对凭据清除后的只读状态。
- **验收与测试建议**：加载/失败态不显示可编辑空表单；Clear 必须确认；取消不发送 PUT；确认后 UI 与服务端一致；读屏可读。
- **关联 issue/去重**：新增（属于“相关控件”范围；与 F-SETTINGS-01 dirty 模式一致）。
- **置信度**：高。

### F-COMP-03 TemplateCombobox 自定义 listbox 无 Portal、无 aria-activedescendant，选项/键盘语义不完整

- **页面/组件**：`TemplateCombobox.tsx`（Source/Network 编辑器引用的相关控件）
- **严重度**：P3
- **代码证据**：`web/src/components/TemplateCombobox.tsx:54-128` 在相对定位容器内 `absolute z-20` 渲染 listbox；`input` `role="combobox"` + `aria-controls` 仅在传 `testId` 时存在，无 `aria-activedescendant`；选项 `<button role="option">` 聚焦仍在 input；键盘上下仅改 `active` 视觉类（`:76-96`），Enter 选择（`:84-88`），Escape 只 `stopPropagation` 并关闭；无 Portal，若父容器有 `overflow-hidden` 会被裁剪；选项 `py-1.5`（约 30px）触控偏小。
- **当前行为**：读屏不知道当前高亮选项（无 activedescendant），键盘用户靠视觉高亮 nav；在窄容器/低高度可能被父容器裁剪；触控选项偏小。
- **标准/共识/项目规范**：WAI-ARIA combobox 模式；impeccable 浮层/键盘/触控。
- **用户影响**：可访问性/移动端选择模板体验较弱；复杂编辑器容器下可能不可见。
- **建议修复**：
  1. 改用 Mantine `Combobox`/`Autocomplete`（已有 withinPortal、键盘、ARIA）或补齐 `aria-activedescendant` 与 option id；
  2. 用 Portal/固定定位避免裁剪，或确认父级不裁剪；
  3. 选项触控高度提升至 ≥36/44；
  4. Escape/外点关闭后归还焦点到输入并清空 query；
  5. 增加组件测试/键盘 e2e（该项属于相关控件，协调实体编辑器 agent）。
- **验收与测试建议**：键盘上下高亮被读屏播报；Enter 选中；Esc 关闭回焦点；在窄屏/overflow 容器中不裁剪。
- **关联 issue/去重**：新增（与 #1195 F10 自定义控件收敛相关）。
- **置信度**：高（ARIA/裁剪为静态事实；触控尺寸约值）。

### F-E2E-01 相关 e2e 断言与当前实现漂移：Integrations 卡片点击、移动端 `role=search`、已跳过用例、#1526/#1195 旧断言

- **页面/组件**：`e2e/settings.spec.ts`、`e2e/mobile.spec.ts`、`e2e/a11y.spec.ts`、`e2e/shell.spec.ts`、`e2e/shell-i18n.spec.ts`、`e2e/a11y-contrast.spec.ts`
- **严重度**：P2
- **代码证据**：
  - `e2e/settings.spec.ts:325-337` 点击 `integration-google-ads` 期待跳转详情，但 `Integrations.tsx:235-247` CAPI 卡片是 div 无导航（见 F-INT-01）。
  - `e2e/mobile.spec.ts:122-126` 断言 `[role="search"]` 可见；当前 `GlobalSearch.tsx:96-107` 触发器为 button，`Spotlight.Root` 搜索框是 dialog 内 textbox/searchbox，未提供 `role="search"` 容器。运行时 768×1024 `/` 实测 `[role="search"]` 数量为 0（未打开搜索时 `[role="searchbox"]` 也为 0），该断言与当前实现不符。
  - `e2e/mobile.spec.ts:15-16,44-45` sidebar/表格用例 `test.skip` + TODO 过时；375/390 移动端侧栏与表格横滚未被执行（虽然 `shell.spec.ts:333-343` 覆盖了 inert，但不是完整侧栏流程）。
  - `e2e/a11y.spec.ts:10-17` 注释仍把 TimezoneSelect 缺 `aria-expanded` 当已知缺陷；当前 `TimezoneSelect.tsx:47` 已用 `withExpandedAttribute`（需重跑 axe 判定，不要再按旧注释直接开任务）。
  - `e2e/shell.spec.ts:7-46` ROUTES 覆盖矩阵缺 `/settings/monitoring`、`/settings/audit`、`/settings/appearance`、`/maintenance/import`；`e2e/a11y.spec.ts:22-35` 缺设置子页/归档/导入/集成详情/API keys；`a11y-contrast.spec.ts:44-50` 仅 5 页，缺 Logs/设置维护页。
  - `e2e/e2e-report.yml` 存在但非阻塞，`ci.yml` 不把 e2e 作为 merge/deploy 门禁；#1195 F1 “CI 无 e2e/完全空转”已不准确，需更新 issue/文档。
  - `e2e/shell-i18n.spec.ts:109-119` 依赖 Delete statistics 死胡同弹层，F-SHELL-03 修复时必须同步更新；`e2e/settings.spec.ts:343-370` 依赖 SSL 伪行（F-MAINT-03）。
- **当前行为**：至少一条集成用例与实现矛盾；移动端关键用例被 skip；a11y/对比度/壳层路由覆盖不完整；已知缺陷注释/issue 断言与代码漂移，容易造成“红但非产品缺陷”或“绿但未覆盖”的误判。
- **运行时核实（2026-12-15）**：768×1024 `/` 不存在 `[role="search"]`（未打开搜索时 `[role="searchbox"]` 也为 0）；点击 Google Ads CAPI 卡片不导航；`/settings/main` 四主题 axe 无 serious/critical，TimezoneSelect 旧注释已过时；settings/system 与 maintenance/logs 的新对比度 serious 见 F-SETTINGS-15/F-MAINT-07。
- **标准/共识/项目规范**：`AGENTS.md` §5 证据四要素/完成定义；e2e 作为异步参考仍需断言真实；#1535 已提醒部分断言有误。
- **用户影响**：合并/发布无法靠现有 e2e 可靠判断回归；团队会被过期断言/注释误导，浪费修复/评审时间。
- **建议修复**：
  1. 逐条校正上述断言：Integrations 卡片/详情按真实 IA 二选一；`[role=search]` 改为 Spotlight 实际 role 或移除；删除/更新过期 skip；
  2. 更新 `a11y.spec.ts` 注释并重跑 axe，把 TimezoneSelect 当前结果写入；
  3. 扩展 shell/a11y/contrast 路由矩阵覆盖 settings 子页、monitoring、audit、maintenance/import、integrations detail、API key 弹窗；
  4. 对 F-SHELL-03/F-MAINT-03 的 e2e 断言与实现同 PR 修改；
  5. 在 issue #1195/#1535 上标注已过期断言与当前基线，避免重复派单；既然 e2e-report 非阻塞，补一项核心 UI smoke 的阻塞/门禁设计决策。
- **验收与测试建议**：`npx playwright test e2e/settings.spec.ts e2e/shell.spec.ts e2e/mobile.spec.ts e2e/a11y.spec.ts e2e/a11y-contrast.spec.ts`（本地或 e2e-report）逐条核对；新增覆盖路由断言通过；无未解释 skip。
- **关联 issue/去重**：归并 #1535（断言有误）与 #1195 F1/F3/F10 的过期部分；不新建重复 issue。
- **置信度**：高（`[role=search]`、卡片导航、TimezoneSelect axe 已运行时确认；完整 spec 实跑仍见缺口）。

---

## 已核实达标项

以下是本轮读代码/读测试确认已经具备、无需重复投入的点（对应本范围）：

1. **Modal 基础焦点/滚动合同已修**：`web/src/components/Modal.tsx:21,63-66` 设置内容区 maxHeight/overflow、`lockScroll={depth===1}`、`trapFocus`、`returnFocus`、`closeOnEscape`；并复用 `lib/dialog-layer.ts:52-112` 的栈式焦点/关闭管理。`#1526` 第 1 项的旧描述已过期。
2. **壳层跳转主内容**：`AppShell.tsx:348-353` skip link 使用 `t("shell.skip.title")`，主区域 `main#main-content tabIndex=-1`（`:548-550`），不再硬编码英文；`styles.css` 全局 `:focus-visible` 存在（`:293-296`）。
3. **HeaderMenu 键盘循环/焦点归还**：`HeaderMenu.tsx:64-124` 支持 ArrowUp/Down/Home/End/Esc、外点关闭、菜单项聚焦；HelpPanel 的关闭归还触发按钮（`HelpPanel.tsx:80-86`）及 `shell-keyboard.spec.ts:151-172` 覆盖。
4. **全局搜索键盘/移动端打开**：`GlobalSearch.tsx:94-138` 使用 Mantine Spotlight，`returnFocus`、`clearQueryOnClose`、受控 query；`e2e/global-search.spec.ts` 覆盖移动端打开聚焦、键盘 Escape、关闭侧栏、空态、英文切换；`mobile.spec.ts:37-42` 覆盖移动端打开。
5. **通知中心状态基础**：`NotificationMenu.tsx:28-61` 有 loading/error/empty 文案和 `role="status"`、未读角标、打开标记已读、静音持久化；`e2e/notifications.spec.ts` 覆盖无事件/401/跳转/窄屏边界（静音键盘缺口见 F-SHELL-02）。
6. **主题与语言持久化**：`lib/theme.ts:58-74` 统一 apply/set 并广播；`AppShell.tsx:241-275` 顶栏循环与 Appearance 页通过事件同步；`lib/i18n.ts:19-26,54-75` 语言切换写 `<html lang>`、zh-CN 按需加载；`e2e/theme.spec.ts`、`shell-i18n.spec.ts` 覆盖主题档位/壳层双语。
7. **登录页核心鉴权闭环**：`Login.tsx` 覆盖登录失败错误映射（`auth.ts:30,49-56` 与 locale `login.error.*` 对应键均存在，Node 核对无缺失）、`required`、Enter 提交（form）、`role="alert"`、busy 文案与禁用提交；`RequireAuth.tsx:8-13` + `lib/login-return.ts:6-21` 对 `next` 做站内/编码/控制字符校验；`e2e/auth.spec.ts` 覆盖未登录守卫、登录成功、失败双语、退出清 token、过期跳转。
8. **设置页基础状态/持久化**：Settings 查询有指数退避 + 4xx 不重试（`SettingsPage.tsx:47-52`、`lib/settings-retry.ts`）；Loading/错误/Retry 分支存在（`:83-99`）；保存后 currency/timezone/moneyDecimals 同步（`:65-70`）；Main 币种白名单外支持手动 ISO 输入且不回落 USD（`MainSettings.tsx:88-118`）；Main 时区使用 IANA 全表/回退表（`:11-32`）；Bot 保存时 IP 归一（`BotSettings.tsx:122-128`）；Branding 服务端魔数校验 + 删除 ConfirmDialog（`BrandingSettings.tsx:41-68,160-172`）；SettingsAudit 对缓存按身份隔离（`gcTime:0/staleTime:0`/AbortSignal，`SettingsAudit.tsx:51-70`）和错误+Retry。
9. **设置页移动端基础布局**：`SettingsShell.tsx:102-106` 使用 `lg:grid-cols-[211px_minmax(0,374px)]` 在移动端堆叠；`e2e/settings-responsive.spec.ts:92-136` 验证 390px 无横向溢出、label 在控件上方、Save 可见；桌面 1440 验证 211/374 列（`:138-152`）；尽管覆盖面只有 main/system/branding（缺口已列）。
10. **维护页 Logs 核心数据/分页/错误恢复**：`Logs.tsx:44-54` 搜索去抖、`:153-166` 服务端检索并重置分页、`:189-251` 各查询 cursor 分页、`:655-662` 错误+Retry、`:790-865` 详情 Modal、`:619-653` Clean log 二次确认并只对 System 开放清理（`:410-419`）、`:675-687` loading/error 不伪装空态；`e2e/maintenance-pagination.spec.ts`、`settings.spec.ts:501-546` 覆盖。
11. **维护页 S2S 日志**：`S2SLogs.tsx:56-75` 视图/筛选/游标查询；`:117-128` 日期顺序校验与 `role="alert"`；`:186-193` 错误+Retry；`<Button aria-pressed>` 视图切换；`e2e/s2s-logs.spec.ts` 覆盖。
12. **维护页 Archive/GeoProfiles/Import 的破坏性确认与核心恢复**：Archive 永久删除/Delete all 都走 ConfirmDialog（`Archive.tsx:217-236`）；GeoProfiles 读取错误+Retry（`GeoProfiles.tsx:80-92`）、Create/编辑 Modal、保存失败保留草稿与 Modal 内错误（`:153-194`）；Import 分片续传/代际失效/单飞锁/取消/模板下载/错误下载（`ImportConversions.tsx` 全文，e2e `import-conversions.spec.ts`/`settings.spec.ts` 覆盖）。
13. **用户页角色权限基础**：`Users.tsx:39,89-98,167-226` 只有 administrator 显示 Create/Manage/Edit/Archive，member 只读；环境管理员行只读；Archive 用 ConfirmDialog（`:257-272`）；API key 仅展示前缀与状态、revoke 用 ConfirmDialog（`ApiKeysModal.tsx:131-239`）；`e2e/settings.spec.ts:304-323` 覆盖 member 限制。
14. **集成页 CAPI 安全/反馈基础**：`Integrations.tsx` 仅展示令牌配置状态、不返回/提交密钥（`:240,372-377`）；保存/测试/同步均有 busy 防重、notice 用 `role="status"/alert`（`:409-416`）；`e2e/integrations-capi.spec.ts` 覆盖配置/测试/同步；静态集成卡片 3 个可进入详情，邮件建议入口存在（`:205-211`）。
15. **GeoDbs 当前数据库表**：使用共享 `TcDataTable`（可 resize/列持久化）、`fetching` 与 data-testid 契约、Cloudflare/源表并列（`GeoDbs.tsx:289-356`）；`e2e/settings.spec.ts:178-184` 覆盖“占满内容区并展示 Cloudflare 能力”。
16. **维护页 Import 粘贴/校验主流程**：`ImportConversions.tsx:298-324` 粘贴解析但无 header 保护；`:378-403` 格式说明；`:528-545` 预览表；`:641-651` 错误报告下载；`e2e/import-conversions.spec.ts` 覆盖。
17. **e2e 异步基础设施已存在**：`.github/workflows/e2e-report.yml` 使用 4 shard 运行 core Playwright（非阻塞、PR comment + artifacts）；`ci.yml` 不含 e2e；因此 #1195 F1 的“无载体”陈述需更新，不能作为当前事实引用。
18. **设计 token/主题桥接**：`styles.css` Base/Semantic 分层、dark/soft/dark-hc 覆盖、`accent` 覆盖、焦点环；`TcMantineProvider.tsx:45-95` 把 `--mantine-*` 映射到 `--tc-*` 并监听 `data-theme`/`data-accent`；`lib/mantine-theme.ts` 统一 Mantine 组件 defaultProps；`theme.spec.ts`/`a11y-contrast.spec.ts` 有 token/对比度覆盖。**但运行时发现 token 映射未覆盖 Mantine filled 按钮对比度与 `.tc-btn-danger` 文本对比度**（F-SETTINGS-15/F-MAINT-07），不能把“有 token 桥接”当作全面对比度达标。
19. **壳层/设置相关设计文档与门禁存在**：`check-design-gates.mjs` 拦新增 `.tc-*`/`fixed inset-0`；`check-ux-gates.mjs` 拦新增触控/溢出；`docs/mobile-checklist.md` 有检查清单，尽管门禁阈值/覆盖面有缺口（F-SHELL-05/未验证）。
20. **Settings/Users 路由正确性**：`router.tsx:76-97` 中 `/settings` 重定向 Main、`/settings/monitoring` 为独立静态路由（优先于 `settings/:section`，`SettingsPage` 不包含 monitoring 是预期，不是 bug）、未知 section 回落 Main（`e2e/settings.spec.ts:658-662`）；`/settings/audit` 在 `SettingsPage` 走独立 `SettingsAudit` 不加载完整 settings（`SettingsPage.tsx:43-58`）。
21. **运行时布局矩阵（2026-12-15）**：18 条路由（Settings 含 audit/monitoring、Maintenance 4 页、Users、Integrations/详情）× 375×812/1280×800 × light/dark 默认态均 `scrollWidth <= innerWidth`；390×844/1440×900 的 6 条核心路由 × 明暗同样无溢出。唯一复现的默认加载后溢出是 Import 载入 CSV 的映射区（F-MAINT-05）；Mobile shell 375×812 登录页也无溢出。
22. **运行时 axe 无违规基线（2026-12-15）**：在 light/dark/soft/dark-hc 四主题下，`/settings/main`、`/settings/geo-dbs`、`/settings/custom-metrics`、`/users`、`/maintenance/archive`、`/integrations`、`/login` 未见 serious/critical（`/settings/main` 的 TimezoneSelect 旧注释缺陷已不再报）；发现的两个 serious 对比度项见 F-SETTINGS-15 与 F-MAINT-07。注意该 axe 基线为 mock 数据 + 静态构建，不等同于完整 WCAG 人工通过。
23. **运行时确认已修的旧缺陷**：`TimezoneSelect` 的 `aria-expanded` 旧注释已过时（axe 四主题无 aria-required-attr）；`settings/main` 焦点环不是“完全无 outline”而是被父容器裁剪（见 F-SETTINGS-03）；`TcDataTable` 列菜单当前的主要缺陷是列勾选项为空而非裁剪（见 F-COMP-01）。

---

## 审查缺口 / 未验证项（补做运行时后仍剩余）

1. **真实 workerd/fixture 与完整 e2e 套件未执行**
   - 本轮使用已有 `dist/client` 构建快照 + 临时静态服务器 + Playwright route mock，验证了 UI 状态机/布局/axe；**没有**执行 `npm run test:e2e`（避免写 test-results/报告产物），也没有连接真实 workerd/D1/远端 Worker。`e2e-report.yml` 是非阻塞异步 workflow。
   - 验证步骤：在允许写入测试产物的环境（CI 或专用 worktree）启动 `npm run dev:local`/preview 后运行 `npx playwright test --project=peripheral`（至少 `settings.spec.ts`、`shell.spec.ts`、`mobile.spec.ts`、`a11y.spec.ts`、`a11y-contrast.spec.ts`、`global-search.spec.ts`、`notifications.spec.ts`），或读取 PR 的 e2e-report artifact；核对 F-E2E-01 的过期断言并补齐覆盖。

2. **真实后端/D1/权限/网络语义未验证（仍以 mock 为主）**
   - Settings 两键保存/部分失败的后端语义、Alarm 阈值服务端校验与覆盖规则、Proposals review/apply 的实际投放副作用、Users Language/Time zone 是否可写、Connector 凭据清除后的真实同步失败状态、CAPI 草稿保存后的服务器行为，均未连接真实 API 验证；本轮只证明 UI 在这些响应下呈现的状态。
   - 验证步骤：本地 fixture/远端模拟环境执行对应 CRUD 与失败注入（不自动删除远端数据）；结合 `src/routes/*.ts`/D1 测试核对；F-SETTINGS-11 的“是否应自动/手动执行”需 lead/产品确认，F-INT-05 需确认后端字段支持。

3. **真实 200% 浏览器缩放与真机/读屏未验证**
   - 已测 375×812、390×844、1280×800、1440×900 与 375×400 短视口、light/dark/soft/dark-hc axe/overflow；未实际模拟 Chrome 200% zoom、iOS Safari/Android Chrome 虚拟键盘、VoiceOver/NVDA 朗读。
   - 验证步骤：真机/DevTools 200% 缩放走查侧栏/设置/Import/帮助菜单与所有弹层；用读屏核对 Tooltip/菜单/表格/表单错误；将 F-SHELL-06（短视口/缩放）、F-MAINT-05（Import 映射）、F-COMP-01（列菜单）加入自动化截图或 DOM 探针。

4. **仍属静态核实的项目（需要运行时/专门环境）**
   - `F-SHELL-03` Delete statistics 点击弹说明（本轮未单独点击，但代码/既有 e2e 一致）。
   - `F-SETTINGS-05` Bot EntryEditor 暗色 textarea 的 UA 计算色与 IME Enter 误添加（未模拟 composition 事件）。
   - `F-SETTINGS-08` GeoDbs `prevInitial` 外部刷新同步（未注入后台 refetch）。
   - `F-MAINT-02` Archive/Logs tab 的完整键盘/ARIA 语义（静态核对按钮/role，未单独做键盘走查；GeoDbs tab 的无 `aria-controls` 已运行时确认）。
   - `F-MAINT-06` progress/summary 的 aria-live（错误元素的 role=null 已确认）。
   - `F-INT-06` API key 旧错误残留与剪贴板失败分支（未补测）。
   - `F-COMP-02` NetworkConnectorPanel/SourceCostConnectorPanel 位于 EntityEditor 内的读取失败/凭据清除流程（需要实体编辑器依赖的更多 route mock；本轮未覆盖）。
   - `F-COMP-03` TemplateCombobox 在真实编辑器的 ARIA/裁剪与触控。
   - `F-AUTH-02` RouteErrorBoundary 的 chunk/generic 错误分支（未模拟懒 chunk 失败）。
   - 验证步骤：分别用 Playwright 定向用例/单测或组件测试补足；尤其是 Quick/IME、axe aria、截图对比。

5. **视觉对比度/主题覆盖仍需扩展**
   - 已有 axe 矩阵：7 条路由 × 4 主题（light/dark/soft/dark-hc），发现 F-SETTINGS-15（四主题）与 F-MAINT-07（light/soft）；但没有对全部 Settings 子页、Maintenance 全部页、弹层、禁用/loading/hover 状态逐一跑 axe，也没有对三套 accent（blue/green/violet）做完整扫描。`NotificationMenu` badge `text-[10px]`（`NotificationMenu.tsx:74`）和 `TemplateCombobox` `text-[11px]` 仍低于 `check-ux-gates` 13px 可读性 WARN 阈值，未做运行时人工评估。
   - 验证步骤：把 axe/对比度矩阵扩到全部设置/维护页、弹层与三 accent；补 `text-[10px]/text-[11px]` 可读性判断；使用真实浏览器截图做明暗主题目视检查。

6. **e2e 断言/流程需团队决策**
   - `e2e-report.yml` 为异步非阻塞；F-E2E-01 的漂移（`[role=search]`、Integrations 卡片导航、a11y 旧注释）已运行时确认部分，但完整 spec 运行结果与修复后的断言需团队确认；#1195/#1535 旧条目应在 issue 中标记过期/更新。
   - 验证步骤：在 CI/本地运行上述 spec；同步更新 `e2e/a11y.spec.ts` 注释、`e2e/shell-i18n.spec.ts` Delete statistics 断言、`e2e/settings.spec.ts` SSL/Integrations 断言；决定是否新增阻塞 UI smoke。

7. **检查门禁盲区（需工程侧确认）**
   - `check-ux-gates.mjs` 只扫描 TSX 显式 px，不检查 `.tc-btn` 36.8 或 Mantine `size="xs"` 计算高度；`check-design-gates.mjs` 只拦新增行，存量 `.tc-*` 不收敛；e2e 非阻塞。F-SETTINGS-15/F-MAINT-07 的对比度问题不在现有 lint 门禁中。
   - 验证步骤：扩展门禁/单测或 `a11y-contrast.spec.ts` 覆盖上述 token/页面；修复后确认不回归；本报告不修改门禁文件。

---

## Issue 提案与原子化修复计划（供 lead 提交/派发）

> 说明：本任务角色固定为只读前端评审，权限内不允许创建 GitHub Issue、修改源码、commit/push、提 PR 或部署；以下为可直接复制的 Issue 正文草案与原子化实施批次，由 lead 在有写权限的会话/实现 agent 中执行。报告文件目前位于工作树未跟踪目录 `docs/reviews/2026-12-15-frontend-review/findings-shell-settings.md`，提交 Issue 前请先决定随文档 PR 入库或直接粘贴正文。

### 1. 建议 Issue（父项）

- **标题**：`refactor(ui): 壳层/设置/维护/用户/集成审查发现与原子化修复（2026-12-15 运行时验证补做）`
- **关联**：`#1526`、`#1535`、`#1195`、`#881`（不重复创建已有缺陷的子 issue；实施时按模块归并）。
- **正文骨架**：

```markdown
## 背景与证据

- 基线：工作树 HEAD `3eafaa49`，内容等于 `origin/main` `1602dc26`（PR #1534 合并树）。
- 评审报告：`docs/reviews/2026-12-15-frontend-review/findings-shell-settings.md`
- 范围：AppShell/HeaderMenu/GlobalSearch/NotificationMenu/HelpPanel/Login/NotFound、Settings 全部子页、Maintenance 全部页、Users/ApiKeysModal/Integrations/IntegrationDetail，以及设置页相关控件。
- 方式：静态代码 + e2e 合同 + 2026-12-15 Playwright 运行时实测（已有 `dist/client` 构建快照 + 临时静态服务器 + `/api/**` route mock；未改源码；不使用真实 workerd/D1/远端）。
- 结果：41 条 finding（P1 13 / P2 26 / P3 2）；运行时新增确认：
  - `F-SETTINGS-15`：System “Save Rule / Scan Zones (24h)” Mantine 主按钮白字对 `#1d94c4` 为 3.451:1，axe 四主题 serious。
  - `F-MAINT-07`：Logs `--tc-success` 文本 2.198:1；`.tc-btn-danger` “Clean log” 3.504:1（axe light/soft serious）。
  - `F-COMP-01`：TcDataTable 列菜单仅 “Reset columns”，无任何列勾选项（Users/GeoDbs 实测），列显隐功能不可用。
  - `F-SETTINGS-03`：Main URL 输入焦点环存在但被父 `overflow-hidden` 裁成约 2px 竖条。
  - `F-SHELL-01/02`、`F-MAINT-01/03/05/06`、`F-INT-01/02/03/04/06` 等已运行时复现；TimezoneSelect 旧 a11y 注释已过时。
- 旧 issue 纠偏：`#1526` 第 1 项 Modal 已修；第 5/6/7/8/9/10/11 项仍成立；`#1195` F1 e2e 已改为异步 `e2e-report.yml`（非阻塞）；`#1195` F10 的 `aria-sort`/skip link 部分已过时。

## 修复批次（按依赖顺序，每批独立 PR）

- [ ] PR-1 共享底座：F-COMP-01 列勾选项、F-SETTINGS-15 / F-MAINT-07 对比度 token、F-SHELL-05 触控尺寸（先修共享组件与全局 token，避免后续 PR 返工）
- [ ] PR-2 Settings 状态与表单：F-SETTINGS-01/02/03/04/05/09/12/13/15
- [ ] PR-3 Settings 特殊页与提案：F-SETTINGS-06/07/08/10/11/14
- [ ] PR-4 Settings/Maintenance/Users/Integrations i18n：F-I18N-01 + F-SHELL-04（可按模块拆 2-3 个小 PR）
- [ ] PR-5 Maintenance：F-MAINT-01/02/03/04/05/06（URL 状态、Tab 语义、Import 移动/反馈、SSL 伪数据）
- [ ] PR-6 Users/Integrations：F-INT-01/02/03/04/05/06
- [ ] PR-7 Shell 移动端/通知/伪入口：F-SHELL-01/02/03/06、F-AUTH-01/02
- [ ] PR-8 共享相关控件：F-COMP-02/03（EntityEditor 内 connector/combobox，需与实体编辑器 agent 协调）
- [ ] PR-9 测试/门禁：F-E2E-01 断言纠偏、axe/对比度矩阵覆盖扩展、键盘/移动端 e2e 补齐

## 每批验收

- 对应 finding 的「验收与测试建议」全部通过；新增/修改的 Playwright/Axe/token 对比度测试先红后绿。
- 本地 `npm run lint && npm run typecheck && npm run test` 通过；涉及 UI 的 PR 附 Playwright 结果（CI 异步 e2e-report 仅参考，核心验证以本地/新增阻塞门禁为准）。
- 375×812、390×844、1280×800、1440×900；light/dark/soft/dark-hc；三套 accent（如涉及 token）。
- 不修改未声明范围；修复 F-SHELL-03/F-MAINT-03 时必须同步更新 `shell-i18n.spec.ts` / `settings.spec.ts` 的旧断言。

## 交付与发布

- 各 PR 由实现 agent 按上述批次提交，独立评审（非作者）后合入；合入前按 AGENTS §4 走 PR/CI 门禁，禁止直推 main。
- 全部批次完成后，在干净 exact-main 上由 lead 按发布手册运行 `node ops/run.mjs deploy prod --yes`（不裸 wrangler deploy），上线后核验版本 `/api/health` 和关键只读页面；不自动删除远端测试数据。
- 运行时边界：本轮 mock 验证不能替代 workerd/fixture 或真实远端业务验收；部署前需按报告「审查缺口」补真实环境验证。
```

### 2. 原子化修复步骤（实施顺序与文件边界）

> 每个 finding 的 1-5 步已在 Findings 中给出；本节补充**跨 finding 的依赖顺序与 PR 边界**，避免一个 PR 同时改设置、维护、共享组件造成不可回滚。

1. **PR-1 共享底座（先做，低耦合但影响面广）**
   - `F-COMP-01`：修 `TcDataTable.tsx` 列 `toggleable` 默认值/过滤逻辑，补列显隐 e2e；随后把 `withinPortal={false}` 改 portal 并验证 375/390/1280 不裁剪。
   - `F-SETTINGS-15`：在 `TcMantineProvider`/Mantine theme 层统一 filled Button 前景/背景（`--tc-primary` + `--tc-on-success` 或等价 4.5:1 组合），覆盖 hover/active/disabled；对三 accent × 四主题加对比度契约测试。
   - `F-MAINT-07`：`Logs.tsx` 成功文本改 `--tc-success-strong`；重选 `.tc-btn-danger` 文本 token；扩展 `a11y-contrast.spec.ts` 到 `/maintenance/logs`、`/settings/system`。
   - `F-SHELL-05`：壳层/侧栏/`size="xs"`/`.tc-btn` 移动端最小高度提升到 ≥40/44px；同步 `check-ux-gates` 或 e2e 计算样式断言。
   - 验收：上述组件/页面相关 finding 单测/e2e/axe 通过；不改变未涉及页面视觉。
2. **PR-2 Settings 状态与表单**
   - 顺序：`F-SETTINGS-01`（SettingsShell blocker/beforeunload）→ `F-SETTINGS-02`（按 section 重置错误/保存状态）→ `F-SETTINGS-03`（去掉 overflow-hidden/改内嵌 ring）→ `F-SETTINGS-04`（Timezone id/label）→ `F-SETTINGS-05`（Bot textarea/IME）→ `F-SETTINGS-09`（ConversionTypes 派生校验与 Modal 内错误）→ `F-SETTINGS-12`（Branding loading/retry）→ `F-SETTINGS-13`（Alarm 范围校验/覆盖提示）→ `F-SETTINGS-15`（若 PR-1 未合则作为依赖）。
   - 每个子项一个 commit/步骤；e2e 用 route mock 验证 500/重试/离开拦截/焦点环截图。
3. **PR-3 Settings 特殊页与提案**
   - `F-SETTINGS-06/07/08`（GeoDbs loading/error、Tabs/URL/ARIA、proxy/prevInitial/两键保存）→ `F-SETTINGS-10/11`（Proposals loading/error、Apply 语义；**先与 lead 确认 Propose-Only 是否应执行**）→ `F-SETTINGS-14`（Monitoring 错误/语义色/SettingsShell）。
   - 注意 `F-SETTINGS-08` 后半端两键保存如改单请求需后端契约与 D1/发布评估，先发前端状态明确/重试版。
4. **PR-4 i18n（可拆 2-3 个 PR）**
   - 先补 locale key（含 `shell.nav.RUM / CWV`、`notFound.*`、帮助正文），再迁移 `SettingsShell` + Settings 页，再迁移 Maintenance/Users/Integrations/RouteErrorBoundary；同步日期 locale 与键集 CI 校验。
   - 验收：zh/en 两套主路由无另一语言可见文本/aria-label；更新 `i18n`/`shell-i18n` 断言。
5. **PR-5 Maintenance**
   - `F-MAINT-01` URL query schema + hook（Logs/Archive/S2S/GeoDbs）→ `F-MAINT-02` Tabs 语义/移动端 → `F-MAINT-03` 移除 SSL 伪行 → `F-MAINT-04` Archive Retry → `F-MAINT-05` Import 移动单列/标签宽度 → `F-MAINT-06` file input reset/aria-live/50 条说明。
6. **PR-6 Users/Integrations**
   - `F-INT-04` auth/me 错误态 → `F-INT-05` Users 编辑器 dirty/密码/select/权限联动 → `F-INT-06` ApiKeys 标签/错误/一次性密钥确认 → `F-INT-01` 集成卡片/详情 IA 与 e2e → `F-INT-02` 草稿 vs 已保存状态与 dirty 门禁 → `F-INT-03` 错误 Retry。
7. **PR-7 Shell/Auth**
   - `F-SHELL-01` 移动侧栏 focus/Esc/scroll-lock/inert → `F-SHELL-02` 通知静音菜单语义/异步焦点 → `F-SHELL-03` Delete statistics disabled/说明并改 shell-i18n e2e → `F-SHELL-06` HeaderMenu max-height/scroll → `F-AUTH-01/02` 登录表单与错误边界。
8. **PR-8 相关控件**：`F-COMP-02` connector 面板错误态/Clear confirm/dirty；`F-COMP-03` TemplateCombobox 迁移 Mantine Combobox 或补 ARIA/portal；与实体编辑器 agent 协调。
9. **PR-9 e2e/门禁**：`F-E2E-01` 断言纠偏、补 shell/settings/maintenance/users/integrations/a11y/contrast 路由矩阵与键盘/移动端测试；评估核心 UI smoke 是否进入阻塞门禁（当前 e2e-report 非阻塞）。

### 3. 发布前门禁与回滚

- 每批合并前：相关 finding 的验收用例、`npm run lint`、`npm run typecheck`、`npm run test`、必需 CI 门禁通过；e2e-report 结果作为参考但不作为阻塞门禁（AGENTS 2026-12-15 决策）。
- 发布前：在干净且等于远端 main 的 checkout 执行 `node ops/run.mjs deploy prod --yes`；遵守 AGENTS 的合法 bypass 记录规则（如需），不自动删除远端数据。
- 回滚：PR 级纯前端改动可直接回滚 revert；涉及后端接口/Proposals apply/GeoDbs 单请求的批次先拆契约 PR 与前端 PR，避免不可回滚。每次上线后只做最小只读版本/健康/关键页面核验，再按全系统任务做最终人工验收。

---

**文件结束**：本报告仅记录 F-SHELL-*、F-AUTH-*、F-SETTINGS-*、F-I18N-*、F-MAINT-*、F-INT-*、F-COMP-*、F-E2E-01；未改动任何仓库源码，未执行 git commit/push，未创建 Issue。本轮运行时验证使用 `%TEMP%` 临时脚本与临时静态服务器（已停止），所有测试结果/截图仅在临时目录，未写入仓库。
