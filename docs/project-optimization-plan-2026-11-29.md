# 六维优化与六会话协作方案

日期：2026-11-29。项目：isuyee88/keitaro-benchmark-cf。状态：实施方案及发现证据，不能作为60项已修复或生产验收报告。

## 决策与证据边界

六位独立领域专家分别完成10项，共60项。采用用户最新建议，为T3建立外观、布局、交互、功能完整性、API数据、Cloudflare六个维度专属会话。六个会话分别维护整改清单；源码/契约/数据写集和当前任务仍由Codex执行协调者统一分配。先最多两路活动写入，其他会话等待前置依赖；共享浏览器、远端fixture、完整preflight和发布排队。六会话按维度分工，验收和交付按完整页面模块/业务流程汇总。

基线HEAD为8e7ab5b91d67a730af9889b7edc780103adb63d7，origin/main为0fbbd3a8cf615a989217e2c2d89d0ade5298fda1，二者tree=e7c017f026b3eb463da0a09b753394b7609ac28c。2026-11-29 06:22Z健康观察：prod、D1 1.60.0、Worker b39a1fe9-edc8-45e2-b11c-8148f0a5b82d、tag gh-598241db497ebefcfb821ee6b12af57cace40423。基线39条OPEN已读正文及最近5条评论；没有以HTTP200或旧会话结论证明业务已完成。

confirmed-source指源码机制已核对，confirmed-local指本地观察；needs-render/待验证为实施前需证明价值或缺陷的机会。除布局13场景和已注明的#539独立反例外，专家没有新跑全站浏览器或真实性能。布局来自#539的现有本地fixture候选，相关布局文件同源，Trends画面报表API失败只证明控件几何。当前参考站未重新完成60项逐项配对，不把历史对标或空数据看成新证据。S/M为最小范围估算，不是工时承诺；复杂缓存传播/归因恢复需要独立试验。

## 优先顺序

| 维度 | 优先处理 | 最小可见收益 |
|---|---|---|
| 外观 | A01/A02/A10 | 主按钮、KPI、集成名称可读 |
| 页面布局 | B02/B05/B07 | 恢复被裁切控件，验证宽表格可达性 |
| 交互逻辑 | C02/C01/C07 | 旧链接不读错页，报表不空页，异步选择不串范围 |
| 功能完整性 | D08/D06/D07 | 披露真实保留策略，导入中断可恢复，域名可复检 |
| API数据 | E01/E02/E03 | 汇总与筛选一致，减少无用请求，错误可安全定位 |
| Cloudflare | F03/F01/F07 | 失效范围正确，探针对齐200ms，证明归因失败边界 |

D08需要优先修正文案，但生产Archive请求会触发既有自动物理清理，验收只在隔离fixture进行。#547/#548/#550/#551、#135/#536等已交付能力保持原结案，复用已有实现，不重复开票。没有逐项完成原票验收的OPEN不因已提交或局部测试通过而关闭。

## 历史首批六会话职责与派发快照

下表记录 2026-11-29 首批按维度派发时的范围，保留用于解释原始证据与候选，已被后续模块整包安排替代，不再授予当前文件写权。现行任务、唯一负责人及共享文件归属以[模块整包交接登记](six-dimension-t3-handoffs-2026-11-29.md#2026-11-29-模块整包派发修订)及 GitHub #589 为准。

| T3维度会话 | 历史首批任务包 | 当时文件/契约冲突与出口 |
|---|---|---|
| 外观 A | A01/A02/A10，先复核当前主题与实际样式 | theme/styles/KPI/Integrations；等待共享主题及全局文案所有权；不得趁布局任务改Trends |
| 布局 B | 先B02 Trends工具栏；后B05实体短屏与B07表格 | 首任务仅Trends与专属测试，不碰列表、EntityEditor、全局locale；跨维度Trends验收联合收口 |
| 交互 C | 沿用#539原会话修复R8重入；随后C01/C04/C07 | 当前独占MantineEntityList/ObjectList/分页状态及既有候选文案；不启动第二个分页实现者 |
| 功能 D | 先D08设置披露；后D06/D07等 | SystemSettings、导入与域名按模块依次认领；D07等待列表写集释放；D05等待EntityEditor |
| API E | 先E03/E04边界，随后E01/E02 | src/routes/report/log/API传输；E01等候列表会话交接，E06与布局共同冻结Trends读契约 |
| Cloudflare F | F03精准失效分类、F01探针；F07先故障证明 | live-config-cache、探针和运行协议；独立环境故障测试；不改变DO身份和历史迁移 |

首批派发为交互#539与布局B02，其他专属会话先登记等待；实际会话与后续状态见[交接登记](six-dimension-t3-handoffs-2026-11-29.md)。后续按已冻结写集启动，维度会话不自动获得其他维度共享文件的写权。原会话返工；重启记录前run终态、源码指纹和副作用，不复制任务。每个模块审查冻结后停止写入；合并前核对最新main，只重测改变和受影响路径。实际T3请求provider=acpRegistry_deepseekharness，模型配置taotokennet/deepseek-flash；executedModel为空时只保留候选，不用于模型收益归因。

Codex执行者负责分类、去重、认领、派发、交接和依赖排期；发现者不编写实现；独立评审者非作者，只读核验。当前T3凭据未实现不得关闭Issue的进程级隔离，故仅交本地候选，不写GitHub/PR、不部署/关闭。协调者负责已授权的gh写入，发布唯一入口和所有原门禁不变。

## 量化验收及效率指标

- 客户端首跳302 P95严格小于200ms，不跟随跳转；每个声称达标的地区/业务/冷热场景至少200个样本，记录版本、网络、代理、连接复用、colo、缓存、并发和预算；错误目标、错误归因和超时不剔除。Worker/API延迟另记。
- 缓存以Offer→Flow/池/schema/default→Campaign依赖图验收，成功空、成功有依赖、查询不完整分开；相关消费者更新、无关对象负控不变。跨colo可见预算须经试验冻结，不把本地删除或KV写入宣称全球即时一致。
- Flow按当前DSL真值表、AND/OR/否定/缺失、容量与重分配验收，禁止分到不合格目标；重分配权重边界和最终Offer归因一致。
- 转化以合法唯一回调与D1事实双向对账；重复新增0，跨Campaign/Offer误归因0；DO/KV/AE投影失败与已持久化事实分别记账，不承诺未经验证的绝对丢失率。
- 模块冻结项100%有结果且必需项全部通过；核心初检验证真实DB/鉴权/主要API/已登录UI，模块全检并抽查有连锁影响的依赖，不重复全站。全部模块完成后一次全盘验收。
- 角色指标：根因重复票0、越界写集0、未经独立审查的合并/上线/关闭0、必需证据完整率100%。观察首次独立验收通过率、返工次数、回归/重开率、端到端中位数/P95和每个通过模块总成本，不以会话数/提交数/关票数计绩效。至少3个完整模块后再决定扩并发。

已应用CircleCI构建诊断/配置技能的方法：瓶颈测量、首失败分类、最小修改和精准复验。本仓库没有CircleCI配置或可验证运行；不新增CI，不恢复已停用Actions，不把本地报告称为CircleCI结果。细则以three-role-workflow、three-role-quality-contract和module-delivery-plan为准。

## 60项与Issue对照

此表是本轮发现索引，实时状态以GitHub为准。无票的待验证机会先测量，不为凑数立缺陷。每项完整证据、最小改法、验收和风险见后续六维正文。

| 项 | 维度 | 归属Issue |
|---|---|---|
| A01 | 外观 | #549 |
| A02 | 外观 | #549 |
| A03 | 外观 | #556 |
| A04 | 外观 | #556 |
| A05 | 外观 | #556 |
| A06 | 外观 | #556 |
| A07 | 外观 | #498 |
| A08 | 外观 | #555 |
| A09 | 外观 | #555 |
| A10 | 外观 | #549 |
| B01 | 页面布局 | 待验证；确认后决定是否立票 |
| B02 | 页面布局 | #609 |
| B03 | 页面布局 | #499 |
| B04 | 页面布局 | 待验证；确认后决定是否立票 |
| B05 | 页面布局 | #610 |
| B06 | 页面布局 | 待验证；确认后决定是否立票 |
| B07 | 页面布局 | #554、#555 |
| B08 | 页面布局 | #555 |
| B09 | 页面布局 | 关联#610编辑器；帮助浮层待复现 |
| B10 | 页面布局 | #542 |
| C01 | 交互逻辑 | #141 |
| C02 | 交互逻辑 | #539 |
| C03 | 交互逻辑 | #611 |
| C04 | 交互逻辑 | #141、#492 |
| C05 | 交互逻辑 | #612 |
| C06 | 交互逻辑 | #538 |
| C07 | 交互逻辑 | #538 |
| C08 | 交互逻辑 | #554、#555 |
| C09 | 交互逻辑 | #611 |
| C10 | 交互逻辑 | #537 |
| D01 | 功能完整性 | #542 |
| D02 | 功能完整性 | #613 |
| D03 | 功能完整性 | #614 |
| D04 | 功能完整性 | #492 |
| D05 | 功能完整性 | #615 |
| D06 | 功能完整性 | #616 |
| D07 | 功能完整性 | #617 |
| D08 | 功能完整性 | #499 |
| D09 | 功能完整性 | #541 |
| D10 | 功能完整性 | #540 |
| E01 | 后端 API 数据 | #46 |
| E02 | 后端 API 数据 | #486、#537 |
| E03 | 后端 API 数据 | #618 |
| E04 | 后端 API 数据 | #619 |
| E05 | 后端 API 数据 | #620 |
| E06 | 后端 API 数据 | #498/#141新增传输取消验收 |
| E07 | 后端 API 数据 | #537 |
| E08 | 后端 API 数据 | #621 |
| E09 | 后端 API 数据 | #494 |
| E10 | 后端 API 数据 | 待验证；确认后决定是否立票 |
| F01 | Cloudflare 最佳实践 | #443、#453 |
| F02 | Cloudflare 最佳实践 | 关联#553仅安全头；Host故障待复现另票 |
| F03 | Cloudflare 最佳实践 | #622 |
| F04 | Cloudflare 最佳实践 | 关联#108/#500原范围；全链待验证 |
| F05 | Cloudflare 最佳实践 | #443 |
| F06 | Cloudflare 最佳实践 | #541 |
| F07 | Cloudflare 最佳实践 | 关联#545仅7天窗口；短引用故障待复现另票 |
| F08 | Cloudflare 最佳实践 | 关联#589运行观察，非已确认缺陷 |
| F09 | Cloudflare 最佳实践 | #546 |
| F10 | Cloudflare 最佳实践 | #589、#453 |

新建范围已于本轮落GitHub，原专家正文中的“新票候选”是发现阶段记录；以下协调器裁决和索引为本轮去重结果，勿按旧建议再次建票。

- B02 → #609：P2: Trends 窄屏工具栏裁切时间粒度按钮并产生页面横溢
- B05 → #610：P2: 普通实体弹窗在短视口裁掉提交操作栏
- C03/C09 → #611：P2: 顶栏菜单与全局搜索补齐键盘选择和焦点返回
- C05 → #612：P2: 实体编辑器关闭或离开前保护未保存草稿
- D02 → #613：设置审计：为现有记录提供脱敏且有权限控制的最近变更视图
- D03 → #614：P2: Offer 工作台按现有读写权限呈现可用操作
- D05 → #615：Campaign Tracking 标签与实际生成的 URL 产物对齐
- D06 → #616：P2: 转化分片导入中断后保留已确认结果与继续位置
- D07 → #617：Domains：从现有工作台手动复检并刷新单个域名状态
- E03 → #618：P2: 报表和日志查询未知 502 异常使用安全公开映射
- E04 → #619：P2: 管理 JSON API 拒绝损坏的 2xx 伪成功并保留合法空响应
- E05 → #620：关联计数：区分 Landings/Domains 查询不可用与真实零
- E08 → #621：实体保存：把已有结构化校验错误映射到对应字段
- F03 → #622：P1: 定向缓存失效区分完整空依赖与部分查询失败

## A · 外观（10项完整方案）


2026-11-29。源码基线 HEAD `8e7ab5b91d67a730af9889b7edc780103adb63d7`，与 `origin/main` 的 `0fbbd3a8cf615a989217e2c2d89d0ade5298fda1` 同 tree `e7c017f026b3eb463da0a09b753394b7609ac28c`。协调器核验的生产 tag 为 `gh-598241db497ebefcfb821ee6b12af57cace40423`。`git diff --quiet 598241d HEAD -- web e2e/parity e2e/theme.spec.ts` exit 0，仅证明指定路径相同。当前分工完成源码、主题声明色对比计算、GitHub 查询，未重跑线上渲染、视觉快照或测试。`confirmed` 指可由当前源码或声明色计算核对的差异，`needs-render` 指实施前要确定计算样式、可见程度或默认密度。末列为归票建议，现有票项不重复创建。S 约半天内，M 约半天到两天，均按所列最小范围估算。

| 编号 · 状态 · 工作量 | 问题与源码证据 | 最小改动及页面 | 量化验收目标 | 收益 / 风险 / 归票 |
|---|---|---|---|---|
| A01 · confirmed · M | 通用按钮、链接和辅助文字的声明色对比不足。白字主按钮 `#fff/#65c367` 约 2.20:1、浅色默认链接在白背景约 3.68:1、浅色弱文字在白背景约 2.68:1。证据 `web/src/styles.css:15`、`:16`、`:33`、`:35`、`:239-247`、`:287-293`，设置辅助文字有实际用例 `web/src/pages/settings/SettingsShell.tsx:113`。#549 的旧样本仍有实际参考价值，现 Mantine 对象新建按钮使用 `color="dark"`（`web/src/components/MantineEntityList.tsx:998`），须重新点数。 | 只调整交互按钮前后景、默认链接和实际提示字所用语义 token，按设置、报表、查看详情链接复验。为必要文字从占位色中拆出正常文本 token。 | Dashboard、Campaigns、Offers、Clicks、Settings Main 5 页 × 4 个解析主题，代表性的正常字号按钮、链接和值提示 ≥4.5:1；实际大字按 ≥3:1；有效文字在 hover 时同样达标。axe 相关节点为 0，人工点查典型样本并记录例外。 | 覆盖多个高频页 / 全局 token 受影响面大，首批限制为已追到消费者的 token / #549 主项。 |
| A02 · confirmed · S | KPI 直接沿用面向图表的系列色作为卡片底色，文字固定反白。蓝底约 4.05:1（浅）或 2.40:1（深），黄底约 1.79:1。证据 `web/src/lib/chart-palette.ts:1-11`、`web/src/components/KpiCards.tsx:66-84`；图表曲线仍消费同一色板 `web/src/components/DashboardChart.tsx:139-160`。 | Dashboard KPI 为每块独立配置对比足够的前景色或卡片底色。优先保留现有语义色顺序、图表系列色和 tooltip。 | 7 块 KPI × 4 个解析主题；名称、数字、比较差值均 ≥4.5:1（当前字体尺寸保守采用普通文本标准）；Dashboard 图表 7 个原系列颜色断言仍通过。 | 局部 CSS 或色表即可改善读数 / 可能改变与参考站的白字外观，单独审阅前后图 / #549 KPI 子项。 |
| A03 · confirmed · M | Mantine 已同步明暗，但 `dark-hc` 与 dark、soft 与 light 在 Provider 中归同组，通用 accent 固定蓝；项目本身支持 3 组 accent，而部分 DataTable CSS 已读取 `--tc-accent`。证据 `web/src/components/TcMantineProvider.tsx:6-24`、`web/src/lib/theme.ts:104-128`、`web/src/pages/settings/AppearanceSettings.tsx:76-96`、`web/src/components/MantineEntityList.css:13-14`。 | 用既有 accent 订阅或 CSS 变量桥接，将 Mantine 日志分页当前页、普通选择或焦点与项目主题对齐。选择主题强调色消费者，保留有业务含义的危险色。 | 3 accent × 4 解析主题，以两个 Mantine 样本和一个现有 token 样本核对计算样式，颜色同一来源；切换即时发生，刷新保留；选中状态文本需通过 A01 对比条件。 | 修复混合页面出现两套强调色 / Provider 范围广，先限于选中、边框、焦点三类必需变量 / #556 P4 子项，#549 持有对比具体阈值。 |
| A04 · needs-render · S | 页标题及同层区块题名使用多套字号、字重设定。`web/src/styles.css:200-206` 已定义 28px/500/30.8px；设置和 Dashboard 使用该类（`web/src/pages/settings/SettingsShell.tsx:42`、`web/src/pages/Dashboard.tsx:335`），实体列表使用无项目样式映射的 `Title order={2}`（`web/src/components/MantineEntityList.tsx:991`）；Dashboard 两类区块使用 `text-sm` 与 `text-[13px]`（`web/src/pages/Dashboard.tsx:162`、`:504`）。 | 先量一个列表与设置标题、Dashboard 两个区块的实际字号和行高。将相同层级复用现成 `.page-title` 或区块文字规则，布局位置及标题标签语义可以单独保留。 | 4 个样本跨 390、1440，按项目确定的语义层级比较计算字号/字重/行高，差值为 0；2 种语言和 200% 文本缩放，关键标题文本可读且无上下截字。 | 用户往返页面时扫描更容易 / 不应牺牲数据区有限空间或强制 Trends 增加可见标题 / #556 P4 子项。 |
| A05 · needs-render · S | 主动作视觉分三路：Settings Save 是 36.8px 项目主按钮，Campaigns Create 为 Mantine dark，登录 CTA 为自有 Tailwind 按钮。项目的 disabled 规则改变背景/文本，主按钮另有品牌色边框声明。证据 `web/src/styles.css:215-247`、`web/src/pages/settings/SettingsShell.tsx:60-68`、`web/src/components/MantineEntityList.tsx:998-1009`、`web/src/pages/Login.tsx:79-84`。 | 先截图看主/次操作、禁用与忙碌能否区分。用项目已选外观规范对齐 3 个高频主按钮的边框、圆角、字重与状态视觉，维持既有动作与文案机制。 | 对登录、创建、保存分别覆盖适用的静止/悬停/聚焦/禁用/忙碌，亮深两档。相同角色的高度差 ≤1 CSS px（登录宽度可独立），busy 前后按钮外框偏移 ≤1px；每个键盘焦点清晰可见。 | 减少跨页重新辨认主要操作 / 不把行内小型工具按钮放大或误把有意区分的危险动作染成常规主色 / #556 P4 子项，和 A01 的色值对比约束同批核对。 |
| A06 · needs-render · S | 输入样式基线分散。`.tc-input` 和 `.tc-select` 定义 36.8px、边框和文字（`web/src/styles.css:253-265`）；登录两项另用 slate 边框/暗底（`web/src/pages/Login.tsx:51-70`）；对象页搜索由 Mantine 控制外观（`web/src/components/MantineEntityList.tsx:1013-1025`）；Main 设置使用现有 `.tc-input`（`web/src/pages/settings/MainSettings.tsx:84-90`）。 | 优先对齐登录两个文本框、实体搜索与设置标准输入的 control 高度和明暗边框/背景。用当前控件原语或变量，不扩大到日期、数字单位、选择器的所有样式。 | 3 个页面 × 4 解析主题，普通同行标准输入高度差 ≤1 CSS px；在正常、焦点、无效态截取适用样本，控制识别必要的非文本指示达到 ≥3:1；表单错态文字达 A01 目标。 | 统一输入可识别性与主题外观 / 输入框样式变化要保留自填、错误、只读与浏览器键盘行为 / #556 P4 子项。 |
| A07 · confirmed · S | Trends 同一 Cost 数据在表格显示默认 2 位，而图表 tooltip 保留 4 位，汇总 Dashboard KPI 也用 4 位；同一小额数如 0.0042 可在 Trends 显示为 $0.00 和 $0.0042。证据 `web/src/pages/Trends.tsx:58`、`web/src/lib/chart-tooltip.ts:14`、`web/src/components/KpiCards.tsx:20`、`web/src/lib/report.ts:595-599`。 | 先冻结已有高精度显示意图，为同屏 Trends 表格及 tooltip 共用成本精度；不更改金额来源、导出或币种转换。 | 用同一日桶 fixture 验证 0、0.0042、-0.0042、123.45，四项在图表与表格都可对应同一数字和精度；真实零和该非零小额不混淆。 | 低成本消除高频读数疑惑 / 最后一列需要量实际可用字符宽度，避免把已有业务精度约定改成统一 2 位 / #498 对照正文与最新两条评论，仍跟踪同页口径但未记录纯显示精度。作为其可独立验收的补充，避免另开重复主题票。 |
| A08 · needs-render · M | 同类表格密度由不同样式决定，且 `ReportGrid` 已在数值右对齐时启用 `tabular-nums`，Mantine 实体和日志主要声明了右对齐，未为这些列指定相同字符等宽规则。证据 `web/src/styles.css:297-319`、`web/src/components/ReportGrid.tsx:174-195`、`web/src/components/MantineEntityList.tsx:888-895`、`web/src/components/MantineLogTable.tsx:132-145`。 | 在一页实体、一页日志与趋势报表量普通单行数据行、数字字宽及分隔样式。共享一个紧凑密度和等宽数字规则给实际不一致的样本；保持长内容原有换行。 | desktop 默认简单单行行高采用相同基准±2px（长内容除外）；Click/Cost/Revenue 右对齐列的 `font-variant-numeric` 包含 `tabular-nums`，实际数字字宽相同；窄屏密度不减少既有操作命中面积。 | 连续读同列和页面更方便 / 不改滚动容器、sticky、冻结行为与列宽语义 / #555 S6，最新评论已划分现生效对象和日志/报表消费方。#554 负责长字段/滚动，避免重复。 |
| A09 · needs-render · S | Trends 首次加载仅渲染一个带 `py-6` 的 Loading 段落，成功后换成报告网格；源码已有独立 refresh/error 表达。证据 `web/src/pages/Trends.tsx:253`、`:286`、`:304-326`；网格头部与数据行另行渲染 `web/src/components/ReportGrid.tsx:114-133`、`:174-194`。 | 使用保留表头和几行高度的视觉占位，范围先限 Trends 首次体感明显的结果区，保留可被辅助技术读取的状态。 | 对 0.8 秒和 2 秒响应各测 390/1440，遮住动态数据后比较首次挂载与前 5 条数据加载完成，报告组件引起的布局位移 CLS ≤0.02（项目局部目标）；无数据和失败各一例仍有可识别反馈。 | 降低首载闪烁 / 不要把 skeleton 永久显示或占满无数据页 / #555 空/错/加载插槽候选，#550 已交付错误重试，无需重开。 |
| A10 · confirmed · S | Integrations 的 TikTok 卡片将 `#111111` 同时用于图块字符和平台名。深色底 `#2a2a2e` 对平台名约 1.32:1，高对比暗档 `#141416` 约 1.03:1，远低于大字 3:1。证据 `web/src/pages/Integrations.tsx:13-18`、`:71-79`，背景档位 `web/src/styles.css:60-62`、`:114-116`。 | 平台名采用主题正文或与背景匹配的深浅品牌前景。如果品牌图块保留原色，应用可测对比的独立底色；先逐个审阅六张卡。 | 6 张卡 × 4 个解析主题，实际可视名称 ≥3:1（仅按渲染字号确认为大字时）或 ≥4.5:1；正文 ≥4.5:1。390/1440 各核验 TikTok 初始与 focus 外观。 | 影响范围单页，解决暗色下关键名称难识别 / 保持品牌标识，可读性要求放在平台名文本上 / #549 在正文明确规定四类和 5 页，可提交扩展子项；已检查 #542 属广告平台功能，现有 OPEN 无专门卡片色票。 |

首先验证 A01、A02、A10。A01 和 A02 同属 #549，可在共享 token 与 Dashboard 同一批验收。A10 是单页颜色差异，可作为同票延伸，保留独立的渲染验收条件。A07 可以在 Trends 模块处理同屏显示时补上。

## 证据与复核入口

- #549 的 2026-11-24 浅色正文和深色评论属于此前浏览器测量，本次源码颜色声明经 sRGB 相对亮度公式算例验证。A01 的 5 页范围按其原始验收覆盖。#556 最新评论把错误 Σ 语义转 #46，不据其旧正文断言 Mantine 未迁移。#555 最后两条已裁决 Mantine 与后续消费方。#554 的最新评论仅证明本地长文本测试，生产滚动和窄屏仍待验证。#498 最近两个评论确认图例口径本地修复的历史和真实 Keitaro 功能范围，未覆盖小数精度。
- #558、#600、#603 的 GitHub PR 回读均为 MERGED。#551 在 PR #600 后关闭，已有分组与复制。#550 在 PR #603 后关闭，现有 `QueryErrorNotice`（`web/src/components/QueryErrorNotice.tsx:27-43`）及消费者仍可见。两项不纳入新外观候选。
- 继续沿用 `e2e/parity/visual.spec.ts:5-19`、`:22-41` 的 fixture 和目标页断言，以及 `e2e/parity/states.spec.ts:27-75` 的空/加载/失败桩。现有明暗检查、自定义 accent 与截图基线已经存在（`e2e/theme.spec.ts:121-187`、`:217-251`）。定向补 390、高对比、必要的 computed style/几何证据。对候选的截图以场景和人工分类判读。
- W3C WCAG 2.2 [1.4.3 对比度](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)、[1.4.11 非文本对比度](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)、[2.4.7 焦点可见](https://www.w3.org/WAI/WCAG22/Understanding/focus-visible.html)、[1.4.4 文本缩放](https://www.w3.org/WAI/WCAG22/Understanding/resize-text.html)。4.5、3 是成功准则的比值阈值，1-2 CSS px 和局部 CLS 数值为建议项目测试阈值。
- Context7 以 `/mantinedev/mantine` 查询，未索引安装版 9.8.2，返回当前官方文档，已标为候选接法，后续实施前核对实际依赖。[MantineProvider](https://mantine.dev/theming/mantine-provider/)、[CSS variables](https://mantine.dev/styles/css-variables/)、[Colors](https://mantine.dev/theming/colors/)。
- 能力记录。`track-quality`、源码、GitHub CLI 与 Context7 已调用。`product-design:audit` 读取了证据准则，因本分工无新截图，未执行其完整页面审计。评估状态只适用于本外观清单。


## B · 页面布局（10项完整方案）


审查基线为 2026-11-29 的 `three-role-workflow/track`，HEAD `8e7ab5b91d67a730af9889b7edc780103adb63d7` 与 `origin/main` `0fbbd3a8cf615a989217e2c2d89d0ade5298fda1` 的 Git tree 均为 `e7c017f026b3eb463da0a09b753394b7609ac28c`。协调器提供线上 tag `598241d`，该 Git 对象到当前 HEAD 的 `web/src` 路径 diff 为空。本次渲染来自既有 8811 本地合成 fixture，候选源目录 `C:/Users/isuye/.t3/worktrees/track/codex-issue539-deepseek-42dc21d36e7b5674`，基线 `598241db497ebefcfb821ee6b12af57cace40423`，含未提交 #539 改动。脚本只登录 fixture 并读取三个页面、展开面板、打开编辑弹窗。SettingsShell、MainSettings、AppShell、GlobalSearch、Trends、EntityEditor、styles.css、TcMantineProvider、router 的文件 SHA-256 在两工作树一致。Offers 列表及本地文案含 #539 候选改动，弹窗布局同源；Trends 测量只引用其未变的粒度控件几何。未测生产、真实浏览器缩放、绑定或保存。

**判定**：`confirmed` 记录本地真实 DOM 几何观察，或明确归属给既有 Issue 的历史实测。`needs-render` 为源码支持的边界或优化机会，进入实现前需捕获有效负例。验收中的视口均为 CSS px，另列 200% 浏览器缩放。W3C WCAG 2.2 SC 1.4.10 的窄端是等效 320 CSS px（1280 视口下 400%），需要二维布局的数据表格可在自身容器内横滚，工具栏与表外操作仍需验证重排；表格例外不覆盖单个单元格。官网 2026-11-29 GET 200。<https://www.w3.org/WAI/WCAG22/Understanding/reflow.html>

| ID | 模块、事实与证据 | 最小布局调整与可量化验收 | 工作量、收益与风险 | Issue 归属 |
|---|---|---|---|---|
| B01 | **壳层搜索，needs-render。** 768px 起已经切换为桌面搜索，窄端已有移动弹窗。桌面搜索绝对宽度 384，左起 `50% - 176.5px`。768 时右端约 591.5、仅剩 176.5px，右侧实际有五组控件及间距；左侧最长 logo 到约 256，仅距搜索左端约 49px。需要按真实包含块和控件外宽测交叠。见 `web/src/components/GlobalSearch.tsx:177`、`:198`、`:208`、`web/src/components/AppShell.tsx:300`、`:312`、`:328`。 | 给搜索中间列分配可伸缩宽度，剩余空间小于实测可用值时复用移动入口。390、768、800、1280、1440 及 200% 缩放下，搜索框与品牌、辅助按钮、账户菜单触发器的 rect 交叠数为 0。全宽 logo 和无 logo 各验一次。 | **M**。拥挤顶栏更易点击；风险为断点切换期间一个搜索入口被卸载，沿用现有状态行为。 | 新票候选，先渲染确认。#541 正文只覆盖通知/版本，属于改同一壳层的相邻票，可合批验收。 |
| B02 | **Trends 工具栏，confirmed。** 左右两组是无换行 flex；粒度组 `.tc-seg` 本身 `overflow:hidden`。本地 390 容器宽约 5、内容宽 323，768/800 分别约 143/175，对照 1280 容器 325、内容 323。320 文档 scrollWidth 371。见 `web/src/pages/Trends.tsx:205`、`:222`、`:227`、`web/src/styles.css:266`。Clicks/Conversions 有同类工具栏但本轮未复现，两页只列抽检。 | Trends 改按可用内容宽断行，粒度组在短宽度独立一行，组内必要时换成 2×2 或换行。320、390、768/800（侧栏展开）、1280 下 4 个粒度按钮各自完全可见且可触达，页面级 scrollWidth≤innerWidth+1，右侧日期/筛选/刷新同样通过。抽检两日志页 390/768，避免改动未复现模块。 | **S**。恢复常用的时间粒度操作；风险为额外行挤压图表首屏，1280 单行作为回归。 | 独立新票候选。#498 最新评论关注口径、目录、默认区间、UC 和 i18n；可在 Trends 模块合并验收。 |
| B03 | **Settings Main 展开别名区，confirmed 的优化机会。** 固定 128px 标签列仍在。320/390/768/800/1280 本地文档均和视口等宽。合成 keyword 长值在 320/390 下输入有效可视宽 94/164、内容宽 197，字符需要在控件内部滚动，页面正常。见 `web/src/pages/settings/MainSettings.tsx:158`、`:165`、`web/src/pages/settings/SettingsShell.tsx:91`、`:103`。 | 窄端别名行改上下堆叠，宽端保持扫描友好的双列。用同一长别名值在 320/390 样本下可视输入宽分别增加至少 100px，17 现有输入都能直接点选，页面 scrollWidth 不增加。768 验证侧栏打开；1440 保留 SettingsRow 211/374 两列及编辑恢复回归。 | **S**。长参数别名更容易查看和修订；风险为展开区域纵向增加，默认仍折叠且可测最后一项。 | #547 已关闭且已发布，原固定两列表单缺陷保留回归。此项作为 #499 设置布局（或 #584 扩槽后的样本）验收子项；无独立票必要。 |
| B04 | **Campaign 编辑页的 Flow 面板宽度，needs-render。** 已实现窄端上下堆叠。桌面在 1024 起开启双栏，此时展开左导航后净宽约 752，左栏目标为 400，右栏还含合计 48px 内距且未设置 `min-w-0`，长 Flow 名称、右侧表格和操作组需检查最小内容尺寸如何影响两栏。见 `web/src/pages/EntityEditor.tsx:2249`、`:2250`、`:2449`、`:2450`、`web/src/components/AppShell.tsx:472`。 | 先用长 Flow 名称和多行走一遍，若出现面板超宽，收紧右侧 min-width、把表格横滚限制在右栏，并按可用内容宽决定何时并排。390/768、1024/1280（导航开关各一次）、1440 下两面板无交叠，页面级溢出 0，Flow 创建/附加及 Campaign 保存矩形都在对应容器内。 | **M**。中型屏幕编辑与查 Flow 更顺手；风险为改变已支持的桌面并排位置和滚动，保留现有数据/操作次序。 | 新票候选，渲染证实后建立。#580 只作为弹窗/页面断言可信度相关验收，不能替这一项立项或作通过证明。 |
| B05 | **Offer 新建短屏弹窗，confirmed。** 现有普通对象弹窗外层从 y=80 开始且裁切，正文独立限制 55vh；Landing 已有 flex 内滚实现。390×420 和 768×420 本地弹窗底部为 420，footer 底部约 471，Create y=419–455，只有约 1px 与裁切区相交。390×844 正常。见 `web/src/pages/EntityEditor.tsx:2164`、`:3019`、`:3027`、`:3099`、`:3271`。 | 从已有 Landing 实现抽出普通对象的弹窗布局，头/脚保留空间、正文单一纵滚。390×420、768×420、390×844 和 1280×720 200% 短内容区下，Create/Save、Cancel、Close 的完整 rect 均落在弹窗可视范围内；键盘可到最后字段与提交；三种对象各检一个，包括已有 Landing。 | **M**。避免短屏下无法操作主按钮；风险为级联触及嵌套选择器和多行错误，验收必须包含错误展示与打开长选项。 | 独立新票候选。#580 是旁路巡检可靠性问题，先对当前真实具名弹窗断言再测几何。 |
| B06 | **Dashboard KPI 小屏重排，needs-render。** 外层可横滚，KPI 栅格始终是可缩的单行 flex，卡片文字有 truncate；同时展示比较值或自选多项时，真实值是否被截断应以完整 fixture 测量。见 `web/src/pages/Dashboard.tsx:447`、`:459`、`web/src/components/KpiCards.tsx:60`、`:70`、`:79`。 | 给卡片合理最小宽度并在窄端多行，先处理 KPI 卡，不改变图表结构或指标排列。390/768 的默认与最大卡片配置，各启用比较值；指标名、数值与变化量实测完整。1280×720 默认配置中 KPI 全部与主图前 160px 都在首屏，页面不横溢。 | **S**。减少小屏读数时来回滚动；最大配置多行会向下推图表，分别测默认和自定义布局。 | 新票候选，复用 `e2e/dashboard-state.spec.ts:356` 的横溢检测作为已有负控，不能用旧用例证明 KPI 截断。 |
| B07 | **宽表格滚动边界，confirmed 限于现有 Issue 的历史实测，当前候选 needs-render。** #554 有 11 月 26 日 Clicks 文本侵列实测、随后长 Campaign 名本地回归的明确记录，当前重点是交叉滚动、窄屏留宽和键盘验证。对象名列在窄端已经解除固定，日志首列默认固定，报表已有有界滚动和 sticky。见 `web/src/components/MantineEntityList.tsx:893`、`:1386`、`web/src/components/MantineLogTable.tsx:60`、`:135`、`:173`、`web/src/components/ReportGrid.tsx:115`、`web/src/styles.css:467`、`:485`、`:505`。 | 从 Clicks 开始测有限滚动区，无空间时评估窄端固定列宽的上限或释放固定，补真实横/纵滚和滚动提示。1440 用可滚 800px 的夹具验证头部同容器顶差≤1px，横向到最右能读关联列；390 仍保留一列非固定列可读、可用键盘滚动，文档自身无横滚。再抽检 Conversions、Landings、Trends/CreateReport。 | **M**。保存身份上下文并提高宽表可达性；风险为固定列释放后失去定位感，桌面保留现有 sticky 并检查交叉遮挡。 | 归 #554、#555；Landings 默认视口剩余项归 #465。#554 最新评论只证实本地长文本回归和保留生产矩阵，#555 最新评论明确对象列表已有覆盖，日志/报表等仍待收口。 |
| B08 | **日志与报表的分页/导出布局，needs-render。** Clicks、Conversions、Trends、CreateReport、ExportedReports 已复用 MantinePager；外层支持换行，范围与导出按单个子项换行，ExportedReports 不一定提供导出按钮。见 `web/src/components/MantinePager.tsx:78`、`:115`、`:119`、`web/src/pages/ClickLog.tsx:299`、`web/src/pages/ConversionLog.tsx:312`、`web/src/pages/reports/ExportedReports.tsx:217`。 | 在数据量大的范围标签和双语下复现实际孤立控件后，只在 MantinePager 分组排列分页、范围和可选导出。390/768 两种真实分页模式中同一功能组无拆散且不溢出；1280/1440 常态同一行，范围及导出永远在表格内滚区之外。 | **S**。缩短寻找翻页和导出的距离；风险为游标与 offset 界面形态本来不同，座次统一不能改变操作能力。 | 作为 #555 剩余表格消费者验收。#539 对象跳页已有独立候选，不加重复问题。其 2026-11-29 最新评论仍有旧缓存的 SPA 链接重入缺陷，以及同数据量对标、500/1000 真实渲染性能与键盘/分享验收，保留在 #539。 |
| B09 | **实体字段帮助浮层贴边，needs-render。** HelpTip 固定 288px 并从触发器左侧向右张开；实体编辑器将锚点放在字段标签旁，Offer/Landing 的内滚或外层裁切还可能截断浮层。见 `web/src/components/HelpTip.tsx:40`、`:65`、`web/src/pages/EntityEditor.tsx:2133`、`:3027`、`:3099`。 | 窄端将帮助正文留在字段流中，或使用可贴边翻转、限制最大宽高的现有浮层。390/768、1280 200% 及滚动区底部，从右侧和底部各打开一次，面板四边位于可视区域内；打开前后根 scrollWidth 差≤1px，关闭后字段仍在原位置或可主动回到锚点。 | **S**。减少说明被裁切；行内方案会推开字段，验证重复打开、切换标签与关闭。 | 若渲染确认可归 B05 同一次实体编辑页改动；#580 是测试依赖，未发现同一缺陷的开放票。 |
| B10 | **Integrations 目录卡片排布，needs-render。** 目录已有单/双/四列，断点用整个视口；侧栏展开的 1280 下主区净宽约 1008，四列扣间距后单卡约 237，卡同时有内距、图标、长平台名称以及固定最小高度。并无证据认定现有页面在 390 溢出。见 `web/src/pages/Integrations.tsx:53`、`:63`、`:68`、`:71`、`:79`。 | 以卡片可用宽决定 2/3/4 列，允许长名字换行，仍以整卡进详情。390、768、1280、1440，侧栏可用时开关各一次，六张卡标题和说明无裁切、无跨列覆盖，卡片可键盘逐个访问；调到 200% 保持整个卡片不撑宽页面。 | **S**。目录在不同内容宽度下更容易比较；风险为 1280 可能从四列转三列，需要验证首屏节奏和行高。 | 目录布局优化候选；可随 #542 Integrations 页面批次验收。#542 最后只读评论说明账户连接与投递属于独立里程碑，布局问题不计作连接进度。 |

建议先做 **B02 → B05 → B07**。前两个有直接本地复现，先补前后几何和原失效场景。B07 先完成 #554 的当前真实滚动矩阵，若边界已通过直接补证，无须重复改 sticky。B03 作为可选小优化，不能作为原 #547 复发证据。

本轮三场景截图、几何导出和复现脚本保存在 `C:/Users/isuye/.codex/worktrees/three-role-workflow/track/.gstack/six-dimension-audit-20261129/`。最终有效运行共 13 个视口/页面组合，脚本最终 exit 0。前两次运行中，Settings 的旧 test-id 与 Offer Create 的按钮角色定位先后超时，属于脚本适配失败。最终脚本检测实际页面/弹窗并获得测量快照，截图和几何不等同于业务或生产通过。

| 证据文件 | SHA-256 |
|---|---|
| `layout-probe.json`，含所有几何，坐标为原始浮点 | `a3ad367b0112b984b9670a178c97c6e3fb94e79bab2b246d54a441ca9a6225f8` |
| `layout-probe.cjs` | `b47edd47c689d62cda0ccf6c35df44fc7d0e3b003e4479007a5b12af235840e7` |
| `layout-trends-320.png` | `c40a0eacc9468be4557464be268fa92d37dbdbb9ca0af5ae9e98a4012d47b3db` |
| `layout-trends-390.png` | `dbfe1af0cd9e5c5bc16f0a6f873a1cb02680af9be1a52940b7c482f823d6219f` |
| `layout-trends-768.png` | `4d715f625e627ac78c4d46fca382edd7883846f414e4fa5532672389a1c566cc` |
| `layout-offer-390x420.png` | `647cb39d6aa09f30bcab8e9d666df9fd0897980827302732a4e8c79d364a4234` |
| `layout-offer-768x420.png` | `cab03fc5611cf890950c6a0a66e461f1aa135c4c65fa36b2d97f4a52e6bd464b` |
| `layout-offer-390x844.png` | `865cbcdae5da5ebce6dd1aceea2cb9667ed1376049d3afd4d01cbeaf929c808d` |
| `layout-main-390.png` | `13837a9cfe63688cd0b27c58f749f8b7bc5b6fa514d4a54b6b2911033e03f32b` |
| `layout-main-768.png` | `b96ffb9ede9e6e775046b2a4020c2a4950ec994e5ec51269c3894d13c63884a4` |

Issue 核验于 2026-11-29 使用只读 `gh issue view --json body,comments,state`，读取 #465、#474、#492、#498、#499、#539、#541、#542、#547、#554、#555、#580 正文与末评，另检索标题近似项。复用仓库 track-quality 与维护的 W3C 文档，未以通用 skill 代替仓库约束。


## C · 交互逻辑（10项完整方案）


2026-11-29，只读发现。审查工作树 `8e7ab5b91d67a730af9889b7edc780103adb63d7` 与本地 `origin/main` `0fbbd3a8cf615a989217e2c2d89d0ade5298fda1` 的 tree 均为 `e7c017f026b3eb463da0a09b753394b7609ac28c`。已读取仓库 `AGENTS.md`、`track-quality` 和量化验收契约，核对开放快照及关联 Issue 的正文和新评论。未在本轮启动服务器、执行浏览器或跑测试。`confirmed` 表示当前源码机制明确，或有注明环境的既有复现。`needs-render` 表示需在当前候选用浏览器确认。建议数字是验收门槛。历史样本只按原环境使用。

| 编号 | 现象、证据与最小复现 | 最小改动和模块归属 | 量化验收 | 工作量、风险与 Issue |
| --- | --- | --- | --- | --- |
| C01 | **报表换查询后页码沿用。confirmed（Create Report 既有本地合成浏览器），Trends 变体 needs-render。** 已有 URL 派生报表条件，页码仍为组件状态。`web/src/pages/CreateReport.tsx:302–356,404,778–782` 的 URL 同步未重置页码。已有 `Campaign 1 行 → Source 26 行 → Source 第 2 页 → 后退` 显示 `No data`、`26 - 1 of 1` 的复现。`web/src/pages/Trends.tsx:101–102,137–144,167–168,237–242,334–343` 的日期回调未重置页码，另验 `30 个日桶 → 第 2 页 → 只有 1 日桶的区间`。粒度按钮和筛选 Apply 已重置页码。 | Reports/Create + Trends。用生效查询签名约束本地页码，并在当前查询成功后按真实行数收敛。先定义旧链接无页码时回首屏的行为，复用现有 URL 编码。 | 两页各覆盖切到短查询、后退、前进、刷新及直达，共 10 个路径；非零结果必须有实际预期行且 `1 ≤ from ≤ to ≤ total`，0 行为 `0–0`；26 行同查询的合法第 2 页仍见第 26 行。 | **S**，避免收到加载中的 0 行便永久纠偏。归 [#141 最新复现](https://github.com/isuyee88/keitaro-benchmark-cf/issues/141#issuecomment-7250452127)。不重新建设已存在的 URL 日期、过滤和分组，日志页只抽查相关导航。 |
| C02 | **对象列表旧链接在同一会话重入会被过期空数据改写。confirmed（T3 R8 候选，测试桩）。** 当前树的 Mantine 入口在 `web/src/components/MantineEntityList.tsx:217–227,338–350`；另一个 T3 工作树的运行证据是第三页缓存空、真实变 51 行、60 秒内 SPA 重进旧 `?page=2&size=25`，两模式只请求 offset25，遗漏 offset50。R8 正式 28/28 和独立反例同时成立。 | 对象列表共享分页。复用候选实现，仅对可能触发首次纠偏的缓存先精确请求原目标并等待真实成功；合法数据的现有缓存继续复用。 | Mantine/旧版各复跑重入和合法热缓存反例共 4 个场景。旧链接实际见第 51 行、仍为 page=2、该动作 offset50 恰 1 次；合法热缓存回归额外请求 0；保留快速翻页预算。 | **S（候选修订）**，关注进行中请求、失败及兼容 0-based 链接。只走 [#539 R8](https://github.com/isuyee88/keitaro-benchmark-cf/issues/539#issuecomment-7251777925)，不新开。500/1000 全行性能和参考站配对另按原票。 |
| C03 | **顶栏账户与帮助的菜单缺少方向键、首项焦点与 Esc 归还焦点的路径。confirmed（源码）。** `web/src/components/AppShell.tsx:151–191,330–360` 以 `role=menu` 宣告行为，实现只有触发器 click 和外部 mousedown；`web/src/components/HelpPanel.tsx:48–64` 直接渲染菜单按钮。最小验法为 Tab 至帮助，Enter 打开，ArrowDown 两次、Esc，记录活动元素和是否关闭。 | 应用壳层。复用当前依赖提供的菜单能力，统一帮助、账户的触发及焦点恢复；没有可操作项的通知面板按其内容选择对应语义。首项与 Escape 采用 W3C APG menu-button/menu 键盘参考。 | 桌面和窄屏分别对帮助、账户执行键盘打开、项目导航、Esc、再次打开，共 8 条路径全过。按 Esc 后由同一触发器接焦点；外部点击不抢目标焦点。账户验收使用取消或测试桩。 | **S**，检查打开帮助详情时焦点移交。新票候选，关联 [#541](https://github.com/isuyee88/keitaro-benchmark-cf/issues/541)；该 OPEN 票正文范围是通知内容与版本信息，无此焦点验收。 |
| C04 | **报表筛选弹窗能提交外部还未执行的分组，日期却沿用旧 URL。confirmed（源码）。** `web/src/pages/CreateReport.tsx:317–324,415–433,643–659` 的 modal Apply 根据草稿 `dims` 写 URL，分组及日期的完整提交原本由 Create 处理。`web/src/components/FilterDialog.tsx:137–156,326–347` 已实现弹窗内取消、Reset 与 Apply。最小验法为先运行 Campaign/Today，改草稿分组 Source 与日期 7d，打开 Filters 后 Apply，核对出站查询是否变成 Source/Today 以及 UI 日期是否回退。 | Reports/Create。保留已有已执行报表的 Apply 快捷重查，仅更新其生效过滤。尚未执行的分组与日期留待 Create 一起提交；未有报表时仅更新草稿。用同一规则更新筛选 chips 与历史导航。 | `未创建 / 已创建且无外部草稿 / 已创建且有外部草稿` × `Apply / Reset 后 Cancel / Esc` 共 9 例。Cancel/Esc 的请求与 URL 写入均为 0，存在报表时仅过滤变化，一次 Create 同时提交分组、日期和过滤。 | **S**，不要破坏已有 `Reset → Apply` 即重跑。作为 [#141](https://github.com/isuyee88/keitaro-benchmark-cf/issues/141#issuecomment-7250452127) 同模块附加验收，关联 [#492 对旧草稿观察的更正](https://github.com/isuyee88/keitaro-benchmark-cf/issues/492#issuecomment-7189592426)，避免另开宽泛滤器票。 |
| C05 | **编辑器关闭会丢弃尚未保存的表单。confirmed（源码）。** `web/src/pages/EntityEditor.tsx:1418–1429,1477–1493,2178,3020,3049`，关闭、遮罩和 Esc 直接导航；成功保存切走有独立路径；已有 Flow 创建恢复仅处理特定提交状态。最小验法为打开普通 Offer，改 Name，分别用 Esc、关闭和浏览器后退。 | 实体编辑器。从普通对象编辑器开始，以最近加载或成功保存的快照比对当前草稿，同一路径提示离开。复用项目弹层和路由导航保护，仅在未保存时启用。 | 3 个出口分别验证“继续编辑 / 放弃”，另加干净关闭、成功保存及模拟保存失败，共 9 例。继续时输入逐字保留，请求 0；失败后仍有草稿，成功保存只请求一次且无误弹。 | **M**，Flow 内嵌对话框 Esc 与保存后导航需要抽查，其专用草稿恢复不能被普通 guard 替代。新票候选，标题初查无同范围 OPEN。 |
| C06 | **批量分组保存失败记录存在，用户看不到失败 ID 和原因。confirmed（源码）。** `web/src/components/MantineEntityList.tsx:530–558,1324–1345` 已保留失败对象并收集 `failed[]`，界面只显示总数或请求错误。最小验法为对 A/B/C 三个对象分组，桩返回 A 成功、B/C 两种行级原因，检查告警和已选记录。 | 对象列表批量动作。复用现有失败数组加可展开的脱敏失败明细和仅重试失败对象的明确入口。对已有已知对象和实际目标分组，在确认页显示总数和影响范围。 | 3 对象部分成功后，明细恰为 B/C 和各自失败原因；重试 payload 恰含 B/C，A 重复写 0。取消确认发出请求 0；测试重试中连续激活只产生 1 个批次。 | **S**，网络响应中断要区分未知结果。并入 [#538](https://github.com/isuyee88/keitaro-benchmark-cf/issues/538#issuecomment-7189455864) 的跨页和失败恢复验收，复用关闭的 #23 批量分组能力；该行先做现有分组，扩展 Delete 等动作遵循 #538 产品范围。 |
| C07 | **等待“全选匹配项”时改筛选，旧请求可能恢复已清空的跨页选择。confirmed（源码竞态），浏览器时序待核。** `web/src/components/MantineEntityList.tsx:466–470,506–527,1017–1044,1263–1284`，筛选会清空选择，旧异步循环完成无作用域校验，仍执行 `setSelected(ids)`。最小验法为在 A 筛选触发全选并延迟跨页请求，切至只包含 B 的筛选，再释放 A 请求。 | 对象列表批量选择。为全选快照记录当前筛选和选择代次，丢弃或取消切条件、显式清除及路由退出后返回的结果，禁止对 placeholder 行开启本次选中。 | `筛选变更 / 清除 / 路由退出` 三类各带延迟返回，旧 ID 回填 0、批量写入 0。有效同筛选跨页测试，实际选中 ID 与返回集合完全一致且不重复。 | **S**，页码与筛选的作用域不同，保留普通翻页携带选择。补入 [#538](https://github.com/isuyee88/keitaro-benchmark-cf/issues/538#issuecomment-7189455864) 的跨页选择反例，与 C06 作为同模块两项不同验收。 |
| C08 | **列宽有指针调节，现有列序键盘操作无法改变列宽。confirmed（源码）。** `web/src/components/MantineEntityList.tsx:869–885`、`MantineLogTable.tsx:112–127` 和 `ReportGrid.tsx:155–166` 的 `separator` 只有 pointer handler，没有焦点和键盘宽度路径。最小验法为不用鼠标在 Clicks Tab 至列头后尝试调宽，记录可达控件和实际宽度。 | 共享表格列设置。给现有列宽控制增加可聚焦、明示步长和当前宽度的键盘路径，沿用既有最小/最大约束和持久化。 | Campaigns、Clicks、Create Report 各验证变宽、变窄、边界、重开共 12 例。键盘一次变化恰 16px 或到边界，0 次误触排序，重开偏好一致。 | **M**，避免增加过多 Tab 停点。纳入 [#554 键盘余项](https://github.com/isuyee88/keitaro-benchmark-cf/issues/554#issuecomment-7192102709)，关联 #555。已关闭 #283 的列序 Alt+左右不重做。 |
| C09 | **全局搜索提示支持首项回车，输入内无法用箭头选择第二个结果。confirmed（源码）。** `web/src/components/GlobalSearch.tsx:65–128` 的输入处理只支持 Escape，提交固定第一个对象或动作，`listbox` 动作的 `aria-selected` 恒为 false；对象提示另由 `web/src/components/SearchObjectHits.tsx:22` 入口渲染。最小验法为固定同时有两个对象/动作的词，保持输入处按两次 ArrowDown 后 Enter，观察打开哪项。 | 应用壳层全局搜索。依据 W3C APG combobox 键盘参考给真实建议统一活动项标识，Arrow/Enter 使用同一命中集合。复用当前搜索弹层和异步来源。 | 桌面与移动搜索各用 1 个混合结果 fixture，验证选中第二项、Escape、结果更新后三种路径，共 6 例；选中第二项只进入其目标；active id 不指向卸载元素。 | **M**，移动 Esc 与 `useDialogLayer` 及异步对象回填要一起验证。新票候选，关联 #66 和 #548 已关闭的搜索入口覆盖；原入口和结果获取不重建。 |
| C10 | **搜索输入与第 1 页重置分开生效，短时可能发出旧搜索词的第 1 页请求。needs-render。** `web/src/components/MantineEntityList.tsx:220–226,325–349,1012–1021,1380–1400`，输入立即重置页码并触发 URL 更新，查询名词仍用 `useDeferredValue`；list 请求已有 AbortSignal，且 placeholder 保留旧行。最小验法为在第 3 页以 45ms 间隔输 6 字符，记录 query 的 q/offset、取消状态和最终结果；同样记录清空。React 官方说明 deferred 本身不提供网络防抖。 | 对象列表搜索。测得多发后把提交搜索词与首分页作为同一查询状态，采用可测的短防抖，保留已有取消，待新结果时清楚表明表格处于更新状态。 | 6 次连续键入后，列表仅发最终 `q` 的 offset0 请求一次；清空 `q` 只请求一次；旧响应晚到不会替换最新行。空闲后首次请求目标 ≤300ms；保留无搜索的单次翻页和已关闭 #550 的错误重试路径。 | **S**，重点验输入法组合、刷新链接和旧请求的指标开销。作为 [#537 S5](https://github.com/isuyee88/keitaro-benchmark-cf/issues/537) 的新边界，关联 #491。该票历史 `limit25+limit200` 与本次输入时序不是同一请求，先实测再裁决。 |

先做 **C02 → C01 → C07**。C02 有在途候选和已保存独立反例。C01 现有本地 1→26 行复现足以冻结 Create Report 用例。C07 优先复现旧筛选的选择回填，跨页批量操作依赖选择正确。

横向归属提醒。#46 API 数据维度主责，不计入上述 10 项。现有 #598 已补 Sources/Networks 搜索汇总，当前 `web/src/components/MantineEntityList.tsx:199,380–404` 仍只有这两类查询带 scope。#46 的 2026-11-29 生产配对记录确认 Campaigns、Offers、Landings 各一组由有行变为 0 行时，Σ 点击仍为 3045，三类消费者的非零跨页与组合筛选按原票复验。#550 最新评论确认错误态重试已完成受控发布，现用现有组件，仅抽查快速切换后的反馈。[#46 五页配对样本](https://github.com/isuyee88/keitaro-benchmark-cf/issues/46#issuecomment-7250721425) · [#550 发布结果](https://github.com/isuyee88/keitaro-benchmark-cf/issues/550#issuecomment-7239605067)

已核对官方参考。[W3C 菜单按钮](https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/) · [W3C 菜单行为](https://www.w3.org/WAI/ARIA/apg/patterns/menubar/) · [W3C 组合框](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/) · [React useDeferredValue](https://react.dev/reference/react/useDeferredValue)


## D · 功能完整性（10项完整方案）


观察日期为 2026-11-29。当前 `HEAD 8e7ab5b91d67a730af9889b7edc780103adb63d7` 与 `origin/main 0fbbd3a8cf615a989217e2c2d89d0ade5298fda1` 同树 `e7c017f026b3eb463da0a09b753394b7609ac28c`。与生产标签 `gh-598241db497ebefcfb821ee6b12af57cace40423` 对比，`web/src` 和 `src` 无差异。生产身份和 HTTP 200 取自同目录 `baseline.json`，Worker `b39a1fe9-edc8-45e2-b11c-8148f0a5b82d`。`confirmed` 指当前源码入口和消费者已核对，D10 另有原票同版本认证态观察。`needs-render` 指最小闭环及优先级可规划，但实际任务体验仍需用目标版本浏览器验证。验收数字均为实施目标。S 约半天，M 约半天至两天（均指最小实施及模块验证范围）。

| 编号 | 机会、证据状态与位置 | 最小动作与业务归属 | 量化验收 | 工作量、风险与 Issue |
| --- | --- | --- | --- | --- |
| D01 | **让集成目录直接回答“能用什么，以及去哪里操作”**。`confirmed`。六张卡片只有能力描述，账号连接未实现的具体说明出现在详情页，反馈入口硬编码 `support@example.com`。Cloudflare 域名操作在实际 Domains 列表已有消费者。`web/src/pages/Integrations.tsx:5–48,55–60,79–86`，`web/src/pages/IntegrationDetail.tsx:21–45,52–55`，`web/src/components/MantineEntityList.tsx:810–821`。 | **M3 集成目录、域名入口**。给六卡和详情共用实际能力状态，Cloudflare 导向现有 Domains 操作，其他卡按现有能力标识。反馈入口有确认的地址再展示，未配置时收起。广告回传继续由原票完整交付。 | 6/6 卡与对应详情状态一致；Cloudflare 域名入口 1/1 可达；示例邮件链接 0；禁用项与已实现的通用 S2S 不会显示为原生账号连接。 | **S／低**。状态必须按能力粒度表述，避免同时把域名能力说成未实现或把账号同步说成已上线。`#542 OPEN` 关联目录描述，示例反馈一并作为目录范围查重。 |
| D02 | **让管理员查询最近的设置变动记录**。`confirmed`。成功设置写入已记录操作者和前后 JSON，审计 API 已提供有界最近记录。Settings 路由分发和导航没有消费者。`src/routes/settings.ts:56–64,145–148`，`src/lib/settings-audit.ts:54–75,79–112`，`web/src/pages/settings/SettingsPage.tsx:21–33,88–149`，`web/src/components/AppShell.tsx:78–91`。 | **M3/M6 设置与审计**。先给一个“最近 25 条”入口，只显示时间、操作者、设置节和经服务器允许的变动字段/值。使用受限投影和当前读权限模型，避免把存档原始快照或回传凭据加载进新界面；初版无需改写保留、写入和分页策略。 | 3 次受控写入按最新优先呈现，能区分首存、字段变化、结果为空和读取失败；成员无审计权限时 UI 与服务器一致拒绝；敏感测试值在新界面使用的响应、DOM 中出现次数为 0；最多返回 25 条。 | **M／中**。历史快照字段及读授权需核对，现有写入失败为尽力记录，应说明视图仅含已记录活动。历史 `#14 CLOSED` 解决记录/读取；UI 为新票候选，关联 `#499` 与 `docs/parity/cards/m6.4-settings-users.md:170`。 |
| D03 | **给只有 Offer 读取权限的成员完整可用的只读页面**。`confirmed`。服务端根据对象权限和 HTTP 动作判断，`/me` 已返回成员权限。Offer 走默认 Mantine 列表，创建、复制及批量换域名依旧按业务类型渲染，试图使用后才遭到拒绝。`src/routes/auth.ts:85–104`，`src/lib/auth.ts:70–81`，`src/lib/users.ts:107–112`，`web/src/router.tsx:141–149`，`web/src/components/MantineEntityList.tsx:176–188,997–1000,1285–1329`。 | **M6 权限与 M3 Offer 工作台**。复用服务器验证的会话和现有授权语义，先贯穿 Offer 列表、直接地址、普通编辑入口及旧表格回退。读成员可查看可访问数据，写入口标为不可用或省略；完整 ACL、密钥管理及其他对象后继处理。 | 管理员、`offers:read`、`offers:write`、无 Offer 权限 4/4 组检验同一创建／复制／保存／批量矩阵；只读浏览器发出写请求 0，受控直接 API 写入仍为 403；合法写成员正常使用。 | **M／中**。测试既要覆盖写权隐含可读，也要区分报表的独立权限。`#70 CLOSED` 作权限实现依据；UI 小闭环为新票候选，`#468 OPEN` 仅关联其 Users 余项。 |
| D04 | **保存可重新执行的常用报表配置**。`needs-render`。当前 Create Report 有分组、过滤和日期 URL 序列化，列偏好是全局本机配置。可复制地址的底层能力已存在，未见命名重开记录。`web/src/pages/CreateReport.tsx:302–316,329–331,369–379,415–433`。 | **M4 报表构建**。以命名“本浏览器常用报表”为最小测试版，存已提交的范围、分组和筛选；显式区分相对时段与固定区间，列仍沿用现有偏好并在入口说明。复用 URL 合法化，按当前用户隔离本机保存，重开依旧走服务端授权。组合筛选和 URL 页码修复回链交互维。 | 同一成员保存、重开两个不同命名配置，分组／筛选／日期 6/6 字段组恢复；相对时间窗重新计算，固定时间窗原样打开；两个登录用户在同一浏览器里的配置串读数 0，存储不可用时有明确反馈。 | **M／中**。先验证用户需要的是本浏览器快捷入口，跨设备／跨账号共用另在正式 Saved Reports 中定契约。`#492 OPEN` 的第一段，相关 `#141 OPEN` 仅回链。 |
| D05 | **把 Campaign Tracking 两种标签与实际产物对齐**。`confirmed`。`JS-generated link` 与 `Code for landing pages` 两个选项只切换说明，两者使用同一生成动作且只返回 URL。稳定 Campaign URL、只读参数示意和另有签名的出站构建器都已存在。`web/src/pages/EntityEditor.tsx:2317–2377,2394–2418`，`src/routes/tracking-links.ts:1–2,84–100`，`docs/parity/tracking-entry-contract.md:16–23`。 | **M2 Campaign 跟踪入口**。直接命名为 Campaign 投放链接，给外部落地页使用同一 URL 的简短说明，并将现有签名出站构建器维持独立。告知可复制的产物与使用条件。 | 稳定投放、使用外部页面的 URL、显式目标签名 3/3 场景显示与实际产物一致；复制值与 API 返回完全相同；保存的 Campaign/Domain 与已签名场景验收各 1 条。 | **S／低**。保持已有路径、签名、公开跟踪及归因合同。历史 `#71 CLOSED` 仅作参考，标签与产物不一致为新票候选；实际原生 Pixel／OAuth 不在本项。 |
| D06 | **转化导入中断后保留已确认结果和继续位置**。`confirmed`。工具已有映射、校验、服务端逐片和错误 CSV 下载；第 2 片异常时串行循环抛出，第 1 片的成功和错误在组件所见结果中丢失，最后进度也被清空。`web/src/lib/import-conversions.ts:111–120,123–160`，`web/src/pages/maintenance/ImportConversions.tsx:83–111,275–284`，`src/lib/import-conversions.ts:114–138`。 | **M1/M6 转化导入**。同页状态保留已确认的分片计数及错误行，标记最后一次请求结果未确认。相同文件和映射可从不确定分片做幂等重试，继续未请求分片；分开记录已确认与未知结果。 | 401 行合成文件注入第 2 片失败与响应丢失各 1 个场景；第 1 片计数和原行号完整；恢复后同一 conversionId 重复新增 0，未请求行不误标成功，最后与持久化表逐行对账。 | **M／中**。重放可能返回 skipped，不能据此倒推出前一次写入成功；文件或映射变化使继续位置失效。新票候选；`#544 OPEN` 讨论的是 Offer 导入，按业务范围查重。 |
| D07 | **域名验证失败后可在工作台手动复检**。`confirmed`。现有 `/api/admin/domains/:id/check` 会检测、受条件保护地写回结果并可返回 404/409；管理端已展示健康状态和可选诊断列，前端未调用此入口。`src/routes/admin.ts:527–540`，`src/lib/domain-check.ts:159–203`，`web/src/components/MantineEntityList.tsx:765–787,810–821`，`web/src/lib/entity-ui.ts:262–277`。 | **M3 域名运维**。在非归档且具域名写权的单行加入“重新检查”，消费现有结果及刷新后的时间、原因与下一步建议。保持 DNS 解析、HTTP/TLS 未核验和 Cloudflare 账号配置三种事实独立，沿用现有探测。 | 初始未检查、DNS 失败、DNS 已解析但 HTTP/TLS 未核验、同账号有配置、并发改名 5/5 情形可辨；成功只刷新对应域名记录且无需刷新页面，409 明确要求重试；读权限只发 GET，重复点击的并行请求数为 0。 | **M／低至中**。只复用已有授权和远端操作，不新增对任意主机的 HTTP 请求；已归档对象保留现有拒绝语义。新票候选，随域名模块合批。 |
| D08 | **纠正 System 对 Archive 保留策略的实际效果说明**。`confirmed`。页面把“其他保留及报表显示”一概标为仅保存，但 Archive 会读取 `archiveRetentionDays`，打开时运行按期限物理清理，`0` 跳过清理。`web/src/pages/settings/SystemSettings.tsx:61–72,117–141`，`src/routes/archive.ts:30–54,61–81,135–145`。`#499` 最新 System 评论实见这一说明，且明确未核验消费者。 | **M3/M6 系统设置与归档**。在保存之前的字段旁直接写出“归档页面打开时执行保留期，0 保留全部”及永久清理含义；审计保留在审计写入时执行，对仍仅持久化的项目逐项照实标注，保留当前设置与运行逻辑。 | 隔离夹具覆盖 `0`、非零、非法存量配置 3/3，分别核对运行结果与界面提示；保留天数、触发时机、清理后不可恢复 3/3 在保存前可见；生产 Archive 请求数 0。 | **S／代码风险低，业务影响高**。不以打开生产 Archive 验证；默认和异常回退按现有代码。承接 `#499 OPEN` 的消费核验，仅覆盖 System 保留期子项。 |
| D09 | **用账户菜单完成线上问题的版本对账**。`confirmed`。现有账户菜单显示 `admin` 和健康徽牌；`/api/health` 在有元数据的部署返回真实 Worker id/tag/timestamp，但前端类型和菜单未消费。`web/src/components/AppShell.tsx:196–210,337–345`，`web/src/lib/health.ts:3–12`，`src/routes/health.ts:9–33`。 | **M0/M6 壳层支持与运维**。在现有 HealthBadge 数据读取中显示可复制的部署身份及简单产品版本，测试环境缺少部署元数据时明示。通知中心沿用原票独立剩余范围。 | 有元数据、无元数据、健康读取失败 3/3 正确显示；线上部署 tag 与 `/api/health` 原值字节一致；每次菜单健康查询不因版本显示从 1 增为 2。 | **S／低**。不能拿应用的静态 `version` 冒充云端 tag 或在异常时展示伪造版本。原 `#541 OPEN` 的版本子项。 |
| D10 | **Sources 列表支持在当前统计时间窗筛出有点击对象**。`confirmed` 缺入口，`needs-render` 比较语义。Sources 标准生命周期筛选只包含状态。现有 Sources 工作台已具有限范围指标读取和服务端指标排序分支。`web/src/lib/entity-ui.ts:156–158`，`web/src/components/MantineEntityList.tsx:199,335–354,381–383`，`src/routes/admin.ts:189–244`。#540 最后一条评论记录同生产版本的两个已登录列表、同一本地合成环境均无对应菜单，每页 1 次；参考端本轮未获得可操作页面。 | **M3/M4 Sources 工作台**。先在 Sources 实施独立的统计条件，复用工作台窗口和指标查询，使服务端在分页前选出 `clicks > 0`，可与生命周期取交集。Campaign 的不同数据路径及参考端完整语义保留在原票。 | 5 个合成来源覆盖窗口内、仅窗口外、零点击、活跃、停用，页大小 2 时列表／总行／Σ 窗口相符，缺行及重复各 0；直接打开保存过的 URL 恢复；AE 不可用时给失败反馈；同环境记录 30 次列表请求的前后延迟和数据源查询次数。 | **M／中**。在当前有界读取内实施，保留查询上限保护；完成 Sources 不视为整票结案。沿用 `#540 OPEN`，不另建重复票。 |

优先三项按用户风险、运营频率和现有能力复用排序：**D08** 提醒真实清理行为，**D06** 恢复已有导入链的关键中断点，**D07** 让修正 DNS 后可在界面重新验证同一对象。D01 可并入下一次集成目录维护。

排除重复工作：日志详情已区分记录无值、未采集和不可用，详见 `web/src/lib/log-details.ts:204–232` 与 `web/src/components/LogRecordDetails.tsx:86–94`，历史 #551 已结案。Conversion Types 已有 Next statuses UI 与运行时校验，`web/src/pages/settings/ConversionTypes.tsx:232–260`、`src/routes/postback.ts:332–348`，#480 退回原票查剩余语义。Main 设置已明确列出五项仅保存，`web/src/pages/settings/MainSettings.tsx:182–188`。重复导入的现有幂等、既有跨页 CSV、已读的报表 URL 和域名存量状态列均作为基础能力。

能力记录：已读 `AGENTS.md`、`.codex/.agents/skills/track-quality/SKILL.md`、`docs/three-role-quality-contract.md`、`docs/three-role-workflow.md` 和模块契约。命令行核对 39 条开放 Issue 的标题，并读取与本维度相关 Issue 的正文及最近评论快照，`gh api graphql` 成功复核 #14/#70/#71/#141/#492/#499/#540/#541/#542/#551，后续补查遇 API 连接错误。当前发现范围未重新启动浏览器、测试、T3，未执行任何写入生产数据或发布动作。独立评审及模块实现时须按当前树、候选产物和目标环境重新固定验收证据。


## E · 后端 API 数据（10项完整方案）


2026-11-29。工作树 `8e7ab5b91d67a730af9889b7edc780103adb63d7` 与采样时 `origin/main` `0fbbd3a8cf615a989217e2c2d89d0ade5298fda1` 同树 `e7c017f026b3eb463da0a09b753394b7609ac28c`。生产 Worker `b39a1fe9-edc8-45e2-b11c-8148f0a5b82d`、tag `gh-598241db497ebefcfb821ee6b12af57cace40423`、D1 `1.60.0`，与审计树的 `web/`、`src/`、`shared/` 无差异。Issue 查重以同期 39 个 OPEN 的正文及最近评论为基线。通过 GitHub 只读 MCP 补查 #135、#536 的正文与最新评论，二者均已关闭。本文引用现有测试的覆盖范围及已有生产观测，不把实现建议或读到的测试记为此次新运行结果。S、M 分别估计最小改法半天以内、半天至两天，实际业务验收另计。

## 已确认的契约或行为

### E01 · Campaigns、Offers、Landings Σ 按匹配全集汇总

**生产确认，P1 / M，风险中，模块为对象列表和报表查询。** [#46 最新 11 月 29 日评论](https://github.com/isuyee88/keitaro-benchmark-cf/issues/46) 的已登录配对记录覆盖 5 个列表、10 次打开。固定同一历史窗，零匹配三页的列表行归零，Σ Clicks 仍为 3,045，Cost $6.76、Revenue $13.50；Sources 181→0、Networks 178→0。请求证据显示前三页只有维度、日期和 metrics，后两页带 `entity_scope` 与 `q`。原件 `.gstack/discovery-20261129/issue-46-fixed-window.json`。`web/src/components/MantineEntityList.tsx:199,380–404` 只给 Sources、Networks 传作用域；`src/routes/report.ts:209–233` 只接受 Sources 的维度作用域；`src/lib/entities.ts:1055–1114,1155–1191` 已有列表谓词和匹配 ID 路径；`src/routes/admin.test.ts:1967–1992` 已覆盖 Sources/Networks 匹配全集与筛选缓存隔离。

把三个实体接入显式白名单作用域，复用对应对象列表的归档、搜索、状态、分组、Campaign 默认来源、Offer 网络谓词。以 D1 匹配全集限制 AE 和转化聚合，同时保留转换独有行及当前成本口径，Σ 比率按分子分母重算。旧 API 保留原默认行为。活动 Legacy 回退入口 `web/src/pages/CampaignsRoute.tsx:6`、`web/src/pages/MantineEntityRoute.tsx:7–8,30` 一并核对。如果考虑过滤下推，另验 `src/lib/report-object.ts:125–144` 的 20,000 组上限与缓存作用域，避免扩大查询边界或返回截断金额。验收每类至少 26 个命中对象和 1 个被排除的非零对象，25 条/页两页 Σ 相同、0 命中金额和计数全部为 0、不可算比率仍为 `—`，包含转换独有对象、失败负例及刷新恢复。Sources/Networks 各抽查 1 个已通过反例。沿用 #46，组合筛选和跨页是待复现的验收，不扩大为已观察结果。

### E02 · Campaign 的 Flows 显式启用后按当前页查关联计数

**生产确认，P1 / M，风险低至中，模块为 Campaign 与共享 Flow。** [#486 最新 11 月 29 日评论](https://github.com/isuyee88/keitaro-benchmark-cf/issues/486) 的 4 个默认列样本各产生 1 次 Flow 目录请求，每次 6,824 B 传输、52,345 B 解码体积。勾选后 25 个数字单元格出现，新增请求为 0，证明使用了首屏预取。原件 `.gstack/discovery-20261129/campaign-flows-observed.json`、`campaign-flows-control.json`。`web/src/lib/entity-ui.ts:81` 默认隐藏该列；`web/src/components/MantineEntityList.tsx:366–371,410–411,917` 跨页取至 10,000 行后聚合。`src/lib/flow-visibility.ts:71–80` 已有真实关联及历史镜像回退语义。`src/routes/flow-membership-snapshot.test.ts:12–31,40–56` 覆盖共享关联快照及关联索引。

列可见或已保存为可见才按页获取计数，复用现有共享关联规则并针对当前页 ID 做去重计数。保持零关联为 0、计数查询失败为不可用；关联编辑后刷新计数，业务路径不改。验收默认隐藏、打开列菜单未勾选、翻页/筛选三个场景 Flow 目录请求均为 0；打开列时一批请求或随当前页返回，结果覆盖该页全部可见对象，样本至少含一个共享 Flow、一个零关联、一个历史镜像回退和一次失败恢复。沿用 #486、#537 S5。样本并未量出主表延迟、内部缓存或 D1 行数变化。

### E03 · 报表与日志查询的 502 安全映射

**源码确认，P1 / S，风险低，模块为报表和日志的只读 API。** `src/routes/report.ts:199–200,267–268,439–440`、`src/routes/stats.ts:148–149`、`src/routes/clicks.ts:127–129` 和 `src/routes/conversions.ts:270–271` 会把未知异常的 `message` 直接返回。确认的是未筛选异常文本可到达客户侧，未观察到生产秘密泄露。`src/lib/report-object.ts:185–188` 已有受控的聚合错误映射；`src/routes/report.test.ts:304–309` 已验 502，`src/routes/admin.test.ts:2051–2064` 有 scoped workbench 的安全响应覆盖。

首个批次只收查询报表、统计、点击/转化日志，保留 HTTP 502 和原 error 字段，给未知资源失败稳定 code、公开提示及可关联标识，诊断日志只写允许的元数据。保留已有 400 筛选校验和明确的缩小报表范围提示。验收为每个受影响端点注入一次脱敏测试标记，响应与诊断可关联、客户端原始异常标记出现 0 次、已知上限和 400 仍有原语义、无需改写成功响应。39 个开放票里未见同一批端点的明确范围，归新 Issue 候选，#553 的 HTML 响应安全头是不同问题。

### E04 · 拒绝管理 API 返回的伪成功响应

**源码确认，P1 / S，风险低至中，模块为管理端 JSON 传输。** `web/src/lib/api.ts:93–120` 在 2xx 且响应为空、坏 JSON 时返回 `null as T`，JSON 标量和数组也可越过泛型断言；写操作随后还会打开 fresh 窗口。`web/src/lib/entities.ts:551,581–600` 的列表/详情/保存会直接读取 `.rows` 或 `.row`。`web/src/lib/api.test.ts:44–50,172–192` 覆盖非 JSON 错误响应及真实成功写后 fresh，尚无损坏的成功响应负例。

为既有管理端 JSON 对象契约拒绝 200 HTML、坏 JSON、空正文和无效外层形状，显式处理核实后的合法无内容调用，文件下载保持原传输路径。写后 fresh 只在符合成功传输契约时标记。验收以 HTML、坏 JSON、空、`null`／标量 5 类响应确认结构化协议错误，无下游 `TypeError`，无错误 fresh 标记；保留合法对象、约定的空响应、401 重定向、409 引用字段和 timeout。新 Issue 候选，先盘点明确允许空内容的端点，不重包既有成功对象。

### E05 · Landings 和 Domains 的关联计数失败可区分

**源码确认，P1 / S，风险低，模块为 Landings / Domains 关联读取。** `src/routes/admin.ts:275–289` 在关联计数成功时写入数字含 0，失败时静默保留省略字段；注释写作“维持 0”，实际没有统一写 0。`web/src/components/MantineEntityList.tsx:803–806` 对省略字段只给 `—`，无法诊断失败来源。紧邻的 Offers capacity 已用 `available/unavailable`（`src/routes/admin.ts:258–273`）。`src/lib/entities.ts:905–951` 有两条分块查询；`src/routes/admin.test.ts:1536` 验真实 Domain 关联计数。

对 `offer_count` 和 `campaigns_count` 使用可选可用性状态，保留现有数字字段和关联规则，主列表可用时继续返回行。用现有错误提示和重试消费该状态。两个端点各做 0、非零、关联查询故障、恢复 4 例，0 仅出现在计数成功，失败仍 200 且状态可判定，恢复后与准确计数一致；旧客户端仍可读数字和省略字段。新 Issue 候选，可与对应列表模块合批。#465 的落地页访问指标是另一范围。

### E06 · 把 Trends 的查询取消信号传到 fetch

**源码确认，P2 / S，风险低，模块为 Trends 报表读。** `web/src/lib/report.ts:113–125,226–244` 已声明 `signal`，但 `fetchTimeSeriesReportPage` 调 `apiFetch` 时未传；`web/src/pages/Trends.tsx:155–165` 未消费查询函数的 signal。Create Report 的较新分组路径 `web/src/pages/CreateReport.tsx:388–398` 与 `web/src/lib/report-pagination.test.ts:22` 已有传递例子，`web/src/lib/api.test.ts:51–67,114–169` 覆盖基础取消和超时。

首批只打通 Trends 的该路径，复用现有取消及超时行为。模拟 3 次替换日期/粒度/筛选，每次等待前一个请求已经发出，前 2 个浏览器请求取消、最终结果精确匹配第 3 个状态、取消不显示为失败。有其他活跃消费者时仍能完成其查询。此验收不推断已经发出的 Worker/AE 工作必然停止。与 #498、#141 同模块的性能增强候选，现有票聚焦指标及导航，未见同一传输断点。

### E07 · 对象列表 CSV 固定有指标的导出快照

**源码确认并待浏览器故障复现，P1 / M，风险中，模块为对象列表导出。** `web/src/components/MantineEntityList.tsx:668–695` 重新读取匹配对象目录，但指标单元格逐行用当前 render 捕获的 `statsQ`（`:750–797`），加载中或失败时会给 `—`。按钮 `:1222–1229` 未受指标状态约束，对象目录成功后仍调用 CSV 下载。`e2e/mantine-offers.spec.ts:218–245` 已验导出网络筛选，`e2e/csv-export-reliability.spec.ts:111–148` 和已关闭 [#536](https://github.com/isuyee88/keitaro-benchmark-cf/issues/536) 已覆盖字节限制及历史失败提示，证据不覆盖指标未就绪。生产是否有此类下载未采样。

值列含统计数据时，首批固定当前导出动作的筛选、日期和可见列，让匹配对象及指标在同一作用域就绪后再序列化；指标失败则不交付带误导性空数的 CSV。无指标列保持纯目录导出。验收 1 个 26 行两页固定 fixture，对比 26 个 ID 及数值列逐行一致；加入旧筛选慢响应、当前指标在途或 502、指标全部为合法零 3 类负向/对照。错误下载和历史 POST 都为 0 次，合法导出与历史字节一致。有相同查询结果时复用，不重算或改变成本规则。E01 是 C/O/L 同作用域复用的依赖；作为 #537 S2 的小范围数据验收补充，#536 无需重开。

### E08 · 保存错误保留可消费的字段路径

**源码确认，P2 / S，风险低，模块为对象编辑的验证契约。** `src/routes/admin.ts:106–113,699,754` 已发送结构化 `{path,message}`。`web/src/lib/api.ts:7–19,43–49,111–114` 仍在 `payload` 保留原字段并拼接字符串；`web/src/pages/EntityEditor.tsx:1662,2203–2205` 只消费总错误 `message`。`web/src/lib/api.test.ts:68–112` 已验字段拼接和无效字段项忽略。

给现有 `ApiError` 提供类型化的有效字段列表，先接一个高频对象编辑器，优先映射 2 个明确可编辑的键到字段提示，未知或跨字段问题仍进入总提示。验收发送两个不同路径、一个未知路径和一个服务端通用错误，已知字段各只出现自己的错误且原输入保留，未知问题保持可见；401/409 和普通错误行为维持既有契约。新 Issue 候选，与编辑器模块合批。已有服务器验证与原 payload 均可复用。

### E09 · 转化日志排序导出复用后端已计算的末页事实

**源码确认，P2 / S，风险低，模块为转化日志与导出。** `src/routes/conversions.ts:249–268` 已经以 `limit+1` 算出 `hasMore`，但只暴露 `next_before` / `next_before_id`。转化排序导出 `web/src/lib/log-export.ts:65–74` 仍用“少于 200 条才结束”，故末页恰好 200 条且未达内部上限时必然额外 GET；点击日志同函数 `:38–46` 已直接用 `hasMore`；列表 `web/src/pages/ConversionLog.tsx:200–206` 也早已有末页信息。`src/routes/conversions.test.ts:489–514` 验转化排序和偏移；`web/src/lib/log-export.test.ts:107–118` 验当前的短页终止。

让转化排序导出消费后端已给出的末页信息，可选 `has_more` 作为更明确的响应字段或保留兼容回退。默认游标及观察快照维持原样。接受 0、199、200、201、400 条固定数据，排序导出请求次数分别为 1、1、1、2、2（400 基线为 3），每个原始 ID 恰好一次；默认复合时间/ID 游标、观察快照、恰好 5000 行和字节裁剪继续按原契约。归 #494 同模块小改候选。已交付的跨页导出、服务端排序及 #536 限额修复不重复立项。

## 待用有账本的固定数据确认

### E10 · 财务报表说明原始成本与修正成本的适用范围

**待验证，P2 / S（口径复核及必要标注），风险中，模块为成本与报表。** `src/routes/report.ts:236–263,288–296` 在对象维度路径覆盖账本；时间序列 `:174–187`、Dashboard Summary `src/routes/stats.ts:101–116` 和多维报表 `src/routes/report.ts:387–410` 从原始 AE 成本出发，未调用该覆盖。`src/lib/cost-ledger.test.ts:76–114` 已验最新 run 每键一次及绝对覆盖，`src/routes/admin.test.ts:2073–2111` 验 Source 剔除及修正顺序。关闭的 [#135](https://github.com/isuyee88/keitaro-benchmark-cf/issues/135) 最新可见评论记录过账本维度集合与报表窗口的覆盖风险；勿把此处写成回写功能缺失或重开整票。#498 较早记录的图例与表头 `(confirmed)/(all)` 问题属于显示及指标标签，不能用于证明成本回写偏差。

先用同一日期、同一 Campaign/Source 的固定 fixture 验证 1 次非零回写、1 次无回写对照、1 次跨窗口对照，分别记录对象维度、Dashboard、Trends、Create Report/CSV 的 cost、profit、ROI 实际使用来源。若产品确认表面可并列展示但口径不同，优先补小范围可选的口径元数据及现有标题标注。验收 4 个表面及 CSV 各有明确口径，声明同口径的数值在约定精度内完全一致，已支持的账本每键只应用一次。把修正成本扩展到时间桶或跨粒度财务对账需要维度与窗口政策，另评估，本文不假设能简单全局叠加。仅在固定数据和语义确认后定是否立新票。

前三建议为 E01、E02、E03。E01 先修正在空列表中展示全局金额的决策风险。E02 已有稳定请求开销基线。E03 把未知异常和可操作的业务错误明确区分。交付以完整模块归并，保持关联读取、现有缓存及导出防护。


## F · Cloudflare 最佳实践（10项完整方案）


2026-11-29，基线 HEAD `8e7ab5b91d67a730af9889b7edc780103adb63d7`，与 `origin/main` `0fbbd3a8cf615a989217e2c2d89d0ade5298fda1` 的 tree 同为 `e7c017f026b3eb463da0a09b753394b7609ac28c`。协调器健康快照中的生产 Worker version 为 `b39a1fe9-edc8-45e2-b11c-8148f0a5b82d`，tag 为 `gh-598241db497ebefcfb821ee6b12af57cace40423`，时间为 2026-11-28T15:08:29.818057Z。本报告行号属于当前 tree，健康快照只证明当时的部署身份和健康。GitHub 查重采用 39 条开放 Issue 的本轮只读快照，历史关联与开放承接分别标明。Cloudflare Docs MCP 的 transport 失败由协调器记录，平台资料改从 Cloudflare 官方网页获取。

本轮只核对源码、项目质量/交付契约、Issue 正文及相关评论和平台文档。性能值、跨 colo 传播、真实 D1/DO/KV/AE 状态、限流基线、边缘缓存头和正式归因验收均为待执行项。S 指单处修复或少量诊断，M 指跨文件的本地故障矩阵或有限范围试验。生产变更按完整模块交付。CircleCI 当前无配置或运行证据，本计划复用本地阶段和既有发布记录。

| 编号 | 现状与证据等级 | 最小处理 | 量化验收 | 优先级 / 工作量 / Issue |
|---|---|---|---|---|
| F01 | **确认工具门槛落后。** [latency-probe-evidence.mjs](../ops/scripts/dev/latency-probe-evidence.mjs#L1-L4) 按 300ms 判定，[latency-probe.mjs](../ops/scripts/dev/latency-probe.mjs#L78-L95) 仅验 origin/path，接着用状态、首跳及按配置来源分组。Worker 已有阶段耗时和 cfg/cap 来源，[click.ts](../src/routes/click.ts#L1870-L1890)。 | 复用现有探针，明确报告契约版本及 200ms 阈值，加受控 fixture 的归因参数语义检查。分别呈现客户端、Worker、冷/热/未知和配置/容量回源。保留历史记录原口径。 | 本地 199.99ms 通过，200ms、错误 Location/归因、超时、网络错误、非 302 均失败。获准的实际流量验收按地区/colo、业务、冷/热各至少 200 个，先锁版本、网络/代理、连接复用、并发和写入预算。nearest-rank 客户端首跳 P95 严格小于 200ms，错误目标或归因数为 0，同时报 P50/P99、错误和样本分母。 | **P1 / S（探针）**。#443 主票；#453 引用旧证据和严格发布剩余项，沿原票跟踪。 |
| F02 | **确认 Host 策略有失败放行分支，线上适用性待验证。** [host-policy.ts](../src/lib/host-policy.ts#L210-L233) 在策略读抛错后构造 unmatched，绕开后续 gate/noindex。若请求进入 [app.ts](../src/app.ts#L125-L143) 的资产兜底，其拦截依赖有效策略，存在错发 SPA 的源码路径。正常路径保留 `run_worker_first`、显式资产绑定和 gate，[wrangler.jsonc](../wrangler.jsonc#L41-L49)、[host-policy.ts](../src/lib/host-policy.ts#L237-L280)。 | 先在真实本地 workerd 注入 Host 策略解析失败，区分已知受管跟踪域、管理域与未受管请求。让策略未知时的管理 HTML 有明确失败策略或可信的最后可用边界。保持服务入口原有鉴权、跳转与资产路由，复用现有资产导航测试。 | 自定义已知管理域、正常跟踪域、禁管理跟踪域 × HTML、指纹资产、robots、跟踪/API × 正常和读取失败。失败时管理壳误放行 0 次，正常 noindex/robots/HTTPS 与响应类型维持，跟踪/API 不增加 Host 策略 DB 读取。 | **P1 / M**。#553 对应管理 HTML 安全头；Host 策略故障路径确认本地表现后独立票，避免把两件事合并。 |
| F03 | **确认定向失效分类缺陷；另有待证传播范围。** [admin.ts](../src/routes/admin.ts#L906-L914) 先提交 D1，[admin.ts](../src/routes/admin.ts#L954-L969) 反查并失效后回 200。[live-config-cache.ts](../src/lib/live-config-cache.ts#L426-L486) 的两个依赖 reader 将异常转空。以 Offer 为例，Flow 分支出错、默认 Offer 分支返回 A 时，失效入口只收到 A，漏掉实际经 Flow 引用的 B。真实空集合也在 [live-config-cache.ts](../src/lib/live-config-cache.ts#L534-L538) 导致全局 bump。精准分支当前 [清空同 isolate 全部 memo、仅删除 KV 键](../src/lib/live-config-cache.ts#L405-L423)，而读先走 Cache API，旧读仍可能填回同键，[live-config-cache.ts](../src/lib/live-config-cache.ts#L262-L279)、[live-config-cache.ts](../src/lib/live-config-cache.ts#L315-L353)。配置的 isolate memo 2s、Cache API 60s、KV 条目默认 300s、版本 memo 5s，已有不可变内容哈希运行版本和修复链，见 [live-config-cache.ts](../src/lib/live-config-cache.ts#L85-L97)、[runtime-version-cache.ts](../src/lib/runtime-version-cache.ts#L1-L17)、[cron.ts](../src/cron.ts#L66-L88)。 | 短修把依赖查询分成成功空、成功有结果、查询不完整三种，空集合无动作，部分失败走已存在的可观测保守 fallback。传播另列实验，先比较复用现有 Flow 版本及 D1 权威修订与读侧有界校验；不能把本地 delete 或 KV bump 当成全球即时生效。 | 本地 A 默认/B Flow/C 无关三 Campaign，用单分支故障、真实空和直接/池/schema/default 引用覆盖；空集合 KV 和 memo 失效次数为 0，故障分支记录原因且不能被记为精准成功。传播实验覆盖两个以上受测 colo、多 isolate、冷/负命中后创建、旧并发填充、连续编辑、容量替代、修复和恢复，普通配置建议可见预算 30s、停用/安全违规 0 次、遗漏与误伤各 0；管理保存同会话读己之写。报各层时长和回源/点击，保守 fallback 单记。 | **P1 / M（首票）**。历史 #445 未出现在开放快照。新增一个查询分类/降级的缺陷候选；跨 colo 把传播与并发结果固化后另开设计/验收票，M 仅指试验。 |
| F04 | **待验证机会。** [flow-filter-runtime.ts](../src/lib/flow-filter-runtime.ts#L160-L236) 已注册三态判断与 AND/OR，[click.ts](../src/routes/click.ts#L170-L193) 已记录不可用原因，已有 Flow 选择、绑定和上限处理，[click.ts](../src/routes/click.ts#L917-L1084)、[offer-capacity.ts](../src/lib/offer-capacity.ts#L252-L278)。资源异常在直跳配置、配对候选、Offer 及 Landing 已有明确 503 分支，[click.ts](../src/routes/click.ts#L470-L497)、[#L1513](../src/routes/click.ts#L1513-L1524)、[#L1733](../src/routes/click.ts#L1733-L1785)。 | 先整理真实入口的资源故障/未知、无匹配、容量耗尽、绑定保留、有效替代为固定原因和结果。复用 DSL、选择实现和现有测试，先查缺例再补分支，日志用理由码。AE 与归因的观测分别依 F09、F07。 | 已注册 DSL 100% 真值覆盖（命中、未命中、缺失、非法、边界），AND/OR 三态及 IS_NOT 单验；禁用、不合格、容量耗尽目标分配 0；合格归一概率总和 1；无目标有显式结果且上限链无循环。种子覆盖权重边界；成功 302 最终 Offer、clickId 和 Campaign 关系核对一致。 | **P1 / M**。#108 只承接其原有路由变体，#500 只承接 Bot replay；筛选/重新分配先按跨模块质量任务复验，查明额外可复现缺陷后独立开票。 |
| F05 | **待测 D1 成本。** [live-click-config.ts](../src/lib/live-click-config.ts#L24-L38) 已用 D1 session + batch，查询包含运行版本和目标池核验。[hot-path-session.ts](../src/lib/hot-path-session.ts#L10-L26) 已区分 primary/replica，[offer-capacity-cache.ts](../src/lib/offer-capacity-cache.ts#L249-L286) 已按发起回源时刻判快照年龄。 | 先用低基数阶段统计量记录回源、查询耗时、rows_read 和返回行数，区分配置、容量、授权读；固定数据集验证常用查询后再决定是否调整索引或调用合并。保留禁用、隐私和最终投放的权威读。 | 每个被测路径 100% 能归到明确读类型并保存 SELECT 执行计划、耗时和读取量。固定配置完全预热、无写入时，**配置缓存** D1 回源为 0；安全、容量和归因另计。拟改索引须与原 SQL 结果/权限一致，记录具体前后差值，迁移经 expand-only。 | **P2 / M**。#443 关联热路；#486/#491 仅承接各自重复查询。其他查询若达成根因和实测阈值再单立成本票。 |
| F06 | **确认入口注释落后，任务健康统一展示为机会。** Cron 实际每分钟触发，[wrangler.jsonc](../wrangler.jsonc#L113-L116)。[cron.ts](../src/cron.ts#L1-L3) 开头仍以小时汇总概括；同文件 [#L21](../src/cron.ts#L21-L88) 每分钟包含归因/outbox/监控/发布修复，[#L157](../src/cron.ts#L157-L197) 才是第 7 分钟的小时任务。已有 rollup 结果和每日对账日志。 | 更新说明并复用既有维护读取、任务结果和日志。先统一一次观测中的 scheduledAt、开始/结束、empty/skipped/ok/error、积压及重试年龄。区分独立任务正常无工作与失败。 | 普通分钟、UTC 小时 07、UTC 每日 04:17 各测一次；每类被执行任务都有明确状态和非负耗时，故障注入有原因且已声明独立任务照常运行。查清 rollup 既有记录后才新增持久字段。Cron 触发器数保持 1。 | **P2 / S（说明及日志分类）**。维护展示与 #541 的通知信号有关，#530 模拟器范围不同；新增独立展示候选前先核对 Existing System Status。 |
| F07 | **确认设计留下短引用归因竞态，生产丢失率未测。** 这条链与隐私 click context 分开。生产配置选 short，[wrangler.jsonc](../wrangler.jsonc#L36)。[outbound-subid.ts](../src/lib/outbound-subid.ts#L19-L41) defer DO 写，失败后仍返回短引用，只在全局 ct3 模式走旧 token。DO 找不到返回 pending，[ClickContextShard.ts](../src/durable/ClickContextShard.ts#L127-L132)，postback 将读失败分为 503，但 pending 走 422，[postback.ts](../src/routes/postback.ts#L214-L233)。已有单测分别刻意保留短引用发出时的延迟写与容量失败，以及 lookup unavailable→503，见 [outbound-subid.test.ts](../src/lib/outbound-subid.test.ts#L53-L81)、[postback.test.ts](../src/routes/postback.test.ts#L885-L906)。合法入站转化、归因、outbox 同 D1 batch，[conversions.ts](../src/lib/conversions.ts#L395-L427)，后续异步投递已有重试。 | 优先用本地可控 DO 延迟/暂时故障复现，分别记录已返回 302、DO 提交、每次回调及 D1 事实。只在有复现和明确重试契约后设计 pending/retry 和永久失败的处置，保留失效、非法 ID 和旧 ct3 行为；用现有原子 D1 路径，不改 DO 身份/分片。对象热点/容量/过期报警只增加低基数遥测。 | 0ms、100ms、写延后至回调之后、写永久拒绝、读暂时故障、复用 clickId/并发 tid、最终 Offer 替代、过期前/边界/后全部有结果。以建议 120s 作为试验恢复期限，合法唯一回调与 D1 事实双向差集均为 0、重复新增 0、跨 Campaign/Offer 误关联 0；没有落 D1 不能 ack 200。同步记录 F01 首跳目标，日期窗口另按 #545 冻结。 | **P1 / M（故障证明和最小契约候选）**。#545 承接 7 天归因窗口，#542 承接广告平台回传；短引用在窗口内的短暂/持久失败是独立候选，复现后立票。 |
| F08 | **待验证机会。** 登录和 postback 已按来源限流，失败返回 429 + Retry-After 60，[auth.ts](../src/routes/auth.ts#L18-L27)、[postback.ts](../src/routes/postback.ts#L123-L138)。prod 配置分别为 10/60s、600/60s，[wrangler.jsonc](../wrangler.jsonc#L95-L107)。目前代码将 binding 调用异常交全局 handler，输入信任边界和真实限流率未测。 | 保留已有配额，按端点和结果记录 allow/limited/binding unavailable，验证生产 IP 来源契约以及已知网络共享出口。故障分类不能含原始 IP，敏感入口保持拒绝。 | 本地每端点可控 allow/deny/throw 三态各验 1 次；deny 100% 是 429 且每次有合法 Retry-After，绑定异常时业务写/登录签发为 0，原因可区分；云端仅复用授权观察窗口直方及分母，不能援引某 colo 的近似限制证明全局精确配额。 | **P2 / S**。开放快照无同项，先作为运行时观测子项；真实丢回调/误限流达到独立证据才另立票。 |
| F09 | **已有 AE 预算护栏和记录，待核对端到端披露及日志。** [ae.ts](../src/lib/ae.ts#L116-L132) 已记录预算拒收并保护跳转；[click-field-registry.ts](../shared/click-field-registry.ts#L10) 的 14 KiB 是项目软上限。[report.ts](../src/lib/report.ts#L1-L10) 说明当前 Analytics SQL binding 的自动加权与原生 SQL API 方言不同，[reconciliation.ts](../src/lib/reconciliation.ts#L15-L22) 已做 AE 与 rollup 差异检查。[request-log.ts](../src/lib/request-log.ts#L6-L23) 用路由模板，[admin-logs.ts](../src/lib/admin-logs.ts#L61-L74) 已脱敏出站 URL，但 Cron 还有原异常信息输出，[cron.ts](../src/cron.ts#L46-L54)。 | 先用目标运行面验证方言，不给已有自动加权再乘一次；补协议/展示对采样、跳过、投影延迟和窗口的分类。抽测应用自定义错误、Cron 和出站错误字段；保留平台脱敏 [wrangler.jsonc](../wrangler.jsonc#L9-L21)，将不安全的异常替换为稳定理由和关联 ID。 | 受控正常、投影截断、拒收、AE 查询故障、估计数据五类都有不同信号；错误日志合成敏感标记泄露 0 处，追踪链接/回传参数/原始 IP 未进入新统计。按当前边界验证临界/过界和不可表示值，用 D1 事实核精确转化，用 AE 核投影和估计。 | **P1 / M**。#546 主票，更新“完全无超限观测”的旧描述。若抽测证明原始异常传播敏感数据，才独立记日志缺陷。 |
| F10 | **已有发布核验，待验证证据误用。** [release-verification-profile.mjs](../ops/scripts/dev/release-verification-profile.mjs#L21-L33) 已区分 minimal smoke 与 strict-eight，[#L39](../ops/scripts/dev/release-verification-profile.mjs#L39-L91) 核对真实 D1/KV/AE/DO 和元数据，[#L126](../ops/scripts/dev/release-verification-profile.mjs#L126-L145) 核对部署及协议/健康。Preview 工具已有部署凭证和资源投影，[remote-preview-stage.mjs](../ops/scripts/dev/remote-preview-stage.mjs#L330-L405)。[health.ts](../src/routes/health.ts#L22-L36) 故意让 degraded 返回 HTTP 200；既有发布判据会拒绝该结果。 | 复用 profile 与收据，只对发现的身份欠缺补一条负例，集中明确本地 fixture、远端绑定、固定 Preview、生产验收各证明的行为。将健康标志、资源绑定身份与功能矩阵分别记录。 | 以旧候选、错绑定/版本、degraded 200、只有前端的远端域名模式、descriptor/产物哈希错位为五个负控，0 例进入相应关联的发布证据；同候选证据准确复用。生产只按本地受控发布和既有 policy 记录，CircleCI 无运行就保留无运行。 | **P2 / S（需要时补负例）**。持续由 #589 跟踪当前工具/交付边界，#453 留严格历史恢复范围；目前无独立发布缺陷。 |

建议先推进 F03 依赖不完整/空集合、F01 探针校正和 F07 归因故障证明。F03 可先改错误分类，跨位置方案须在独立试验后确定。F01 可先补真实测试门槛，性能达标仍由获准的首次正式基线决定。F07 先求可重复的链路结果，尤其区分暂时 pending、持久缺失、明确过期和外部回调未到。

官方依据（Cloudflare 官方网页实读，2026-11-29）

- [Workers Cache API 与 Tiered Cache](https://developers.cloudflare.com/workers/reference/how-the-cache-works/)、[KV 一致性和负查询](https://developers.cloudflare.com/kv/concepts/how-kv-works/)、[KV 读取 TTL 与默认值](https://developers.cloudflare.com/kv/api/read-key-value-pairs/)。Cache API 的 match/put/delete 仅作用于请求所在数据中心，且不支持 Tiered Cache；KV 可缓存负查询，其他位置可见性可能超过 60s，当前读取 `cacheTtl` 最少 30s，默认 60s。
- [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/binding/)、[D1 Global read replication](https://developers.cloudflare.com/d1/best-practices/read-replication/)、[Workers Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)。D1 session 的顺序一致受同一 session 或 bookmark 约束，不证明外部应用缓存已失效。绑定限流按 Cloudflare 地点生效，计数近似。
- [Workers Analytics Engine Limits](https://developers.cloudflare.com/analytics/analytics-engine/limits/)、[原生 AE SQL API](https://developers.cloudflare.com/analytics/analytics-engine/sql-api/)。平台当前 blob 总大小为每数据点 16 KB、index 96 字节，应区分仓库软件预算与平台上限，也应区分项目使用的 Analytics SQL binding 口径与原生 SQL API 的 `_sample_interval`。


## 证据与后续状态

原始专家报告、Issue快照、布局脚本/截图/几何和#539失败原件存于本工作树`.gstack/six-dimension-audit-20261129/`；该目录不提交，已在Issue内提供可读的关键数据和源码证据。GitHub写入回读及T3会话快照已记录在[交接登记](six-dimension-t3-handoffs-2026-11-29.md)；实时状态以GitHub及实际run回读为准。本文本身未执行或证明60项修复、完整preflight、生产发布或最终全盘验收。
