# 对标工作 TODO 清单（2026-11-24 建立，持续自我迭代）

> 问题发现官循环 + 修复批次总待办。**排序规则：P0 工具与取证可信度 → P1 用户点名 → P2 系统性修复 → P3 增强**。
> 每项带【判据】=完成验收口径。完成划掉并注日期。配合 docs/parity-sweep-coverage-2026-11-24.md（矩阵）与 tmp/parity-session/queue.json（模块状态）。

## A. 抽查轮续（问题发现官，深钻漏检）

- [x] **P0 排序普查脚本**（2026-11-24：6 列表 69 列仅 2 可排 → #486 系统性；复用工具 tmp/crossval/survey-sort.mjs）
- [x] P0 方法论修正：i18n 文本失配误判根因（记忆/coverage/TODO 三处已改）
- [x] **P1 编辑器深钻统一普查**（2026-11-24 完成：我方四对象全页无 tab——landings/networks **0 label**、offers 3、sources 8（最好）；keitaro 四对象统一弹窗 5-tab（Documentation/Main/Schema/Monitoring/Notes，历史 dump 实证）；Schema/Monitoring/Documentation 三 tab 我方无对应物。已评论 #464/#465/#491，networks 归 #486 族。证据 tmp/crossval/survey-editors-{ours,kei}.json）
- [x] P1 Campaign 编辑器 Filters 分区回归（2026-11-24 完成：黑白名单弹窗实为侧栏「报表」→「点击过滤名单」，#33 修复形态**完整存活回归通过**（Campaign 下拉/优先级/Blocked redirect URL/黑白名单 Add rule/Cancel+Save 全要素截图定案）；sweep 矩阵漏项补录第 30 行；i18n 归 #474。评论 #33）
- [x] P2 Dashboard 图表交互（2026-11-24 完成：我方 dashboard 双轴图表=超出项（keitaro 无）；图例点击切换 pixel diff 实证生效；Σ 合计行 fresh 截图在——#463 原条目请语境复核；trends 零数据系列切换无视觉变化=预期。评论 #463/#498）
- [x] **P2 批量工具条**（2026-11-24 完成：双端 6 列表矩阵 → **#538**；Keitaro 勾选后 Delete/Clone/Enable/Disable/Report，domains 另有 Check/Move to group/Migrate to Cloudflare；我方仅 Assign + offers Replace Domain）
- [x] **P2 列宽拖拽 + 持久化回归（#283）**（2026-11-24 通过：鼠标拖动 `name→clicks` 生效、`entity.columns.campaigns.v1` 落盘、刷新保持、URL 无 sort 误触、可还原；Alt+→ 键盘等价；评论 #283）
- [x] **P3 keitaro 自定义下拉逐项枚举**（2026-11-24 完成：mousedown 才展开；campaigns All states=Active/Disabled/**With clicks**、sources=With clicks → 缺 With clicks 已建 **#540**；All sources 选项数受数据夹具影响（我方 194 vs demo 2），非缺陷）
- [x] **P3 行内动作枚举**（2026-11-24 完成：Keitaro 为行内图标而非 kebab——campaigns Copy link/Reports/note，offers/landings/sources/domains note（domains +copy-link），networks 无 more 格；我方 报表/导出/复制（domains +CF 附挂）→ 无差距，我方更全，不建票）
- [x] **窄屏 390 双端抽查**（2026-11-24：Settings Main/System/Branding 固定双列撑到 601 → **#547** P2；全局搜索 <768px 无入口 → **#548** P3；其余 9 页 vw=390 正常，表格容器 overflow-x auto）
- [x] **a11y axe 抽样**（2026-11-24：5 页 WCAG AA `color-contrast` serious 共 190 节点；深色 4 页复核仍失败 → **#549** P2；主按钮 2.19/链接 3.67/弱文字 2.45/KPI 深色 2.4）
- [x] **错误态抽查**（2026-11-24：abort 列表接口 → 英文 `Load failed: Failed to fetch`、无重试入口，筛选/上下文丢失 → **#550** P3；空态 “No data” 正常但归 #474 i18n）
- [ ] P3 状态矩阵剩余：loading 态（瞬时）、暗色布局全量、触屏拖动/手势；a11y 扩至全部页面【判据：每模块状态截图/axe 0 或豁免】
- [ ] P3 Keitaro 多页分页形态（demo 各列表 <25 行未验证；待有 >25 行夹具时补页码/跳转对比）

## B. 修复批次

- [ ] **P2 排序矩阵修复**（2/69 → 全数据列；随 ObjectList 治理 #486 一并设计：组件级 th 处理器 + 全字段白名单 + aria-sort + 二次反向）【判据：survey-sort.mjs 重跑 6 列表全绿】
- [ ] P2 名称列显示规范（#466：列宽/拖拽/hover 全文/命名软提示）【判据：60+ 字符名 hover 可见全文】
- [ ] 批次 A（P2 快赢）：i18n 15 页（#474）+ 开发注记清理 4 页（#499）+ 时间维度 6 项（#492）【判据：QUIET 双语截图 + grep 注记为 0 + 分组下拉含 year..hour】
- [ ] 批次 B（P2）：列目录 KV 单源四处消费（#491/#492/#494/#498）【判据：四处目录同源 + 服务端下发实证】
- [ ] 批次 C（P2）：导出服务端化（#494/#495/#497）+ 日志服务端搜索（#528）【判据：全量导出实测 + 跨页搜索命中】
- [ ] 批次 D（P2）：ObjectList 重复查询治理（#486）【判据：networks/sources 网络面单次查询】
- [ ] **P2 批量动作（#538）**：Enable/Disable + Clone + Delete（确认语义）+ 服务端批量端点；按对象能力矩阵渲染【判据：probe-batch-matrix.mjs 6 列表与矩阵一致 + 单请求 + 失败逐行】
- [ ] **P2 分页完整化（#539，用户点名升级）**：首/末页 + 页码省略号 + 跳页 + 总页/范围 + 页大小 500/1000 + 1-based 兼容；行业基线见 Issue 评论（DataTables/MUI/Ant/AG Grid）【判据：首末页直达 + 页码/跳页断言 + 旧链接兼容】
- [ ] **P2 表格吸顶/冻结（#554，用户点名）**：表头 sticky + 首列冻结 + 横向滚动提示 + 容器键盘聚焦；二选一滚动模型（bounded scroll container / overflow auto clip）【判据：滚动 800px 表头可见 + 横滚首列不丢 + tabindex/焦点】
- [ ] **Epic #555：表格体验系统性改造**：S1 分页/S2 滚动定位/S3 排序筛选/S4 批量列配置/S5 可读性状态/S6 密度移动端；抽共享 DataTableShell【判据：20 消费方统一 + 1440/390 矩阵】
- [ ] P3 With clicks 筛选（#540）：campaigns/sources 新增维度；先定统计窗口与互斥语义【判据：服务端过滤 + 与指标一致】
- [ ] P3 详情弹窗分组（#551）：点击/转化详情按 IDs/Data/Device/GEO/Params/Finance/Calendar 分组 + 复制【判据：78 字段无丢失 + 分组截图】
- [ ] P3 Groups 作用域/Count（#552）：先裁决全局 vs 按类型；补占用计数与删除影响面【判据：书面结论 + Count 一致】
- [ ] P2 privacy 开关接线（#499）+ Simulate 服务端模拟（#530）+ DeleteStats 裁决（#530）+ conversions status_history/tid（#495）
- [ ] P3 分页 page 语义 1-based + 页码标记（#466）；document.title 补全（#498）；#460 DNS 清单复核

## C. 壳层与后端子项目（2026-11-24 补齐，不在 30 行页面矩阵内）

- [x] **壳层对比**（通知/帮助/账户/全局搜索/主题/语言/健康）：通知为空占位 + 账户缺版本/构建信息 → **#541**；全局搜索（对象分组命中）、主题、语言、健康徽章为我方优势；帮助为站内 vs 外链设计差异。
- [x] **K1 广告平台回传**（FB CAPI/TikTok Events 未实装，Integrations 仅静态卡片）→ **#542**（P1）
- [x] **K2 LP 整站托管**（ZIP 存 KV 不解包）→ **#543**（P2）
- [x] **K4 Offer CSV 导入**（唯一导入端点是转化导入）→ **#544**（P2）
- [x] **K5 点击上下文 7 天硬 TTL**（迟到转化失联）→ **#545**（P2）
- [x] **K6 AE 采样/14KiB 丢弃无披露** → **#546**（P2）
- [x] **K3 报表维度**（缺 City/Region/ISP/IP/Language/Connection/Keyword）→ 评论 **#492**；**K7 全量异步导出** → 评论 **#537**（并入 S2）
- [x] **安全头/ CSP**（管理端 HTML 无 CSP/X-Frame-Options/Referrer-Policy，JWT 存 localStorage）→ **#553**（P2）
- [ ] P2 后端子项目实施顺序：K1 → K5（与归因窗口一并）→ K2/K4 → K6；K3 随报表目录、K7 随 S2

## D. 挂起等用户指令

- [ ] Phase B TLS 指纹（worktree track-tls-filter increment-1 未提交 + increment-2 未动）
- [ ] 采集工具链 commit（untracked，等指令）
- [ ] 语料全量重采（QUIET+1440 修复已落地，下次引用语料前执行）

## E. 发现收敛清单（2026-11-24 收官口径）

| 维度 | 状态 | 归属 |
|---|---|---|
| 30 页面模块（组件级主路径） | ✅ 全覆盖 | 矩阵 31 行 ✅；缺陷在各模块 Issue |
| 壳层（搜索/帮助/通知/账户/主题/语言） | ✅ | #541；搜索/主题/语言/健康为优势 |
| 后端子项目 K1–K7 | ✅ | #542/#543/#544/#545/#546；K3→#492、K7→#537 |
| 批量动作 / 行级动作 / 列序 / 排序 / 分页 / 筛选下拉 | ✅ | #538/#539/#540/#283；行级动作为优势 |
| 移动端 390（布局/导航/搜索） | ✅ 抽查 | #547/#548；其余 9 页正常 |
| 无障碍（axe 抽样 + 深色） | ✅ 抽样 | #549；全页扩展留待后续 |
| 空态/错误态 | ✅ | #550；空态正常 |
| 点击/转化详情弹窗 | ✅ | #551 |
| Groups 管理 | ✅ | #552 |
| 安全头（CSP/XFO/Referrer） | ✅ | #553；HSTS/nosniff 已有 |
| 表格体验（分页/吸顶/冻结/键盘/滚动） | 🟨 用户点名 | #539（P2 分页）/ #554（P2 吸顶）/ Epic #555；行业基线已附 |
| 前端基座选型（整套 UI + 表格） | 🟡 待裁决 | **#556** + `docs/frontend-stack-adr-2026-11-24.md`；首选 Mantine 9 + DataTable 9，先 Campaigns spike |
| 多页分页形态 | ⏸ 需 >25 行 Keitaro 夹具 | #539 验收时补 |
| loading 瞬时态 / 暗色布局全量 / 触屏拖动 / a11y 全页 | ⏸ 非阻断 | 后续批次 |

> 结论：Keitaro 对标可发现的**页面/子组件/后端主缺口**均已建票或明确优势；剩余项要么需要新夹具，要么是瞬时态/全量扩展，不阻断本轮收敛。

## 自迭代日志

- 2026-11-24 v2：加优先级 + 判据；排序普查完成划掉；新增「B 排序矩阵修复」（普查产出）；编辑器深钻标 P1（用户排序反馈同源——都是列表/编辑器体验面）
- 2026-11-24 v3：编辑器普查完成划掉（A 组剩 6 项）；**新增工具坑**：keitaro 独立标签+reload 会话态不稳（3 次重试全落 dashboard，历史语料替代实测成功）——keitaro 侧深钻优先复用 crawl-keitaro 单标签连续导航流或历史语料；B 组「label 全覆盖」与批次 A 合并执行提示（landings/networks 最差档）。
- 2026-11-24 v13：**前端基座选型 ADR**——候选 Mantine 9 + DataTable 9（MIT/React19、分页 edges、pinFirstColumn、列宽、暗色、sticky）、shadcn+TanStack v9（保留设计，需组装 sticky/pin/分页）、Ant Design 6+Pro（最现成、迁移最大）；Refine/React Admin/AG Grid/DataTables 不建议作基座。首选 Mantine 先做 Campaigns spike，决策与验收见 **#556** / ADR 文档。
- 2026-11-24 v12：**用户点名表格体验**——实测分页仅上一页/下一页（0 页码）→ #539 升 P2 并补行业基线（DataTables first/last+7 页码、MUI showFirst/Last、Ant quickJumper/sizeChanger/showTotal、AG Grid pageSummary+可编辑页码）；表头 `static`、滚动后 thTop=-172/-135、横滚后首列 left=-683、无 tabindex/滚动提示 → #554 P2；新建 Epic #555（20 个表格消费方，抽 DataTableShell）。行业原文链接入票。
- 2026-11-24 v11：安全头抽查 → #553（管理端无 CSP/XFO；HSTS/nosniff 已有）。收敛清单加入安全行。
- 2026-11-24 v10：详情弹窗 #551、Groups #552；建立「发现收敛清单」E 组。假阳性排除：/groups 由 ENTITY_CONFIGS 生成，线上正常（本地分支落后 main 时源码 grep 不可直接判缺失）。
- 2026-11-24 v9：错误态抽查 → #550（abort 后英文 Load failed、无重试）；空态正常。状态矩阵剩余仅 loading 瞬时、暗色布局全量、触屏手势、a11y 全页扩展。
- 2026-11-24 v8：窄屏与 a11y 抽查——#547（Settings 固定 grid 撑视口 601，P2）、#548（移动端无全局搜索，P3）、#549（WCAG AA 对比度 5 页 190 节点 + 深色复核，P2）。残留：loading/empty/error 三态、暗色布局全量、触屏拖动、a11y 全页扩展。
- 2026-11-24 v7：**壳层 + 后端子项目补齐**——壳层 #541；K1 #542、K2 #543、K4 #544、K5 #545、K6 #546；K3→#492 评论、K7→#537 评论。30 行页面矩阵 + 壳层 + K1–K7 全部有票/评论归属；剩余仅状态矩阵与多页分页形态两项非阻断。
- 2026-11-24 v6：**A 组全部完成**（下拉/行内动作划掉）；新票 #539 分页、#540 With clicks；覆盖矩阵 30 行全 ✅（口径见 coverage 文档）。剩余非阻断=状态矩阵、多页页码形态、触屏拖动。Keitaro 自定义下拉须 mousedown 展开（click 无效）——工具坑入档。证据 `tmp/crossval/probe-kei-row-buttons.json` / `probe-pagination-filters.json` / `probe-kei-filter-options-v2.json`。
- 2026-11-24 v5：A 组批量工具条/列序回归完成划掉；**新票 #538**（批量动作差距，建议并入 #537 S6）；新增 P3 行内动作探测坑（Keitaro div-grid 页无 kg-tbody-row，须 role=grid 定位）。证据 `tmp/crossval/probe-batch-matrix.json` / `probe-keitaro-bulk-baseline.json` / `probe-column-order-v2.json`。
- 2026-11-24 v4：Filters 分区回归完成划掉（**发现 sweep 矩阵漏项**：黑白名单弹窗=侧栏菜单触发不入路由，补录矩阵第 30 行并评论 #33 回归通过）。**新增方法论**：① 菜单 BUTTON 无 href 的弹窗是 sweep 盲区——矩阵收录后须人工标注「入口类型」；② 弹窗验证**必须截图定案**（innerText 会把 select 选项列表误读为页面内容，本次差点误报回归缺陷）；③ 查重先于实测：黑白名单三张历史票（#9/#33/#136）若先查重可省两轮探测——抽查项执行前先 grep 同主题历史票。
