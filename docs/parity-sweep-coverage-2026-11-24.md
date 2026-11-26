# Keitaro 对标逐模块覆盖清单（问题发现官循环）

> 启动 2026-11-24。目标：100% 覆盖所有模块/子页/组件/tab/弹窗/链接/输入框/下拉/内联创建。
> 规则：**一个模块一个汇总 Issue**；同步骤/同页面/同字段/同组件输入输出严格双端对标；
> 评审带「交互效率 + 布局合理性」判断（取其精华去其糟粕）+ Cloudflare 额度/缓存/版本/可观察性配套。
> **后续待办总清单：docs/parity-todo.md**（抽查轮续/修复批次/挂起项）。

## 方法论（每模块循环）

1. **驱动**：CDP 9222 真实登录双标签（ours=p.isuyee.com，keitaro=demo.keitaro.io/admin，公共 demo admin/demo 自动登录保活）。
   工具：`ops/scripts/dev/parity/sweep-compare.mjs <mod> <oursRoute> <keiRoute>`（富采集：壳层/表格/按钮/输入/下拉选项/tab/弹窗/console/截图 + 结构 diff）。
2. **深度**：列表页 → 逐个打开 Add/Create 弹窗、列配置、各筛选下拉（读 options）、行内编辑、编辑器各 tab、内联创建。同输入同步骤双端各采一次。
3. **判定**：每条差异标注 [P0-P3] + 交互效率判断（谁更快/更便捷）+ 布局合理性判断（谁更合理、为什么）+ 我方优势保留项。
4. **汇总**：每模块一条 Issue（标题「对标汇总: <模块>」），正文含差异清单/判断/CF 配套/验收/证据路径。先查重（§14 指纹），命中追加评论不新建。
5. **CF 配套**：每模块评估 额度（子请求/Cron/AE 写入）、缓存（KV/live-config/TTL）、版本（expand-only/schema）、可观察性（Logpush/AE/p95）。
6. **更新本清单**：状态 pending→in-progress→done + Issue 链接。证据落 `tmp/parity-sweep/<mod>/`。

## 覆盖矩阵

状态：⬜ pending / 🟨 in-progress / ✅ done（组件级主路径全覆盖）。ours 路由以实测为准。
**2026-11-24 收官口径**：✅ = 已覆盖 路由/表格/列定义与列设置/排序/分页/批量动作/行级动作/筛选下拉/编辑器与 tab/弹窗/内联创建/帮助入口；**不含**状态矩阵（loading/empty/error/暗色/窄屏）与多页页码形态（demo 数据 < 1 页，未验证）。缺陷与特性差距一律落 Issue，不以 ✅ 表示无缺陷。

| # | 模块 | Keitaro 路由 | ours 路由 | 子项覆盖 | 状态 | Issue |
|---|---|---|---|---|---|---|
| 1 | Dashboard | #!/dashboard/ | / | KPI/图表/分组表/最近点击/日期范围 | ✅ | #463 |
| 2 | Campaigns | #!/campaigns/ | /campaigns | 列表✅+编辑器6tab+CreateFlow弹窗3tab+内联创建 | ✅ | #466 |
| 3 | Landing Pages | #!/landings/ | /landings | 列表✅+编辑器+Create | ✅ | #465 |
| 4 | Affiliate Networks | #!/affiliate_networks/ | /networks | 列表+编辑器✅（重复查询→#486 系统性） | ✅ | #486 |
| 5 | Offers | #!/offers/ | /offers | 列表✅+编辑器+payout策略 | ✅ | #464 |
| 6 | Traffic Sources | #!/traffic_sources/ | /sources | 列表✅+编辑器✅+69列目录(hash/gridDefinition) | ✅ | #491 |
| 7 | Reports·Create | #!/reports/build | /reports/create | 构建器✅（维度16/102+指标15/63 hash解码+保存报表缺失） | ✅ | #492 |
| 8 | Reports·Clicks | #!/clicks/log | /reports/clicks | 列表✅（19列默认对齐+目录78/120+CF原生13列） | ✅ | #494 |
| 9 | Reports·Conversions | #!/conversions/log | /reports/conversions | 列表✅（目录70/100+Payout/Currency优势） | ✅ | #495 |
| 10 | Reports·Exported | #!/reports/exported | /reports/exported | 列表✅（我方反超：5列+搜索+行级） | ✅ | #497 |
| 11 | Trends | #!/trends | /reports/trends | 四档tab✅+列设置✅（口径混用/无维度分组/15指标） | ✅ | #498 |
| 12 | Domains | #!/domains | /domains | 列表✅/Add弹窗/Groups/列配置/筛选/编辑器 | ✅ | #460 |
| 13 | Users | #!/users | /users | 列表✅+编辑器+Account/Access | ✅ | #468 |
| 14 | Settings·Main | #!/settings/main | /settings/main | 字段级1:1✅（+Attribution window/CNY 优势；开发注释漏UI） | ✅ | #499 |
| 15 | Settings·Bots | #!/settings/bots | /settings/bots | 名单✅（缺Spambot；我方Multi-signal独有） | ✅ | #500 |
| 16 | Settings·System | #!/settings/system | /settings/system | 8字段逐字全同✅（仅#499注记+#474 i18n） | ✅ | #499评论 |
| 17 | Settings·Privacy | #!/settings/privacy | /settings/privacy | 1:1✅但开关未接线(no-op, F7/#30) | ✅ | #499评论 |
| 18 | Settings·Branding | #!/settings/branding | /settings/branding | 同构✅（我方签名校验+即时生效优势；P3 svgz） | ✅ | #474家族 |
| 19 | Settings·Custom metrics | #!/custom_metrics | /settings/custom-metrics | 列头逐字一致✅+编辑器我方略优（字段目录提示/规则化高亮） | ✅ | 474(i18n) |
| 20 | Settings·Conversion types | #!/conversion_types | /settings/conversion-types | 列表✅+缺Next statuses | ✅ | #480 |
| 21 | Settings·GeoDBs | #!/geo_dbs/ | /settings/geo-dbs | 结构同构✅（设计差异维持；ISP/运营商列依赖外部DB→评论#494） | ✅ | 设计差异 |
| 21b | Settings·Appearance | （Keitaro无独立页） | /settings/appearance | 5主题+3色系✅全中文（我方优势，高对比深色=无障碍加分） | ✅ | 优势 |
| 22 | Maintenance·GeoProfiles | #!/geo_profiles | /maintenance/geo-profiles | 14预设逐字一致✅+Create等价（11-12旧缺口闭环） | ✅ | 474(i18n) |
| 23 | Maintenance·Status | 弹窗 | 侧栏维护菜单弹窗（/maintenance/status=404 勘误） | 组件健康矩阵+rollup 健康（我方大优） | ✅ | #530 |
| 24 | Maintenance·Logs | #!/logs | /maintenance/logs | 5通道tab✅（搜索仅当前页P2） | ✅ | #528 |
| 25 | Maintenance·Archive | #!/archive | /maintenance/archive | 8类型组✅（我方优：Archived at+保留60天联动；P3 Users↔Groups） | ✅ | 474(i18n) |
| 26 | Maintenance·ImportConv | 弹窗(href=#) | /maintenance/import | 我方优：CSV映射+校验+幂等+分块 vs 裸粘贴 | ✅ | 474(i18n) |
| 27 | Maintenance·Simulate | 弹窗(十类参数) | 侧栏维护菜单弹窗 | 未实现(F7) vs keitaro 完整模拟器 | ✅ | #530 |
| 28 | Maintenance·DeleteStats | 弹窗(时间窗) | 侧栏维护菜单弹窗 | 有意禁用（安全姿态）vs 时间窗删除 | ✅ | #530 |
| 29 | Integrations | #!/integrations | /integrations | 目录6=6✅（卡片只读未接同步 F7/#8；注记#499） | ✅ | #499评论 |
| 30 | 点击过滤名单（B&W Lists） | 顶栏 Reports 菜单弹窗 | 侧栏「报表」→「点击过滤名单」弹窗 | #33 修复形态回归✅（2026-11-24 截图定案；sweep 漏项补录——菜单弹窗不入路由矩阵的教训） | ✅ | #33评论 |

## 工具链审计（2026-11-24，用户指令：所有结论建立在采集工具上，必须先证实其能力与缺陷）

取证脚本：`tmp/parity-session/audit-tool.mjs`（对已采数据只读复查：截图尺寸 vs docScrollH / 每步 url 漂移 / hit 命中率 / 网络体完整性）。

| 级别 | 缺陷 | 实测证据 | 修复 |
|---|---|---|---|
| P0 | goBack 路由漂移：模态动作无历史 → 每步 goBack 回 about:blank，后续动作在空白页执行 | networks、reports-clicks 各 11/13 步 url=about:blank（52 帧中 22 废帧） | parity-auto 每步后强制 goto 模块路由 |
| P0 | 截图仅视口 | 10/52 帧 png=1440×900 vs docScrollH=1227–1395（分页/Export/Totals 被截） | fullPage / captureBeyondViewport（auto+session标记legacy+corpus 两爬虫） |
| P1 | 覆盖缺口：不输入文本、不打开 select/自定义下拉、列配置触发是 summary 非 button（gear 永不命中）、行内/翻页/排序/编辑器深钻空白、MAX=12 截断 | DISCOVER 代码 + ColumnPicker.tsx:70 | DISCOVER 扩：select 选第2项/搜索输入'a'/下拉触发/summary 列配置/双语 KEYS+破坏性排除；MAX=18 |
| P1 | 网络不全：无请求体（双侧）、keitaro 无响应体、slice(-40)、失败请求不可见、无 console | 52 帧 netHasReqBody=false；keitaro netHasRespBody=false | postData+getResponseBody+loadingFailed+console；slice(-120) |
| P2 | 无登录/路由断言；视口不一致（ours 1440 vs keitaro 实际窗口 ~1699）；i18n 无静默护栏 | 代码走查 | token 缺失 fail-fast；壳层断言；keitaro hash 断言+1440×900 对齐；QUIET 900ms DOM 静默 |
| P2 | 首帧长度护栏误杀合法短页：`len<200` 拒采 custom-metrics（空列表 body=174 实为正常渲染） | custom-metrics 采集失败 + 手动探针复证（body 含完整导航+表格壳） | 改双重判定：`len<120 或缺少壳层标记 "Traffic Console"`（2026-11-24） |

**既有结论追溯**：#486 证据在首帧网络遥测（step-00 url=/networks，未漂移）→ 成立不受污染；networks/reports-clicks 的 ours 动作帧作废（reports-clicks 本就 pending 将重采）。#460–#480 建立于语料爬虫（每页独立 goto 无 goBack 问题）→ 不受影响。
**已知未覆盖（剩余，均为非阻断）**：Keitaro 多页分页形态（demo 各列表 < 25 行，页码/跳转未验证）；状态矩阵中的 loading 瞬时态与暗色布局全量；触屏拖动/手势；a11y 仅抽样 5 页（#549）。窄屏（390）、空态/错误态与深色对比度已抽查并建票。shadow DOM 实测双方均为 0。原「行内 kebab / 批量工具条 / 分页翻页 / 列头排序 / 编辑器 tab / 自定义下拉」六项已于 2026-11-24 全部补齐，见进度日志。

### 交叉验证（2026-11-24，用户指令：拿已评审模块 × 历史 Issue × 逐帧数据多方对照，核实工具与结论）

方法：已评审 8 模块（domains/dashboard/campaigns/landings/offers/users/conversion-types/networks）的 Issue 声明 × 独立证据（corpus 语料、修复后 parity-auto 新采、benchmark-v2 历史逐帧 38+164 张、PR 时间线）逐条对照。

**结果：22 条声明中 20 条独立复核成立、0 条被推翻、2 条待复核**（#461 DNS 下拉截断现状、#463 第 4 分组表 Source 是否渲染）。要点：
- **#473 修复声明 fresh 复核全部属实**：offers 14 列含 分组/国家/联盟、campaigns 12 列、表宽 1168<1440、无横滚容器、全中文表头（tmp/crossval/verify-473.json）。
- **混语撤销评论获 QUIET 新采支持**（sources 列表全中文）→ 撤销成立；corpus 01:48 的英文 chrome 系 i18n 换装中途快照。
- **#486 重复查询在 sources 复现**（limit=25+limit=200 双发、筛选变更双重重发）→ 已评论升级为 ObjectList 系统性。

**交叉验证新发现的工具/流程缺口**：

| 级别 | 缺口 | 证据 | 处置 |
|---|---|---|---|
| P1 | Keitaro div-grid 漏采：campaigns/networks/sources/dashboard 语料 tables[] 为空（其余模块是 `<table>`）→ #466/#486 因此缺 keitaro 列清单对比 | corpus json 四模块无 tables | **已修复（2026-11-24）**：COLLECT 增 `grids`（role=grid）+ `divGrids`（同 class 兄弟重复检测 + 祖先爬升找 thead 采列头）；实测 campaigns 13 列 / sources 14 列表头+行数据完整捕获。短期替代（gridDefinition + hash 解码）仍保留——hash 含全量目录（69/165 列）而 DOM 只有默认列 |
| P1 | 语料过期无失效机制：corpus 采于本地 01:48，PR #473 02:30 合并 → 直接引用会误判"回归" | mtime vs mergedAt=2026-11-23T18:30Z | 规则：引用语料前核对文件 mtime > 相关 PR mergedAt；模块评审前该模块语料须新于最近部署 |
| P2 | 语料 i18n 中途快照：非 QUIET 采集的语料语言字段不可作 i18n 依据 | corpus(英文 chrome) vs parity-auto step-00(全中文) | **已修复（2026-11-24）**：waitContent 追加 QUIET 900ms DOM 静默守卫，语料爬虫与 parity-auto 同标准 |
| P2 | keitaro 语料视口 1699 未对齐 1440 | corpus overflow 全 1699 | **已修复（2026-11-24）**：captureRoute/crawlSite 增 viewport 选项（Emulation.setDeviceMetricsOverride），crawl-keitaro 传 1440×900；实测 overflow 1699→1440 |

**Issue 治理发现**：#474 提前关闭（关闭于"保持开放"评论后 10 分钟，无关闭说明；编辑器标签实测仍英文）→ 已重开附证据；实例记 #491 第 3 条。

## 进度日志

- 2026-11-24：Domains 列表页双端实测，发现混语/下拉截断/默认列溢出 → 汇总 #460（#461 并入关闭）；#436 补字段已上线验证评论。组件深度（弹窗/编辑器/列配置）待补。
- 2026-11-24：Dashboard 双端实测，发现分组表横溢/缺合计行/图表轴域/裸UUID/空态/混语 → 已建 **#463**。
- 2026-11-24：架构升级为**采集/对标解耦双爬虫**（用户建议）：crawl-ours.mjs（Playwright 无代理直连+注入 admin.token，规避 p.isuyee.com 代理冲突 ERR_CONNECTION_CLOSED）+ crawl-keitaro.mjs（CDP）。语料 tmp/parity-corpus/{ours,keitaro}/。验证 dashboard body=3120/5表 渲染正常。全量采集中。
- 2026-11-24：双库采全（ours 31/keitaro 26）。离线解析器 parity-diff.mjs。对象模块建 #464 Offers/#465 Landings/#466 Campaigns。校准：按钮选择器漏自定义控件→「缺Create/帮助链接」系假阳性已排除；工具栏异步挂载晚→crawl-ours 加 networkidle 重采。共性 console error=CF Insights beacon（环境性，非缺陷）。
- 2026-11-24：**方法论修正（用户指出硬编码路由遗漏）**：改为菜单优先——读 AppShell.tsx NAV 权威菜单树，发现我方真实路由含 /settings/{appearance,custom-metrics,conversion-types,geo-dbs} + 5 弹窗动作（blacklist/postback/status/simulate/delete），此前路径猜错/遗漏。借鉴成熟爬虫手法（Crawlee/PlaywrightCrawler）：可断点续跑（跳过已采）、hash 路由 keepUrlFragment、屏蔽 analytics beacon、菜单驱动发现。crawl-ours 补采新模块+弹窗（共40页）；Users 建 #468、Conversion types 建 #480（缺 Next statuses）。geo-dbs=CF request.cf 原生差异、appearance=我方5主题优势、custom-metrics 列对齐。
- 2026-11-24：**工具链修复验证+交叉验证**（用户指令：工具继续跑，从旁多方对照）：修复后 parity-auto 在 sources 双端全绿（drift=0/cutoff=0/keitaro 请求+响应体全）。交叉验证 8 模块 22 声明：20 成立 0 推翻 2 待复核；#473 修复 fresh 属实；新缺口 div-grid 漏采/语料过期/i18n 中途快照/keitaro 视口 1699（见上节）；#486 升级系统性（sources 复现双发）；**#474 重开**（提前关闭，编辑器实测仍英文）。
- 2026-11-24：**Sources 模块评审完成** → **#491**：keitaro 69 列目录（gridDefinition+URL hash 解码）vs 我方 17 列，首批建议补 bots/bot_share/三层 unique/per-status revenue；服务端列定义（live-config）借鉴；TTB avg/Report payout 优势保留；重复查询/a11y/编辑器 i18n 记录在案。
- 2026-11-24：**Reports·Create 评审完成** → **#492**：keitaro 165 列 hash 解码（102 维+63 指标）vs 我方 16 维/15 指标（源码 DIMS/withDerivedMetrics 权威核对）；快赢=时间维度（BUCKET_EXPR 已有未进下拉）+ request.cf 维度族；P1=保存报表（keitaro Create=命名存菜单/搜索，favourite_reports 实证）；P2=首屏不自动运行（keitaro 默认态出数据行）+ QUIET 后整页英文（#474 家族）+ 过滤操作符 4 vs 60+；benchmark-v2 form-create-report-* 实为 campaigns Create Flow（URL 可证），reports/build 真身=crawl-07。audit 全绿（ours 13 步 drift=0 cutoff=0）。
- 2026-11-24：**Reports·Clicks 评审完成** → **#494**：默认 19/20 列高度对齐、初始自动运行✅；P1=导出仅当前页 25 行客户端拼 CSV（keitaro 服务端全量 CSV|HTML）+ 构建/日志目录不一致（16 vs 78——operator/ISP/语言等日志可显示不能分组）；P2=i18n 整页英文 + 目录 78 vs 120（缺 sub_id_11..30/转化旗标/landing_clicked 族）；**我方优势=13 项 CF 原生边缘列**（TLS version/cipher/TCP·QUIC RTT/ASN/边缘节点等，keitaro 架构不可能）；keitaro clicks.logDefinition + userPreferences.set 服务端存列配置（呼应 #491）。audit 全绿。
- 2026-11-24：**Reports·Conversions 评审完成** → **#495**：P1=缺 status_history（状态流转审计）+ status 友好列；P2=tid/click_datetime 对账对照、目录 70 vs 100；P3=默认区间 24h vs keitaro Last 7 days（转化晚到特性）；**我方优势=Payout/Currency/Attributed/Unique 列**；#281 交付痕迹确认（Click UUID/Visitor context 默认列）。系统性项（导出页级/i18n/logDefinition 模式）归 #494 不重复。audit 全绿。
- 2026-11-24：**交叉验证两笔遗留复核闭环**：#461 DNS 下拉截断**不可复现**（210px 控件 vs 82px 内容、已中文、双端均仅 1 占位选项）→ 评论 #460；#463 第 4 分组表 Source **已渲染**（5 表全齐：4 分组表+最近点击）→ 评论 #463。证据 tmp/crossval/verify-rechecks.{json,png}。
- 2026-11-24：**Reports·Exported 评审完成** → **#497**：我方反超（5 列含 Format/Size+Search/Refresh+行级 Download/Delete+86 条历史 vs keitaro 3 列空表）；余项=i18n（#474 家族第 4 页）+导出命名跟随报表（#492 联动）+保留策略。queue 路由勘误：trends 实际=/reports/trends。
- 2026-11-24：**Trends 评审完成** → **#498**：四时间档 tab 完全对齐✅+列设置在（修正语料疑判）；P2=图例(confirmed)与表头(all)**同页口径混用**+无维度分组（keitaro trends=按时间的 build，164 列目录/trends.definition）+目录 15/63；P3=UC 层默认 campaign vs global、默认区间 30d vs today、**document.title 未设置**；Payout 趋势列优势。audit 全绿。
- 2026-11-24：**Settings·Main 评审完成** → **#499**：字段序列 1:1 同构（含 Ignore prefetch 说明文案逐字一致）；我方优势=Attribution window 独有字段+CNY/INR 币种；**P2=开发注记漏进生产 UI**（"Persisted only in this milestone"/"Consumed at runtime…"，main+privacy 两页实证）；i18n=#474 家族第 6 页。
- 2026-11-24：**Settings·Bots 评审完成** → **#500**：同构 4 名单项✅；P2=缺 Enable Spambot list；P3=IP 去重/区间合并；**我方独有 Multi-signal enforcement**（shadow 记 bot_reason/bot_score 不改判定 / enforce 评分达标才标）——request.cf+TLS 主线核心差异点，建议挂 #446 replay 报告入口。
- 2026-11-24：**Settings·System/Privacy/Branding 评审完成**（查重命中不新建）：system 8 字段逐字全同；privacy 1:1 但**开关未接线坐实**（"not yet wired into the click path"=no-op，F7/#30，#499 升级评论）；branding 同构+我方签名校验/即时生效优势、P3 keitaro 接受 .svgz；三页 i18n 均归 #474 家族（第 8/9/10 页）。开发注记漏 UI 累计 3 页实证。**Appearance 评审完成**（纯优势，全站唯一全中文页，5 主题+3 主色+高对比深色，keitaro 无对应页，不建 Issue）。
- 2026-11-24：**工具迭代**：custom-metrics 采集被首帧长度护栏误杀（空列表 174 字符=合法短页）→ 护栏改「长度+壳层标记」双判定后重采成功路径。教训：fail-fast 阈值须区分「未渲染」与「内容天然少」。
- 2026-11-24：**settings 家族 + maintenance 家族 + integrations 收官**（#499/#500/#528/#530 + 8 个不建票模块）：custom-metrics 列头逐字一致+编辑器略优；geo-dbs 结构同构（ISP/运营商列依赖外部 DB→评论 #494）；geo-profiles 14 预设逐字一致（11-12 旧缺口闭环）；logs 5 通道对齐但**搜索仅当前页**（#528）；archive 我方优（Archived at+60 天保留联动）；import 我方优（CSV 映射/校验/幂等 vs 裸粘贴）；integrations 目录 6=6（卡片只读 F7/#8）；Status 我方大优（组件健康矩阵）；Simulate 未实现 P2、DeleteStats 有意禁用（#530）。keitaro 弹窗取证技法：菜单锚点 click→dump→Close 清场（Escape 无效）。
- 2026-11-24：**29 模块全覆盖达成**。汇总：16 模块建票（#460/#463/#464/#465/#466/#468/#480/#486/#491/#492/#494/#495/#497/#498/#499/#500/#528/#530 + 并入评论），8 模块纯对齐/优势不建票，i18n 家族 #474 扩至 15 页，开发注记 #499 累计 4 页。
- 2026-11-24：**抽查轮（用户指令：同步骤深钻漏检）**——campaigns 三动作面 + 编辑器深钻，产出 4 条评论到 #466：① **排序精确矩阵**（UI 仅成本列 1/11 可点排序；URL 白名单 name/id/cost 放行、clicks/roi 被前端吞回退 created_at；keitaro 任意列头服务端排序——目标=全部数据列可排序，用户验收口径：文字字典序/数值升降序）；② **名称列显示规范**（170px 列宽 60+ 字符长名仅见 ~15 字符无 tooltip；用户反馈驱动）；③ 默认范围 Today=与 keitaro 一致非差异，建议可配置作增强；④ 编辑器形态（我方全页 17 inputs 仅 4 labels vs keitaro 6-tab 弹窗流，a11y 与 #491 同批）。正向核实：campaigns 列表 i18n 现全中文（佐证混语撤销）；分页服务端翻页✓；行内动作双端等价。**方法论教训**：首轮排序探测英文文本 exact-match 在中文化界面上失配（found:false 被误读为无触发器）——多语言界面选择器须双语兜底/按结构定位；初判"无排序"经原生 click 逐列复测修正为 1/11 精确矩阵。
- 2026-11-24：**排序普查扩至 6 列表**（survey-sort.mjs 自动化）：**合计 2/69 数据列可 UI 排序**（campaigns 成本/domains 状态；offers 0/12、landings 0/10、networks 0/15、sources 0/14 全 0）→ 评论 #486 升级为 ObjectList 组件级系统性（与重复查询同票治理），验收口径=6 列表×全数据列三层证据齐。**待办总清单建立：docs/parity-todo.md**（A 抽查续/B 修复批次/C 挂起/D 遗留，24 项）。
- 2026-11-24：**批量工具条双端矩阵完成 → #538**（建议并入 #537 作 S6）：Keitaro 勾选后 campaigns=Delete/Clone/Enable/Disable/Report、offers/landings/sources=Delete/Clone、domains=Delete/Check/Move to group/Migrate to Cloudflare；我方 6 列表仅 Assign（offers +Replace Domain）。后端仅 `PATCH /api/admin/:name/bulk-group`，批量删除/复制/状态若逐行调用将放大 round-trip（与 #486 同源）。证据 `tmp/crossval/probe-batch-matrix.json`、`probe-keitaro-bulk-baseline.json`（勾选前/后差集，campaigns checkedCount=13）。
- 2026-11-24：**#283 列拖拽回归通过**：鼠标 `name→clicks` 生效 + `entity.columns.campaigns.v1` 持久化 + 刷新保持 + 不误触排序（URL 无 sort）+ 可还原；Alt+→ 键盘等价。证据 `tmp/crossval/probe-column-order-v2.json`；评论 #283。限制=仅 campaigns 抽样，未测触屏/其余 5 列表。
- 2026-11-24：**覆盖收官（30 行全 ✅）**——补齐最后三组子组件：
  ① **行级动作**：Keitaro 为行内图标（campaigns=Copy link/Reports/note；offers/landings/sources/domains=note，domains 另有 copy-link；networks 无 more 格），我方=报表/导出/复制（domains +CF 附挂）→ **无差距，我方更全**，不建票。证据 `probe-kei-row-buttons.json`。
  ② **分页**：我方 25/100/250 + 上一页/下一页 + `1 - 25 of 42`，URL `page=1`=第 2 页（0-based）；Keitaro 页大小 25/50/100/250/500/1000、URL offset；页码形态因 demo <1 页 `[未验证]` → **#539**（P3）。证据 `probe-pagination-filters.json` / `probe-kei-pagination-dom.json`。
  ③ **筛选下拉逐项**：Keitaro campaigns `All states`=Active/Disabled/**With clicks**，sources=`With clicks`；我方 campaigns=active/inactive、sources=生命周期状态，缺 With clicks → **#540**（P3）。自定义下拉用 mousedown 才展开（Click 不展开）；All sources 选项数受数据夹具影响（我方 194 vs demo 2），**不构成缺陷**。证据 `probe-kei-filter-options-v2.json`。
  剩余非阻断：多页页码形态、状态矩阵、触屏拖动；shadow DOM 双端均为 0。
- 2026-11-24：**壳层补审 → #541**：Keitaro 通知有真实项（New Update!）、账户显示版本/License；我方通知为静态空占位、账户仅有 admin/HealthBadge/Log out → 建议通知接现有信号（域名巡检/postback/Cron/部署版本）+ 账户显示 build SHA。全局搜索我方对象分组命中（Keitaro 仅 Recent，输入 camp 未出对象结果 `[未验证]`）、主题/语言/健康徽章为我方优势；帮助=站内 vs 外链设计差异。证据 `probe-kei-shell.json` / `probe-global-search-v2.json`。
- 2026-11-24：**后端子项目 K1–K7 归票**：K1→#542（P1）、K2→#543、K4→#544、K5→#545、K6→#546；K3 评论 #492（DIMS 15 缺 City/Region/ISP/IP/Language/Connection/Keyword）、K7 评论 #537（exports 为前端上传 CRUD，无异步任务）。至此页面矩阵 + 壳层 + K 系列全部有票/评论归属。
- 2026-11-24：**Login 页代码复核**（非路由矩阵项）：用户名/密码、IP 级 `ADMIN_RATE_LIMITER`、JWT、错误稳定分类、语言切换、品牌 logo；未发现明确对标差距。Keitaro demo 自动登录，登录表单 UI 未逐帧对比 `[未验证]`。
- 2026-11-24：**窄屏 390 抽查 → #547/#548**：Dashboard/Campaigns/Offers/Clicks + 9 个 settings/users/domains/logs/integrations 页中，**Settings Main/System/Branding 的 `grid-cols-[211px_374px]` 把 innerWidth 撑到 601**（htmlClientW=390），页面对 390 设备整体缩放 → #547（P2，根因 `SettingsShell.tsx:103-104` responsive 默认 false + `BrandingSettings.tsx:77`）。全局搜索容器 `hidden md:block`（`AppShell.tsx:360`），<768px 无入口而 Keitaro 保留图标 Search → #548（P3）。表格均在 `overflow-x:auto` 容器内滚动、侧栏切换可用（10 links）。证据 `probe-responsive.json` / `probe-mobile-settings.json` / `probe-mobile-overflow.json` / `probe-mobile-header.json`。
- 2026-11-24：**a11y 抽样 → #549**：axe WCAG 2 A/AA 在 Dashboard/Campaigns/Offers/Clicks/Settings-Main 的 `color-contrast` serious 共 190 节点（11/27/123/26/3）；主按钮白字 `#65c367`=2.19、链接 `#1e88e5`=3.67、弱文字 `#9e9e9e`=2.45–2.67、KPI 白字 3.83–4.04。深色主题复核 4 页仍失败（Dashboard 白字 `#7fa8ef`=2.4）。证据 `probe-axe.json` / `probe-axe-detail.json` / `probe-axe-dark.json`。
- 2026-11-24：**空态/错误态抽查 → #550**：空态 `q=__no_match__` 正常显示 “No data”（英文归 #474）；abort `GET /api/admin/campaigns` 后 8s 显示 `Load failed: Failed to fetch`、无 spinner、无重试按钮、筛选上下文丢失 → #550（P3，本地化错误 + Retry + 保筛选）。证据 `probe-states.json`。
- 2026-11-24：**详情弹窗对比 → #551**：Keitaro 点击详情为分组弹窗（IDs/Data/Device/GEO/Connection/Params/IP/Finance/Calendar/Metrics，含 sub_id_1..30、External/Creative ID、Domain、IP masks、收入分层、Deposits、Time since LP click）；我方 78 字段 2 列平铺 + Missing fields(39) 折叠，无分组/复制。字段覆盖差异归 #494，本票只做信息架构。证据 `probe-detail-drawer.json` / `probe-kei-detail-v3.json`。
- 2026-11-24：**前端基座选型 ADR → #556**：用户要求停止手写、整体迁入成熟开源方案。实测元数据：shadcn/ui 128.9k★ MIT、Mantine 31.9k★ MIT（core 9.8.2 peer React ^19.2；DataTable 9.8.4 peer >=19）、Ant Design Pro 39.0k★ MIT（antd 6.7.2 peer >=18）、Refine 36.1k★、React Admin 27.0k★、TanStack Table 28.6k★（仓内已装 v9.3.1 但 0 使用）。Mantine DataTable 官方支持 `pinFirstColumn`/`pinnable`、分页 edges/页大小/recordsPerPage、列宽拖拽、暗色；Mantine Table 原生 stickyHeader——纠正早先第三方对比表的 “❌ pinning”。迁移面：49 组件/29 页/~17.9k 行/64 e2e/1138 testid；entry gzip 200KB、页面 lazy。首选 Mantine 9 + DataTable 做 Campaigns 单页 spike，回退 shadcn+TanStack v9；ADR `docs/frontend-stack-adr-2026-11-24.md`。
- 2026-11-24：**用户点名表格体验 → #539 升级 P2 + #554 + Epic #555**：实测 `/campaigns` 分页按钮仅上一页/下一页、**0 个页码**；`th` 为 `static`，滚动后 `thTop=-172`（clicks `-135`）完全离屏；Clicks 表宽 2107px，横滚 939px 后首列 `Click UUID` left 从 256→**-683**，`stickyCols=0`，wrapper/table `tabindex=null`、无滚动阴影。行业基线：DataTables 默认 first/last + 最多 7 页码；MUI `showFirstButton/showLastButton`；Ant `showQuickJumper/showSizeChanger/showTotal`；AG Grid `pageSummary` first/prev/next/last + 可编辑页码、`pageNumbers` 省略号；Stanford IT/Mironsoft 要求“有确定高度的滚动容器 + th sticky + 容器 tabindex=0”，W3C #9140 指出 `overflow-x:auto` 会困住 sticky。行业原文链接已写入 #539 评论与 #554/#555 正文。
- 2026-11-24：**安全头抽查 → #553**：`curl -I https://p.isuyee.com/` 有 HSTS/nosniff，但无 CSP、无 X-Frame-Options、无 Referrer-Policy；JWT 存 localStorage（`auth.ts` 注释称依赖 CSP 兜底但实际缺失）→ 管理端 XSS 可窃取会话、可被 iframe 嵌套。`branding.ts:25` 已有资源级 CSP 可复用。
- 2026-11-24：**Groups 对比 → #552**：Keitaro 按对象类型独立分组（campaigns 3 组 Count 1/0/1；offers/landings/domains 空集）+ Count 列 + 行内 Delete；我方 `/groups` 为全局单表（ID/名称/备注/操作），无 Count，跨类型同名共享。作用域需裁决。**假阳性排除**：`/groups` 由 `ENTITY_CONFIGS` 生成、线上正常（本地分支落后 main 时源码 grep 不可直判缺失）。
