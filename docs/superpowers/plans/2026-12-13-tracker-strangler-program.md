# Tracker 全项目渐进重构 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按可独立回退的业务切片收敛全栈实现，保留已承诺功能与业务数据，并用可重复的独立证据验收三平面联动与 Cloudflare 放量。

**Architecture:** 沿用 Strangler Fig，在现役账本上单写、原地换核；前端继续复用现有公共原语，先收敛契约、加载与业务任务，再用对照数据评估换栈。HTTP 和跨服务适配器只负责边界转换，领域通过端口依赖仓储、配置、第三方与遥测。

**Tech Stack:** 使用 [Tracker 当前 manifest](../../../package.json) 与经核对的协作服务锁文件，不为升级而在 Tracker 引入原本不使用的运行时。

**Spec:** [目标态蓝图](../specs/2026-12-12-next-gen-tracker-design.md) · [实施决策书](../specs/2026-12-12-tracker-v2-strangler-architecture.md) · [观测、身份与归因协议](../specs/2026-12-12-observability-identity-and-attribution-telemetry.md)。[交叉核验评审](../../reviews/2026-12-13-tracker-strangler/SUMMARY.md) 覆盖本轮差异；[旧进度表](2026-12-12-next-gen-evolution-execution-plan.md) 仅作历史线索，不为当前验收背书。本页是新增任务状态唯一维护入口，运行时 TODO 仅投影，不另起平行进度台账。

## 2026-12-14 专项评审与详细改善方案

**决策建议：保留 Mantine 与现有业务契约。第一批统一外观偏好、日志工具栏和选流算法；先验证再移除旧实现。** 拒绝全量换框架、将所有页面套入一个万能组件、把导入和回传强制改为相同写入行为。重点衡量一个业务变更要改几处、是否会产生两个结果，不以删除行数或框架占比作为交付指标。

**证据边界**：2026-12-14 Asia/Shanghai，Windows 隔离工作树 `refactor-tracker-strangler`，HEAD `4958223dd0cf8c25964791527150d09ebd23e238` 加未提交候选。运行 [review-inventory.ps1](../../../ops/scripts/dev/review-inventory.ps1)（仓库根目录 `pwsh -File ops/scripts/dev/review-inventory.ps1`）。对 Git 跟踪的 2,110 个路径按脚本后缀筛选，读取 1,595 个源码、脚本、SQL、样式和配置文件的工作树内容。未纳入未跟踪文件、其余文档和资源。下表排除 `.test.`、`.spec.` 和 `.d.ts`；按换行分隔计数，含末尾空段。冷热不适用于静态扫描，线上 n=0。**已做全仓结构扫描和下列调用链精读，未逐行审完全部模块，未完成独立评审。**

| 范围 | 静态基线 | 审查用途 |
| --- | --- | --- |
| 前端 `web/src` TSX | 122 文件，294 个 `<button`、65 个 `<Button`、205 处独立 `tc-btn` 文本，5 文件同时出现两种标签 | 文本命中可能含注释、非 Mantine 同名组件；不含间接封装，不能直接相加或判定冗余 |
| 其中 `pages` | 33 模块含子页，9 个直接引用 Mantine，10 个消费 SettingsShell；原生按钮 141 处、Button 15 处 | 页面模块不等于路由数。登录、列表、抽屉分别核对，不按是否直接 import 判定框架覆盖 |
| 后端 `src` TS / 共享 `shared` TS / 运维 `ops` MJS | 318 / 36 / 169 个文件；点击路由约 2,882 行、管理路由 1,826 行、配置缓存 1,466 行 | 按职责和依赖拆，不设机械拆行目标；目录计数含测试辅助代码 |

### 一、问题如何产生，影响哪些业务

| 优先级 | 用户旅程及源码证据 | 成因、风险及改动原则 |
| --- | --- | --- |
| P0 交易 | [回传](../../../src/routes/postback.ts#L537) 调用 `writePostbackConversion`；[批量导入](../../../src/lib/import-conversions.ts#L134) 调用 `writeConversion`；[写入一](../../../src/lib/conversions.ts#L344) 与 [写入二](../../../src/lib/conversions.ts#L499) | 两处拼装 outbox、容量、上下文、归因、读回，改一处可能漏另一处。导入插入与同 tid 状态修订是有意差异。提取共同事务构造，保留不同状态转换策略，不推断已发生丢账 |
| P0 选流 | [点击](../../../src/routes/click.ts#L312)、[Click API](../../../src/routes/click-api.ts#L247)、[模拟](../../../src/routes/simulate.ts#L99) 已共用 executeClick；[原抽签](../../../src/lib/click-flow-select.ts#L44) 与 [内核](../../../src/core/click-kernel/evaluator.ts#L88) 仍各自处理排序和轮换 | 缺陷集中在候选输入、优先级和副作用时机，而非所有过滤器都写了两遍。已本地复现限量、访客绑定、IP 信誉、目标代次偏差。归并常规选流，不让纯函数取得真实名额 |
| P0 配置 | [实体写后同步](../../../src/routes/admin.ts#L159)、[批量失效](../../../src/routes/admin.ts#L573)、[点击读](../../../src/lib/live-config-cache.ts#L714) | 管理端保存、前端查询刷新和边缘生效是三件事。缓存层各自保留刷新状态，后台旧请求可能覆盖新值。只共用加载机制，不用 TTL 代替停用或硬容量授权 |
| P1 外观 | [主题模块](../../../web/src/lib/theme.ts#L52)、[顶栏](../../../web/src/components/AppShell.tsx#L241)、[外观](../../../web/src/pages/settings/AppearanceSettings.tsx#L20)、[Provider](../../../web/src/components/TcMantineProvider.tsx#L13) | 顶栏保存模式与派生色组，设置页复制选项并监听广播，Provider 再读 DOM、另判主色。主色写入失败后下一次广播可能回读旧值，属于源码风险，浏览器尚未验证。首帧、持久化、运行时订阅分责 |
| P1 表现 | [全局按钮](../../../web/src/styles.css#L299)、[框架默认值](../../../web/src/lib/mantine-theme.ts#L33)、[实体列表](../../../web/src/components/MantineEntityList.tsx#L2090)、[编辑器](../../../web/src/pages/EntityEditor.tsx#L2311) | 列表与编辑由不同层决定颜色、尺寸、禁用与间距。编辑器约 3,710 行，原生按钮 49 处；列表约 2,933 行，Button 23 处。先统一同一动作，再迁页面，保留表格密度、链接语义和匿名页加载边界 |
| P1 日志 | [点击日志](../../../web/src/pages/ClickLog.tsx#L277) 与 [转化日志](../../../web/src/pages/ConversionLog.tsx#L271) | 已有共享查询与快捷筛选，但提示、筛选数量、刷新动画、列选择与重置流程重复。一次修复需维护两处，且转化有独立快照字段。共享布局和交互，保留各自列、游标和快照 |
| P1 数据 | [预取](../../../web/src/lib/prefetch.ts#L88)、[日志实查](../../../web/src/pages/ConversionLog.tsx#L117)、[列表实查](../../../web/src/components/MantineEntityList.tsx#L567)、[看板](../../../web/src/pages/Dashboard.tsx#L380) | 日志预取前缀缺 revision 和快照；实体预取单独使用 prefetch-entity-list。会不会重复请求须测。Dashboard 已共享 bootstrap 键，单项查询有 enabled 条件，不能仅凭存在两个函数判定重复 |
| P0 发布 | [收据](../../../ops/scripts/ci/release-record.mjs)、[发布器](../../../ops/scripts/dev/local-deploy.mjs#L611)、[旧 TTL 工具](../../../ops/scripts/dev/versions-progressive.mjs#L84) | 预览、正式单版本收据和分流观察的权限不同。未经对照的部分部署不能变成最终收据；本地锁不等于跨 runner 互斥。详见 N2b |

### 二、行业对标如何落实

| 依据 | Tracker 采用方式 | 证据及退出条件 |
| --- | --- | --- |
| [React：避免冗余状态](https://react.dev/learn/choosing-the-state-structure) 与 [订阅外部状态](https://react.dev/reference/react/useSyncExternalStore) | 持久偏好只写一次，派生主题不保存第二份，组件订阅稳定快照；表单未提交草稿和已保存记录分开 | 系统色变化、存储拒绝、页面切换时选择器、顶栏、图表与 Provider 一致 |
| [Mantine 变量解析](https://mantine.dev/styles/css-variables/) 与 [组件默认值](https://mantine.dev/theming/default-props/) | 业务语义色由 token 决定，主题负责组件默认样式，页面只选动作意图。保留首帧防闪和软色、高对比主题 | 同意图控件跨页 computed style 一致；例外给出具体使用者和原因 |
| [WCAG 2.2](https://www.w3.org/TR/WCAG22/) 与 [Web Vitals](https://web.dev/articles/vitals) | 检查焦点可见且不被遮挡、键盘可达、回流、普通文字对比度 4.5:1；AA 目标尺寸 24 CSS px 或适用例外，项目操作区建议 40px，不混淆两者 | 自动检查加人工键盘旅程；桌面/移动 RUM 分列，截图不能证明性能 |
| [TanStack Query 查询键](https://tanstack.com/query/latest/docs/framework/react/guides/query-keys) | 把影响响应的参数放在同一个键工厂；不能确定完整键时仅预取页面模块，不放宽身份或快照隔离 | 记录 hover→导航请求数、取消、命中及过期；不同身份不得复用 |
| [Keitaro Streams](https://docs.keitaro.io/en/campaigns-and-streams/streams.html)、[Strangler Fig](https://martinfowler.com/bliki/StranglerFigApplication.html) | 对照强制、常规、默认、绑定、落地及回退，旧入口逐步适配同一决策；业务基准仍以本项目批准契约为准 | 同种子逐字段比较目标、归因和副作用。不可比较单独计数，不混进一致率 |
| [Cloudflare KV](https://developers.cloudflare.com/kv/concepts/how-kv-works/)、[D1 batch](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)、[事务发件箱](https://microservices.io/patterns/data/transactional-outbox.html) | 缓存是可重建投影；账本与待发送记录同批提交，外发按版本幂等，不承诺网络恰好一次 | 失效迟到、进程重启、写入失败、回传重放和退款逐项验证 |
| [Google SRE 金丝雀](https://sre.google/workbook/canarying-releases/) 与 [Cloudflare 分流](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/) | 每阶段限定来源、版本、窗口与样本数，候选同时满足绝对预算和相对对照预算 | 版本漂移、分组缺失、边界相等或回退不可用均停止 |

这些是设计和验收参照，不是竞品实测、兼容认证或线上成绩。本轮查阅 React 与 Mantine 官方文档；Cloudflare 最佳实践页面直连失败，平台细节在发版前重新核对。

### 三、分批执行包与唯一责任

以下编号细化 R0 至 R9；进度只更新文末 N 队列。责任指模块职责，未虚构已分配人员。每包先做负例，记录失败原因，再最小改动、正反例、对照旧入口、独立审查。前端离线工作可与后端并行，受控发布恢复前不晋级生产。

**A0 基线与可复现性（质量与运维，N1/N2b）**

1. 冻结 HEAD、工作树差异、锁文件、平台、样本和观测日期。库存脚本每批重跑，对比新增重复点；为每个模块留「调用入口→业务规则→持久事实→派生视图→失败恢复→验收用例」记录。
2. 复跑 R02 七个失败文件，先只改变临时目录、再比较相同锁文件的干净 runner。保存 D1 初始化与 DO 首次持久化的错误证据，不能把跳过算通过。另跑 QA，完整 `npm run test` 仍要独立通过。
3. 修复离线 fixture 启动前置条件并先验证 readiness；浏览器不通时不得记录视觉结论。CI、手工及旧实验路径统一从受控入口获取发布身份，排他锁验证先于写入。

**A1 主题与偏好（前端平台，N5，首个独立 PR）**

1. 在 [主题回归](../../../e2e/theme.spec.ts#L193) 分别拒绝主题写入、主色写入，选绿后切换顶栏，再切语言、返回设置。断言选中项、DOM、Mantine 和图表一致；不能写存储时只承诺当前会话。
2. `web/src/lib/theme.ts` 导出 `THEME_MODES`、`ACCENT_KEYS` 只读列表并推导类型。复用 `resolvedTheme`、`isAccentKey`、现有 storage key 和事件；统一 `useThemeMode(): ThemeMode`、`useAccent(): AccentKey`、`useResolvedTheme()`。系统色监听只有一处负责更新根属性，显式档不被系统覆盖。
3. `AppShell` 和 `AppearanceSettings` 移除重复事件回填、手写选项及先广播再 setState 的二次更新；`TcMantineProvider` 去掉恒等映射和重复分档。保留必要的 DOM 适配、懒加载、首帧脚本和 CSP 哈希。`styles.css` 与 `ACCENT_VALUES` 的值从一处生成或由 CSS 变量消费，先做颜色等值快照。
4. 运行 `npm run test:e2e -- e2e/theme.spec.ts`，覆盖五种偏好、三种主色、系统切换、中英文、刷新、375/1440px。失败则恢复旧订阅端，不改变持久键和值域。

**A2 共同布局和操作（前端平台与业务页，N5）**

1. 首个样板选点击和转化日志。先固化筛选→刷新→列重置→详情→后退，保留 URL、焦点、滚动和转化时间快照。新增 `web/src/components/LogToolbar.tsx`，接收 `scope`、`filterCount`、`fetching`、`onOpenFilters`、`onRefresh`、`quickFilters` 与 `columns`；父页持有查询和列模型，子组件不复制状态。
2. 复用 [主题默认值](../../../web/src/lib/mantine-theme.ts) 和现有图标，统一主、次、危险、图标按钮的尺寸、繁忙、禁用、确认与焦点。保留 `type=submit`、真链接和 `aria-pressed`。先对比两页，再将同构标题和右侧动作布局提为 `PageHeader`；禁止再建一套 CSS 按钮皮肤。
3. 列表→编辑优先联盟和流量来源。`MantineEntityList` 分离查询、列模型、批量操作与展示；`EntityEditor` 按实体提取表单区与保存用例。`TcDataTable` 为共享表格入口，直用 DataTable 的路径先做虚拟滚动、选择、键盘、固定列和分页能力对照，缺能力先补原语。不能简单替换丢功能。
4. 每次一个业务族，未迁旧页保留兼容样式。只有仓内静态和动态引用、历史配置及浏览器对照都通过，才移除旧类；不以原生 button 数量归零为目标。回滚仅切回受影响页面，不重置用户列偏好。

**A3 查询和实体生命周期（R1/R2/R3/R5）**

1. `prefetch.ts` 与实际页面共用查询描述。先量 hover、导航、刷新、前进后退的请求和缓存键；以身份、实体、筛选、排序、分页、时区和快照为输入。不能复用的日志请求只预加载模块；不得删除 revision 来凑命中率。验证 Dashboard bootstrap 成功时无需重复获取已有结果，部分缺失只补缺项。
2. 从编辑器 `save` → 管理路由 → 持久化 → 更新投影 → 页面失效逐条追踪创建、编辑、批量、归档、恢复。分别保留「已提交但待发布」和「写入失败」，前者重试发布而非重发创建。禁止单条写和批量写分别维护失效清单。
3. 前后端读写按 `shared` 派生 DTO、错误码及别名。每个实体有旧载荷→读→改→重开测试，含权限拒绝、表单脏值、取消、重复提交和并发冲突。涉及联盟密钥只验证遮罩与不回显。

**B1 点击、分流与模拟（R4，N6）**

1. 把稳定排序、哈希与常规轮换收敛到已有 `src/lib/click-flow-select.ts`，提取 `selectRegularFlow<T>(candidates: readonly T[], rotation, seed): T | null`，T 限定为 Flow 的 id、位置、状态与权重；内核调用同一选择器。Offer 行抽样的种子与行标识不同，不与 Flow 强行共用语义。先用固定种子对照同权、零权、相同 position、随机、顺序和默认流，不允许只比总体分布。
2. 路由负责装配配置及请求上下文，纯决策只返回候选和原因；真实请求独占绑定、预留、转发退款和最终归因。模拟复用规则但不写；影子只读本次采样。成功空集、查询失败、过期缓存、预留拒绝、已有绑定分别建对照。没有等价输入时不让纯核提前接管。
3. `click.ts` 逐段移出输入装配、候选选择、状态授权、终端投递和观测。每步验证目标 URL、click ID、父子成本只记一次、失败释放与无二次写入；禁用候选后仍保留唯一交易记录。

**B2 缓存与配置发布（R4/R6，N7）**

1. 为各消费者建立 key、所有者、TTL、可陈旧性、失效者、加载错误处理表。目前 `CachedReader` 确认接入 Landing HTML；`TieredCache` 使用者不自动视作已接统一读口。首批覆盖 live-config 与 bundle，不迁硬容量授权。
2. 在现有缓存端口统一命中、单飞、定向失效和取消旧回填；选择器版本、实体 epoch、容量高水位留在对应业务策略。对照旧刷新晚到、冷读中失效、互不相关实体、跨 Campaign、配置变更中二次读取、KV 失败。只有读回目标修订才记生效。
3. 逐层记录 L0、Cache API、KV、D1，读写双版本兼容期保留旧键读能力。回退读策略，不做全局 purge。停用、同意撤回、容量不能依据陈旧提示授权。

**B3 回传、导入、归因与出站（R2/R5）**

1. 为导入与回传建立对照表：首次、完全重放、同 tid 改状态、拒绝后退款、负值、多网络同 tid、归因冲突和外发失败。验证 `click_id`、网络作用域、币种和状态映射；历史 UUID、Crockford、ct3 与别名保持兼容。
2. 在 `src/lib/conversions.ts` 内抽共用事务组装器。保留两种入口策略：插入或合法更新；共享后续 outbox、容量、上下文任务、归因和读回顺序。返回显式命名的结果索引，避免增删语句影响 `changes()` 和倒数位置取值。先比较生成语句及绑定，再验证真实事务回滚；不双写、不做破坏性迁移。
3. 在约定恢复期限后比对接受集合与账本集合，两个方向差集皆为空；出站失败仅重试对应版本的任务，不重入交易。审计、采样指标和财务事实分别看，禁止 AE 代账。

### 四、页面迁移顺序与端到端验收

以下 33 个模块按 `web/src/pages/` 下的文件名分组。共享实体路由与别名另按 [router.tsx](../../../web/src/router.tsx#L193) 展开，不将一个动态编辑器当成一次验收。表内是计划覆盖范围，不是通过记录。

| 批次 / 页面模块 | 贯穿后端的操作与应保留差异 | 退出条件 |
| --- | --- | --- |
| 1 外观与壳：AppearanceSettings、SettingsShell、SettingsPage、BrandingSettings、Login、NotFound | 登录前后、无权限、404、主题选择、品牌保存；全局品牌与本机偏好分属不同事实源 | 存储只读、系统切换、中英文长标签、登出重登；匿名页不因迁移引入管理数据 |
| 2 数据工作台：ClickLog、ConversionLog、维护 Logs、S2SLogs、ExportedReports | 过滤、列重排、翻页、刷新、详情、导出、失败重试；保留各自游标、快照、清理权限和敏感值遮罩 | 同一操作只触发一个有效请求；返回不丢筛选，重置列不重置时间，换账号不串缓存 |
| 3 实体：EntityEditor 及共享列表 | 联盟→Offer、来源→Campaign、分组与域名、Landing→Flow；创建、克隆、编辑、批量暂停、归档恢复、模拟、生成链接 | 每实体逐项核对保存载荷、重新打开、受影响缓存、撤销和旧链接；并发修改不丢草稿 |
| 4 数据分析：Dashboard、CreateReport、Trends | 时间范围→维度→钻取→导出；服务端事实与前端显示分离，保留用户视图和时区 | 同一固定数据集看板、趋势与导出对账；跨 DST、分母零、迟到转化和缺汇率有明确定义 |
| 5 交易与集成：ImportConversions、ConversionTypes、Integrations、IntegrationDetail、CustomMetrics | 映射、试算、提交、重放、状态修订、外发及回读；账本为准，日志不是账本 | 同 tid 重放不增账，负值退款保留；外部超时不报成功，部分失败可定位到行 |
| 6 身份与配置：Users、ApiKeysModal、MainSettings、PrivacySettings、BotSettings、GeoDbs、GeoProfiles | 角色切换、权限回读、语言币种、隐私、分类规则及地库更新；管理显示不能替代服务端授权 | 拒绝采集、无权、旧配置和更新失败均有用例；轮换后不回显秘密，不污染其他用户偏好 |
| 7 运维：Archive、Monitoring、SystemSettings、SettingsAudit、AlarmRulesSection、OptimizationProposalsSection | 归档、诊断、变更审计、告警、审批及外部执行回读 | 非预期重复提交零次；审批过期或目标变化时拒绝执行；恢复路径可验证；破坏操作只用本地夹具 |

每批验收最少覆盖 375/1440px、深浅色、键盘、加载/空/错误/禁用/成功。主题批另跑全部主题模式和主色；主任务记录操作步数、首次成功率、耗时中位数与失败原因。先采同条件旧版基线，不预填收益。业务流程按 A1 → A2 → A3 迁移；A3 的数据读写基线在任何大规模样式改造前采集。跨模块 PR 以可独立回退为限，不能将资金写入和页面换肤一起上线。

### 五、验收、发布与停止条件

| 检查 | 方法 | 不通过时的动作 |
| --- | --- | --- |
| 单一事实源 | 每个规则登记负责模块、全部调用者、兼容入口和可删条件。改一条规则只改一个实现，旧入口只转参数。复跑库存并列出仍有两份实现的原因 | 未验证存量依赖的代码不删除；新增平行实现不合并 |
| 本地门禁 | `npm run lint`、`npm run typecheck`、`npm run test`、`npm run test:ops`、`git diff --check` 分开保留退出码；页面另执行相关 `npm run test:e2e`，按分片保留 trace | 环境失败和断言失败分列，未执行的 QA 不能写通过；需非作者评审 |
| 跳转与缓存 | 采用[批准方案](../specs/2026-12-12-tracker-v2-strangler-architecture.md#L32)更严的首跳 P95 <150ms，挑战 120ms；每个地区×业务×冷热至少 200 请求，逐条校验 302、目标及归因，失败不剔除。热缓存 >98%，实际计费入口 ≤2 req/click，DO 另列 | 任一关键分组缺证即停止晋级。旧 <200ms 验收不替代新目标；不从单测速度或 Server-Timing 推算账单 |
| 身份和交易 | 商业点击、匿名会话、合规摘要、跟踪审计标识分开；按[归因规范](../specs/2026-12-12-observability-identity-and-attribution-telemetry.md#L10)确认跨 Landing、CTA、退款和续费。统计漏记、多记、冲突、重复外发 | 任一错绑、越权或账本差异立即停；保留记录和证据，不回滚数据表 |
| 页面质量 | 按[验收契约](../../acceptance-contract.md#L107)分别看移动和桌面真实 P75：LCP ≤2.5s、INP ≤200ms、CLS ≤0.1。对照同端、同网络、同任务；记录可比样本与不可比样本 | 不把截图或实验室数据当 RUM，焦点丢失、操作遮挡或关键流程退化则退回该页面改动 |
| 交付 | 本地门禁 → 普通 PR → CI 验证 → 非作者复核 → exact-main → 受控入口。仅在 N2b 接通并演练后，按 Preview、5%、25%、50%、100% 逐步核验；每阶记录稳定/候选、窗口和回退目标 | 证据缺失、部署漂移或无法安全回退，保持原流量。现有脚本不是分流授权，禁止直接上传或使用自动 bypass 代替证据 |

**清理前逐项回答**：有无静态、懒加载、配置、历史 API 或动态引用？D1、KV、AE、旧浏览器及用户配置是否依赖？哪些测试、文档、Issue 仍承诺它？每个拟删除点写出替代路径、正反例和回滚点。共享代码应减少维护路径；给每处旧代码再套一层而不迁移调用方，不计完成。

### 六、下一批的交付顺序

1. **当前先决条件**：解决 N1 与离线浏览器启动；同时为主题及日志记录迁移前截图、请求和状态。A1 先证明存储失败同步问题，不能把连接失败当产品红测。
2. **可见改善**：完成 A1，再交付 A2 日志工具栏，随后是实体列表与编辑页的一对真实业务样板。每批提供迁移前后对照、遗留调用方及功能保留清单。
3. **业务一致性**：B1 先抽取已对照的常规轮换，再做 B2 发布与失效、B3 事务复用。先以历史数据回放证明行为不变，禁止用双写验证。
4. **余下模块和发布**：按页面表扩展；并行核对外部服务锁文件、迁移和发布身份。受控发布未就绪时只在分支验证。业务链、全量测试、性能与独立评审全部有证据后，才允许申请旧实现退役。

每轮只在下方队列回写「需求编号、日期、基线、候选范围、复现、修改、验证命令和退出码、未通过项、下一动作」。评审发现和计划不重复维护完成状态。

## 全局硬约束

- 唯一真源：配置、枚举、错误码、字典、角色、能力、字段映射、输入输出 Schema 各只有一个定义所有者；TS/客户端视图、权限展示按需生成或推导。跨仓只发布可验证的契约产物和版本摘要，不复制手写定义。UI 不增第二套表格、状态或权限原语。
- Controller → 应用用例 → port，只有 adapter 进入 DB/KV/AE/DO/SDK/消息；鉴权、脱敏、错误、日志、重试、i18n 在边界集中。涉及敏感写入先验证权限，任何相关标识符都不等价于凭据。
- 同一业务流程不新增第二实现；兼容旧 API、入参别名、历史数据的一层薄适配共享同一用例，限定移除证据，不用 `_v2/_new/_old/_copy/_legacy` 拷贝。历史公开路径和配置兼容值不是可任意删除的内部实现。
- 单库单写，expand-only，不借/覆盖现役 v1 资源。点击生命周期固定同一商业归因；转化、归因、出站 outbox 同批原子写，保留退款负值；财务读权威账本，不拿抽样 AE 校准账面。点击首跳不等待 D1/AE；唯一性、Flow 点击限额、Offer 转化容量、媒体预算不可互相代替。
- 证据按本地代码/fixture、Browser、Cloudflare 绑定、生产部署及实际业务分栏。主线演进硬阈值和挑战指标只引用[决策书](../specs/2026-12-12-tracker-v2-strangler-architecture.md#L28-L35)，候选相等不算满足严格不等式；真实边缘样本分版本、地区、路径、冷暖，计费入站与 DO 单列。无样本不记 PASS。

## Review Focus

1. E1：阈值相等、非有限值、错误候选版本、签收后发生部署漂移，均不得晋级。
2. E2：两个访客并发桥接并回放；一个拒绝隐私采集，一个已有合法 click ID；不得串号、重复写或泄漏标识符。
3. E3：空状态、重放、迟到续费、负值退款、缺汇率、渠道无绑定；视图必须标出不完整，不能把缺失值当零。
4. E4：失效刷新和权威修订并发；旧值不能复活已停用配置，高水位容量不能因 SWR 越限。
5. E5：旧版页面引用的散列资产、前进返回后的表格状态、DST、用户拒绝和键盘交互不能因迁移失效。

## 切片与依赖

每个切片是独立 PR：先核对同基线代码及真实引用，列出作用域与接口和回滚决定；再固化能失败的用例，最小修正后看绿；执行本地与相关门禁、请求独立审查；产品行为最后在匹配版本的实际环境验收。后续切片须先展开成带签名、文件、用例和命令的短计划，本矩阵不是直接开工的代码说明。

| 切片 / 依赖 | 涵盖前端、后端与业务逻辑 | 接收证据 / 负对照 |
| --- | --- | --- |
| R0 / 无 | 发布及证据链：现有版本 helper、发布入口、CI 门禁和证据复用 | E1；没有真实 evidence 不能推进；硬编码自动 bypass 不能把全量发布叠到正在灰度的批次上。 |
| R1 / R0 本地证据规则 | 权限、共享契约与 Dashboard 数据层；复核登录、用户、API key、应用 shell、路由别名、翻译与表格列设置（[路由索引](../../../web/src/router.tsx#L193-L241)） | 旧/新客户端对同一 DTO 和错误码一致；权限前后端同义；用户分支现有提交以差异复核，不直接合并或重复拆解。 |
| R2 / R1 | 联盟、Offer、转化类型、导入与出站：凭据遮罩、网络/Offer 绑定、宏、转化 cap、回传验签、对账与重试 | E3；写后重开、并发回放、退款、rebill、无汇率、无权与重复外部 ID；下游失败不重新入账。 |
| R3 / R1 | 流量平台、集成、域名与分组：来源参数别名、平台账户、成本同步、渠道能力与定向失效 | 成本覆盖分平台/账户/Campaign/Zone；重复导入不增账，未绑定可定位；别名完整写读往返。 |
| R4 / R2、R3 | Campaign、Flow、Offer 选择、Landing/CTA 和追踪链接；先做缓存未闭环项和冷命中实证，再收敛纯核、编译快照、选择器、影子一致性 | E2、E4；强制/普通/默认流与三值条件矩阵；按点击固定归因，0 副作用影子，不让规则判断和容量决策各跑两遍。 |
| R5 / R2、R3 | 报告、趋势、Dashboard、点击/转化/S2S 日志、导出；统一指标/日期维度/过滤/列权限/预取键 | E3、E5；报表、趋势、日志导出、飞书口径读回相符；按比值总分子/分母重算，DST/时区、回放、空/部分态不误报。 |
| R6 / R1、R4 | 设置、隐私、Bot、外观、地库、系统状态、审计、维护/归档；配置 schema、解析器、代次/TTL 和 UI 字段所有权 | E4、E5；GPC/拒绝、公开缓存不夹带 Cookie、失效竞态、跨作用域 403、旧设置往返与并发冲突。 |
| R7 / R0、R1（与业务切片独立分支） | Agent Hub 与 EmDash SDK/依赖/契约：锁定 `latest` 发布的兼容目标，核实 DO migrations、存量审批与调度；每个 EmDash 站点单独验证插件/API、核心迁移、编辑/发布、R2、公共缓存、`/go` | E2、E5；按实际 Worker 逐一登记远端分支/已装版本/线上 git provenance；跨版本双向读取，不能迁移的阻断发布。 |
| R8 / R2、R3、R5、R7 | 告警、规则自动化、提案/审批与外部回读：只读影子 → 隔离、限额、可审计的受控执行；复用既有审批/工作流，模型输出不是授权 | E3；并发预算原子占用、超时不重复执行、缺失证据拒绝、无法回读不报成功；目标/参数变化须重新审批。 |
| R9 / R4–R8 | 全站验收与退役准备；前端同条件 RUM/买手任务对照决定是否替换组件库 | E5；跨页无能力/快捷操作回归，文档和运行期引用清零后才提出退役；删除、清理、永久迁移单独审批。 |

## R0 首个实施切片：复现灰度门禁脱节

- [ ] 在 [灰度工具测试](../../../ops/scripts/dev/cf-gradual-deploy.test.mjs) 加入口级反例：缺 evidence/wrong version/实际部署比例不匹配时非零退出，底层执行适配器调用次数为零；边界等值和非有限值不能晋级。用注入的替身验证，禁止用真实 `--apply` 复现。
- [ ] 先运行 `node --test ops/scripts/dev/cf-gradual-deploy.test.mjs`，记录按预期失败的断言。冻结 canonical release context（稳定/候选版本 + 已部署 ID + 目标比例 + 观测窗 + 样本/分组 + 来源），复用现有发布锁和凭据入口；不在边车脚本发明第二套生产发布路径。
- [ ] 选用仓库唯一入口接入授权与证据比较；入口未接入前 helper 保持预览，不提供可绕行的独立放量路径。门禁与研发测试务必分开；初始小比例必须先有 Preview/对照证据，后续只读当前阶段真实结果再晋级。
- [ ] 复跑同测试，运行仓库 `npm run test:ops`；按发布器变更范围复核严格路径、回退路径和 runner 并发。由非作者复核，通过前不合并、不改 Cloudflare。

## 放量和回退

- 用 [唯一生产入口](../../../ops/runbook/local-release.md#L152-L185) 守住审查后的 exact-main、同树/产物、绑定、D1 drift、DO、单次上传、capture 和回读。版本比例采用既有 helper 的阶梯，业务按 Campaign 确定性切换；两套谓词不共用字段含义。阻止 CI 自动全量与人工放量同时竞争发布所有权。
- 低风险路径为 Preview → 最小比例 → 每阶回读/观测 → 满足约定窗口与预算才晋级；失败/缺证停住，确认真实部署快照后才能回退。同源静态资源验证旧浏览器请求；服务绑定、Queue、Cron、Workflows、DO 生命周期独立验证，不从 HTTP 比例推论它们的分配。
- 可回退的是兼容范围内的代码/流量配置，不是已经应用的 D1/DO 状态。若存在未应用 DO 类迁移，另做纯生命周期切片，先审查后通过所属仓库入口部署，不能承诺回到迁移前版本。EmDash 先在隔离数据测 [core migrations](https://github.com/emdash-cms/emdash/blob/main/docs/src/content/docs/deployment/core-migrations.mdx)，确认旧/新代码与 schema 都兼容，避免把首个线上请求当迁移门禁。

## 轮次回写 / 下一轮 TODO

只维护本表和下面队列。同一条任务从当前队列生成会话 TODO；轮末写回任务 ID、基线/候选、实际变更、命令及退出码、观测层/样本、未通过原因和下一轮增量。不用覆盖已验证历史；纠错追加明确反证。重复录入等到第二次形成稳定输入后，再把现有脚本改成可重跑的证据处理工具，不通过脚本自动给验收打勾。

| 轮次 | 实施与证据 | 未完成 |
| --- | --- | --- |
| R00 · 2026-12-13 Asia/Shanghai | 从本地记录 `origin/main` `4958223d` 创建独立 `refactor-tracker-strangler`；实际比对源码、官方文档及协作仓清单；线上样本 `n=0`，无冷暖分组。隔离分支 `npm install` 重试 exit 0；现有灰度脚本测试 exit 0（6/6）；缓存/过滤/内核四套本地契约 exit 0（56/56）。`npm run test` 首次启动 exit 1（`spawn EPERM`），放宽后测试遇到多个 workerd `CreateDirectory` 拒绝访问，已中止且未取得结束汇总。协作仓远端 refs 与锁文件已交叉核对。 | 未改业务代码、未部署；全量基线、浏览器、线上、非作者评审和各服务实际部署待核。 |
| R01 · 2026-12-13 Asia/Shanghai | `4958223d` / Windows 本地：单跑 Landing CTA 用例在默认临时目录 exit 1（19 条未执行，workerd 报 `CreateDirectory`）；仅将当前进程 `TEMP` 和 `TMP` 指向隔离工作树的忽略目录后原套件 exit 0（19/19）。灰度求值器等值、非有限和负值错误接受；固定时钟 L0 用例观测旧 SWR 完成后 `rev2 → rev1`。线上 `n=0`。 | 全量结果、修正与独立复核不以单套件通过或脚本退出码替代。 |
| R02 · 2026-12-13 Asia/Shanghai | `4958223d` 的隔离临时目录全量基线 `npm run test`：exit 1，483/490 文件通过、7376 用例通过、7 失败、20 跳过；5 个套件在真实 workerd D1 初始化报内部错误，另 7 项真实 workerd DO 用例收到 500。具体失败见评审。候选仅修 L0 pending 栅栏；3 个定序用例先红（exit 1），修后缓存四套 104/104、`npm run typecheck` exit 0、`npm run lint` exit 0（238 条 ESLint warning，UX 门禁另报 30 条存量提示）。线上 `n=0`。 | L0 单 isolate 修正不证明分布式发布失效；仍须独立复核，解决 workerd 基线并对最终候选重跑，未部署。 |
| R03 · 2026-12-13 Asia/Shanghai | `4958223d` / Windows 本地：隔离 CLI 替身与阈值断言先红，随后灰度预览、证据字段及阈值校验 12/12，exit 0；本轮改动范围的 ESLint、Prettier 和 `git diff --check` 均 exit 0。较早候选 `npm run test:ops` 662/662，exit 0。线上 `n=0`。 | 未部署。最终全套运维回归、候选全量基线、非作者复核和受控入口接线未完成。 |
| R04 · 2026-12-13 Asia/Shanghai | `4958223d` 上的本地候选：`npm run test:ops` 664/664、发布收据单测 21/21、灰度回归 12/12，均 exit 0；`npm run typecheck` exit 0。确认单版本收据拒绝 split，另有 TTL 实验脚本直接写入。线上 `n=0`。 | 本轮只补证据和接入边界；未改 Cloudflare、未完成受控比例切换或候选全量 workerd 验证。 |
| R05 · 2026-12-13 Asia/Shanghai | 本地候选（基线 `4958223d`）：新增 [灰度快照断言](../../../ops/scripts/ci/release-record.mjs)，复用现有快照解析，保留单版本收据不变量；新增用例先红（exit 1），收据与灰度目标测试 35/35、`npm run test:ops` 687/687（均 exit 0）。线上 `n=0`。 | 仅验证离线快照；未接发布器、未验证分组证据、未调用 Cloudflare 写接口。 |
| R06 · 2026-12-13 Asia/Shanghai | 本地候选（基线 `4958223d`）：新增 [离线分组证据校验](../../../ops/scripts/dev/cf-gradual-deploy.mjs)，要求部署 ID、观测窗和预定分组逐项匹配；报告缺行、重复行、样本不足或候选 SLO 不达标即拒绝。新用例在实现前因缺少导出退出 1，最终目标回归 36/36、目标 ESLint、`git diff --check` 均 exit 0。线上 `n=0`。 | 未复跑本轮完整 `test:ops`；尚未接入受控入口、核实数据来源或比较相对退化，不授予放量资格。 |
| R07–R13 · 2026-12-14 Asia/Shanghai | 后端 SSOT 波次（B 计划子台账见 [2026-12-14-backend-single-source-remediation.md](2026-12-14-backend-single-source-remediation.md)）：B04 crypto-primitives(#1455)、B05 version-codec(#1460)、B06 progression-values(#1484)、B01 flow 轮换原语(#1488) 已合；B07 output-escaping(#1461)、B02 转化装配(#1489)、B12 noStore(#1487) 在途；gate 扫尾 41/41 全部转入已合/排队 PR。期间两处阻塞合并队列的 CI 失败已定位修复（#1482 exports 空 snapshot_id 语义；#1461 migrate-b07 脚本 prettier），git 推送通道故障时改用 git data API 落库；队列已恢复推进。每 PR 均本地 eslint 0 / typecheck 0 / 定向 vitest exit 0。线上样本仅既有 Flagship/多国证据，未新增部署。 | 队列消化中；B03 二阶段与 B08–B12 依子台账续推；未做全量基线复跑与独立复核。 |
| R14 · 2026-12-14 Asia/Shanghai | 队列死锁解除并批量合流：修复 #1482（exports 空 snapshot_id）与 #1461（prettier）两处阻塞失败后，13–14 个排队单零阻塞失败（仅非阻塞 e2e）。B08 connector-shared(#1490)、B09 RoutingConfigPort 一阶(#1492)+二阶 click 读点经 port(#1493)、B12 round2(#1491) 已建/合；B09 二阶段经 `D1RoutingAdapterOptions` 保住 cfg-src/503/404 热路径契约，click+port+live-config 套件全绿。B03 二阶段契约（`resolveLandingContextMacro`）已回写子台账。生产核验：`p.isuyee.com` health ok、部署版本 `gh-4b0da816`(=#1488 B01)、D1 1.69.0。 | 队列 15 单仍在波次合流；B03 二阶段待 #1486 合流；B10/B11 未启；未做全量基线复跑与独立复核、未新增线上部署样本。 |
| R15 · 2026-12-14 Asia/Shanghai | 前端 FE-P0a（分支 `refactor-fe-p0a-query-keys`，基线本地 main `5d07d6a3`；提交 `a4635544` 文档、`e3dd9eaa` 代码、`653a55a6` 评审修复；PR #1496；`git fetch` 两次网络重置，远端 main `33d9ce55` 经 GitHub API 只读核对，未部署）：新增 `query-keys` 工厂（含 `session.me`、s2s、maintenance）；日志/维护页移除无法命中的孤儿数据预取（保留 chunk 预载与 `revision`），实体列表/详情预取对齐 Mantine 默认键（offers/campaigns identity、列可见性、offers 读权限与 queryFn 身份守卫），带查询串深链跳过；S2S 默认筛选单源到 `shared/postback-log.ts`；ClickLog/ConversionLog/Logs/S2SLogs/MantineEntityList/EntityEditor 接入工厂。RED：新测试先失败（exit 1，3 个测试文件失败/3 个行为断言失败）；GREEN：8 套相关 Vitest 88/88、`npm run typecheck` exit 0、`npm run lint` exit 0（188 warnings、0 errors，含额外门禁）、Prettier/`git diff --check` exit 0、`npm run build` 与 `check:bundle` exit 0（entry gzip 149.75/200 kB；构建仅在工作区临时目录成功，系统 TEMP 首次 esbuild 删除被拒 exit 1）；`review-inventory.ps1` exit 0（pages 33、nativeButton 141、Button 15、legacyClass 101）；后端重复扫描 321 文件/2,483 函数（仅线索）。独立评审：无 Critical，Important 4 项已处理（S2S 键单源、身份/权限守卫、深链/flowCounts/queryFn 测试、bundle 实测）；chunk import 断言与未收口页面键迁移留待后续。线上 n=0。 | 未复跑完整 `npm run test`（Windows workerd 基线 N1 追踪；先跑的旧代码全量已中止）；未做 Playwright 悬停→点击请求数对照；旧 `refactor-tracker-strangler` 工作树中主题/LogToolbar/N6/N2b 未提交候选未纳入本分支；下一轮 FE-P0b。 |
| R16 · 2026-12-15 Asia/Shanghai | 前端 FE-P0b1（分支 `refactor-fe-p0b-integrations`，基于 FE-P0a `ed0ceb78`；合并主线 `a96ae0dd` 后提交 `7cdc57da` + 评审修复 `ceacee20` + 浏览器失败路径测试 `4b4200f2`；PR #1499；未部署）：`Integrations.tsx` 迁至 TanStack Query（`queryKeys.integrations.capiStatus` + save/test/dispatch `useMutation`），新增 `integrations-capi.ts` 集中类型/归一化/API，保留按平台 busy/notice、草稿覆盖、加载/错误/禁用条件与 token 不提交；PUT 缺 google token/logs 时保留缓存（评审 I1 修复）。验证：RED exit 1；相关 Vitest 7 套 70/70；typecheck exit 0；full lint exit 0（186 warnings、0 errors）；build + check:bundle exit 0（entry gzip 149.74/200 kB）；Playwright `e2e/integrations-capi.spec.ts` 6/6 exit 0（含新增加载失败/保存失败草稿保留）。独立评审无 Critical；I1 已修复；组件级 hook 测试缺口以纯状态单测 + e2e 补充并在子计划记录。用户另要求暂停 Actions e2e：PR #1498（`ci.yml` e2e job `if: ${{ false }}`，auto-merge armed），本地 e2e 保留。线上 n=0。 | 未复跑完整 `npm run test`（N1 基线）；PR #1498 待自动合并；FE-P0b2 Dashboard 与 FE-P0b3 EntityEditor/RelationSelect 未启；完整组件级 hook 测试仍缺 DOM 测试渲染器。 |
| R17 · 2026-12-16 Asia/Shanghai | 前端 FE-P0b2（分支 `refactor-fe-p0b2-dashboard`，基线 `3ace3a02`，合并主线 `1bbb887f` 后提交 `3f720da4` + `8bc38471`；PR #1581；未部署）：`Dashboard.tsx` 全部查询键接入 `queryKeys` 工厂（bootstrap/campaigns/summary/series/compareSeries/recent/panel/all）；提取 `dashboard-query-policy.ts`（`dashboardStandalonePlan`、`resolveBootstrapSection`，10 个先红后绿单测）替代内联 `useStandalone*` 判定；移除 `useEffect` 回灌 `setQueryData(["dash","campaigns"])`，campaigns 查询以 bootstrap rows 作 `initialData` 并归一化为 `CampaignOption[]`；`entity-cache.ts` 与 `useIsFetching` 改用工厂；dashboard-clock e2e 补 `/api/rum` mock。验证：RED exit 1；相关 Vitest 7 套 86/86；typecheck exit 0；full lint exit 0（207 warnings、0 errors）；`npm run build` + `check:bundle` exit 0（entry gzip 162.56/200 kB）；Playwright `dashboard-state/clock/recent-fields` 18 例中 15 通过、3 失败（另有新增 campaign 缓存回填 1 例通过）（初始 2 次 bootstrap ×2、390px 横向溢出 416px），在 `origin/main` `1bbb887f` 干净工作树复跑同 3 例同样失败，属既有问题、非本切片回归。线上 n=0。 | 3 个既有 Dashboard e2e 失败未修（另开切片：bootstrap 双请求与移动端 tooltip 溢出）；未复跑完整 `npm run test`（N1 Windows workerd 基线）；FE-P0b3（EntityEditor/RelationSelect identity + 失效）未启；独立评审：无 Critical；I1（initialData 缓存回填缺少直接覆盖）已补 e2e 断言（第二次 bootstrap include_campaigns=0 且下拉仍保留非当前 Campaign，1/1 exit 0），M3/M4 已补键测试与注释；M1/M2 为既有问题登记后续。PR #1581。 |
| R18 · 2026-12-16 Asia/Shanghai | 前端 FE-P0b3（分支 `refactor-fe-p0b3-identity`，基于 `origin/main` `8ab37dbd`；PR #1588；未部署）：新增 `readEntityDetail`/`writeEntityDetail`（offers 无 identity 写入直接拒绝）与 `queryKeys.entities.relationList`（offers 带 session identity）；EntityEditor 的 campaign 自动命名/详情预览改用 identity-aware 读；RelationSelect 列表/详情键与 queryFn 身份守卫；分散失效收口——campaign 保存移除冗余 tracking-link-base 失效（`refreshEntityCache` 已覆盖 `["campaign"]` 前缀并有单测）、source 复用改 `refreshEntityCache("sources",[id])`、flow association 改 `refreshEntityCache("flows")`、networks postback key 改 `refreshEntityCache + 显式 active refetch`。验证：3 个新测试先失败（RED exit 1；另 2 个为刻画既有 refreshEntityCache 行为的回归测试）；相关 Vitest 5 套 52/52（entity-cache/query-keys/prefetch/dashboard-query-policy/integrations-capi）；typecheck exit 0；full lint exit 0（210 warnings、0 errors）；build+bundle exit 0；`e2e/offer-permissions.spec.ts` 35 例中 33 通过、2 失败（保存后停留 `/offers/1`、legacy export 缺 testid），在 `origin/main` `8ab37dbd` 干净工作树复跑同 2 例同样失败（既有）；同时把 `/api/rum` 从该 spec 的写请求计数排除，此前 24 个 RUM 相关失败全部转绿。线上 n=0。 | 2 个既有 offer-permissions e2e 失败未修（并入 P34）；完整 `npm run test` 未跑（N1 Windows workerd 基线）；独立评审无 Critical，I3（RUM 仍可能被 POST 等待误判）已抽共享 `isEntityWrite` 修复，M1/M2 已修，M3（source 活跃详情不再立即重拉，campaign 保存不修改 source 行）/M4（失效面扩大）记录为有意取舍；I1（`use-remote-entity-options`、`FilterDialog` 的 offers identity-less 读缓存）与 I2（RelationSelect 无读权限仍发请求）为既有缺口，登记 P36。 |
| R19 · 2026-12-16 Asia/Shanghai | 前端 FE-P1a（分支 `refactor-fe-p1-page-header`，基线 `origin/main` `f4967f30`，合并主线 `dc043650`；提交 `c1e5be3e` + design-gate 修复 `2e7d5e2b` + 评审修复 `ca6b8465`；PR #1595；未部署）：抽取 `web/src/components/PageHeader.tsx`（标题 + 帮助 + 行内控件 + 右侧动作槽，页面可覆盖行/标题/动作槽布局类），落地 `SettingsShell`/`Integrations`/`Users`/`Trends`，移除 4 页共 7 处内联 `h1.page-title` 行；N5b 将 `ACCENT_VALUES` 的 accent/link/focusRing 与 styles.css 四主题 × 三 accent 逐字等值断言，并补 `darkHc` 覆盖（修正 blue dark-hc `#4cc3ea/#8ac2ff` 漂移），同步 `conditional-format` dark-hc 对比度门禁。验证：RED（PageHeader 模块缺失 + dark-hc 等值断言 + Trends 结构断言）exit 1；Vitest 7 套 176/176（page-header/theme-single-source/trends-toolbar-layout/conditional-format/mantine-theme/token-contrast/overlay-contract）；typecheck exit 0；full lint 于已提交 HEAD + `DESIGN_GATE_BASE=origin/main` exit 0（210 warnings、0 errors；曾拦注释中 `.tc-btn` 字样，已由 `2e7d5e2b` 修复）；build + bundle exit 0；Playwright（本地 dev，workers=1）：peripheral `trends-toolbar` 6 + `shell` 47 = 53 例首轮 44 通过 / 9 失败（8 例瞬时超时复跑转绿；剩 `shell 375px` topbar 在基线 `f4967f30` 同样失败，属既有 AppShell flake）；core `integrations-capi` 6/6；audit `design-system-audit` 5 例 4 通过（mobile-320 首轮 goto 超时、复跑 27.7s 通过，既有 dev 编译抖动）；行为补充：`settings.spec` Users member 1/1、`a11y-contrast` Settings 帮助链接 1/1、`shell-i18n` Integrations chrome 2/2、`i18n-core` follow-up 2/2、`settings-responsive` main/system/branding 390px 3/3。未改按钮样式方案。 | FE-P1b（Mantine 动作意图变体 + `.tc-btn`/内联 style 收敛）未做；e2e flake 未修（并入 P34）；完整 `npm run test` 未跑（N1）；M4 `.page-title` 在 @layer 外使 `mb-0`/`mr-2` 需 `!`（既有）、M5 Users 加载/错误分支标题与正文间距随 PageHeader 默认 `mb-5` 统一（非功能）已记录。 |
| R20 · 2026-12-16 Asia/Shanghai | 前端 FE-P1b（分支 `refactor-fe-p1b-actions`，基线 `origin/main` `c96c5675`，合并主线 `38dfee49`；提交 `5b4e6511`（代码+文档，网络故障时经 Git Data API 落库的等价单提交；本地 `e1772853`+`ab60ba4e`），合并 `20449c49`，评审修复 `c69f2839`；PR #1600；未部署）：`mantine-theme.ts` 扩展动作意图单一真源——`tcButtonVars` 新增 primary（`filled` / `color=green`，保留 `action-primary`）、secondary（`variant=default`）、danger 实底/柔和（`filled+red` / `light+red`）映射；新增 `tcActionIconVars`（`variant=default`、`light|default+red`）并注册 `ActionIcon`（`subtle` 零影响）；6 页（`SettingsShell`/`SettingsPage`/`BrandingSettings`/`Integrations`/`Users`/`Trends`）共 12 处手写按钮/图标按钮迁至 Mantine `Button`/`ActionIcon` 语义属性（`.tc-btn` 使用行 155→143；`Login` 保持独立无 Mantine 依赖）；新增 `action-intents.test.ts` 15 例（映射 + 主题接线 + 6 页 12 处控件属性守卫）。验证：RED 13 失败/2 通过 exit 1；Vitest 7 套 168/168；typecheck exit 0；full lint（已提交 HEAD + `DESIGN_GATE_BASE=origin/main`）exit 0（211 warnings、0 errors；多出 1 条来自合并入 main 的 `SavedReportsPopover.tsx:251`）；build + bundle exit 0；Playwright（本地 dev，workers=1）：core `integrations-capi` 6/6；peripheral `settings.spec` 定向 13 例 10 通过 / 3 失败（Branding 1 例复跑通过；Users `user-language-hint` 与 Integrations retry alert 2 例在基线 `c96c5675` 同样失败，属既有 spec 漂移）；audit `a11y-contrast` 定向 16 例全过（Settings Save 主按钮 4 主题 axe+computed、Settings 帮助链接、/settings/system 4 主题、/settings/main 4 主题、/campaigns 4 主题、/maintenance/logs dark/dark-hc）、`settings-responsive` 390px 3/3、`trends-toolbar` 6/6、`i18n-core` follow-up 2/2、`shell-i18n` Integrations 2/2、`design-system-audit` 5/5。线上 n=0。 | 其余 143 行 `.tc-btn` 未迁移（FE-P1c / P38）；`Login` 公开页批次例外；2 个既有 settings e2e 失败并入 P34；完整 `npm run test` 未跑（N1）。评审：无 Critical；I1 danger 柔和 hover 对比度 4.38→90/10 混合（≥4.5）并加 token-contrast hover 负例守卫；I2 全局 remap 影响既有 90 个 `variant="default"` Button / 7 个 default ActionIcon / 4 个 light+red Button（dark 档 default 背景统一为 `--tc-surface`），已声明并补 `/campaigns` 四主题与 logs dark/dark-hc axe；I3 页面属性守卫加强；M1（disabled/尺寸/动效与手写类不完全等价）、M2/M4/M5 已记录或修正。 |
| R21 · 2026-12-16 Asia/Shanghai | 前端 FE-P1c（分支 `refactor-fe-p1c-flow-actions`，基线 `origin/main` `2b131864`，合并主线 `1d57a163`；提交 `11be4330`（代码）、`807208f6`（文档）、合并 `166d6f4c`、评审修复 `7c314bb8`；PR #1606；未部署）：Flow 批次 3 组件 25 处手写按钮迁至 Mantine 语义动作——`FlowMonitoringPanel` 11、`FlowFavouriteInsert` 10（含 `<Button component={Link}>`）、`FlowAttachDialog` 4；delete 用 `light+red`，Attach/Insert/Done 用默认 filled（primary），其余 `variant=default`；`action-intents.test.ts` 扩到 19 例（3 文件级守卫 + 1 Modal 守卫、32 个控件 marker + 4 个 Modal 守卫断言、整文件禁止原生 `<button>` 残留）；`.tc-btn` 生产行 143→118。验证：RED 3 个新文件守卫先失败 exit 1；Vitest 2 套 53/53（action-intents 19 + overlay-contract 34）；typecheck exit 0；full lint（已提交 HEAD + `DESIGN_GATE_BASE=origin/main`）exit 0（211 warnings、0 errors）；build + bundle exit 0；Playwright（本地 dev，workers=1）：core `flow-association-cache` 6/6；peripheral `flow-attach` 3/3 + `flow-favourite-insert` 5 例（4 通过/1 失败）+ `flow-monitoring` 16 例（13 通过/3 失败）；4 个失败（`#259` reload 后未显示 Inactive、standalone save ×2 无 PUT、`#299` delete alert 未出现）在基线 `2b131864` 干净工作树同样失败（既有）；audit `overlay-contract` FlowAttachDialog 1/1。线上 n=0。 | 剩余 118 行 `.tc-btn`（FE-P1d：reports/logs/settings 批次）；4 个既有 flow e2e 失败并入 P34；完整 `npm run test` 未跑（N1）。评审：无 Critical；I1 守卫已加强（禁止原生 button + 32 marker + 4 Modal 守卫）；I2 已记录已知差异（沿用 R20 M1：Button 36px/18px padding/4px 圆角/600 字重/无位移动效/disabled Mantine 调色；移动端 44px 保留）与验证边界（Flow 面板/弹窗仅 token 级四主题对比度证据，未做界面级 axe/截图；overlay-contract 仅测行为）；M1 过时注释（面板实际在表单之后，既有）、M2/M3/M4 已记录。 |
| R22 · 2026-12-16 Asia/Shanghai | 前端 FE-P1d（分支 `refactor-fe-p1d-settings-actions`，基线 `origin/main` `e8ded514`；PR #1611；未部署）：设置批次 5 组件 17 处手写按钮迁至 Mantine 语义动作——`CustomMetrics` 4（Add new/Add rule/Cancel/Save）、`ConversionTypes` 3、`GeoProfiles` 4（含 submit Save）、`ApiKeysModal` 4（Revoke=`light+red`）、`BotSettings` 2；`action-intents.test.ts` 扩到 24 例（+5 文件守卫、17 个 marker）；`.tc-btn` 生产行 118→101。验证：RED 5 个新守卫先失败 exit 1；Vitest `action-intents` 24/24；typecheck exit 0；full lint（已提交 HEAD + `DESIGN_GATE_BASE=origin/main`）exit 0（213 warnings、0 errors）；build + bundle exit 0；Playwright（本地 dev，workers=1）：peripheral `api-keys` 6/6 + `settings.spec` 定向 7/7（Custom metrics/Conversion types/Geo profiles/Bots/双语/校验/保存失败重试）；core `conversion-type-source` + `country-contract` 7 通过/1 失败（country-contract `page.goBack()` 等 Country flow 链接超时，在基线 `e8ded514` 干净工作树同样失败，既有）。线上 n=0。 | 剩余 101 行 `.tc-btn`（FE-P1e：reports/logs 批次）；country-contract 既有失败并入 P34；完整 `npm run test` 未跑（N1）；独立评审下一轮/本轮稍后补。 |

- [ ] N1：对照单套件追踪 workerd SQLite 实际文件系统/运行环境，恢复完整基线并重跑候选；已拿到基线失败清单，不归因于缓存改动。
- [x] N2a：旧 CLI 在本地替身环境会执行部署程序；独立脚本现仅预览，放量与回退的 `--apply` 均退出 1 且不调用替身。判定拒绝阈值等号、非法值、缺失阈值、版本不匹配和无有效样本数；最终目标测试 12/12，exit 0。已加入 `test:ops`；最终候选 `npm run test:ops` 664/664，exit 0。基线 `4958223d`，本地脚本验证，无线上样本。
- [x] N2b-0：源码审查发现 [activeDeployment](../../../ops/scripts/ci/release-record.mjs#L8-L39) 明确拒绝 split，且[测试](../../../ops/scripts/ci/release-record.test.mjs#L95-L112) 覆盖该保护。把渐进比例塞进旧发布收据路径会破坏回滚身份语义；方案已记入评审，需新增有限过渡状态而非放宽守卫。
- [ ] N2b：将经过来源验证的候选/对照证据和版本回读接入唯一受控入口。保留 [现有发布收据](../../../ops/scripts/ci/release-record.mjs#L8-L39) 的单版本 100% 不变量；在同一发布器内为灰度观察声明单独的过渡状态，不能将其冒充最终收据或 capture 授权。
- [x] N2b-1a：离线实现并验证稳定单版本、候选与稳定分流、候选单版本三个快照。拒绝部署 ID 漂移、重复版本和比例错误；保留原有单版本收据守卫。两个新增用例先红，随后发布收据与灰度工具合计 35/35 通过（exit 0）。
- [x] N2b-1b（R06）：实现离线证据校验，要求报告匹配部署 ID 和观测窗口，并为每个预定地区×路径×冷热分组提供候选与对照样本。验证分组完整性、样本数、候选 SLO 和对照指标有效性。
- [x] N2b-1c（2026-12-14 Asia/Shanghai，本地候选 `4958223d`）：离线校验使用调用方时钟，以窗口结束时间判定时效，不信任报告自报的验证时间。逐组比较候选与对照的 P95、缓存命中率、错误率，要求显式退化预算；保留候选绝对 SLO。旧校验放过过期窗口的断言先失败，最终目标回归 36/36，目标 ESLint exit 0，线上 `n=0`。
- [x] N2b-1d-1（2026-12-14 Asia/Shanghai，基线 `4958223d`）：实现只读 preflight，采集前后检查同一部署 ID、版本和比例，拒绝早于部署创建时间的窗口、缺报告或采集期间漂移。新增测试先因函数缺失退出 1，随后目标回归 37/37、目标 ESLint 和 `git diff --check` 均退出 0；只用本地读取替身，线上 `n=0`。
- [x] N2b-1d-1 补充验证（基线 `4958223d`，Windows 本地）：初次和末次观测时效共用同一个判定函数；二次读回后时间过期、早于观测结束、缺失或非数值均拒绝。新增反例先失败（exit 1），候选回归 37/37，目标 ESLint 与 Prettier exit 0。线上 `n=0`，未接写操作。
- [x] N2b-1d-2a（第 9 轮，本地候选 `4958223d`）：[性能探针](../../../ops/scripts/ci/perf-quota-probe.mjs#L520-L548) 逐请求保存首跳响应的 `x-cf-version`，无标签记 `null`。本地 HTTP 反例先失败（exit 1），探针、灰度和收据联合回归 54/54，目标 ESLint exit 0。没有线上样本或部署写入。
- [x] N2b-1d-2b（第 10 轮，2026-12-14 Asia/Shanghai，基线 `4958223d`）：首跳单独返回 `x-cf-version-id`（取自现有 Worker metadata），保留 `x-cf-version` 标签；探针分别记录两者，无完整 ID 时记 `null`。路由和探针反例均先失败（exit 1），最终点击套件 125/125、探针/灰度/收据联合回归 54/54、`npm run typecheck` 均 exit 0。只做本地测试，线上 `n=0`。
- [ ] N2b-1d-2c：在受控入口将响应完整版本 ID 与可信部署快照、观测来源和生效边界交叉核对；持锁验证漂移或缺证时零写入。标签不能代替版本 ID；响应头及部署创建时间均不能单独证明放量资格。
- [ ] N2b-2：覆盖自动全量与手工灰度的互斥，并盘点 [TTL 实验脚本](../../../ops/scripts/dev/versions-progressive.mjs#L84-L149) 的 upload/deploy/promote/rollback 调用方；它目前可绕开受控入口。保留实验预览和只读查询，先验证受控回退可用再收束写操作。
- [ ] N3：并行只读核对协作仓远端 HEAD、lock、Worker 当前部署/版本、DO 台账；已在 `latest` 的服务只补证据，不做空升级。需升级的服务按 R7 另开分支，不能在 Tracker 中伪造依赖。
- [ ] N4：回到缓存最高优先剩余项（R4 前置），按[已有缓存计划](2026-12-13-cache-management-refactor.md)逐项重新验证代次保护、定向失效与高水位，再铺其它模块。

### 用户追加的专项优先级

按 [专项评审](../../reviews/2026-12-13-tracker-strangler/SUMMARY.md#专项审查前端分发缓存) 把新增任务编入原切片，避免另起计划：

- [ ] N5（R1/R5）：以联盟和流量列表→编辑，及报告/趋势工具栏做首批控件和布局样板。先固化 intent、尺寸及焦点等验收，现有 token 和 Mantine 主题负责渲染，共享壳结构；后续迁所有路由并禁止新增等价手写系统。
- [x] N6a（第 11 轮，本地基线 `4958223d`）：[Flow 灰度适配器对照](../../../src/lib/click-kernel-canary.test.ts) 固定同一限量 Flow，旧判定在计数 4、上限 5 时匹配，达到 5 时拒绝；灰度适配器缺计数时选择默认 Flow 和 Offer。适配器测试 9/9、`npm run test:ops` 689/689，均 exit 0。线上 `n=0`；未改分流逻辑、未部署。
- [x] N6b-1（第 12 轮，2026-12-14 Asia/Shanghai，本地基线 `4958223d`）：预热同一份 Campaign 配置后，对真实 `/c` 路由执行两个 fixture。原路径跳到限量 Flow 的直达地址，AE 记录该 Flow，调用预留一次；灰度路径跳到默认 Flow 的直达地址，AE 记录默认 Flow，预留调用为零。目标测试 2/2，随后点击、容量预留退还及灰度适配器三套回归合计 140/140，均 exit 0；这是行为刻画，不是修复，线上 n=0。
- [x] N6b-2a（第 13 轮，2026-12-14 Asia/Shanghai，基线 `4958223d`）：同一 `/c` 测试矩阵扩至 6 例。无显式绑定且预留被拒时，两种模式都跳默认 Flow，但仅原路径尝试预留；显式绑定活跃 Flow 时，两种模式均保留绑定且不调用预留。逐例核对 302、目标主机、AE Flow 及预留次数，目标 Vitest 6/6；点击、容量退还与灰度适配器三套回归 144/144，均 exit 0。线上 n=0，未改路由逻辑。
- [x] N6b-2b（第 14 轮，2026-12-14 Asia/Shanghai，基线 `4958223d`）：[Offer 失败对照](../../../src/routes/click-cap-refund.test.ts) 中，原路径与灰度均返回 404、无 Location；原路径预留和释放各一次，释放绑定原 Flow 和预留 ID。灰度 Server-Timing 确认命中灰度分支，预留和释放均为零。相同预留预期在灰度侧失败；按实际行为写入对照后，容量退还套件 5/5、exit 0。仅为行为刻画，未改路由，线上 n=0。
- [x] N6b-3（第 15 轮，2026-12-14 Asia/Shanghai，本地基线 `4958223d`）：有效 Offer 在旧灰度路径下返回 404，期望 302 的用例先红（exit 1）。真实点击复用现有活跃非默认 Flow 限量规则检测，存在有效限量规则时不允许纯核提前接管。两模式均验证成功 Offer 302 和归因、拒绝预留回退、下游 404 释放原预留及显式绑定兼容；目标 10/10，三套回归 147/147，均 exit 0。线上 n=0，未部署。
- [x] N6c（第 16 轮，本地基线 `4958223d`）：请求矩阵新增无限量 Flow 正对照。灰度开关两侧均返回 302，目标和 Flow 归因一致且不调用容量预留；只有灰度开启且无限量的场景出现 `kernel:canary:`。三套相关回归 149/149；初次 typecheck 暴露既有测试 fixture 可空类型，收窄后 `npm run typecheck` 与同一组回归均 exit 0。仅修改测试及记录，线上 n=0。
- [x] N6d-1（第 17 轮，2026-12-14 Asia/Shanghai，本地基线 `4958223d`）：原路径、灰度纯核和影子统一使用补全后的 Flow 输入。请求反例先红：灰度未匹配 VPN/代理规则，原路径匹配；修复后灰度确实接管且目标一致，托管和普通 IP 仍不匹配。IP 信誉、模拟无副作用、灰度适配器三套本地回归 31/31，exit 0。线上 n=0，未部署。
- [x] N6d-2a（第 18 轮，本地基线 `4958223d`）：VPN 请求矩阵增加影子模式，等待 `waitUntil` 后直接断言影子报告 `matched: true`、无字段差异；三种模式均返回同一 302 目标，对该点击仅写一条 AE 事件。IP 信誉套件 13/13，三套联合回归（IP 信誉、模拟无副作用、灰度适配器）32/32，均 exit 0；目标格式检查与 `git diff --check` 通过。线上 n=0，未改生产逻辑或部署。
- [x] N6d-2b-1（第 19 轮，2026-12-14 Asia/Shanghai，本地基线 `4958223d`）：跨 Campaign 转发的影子评估改为按最终决策 Campaign ID 读取现有请求内配置映射。反例先红：目的 Campaign 的 Offer 投递被拿入口 Campaign 的转发动作比较；修正后报告一致，仍返回 302 且归因写入一次。转发、IP 信誉与模拟无副作用三套回归 28/28，`npm run typecheck` exit 0；线上 n=0，未部署。
- [x] N6d-2b-2a（第 20 轮，2026-12-14 Asia/Shanghai，本地基线 `4958223d`）：目标 Campaign 灰度 bundle 查找复用读取该目标配置时捕获的代次，容量回退递归沿用同次读记录。请求反例先失败：实际读取 `entry-epoch:6`，期望 `target-epoch:6`。修正后转发、灰度适配器与容量退还三套 22/22，exit 0。转发 fixture 每例重置进程内缓存，避免新用例设置的全局版本污染后续场景。`npm run lint` exit 0（238 条警告），修正 KV spy 类型后 `npm run typecheck` exit 0，`git diff --check` exit 0。隔离 TEMP/TMP 下完整 `npm run test` exit 1，483/490 文件通过，7396 通过、7 失败、20 跳过，失败清单与 R02 相同，QA 段未执行。线上 n=0。
- [x] N6d-2b-2b（第 21 轮，2026-12-14 Asia/Shanghai，本地基线 `4958223d`）：原样复跑 VPN 3/3，未再出现空目标。隔离每例 Cache API 后复现另一条反例：已有访客绑定时原路径投递 `returning.example`，灰度绕过绑定而投递 `limited.example`。灰度接管和现有绑定分支共用绑定前置条件；请求矩阵 10/10，包含无限量正对照与容量回退；点击、访客绑定、IP 信誉、灰度适配器四套回归 229/229，最终 typecheck exit 0。线上 n=0，未部署。
- [x] N6d-2b-2c-1（第 22 轮，2026-12-14 Asia/Shanghai，本地基线 `4958223d`）：模拟不再把缺失点击计数当零。旧模拟在计数缺失时误报 302，新增反例先红（exit 1）。修后模拟计数缺失、4、到上限 5 分别报告 404、302、404，三个请求均未访问 Unique DO 或写入归因/AE。模拟、模拟无副作用与真实点击容量退还 34/34，`npm run typecheck` exit 0，线上 n=0，未部署。
- [x] N6d-2b-2c-2a（第 23 轮，2026-12-14 Asia/Shanghai，本地基线 `4958223d`）：影子评估通过 `filterDepsForFlow` 复用真实请求已读的逐 Flow AE 计数，不发起额外查询或容量预留。计数 4/5 反例先红；修复后 Shadow matched 且真实预留调用不变。点击矩阵 12/12，纯核、影子、灰度、转发、模拟五套回归 40/40；`npm run typecheck`、目标 ESLint（0 errors，1 条测试文件警告）、Prettier 和 `git diff --check` 均 exit 0。线上 n=0。
- [x] N6d-2b-2c-2b（2026-12-14 Asia/Shanghai）：为候选 Flow 缺计数加入“unavailable 不产生 shadow diff 事件”回归。先复现 matched=true 假阳性；纯核回传 unavailable Flow，shadow adapter 将比较标为不可用并省略差异事件。影子缺计数测试 1/1、相关点击与纯核/影子/模拟套件 26/26、`npm run typecheck` 均 exit 0。`click.test.ts` ESLint 保留 1 条存量 warning，0 errors；Prettier 与 `git diff --check` 通过。线上 n=0。
- [x] N6d-2b-2c-2c（第 26–27 轮，2026-12-14 Asia/Shanghai，Windows 本地 `4958223d`，线上 n=0）：纠正上一条的适用范围。AE 成功空结果是短窗口零点击，不是查询失败；真实点击与影子共用 `flowCountsForFilter`，删除嵌套可写计数副本。查询失败后真实请求仍可尝试 DO，预留拒绝重选不与纯核首选比较。6 个场景 3 个先红，修后 6/6；点击、模拟、转发、容量、影子五套 175/175，typecheck exit 0。未部署。
- [ ] N6d：模拟入口已由 dryRun 阻止影子，补直接无事件断言；已有访客绑定和非限量不可用行的可比率仍要核对。不得把无事件计为一致。
- [x] N5a（第 27–28 轮，2026-12-14 Asia/Shanghai，`4958223d` 加工作树候选）：第 27 轮离线 fixture 启动失败，未到断言。第 28 轮使用隔离 TEMP/TMP、CF_REMOTE_BINDINGS=0 和 `npm run dev -- --host 127.0.0.1 --port 5197 --strictPort`，浏览器模拟接口。存储写失败后选绿再切主题，原用例在绿色选项未选中处 exit 1。统一主题与主色选项、共享订阅，去掉外观页、顶栏及 Mantine 本地状态副本。指定本地 PLAYWRIGHT_BASE_URL 后 `npm run test:e2e -- e2e/theme.spec.ts --workers=1 --retries=0` 11/11（含 375/1440px）；主题、图表、对比度及组件五套 Vitest 96/96，typecheck、目标 ESLint、隔离临时目录 build、diff 检查均 exit 0。默认 TEMP 构建曾因 esbuild 临时文件删除被拒退出 1。仅本地功能验收，不分冷热，线上 n=0，未部署。
- [x] N5b-1（第 29 轮，2026-12-14 Asia/Shanghai，本地 `4958223d` 加候选）：点击与转化日志共用 `LogToolbar`，统一标题、时区提示、筛选弹窗状态、快捷筛选和刷新；两页保留各自查询、列、游标和详情。新增按页面标题定位操作组的浏览器契约先红（exit 1），修后 2/2，typecheck exit 0。完整三文件日志回归中的 7 个失败在临时恢复 `HEAD` 页面后同样复现，不能归因于本切片；完整回归被停止，未取得最终总数。
- [ ] N5b：保留首帧脚本和既有 CSP；补齐 CSS 与主色表等值验证并收敛重复色值。离线 fixture 初始化及全量 workerd 基线仍由 N1 追踪。
- [x] P29：后端专项扫描与改善方案已归档到[后端单一事实源计划](2026-12-14-backend-single-source-remediation.md)。扫描覆盖 315 个非测试文件、2,317 个函数，报告 80 组同名、31 组精确函数体和 130 对相似形状；这些是人工复核线索，不是重复数量。
- [x] P30（2026-12-14 Asia/Shanghai，基线 `4958223d`）：全栈前后端与核心业务流程深度评审及实施规划归档至[全栈深度评审报告](../../reviews/2026-12-14-fullstack-business-logic-audit/SUMMARY.md)与[前端与跨平面业务流程重构实施方案](2026-12-14-frontend-and-business-flow-remediation.md)。核实 6 大后端流程问题（`click.ts` 2,892 行耦合、`v2` 双运行时、`conversions.ts` 隐式索引、`live-config`/`offer-capacity` 分散状态机、`report.ts`/`v1-ports.ts` SQL 拷贝、`cron` 租约与超时覆盖）及前端问题（`prefetch.ts` 在 `/maintenance/logs` 与 8 实体列表 100% 键失配、`Integrations.tsx` 绕过 TanStack Query、`EntityEditor.tsx` 3,709 行与 `MantineEntityList.tsx` 2,932 行混用状态与双轨按钮）。本轮仅归档评审与分步实施计划，未改业务代码；线上 n=0。
- [ ] P31（R22 更新，后续实施入口，按依赖排序）：① `FE-P1e` 剩余 101 行 `.tc-btn` 按 Batch 收敛（reports/logs 批次：CreateReport、FilterDialog、Logs、ClickLog、ConversionLog、ImportConversions、Dashboard 等）；② `FE-P2` 巨型组件拆分；③ 等待 B02/B03一阶段/B07/B12-noStore 在途 PR 合流，B08/B09 已合，B10/B11 按子台账续推；④ `N1` 修复 Windows `workerd` 基线与 `N2b` 接通受控渐进发布门禁。
- [x] P31a（R15，2026-12-14）：FE-P0a 已完成，详见下表 R15 与[前端计划](2026-12-14-frontend-and-business-flow-remediation.md) FE-P0a 条目；代码提交 `e3dd9eaa` + `653a55a6`。
- [x] P32a（R16，2026-12-15）：FE-P0b1 Integrations → TanStack Query 已完成（合并主线 `a96ae0dd` 后提交 `7cdc57da` + `ceacee20` + `4b4200f2`，PR #1499），详见前端计划 FE-P0b1 与上表 R16。
- [x] P32b（R17，2026-12-16）：FE-P0b2 Dashboard 收敛已完成（提交 `3f720da4` + `8bc38471`，详见前端计划 FE-P0b2 与上表 R17）。
- [x] P33（R18，2026-12-16）：FE-P0b3 EntityEditor/RelationSelect identity 与失效收口已完成（详见前端计划 FE-P0b3 与上表 R18；`readEntityDetail`/`writeEntityDetail`、`relationList` 键、campaign/source/flow/network 失效收口）。
- [ ] P34（e2e 修复队列，非阻塞参考）：Dashboard 3 个既有失败（初始双 bootstrap 请求 ×2、390px tooltip 横向溢出 416px）+ `offer-permissions` 2 个既有失败（编辑器保存后未返回列表、legacy 列表 `export` testid 缺失）+ `shell.spec 375px` topbar 重叠（基线同败）+ `settings.spec` 2 个既有失败（Users `user-language-hint` 应改为按 id 定位；Integrations 加载失败 alert 未出现）+ Flow 4 个既有失败（`flow-favourite-insert` reload 后未显示 Inactive、`flow-monitoring` standalone save ×2 无 PUT、`#299` delete alert 未出现，基线 `2b131864` 同败）+ `country-contract` 1 个既有失败（Geo profile 保存后 `page.goBack()` 等 Country flow 链接超时，基线 `e8ded514` 同败）+ `design-system-audit` mobile-320 首轮 goto 超时（复跑通过）；先定位根因再修，需基线对照。
- [x] P35（R19，2026-12-16）：FE-P1a 已完成——`PageHeader.tsx` 抽取 + `SettingsShell`/`Integrations`/`Users`/`Trends` 落地，N5b `ACCENT_VALUES` 三层等值与 `darkHc` 覆盖（详见前端计划 FE-P1a 与上表 R19）。
- [x] P37（R20，2026-12-16）：FE-P1b 首批完成——`tcButtonVars`/`tcActionIconVars` 动作意图、`ActionIcon` 注册、6 页 12 处按钮收敛与 `action-intents.test.ts`（详见前端计划 FE-P1b 与上表 R20）。
- [x] P38（R21，2026-12-16）：FE-P1c Flow 批次完成——`FlowMonitoringPanel`/`FlowFavouriteInsert`/`FlowAttachDialog` 共 25 处迁至 Mantine 语义动作，`.tc-btn` 143→118（详见前端计划 FE-P1c 与上表 R21）。
- [x] P39（R22，2026-12-16）：FE-P1d 设置批次完成——`CustomMetrics`/`ConversionTypes`/`GeoProfiles`/`ApiKeysModal`/`BotSettings` 共 17 处迁至 Mantine 语义动作，`.tc-btn` 118→101（详见前端计划 FE-P1d 与上表 R22）。
- [ ] P40（下一轮首选，R22 投影）：FE-P1e——继续迁移剩余 101 行 `.tc-btn`（reports/logs 批次：CreateReport、FilterDialog、Logs、ClickLog、ConversionLog、ImportConversions、Dashboard/DashboardPreferences、ExportedReports 等），逐批加 `action-intents` 守卫与双视口 e2e；全部清零后删除 `.tc-btn*` CSS。
- [ ] P36（R18 评审登记，既有缺口，与 P34 可并行）：① `web/src/lib/use-remote-entity-options.ts` 与 `web/src/components/FilterDialog.tsx` 的 offers 选项/选中项缓存键补 `sessionIdentity` 并加 queryFn 身份复核；② `RelationSelect` 对 offers 在无读权限时短路（`canRead(me,"offers")`），避免必然 403 的请求噪声；两条均需先红后绿与换账号往返测试。
- [x] U1（2026-12-15 用户要求暂停 Actions e2e；PR #1498 已 CLOSED）：后续 2026-12-15 用户决策替代为独立异步 `e2e-report.yml`（Playwright core 4×shard，PR comment/job summary/失败 artifacts，仅参考、不参与 ci-summary/合并/部署；主 ci.yml 已无 e2e job）。本地 `npm run test:e2e` 保留。见 AGENTS.md §9。
- [x] P27：结构扫描脚本已运行，详细计划、根因、迁移批次与评审标准见本页前部。逐文件语义复审和独立评审尚未完成。
- [ ] N7（R4/R6）：在已有缓存契约上复现「rev N 的并发刷新晚于 rev N+1 保存」「隔离实体定向失效」「容量高水位禁 SWR」；复用通用读口和单飞，分别保留缓存与权威的一致性策略。先验证动笔风险，不将 Landing 的接入状态外推给全部消费者。

### 可续接执行提示词

> 作为 Tracker 重构实施者，从本节最早未完成且依赖满足的条目开始；读取对应设计、评审和现役代码，以 Git、官方资料、实际读回交叉判定基线。不得继承历史通过状态。先红后绿；用共享契约和端口改原位置，不新增平行权威。冻结受影响模块的调用方和反例；提交最小切片，报告具体命令/退出码、source/artifact/deployment、对照/样本及回退动作。任何测试或验收缺证均保持未完成；写回本节并把剩余项投影到下一轮 TODO。不要未经过项目发布入口、撤销条件和迁移兼容验证就推动 Cloudflare 放量。
