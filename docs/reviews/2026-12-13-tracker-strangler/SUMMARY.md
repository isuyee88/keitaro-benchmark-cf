# Tracker 全项目重构：交叉核验首轮评审

核对日期：2026-12-13（Asia/Shanghai）。Tracker 基线：`4958223dd0cf8c25964791527150d09ebd23e238`（本地记录的 `origin/main`，未将其等同线上）；口径：源码、官方原始资料、协作仓本地清单；线上样本量 `n=0`，未区分冷热，不作性能及部署验收。旧计划、平台截图和历史 PR 勾选均是待复核线索；与不同来源冲突不等于已证明造假。

| 级别 | 交叉核验结果 | 处置 |
| --- | --- | --- |
| P0 发布 | [渐进部署工具](../../../ops/scripts/dev/cf-gradual-deploy.mjs#L82-L122) 有 `evaluateCanaryReadiness`，但 CLI 的 `--apply` 直接执行，不使用评估结果。评估本身还放过等于上限/下限及部分非有限值。另有 [自动部署](../../../.github/workflows/deploy.yml#L173) 硬编码 `--bypass`，不是严格版本证据。 | 先做 CLI 无云端副作用的负对照，随后把唯一放量入口纳入现有发布锁、exact-main、D1/DO/capture 和已部署版本回读；修复前不通过 helper 放量，更不拿 dry-run 当上线。 |
| P0 点击 | [目标蓝图](../../superpowers/specs/2026-12-12-next-gen-tracker-design.md#L5) 禁止覆盖现役 v1 资源，而[同文件资源表](../../superpowers/specs/2026-12-12-next-gen-tracker-design.md#L54-L63) 仍列复用方案。[Strangler 决策](../../superpowers/specs/2026-12-12-tracker-v2-strangler-architecture.md#L12-L27) 保留权威单写，回传同步原子落库、队列只派发，与蓝图的队列入账不同。且[点击路径](../../../src/routes/click.ts#L550-L568) 存在 `d1-live-config` 等待读取分支；独立纯内核不等于全 HTTP 请求零同步回源。 | 采用已批准的单账本方案。按当前/候选版本和实际点击路径证明同步 D1、AE 及冷启动分布，不将旧探针的热样本外推。 |
| P1 组件 | [旧计划](../../superpowers/plans/2026-12-12-next-gen-evolution-execution-plan.md#L99-L111) 声称 Agents `0.36.0`、EmDash `1.7.1` 已合入并另列部署待办。然而协作仓本地 `origin/main`（`b857ae3`）的 [Agent manifest](<D:/suyee/cloudflare/cf-agent/agent-feishu-hub/package.json#L24>) 声明 `^0.28.1`，本地 [lockfile](<D:/suyee/cloudflare/cf-agent/agent-feishu-hub/package-lock.json#L2179-L2181>) 解析 `0.28.1`；同一 Git 基线中的 `emdash/sites/dongtaiworkers/package.json:29` 声明 `^1.3.1`。独立内容站仓本地 `3caf379` 的 [LiveAndLetsFly](<D:/suyee/cloudflare/multi-emdash/sites/liveandletsfly/package.json#L20-L22>) 和 [ShopAtHouse](<D:/suyee/cloudflare/multi-emdash/sites/shopathouse/package.json#L20-L22>) 声明 `^1.3.0`；本地 refs 可能落后，范围也不等于锁定版本。 | [Agents](https://registry.npmjs.org/agents/latest) 与 [EmDash](https://registry.npmjs.org/emdash/latest) registry `latest` 分别为 `0.36.0` 和 `1.7.1`，不证明任何项目已安装或部署。逐服务核对远端主线、锁文件、部署 provenance、迁移台账，再判定升级差额。 |
| P1 CI | [根契约 §9](../../../AGENTS.md) 仍说 CI 不运行 E2E，但 [CI 源码](../../../.github/workflows/ci.yml#L148-L204) 已声明运行 core 四分片；[汇总](../../../.github/workflows/ci.yml#L351) 将其列为非阻塞，peripheral 不在该作业中。 | 不推断某次 CI 确实执行或通过；读取具体 run 的 job 结论与报告，UI 模块仍跑本地真实旅程。 |
| P1 证据 | [历史计划](../../superpowers/plans/2026-12-12-next-gen-evolution-execution-plan.md#L117-L129) 同时保留已被明确更正的 Flagship PASS 和再次引用它的 C1 勾选。没有独立线上观察时，两者均不能作为当前基线。 | 同时回读部署 ID、控制面 JSON flag、候选分组实际求值和不可伪装的失败负对照。只有响应头没有控制面来源，不足以证明接管。 |

### 组件版本：远端 Git 对本地快照的纠正

上表的版本差异只描述核对当时的本地快照。`git ls-remote` + `git fetch` 双证确认：协作仓 [远端 main `b71a5a81`](https://github.com/isuyee88/affiliate-cloudflare-stack/tree/b71a5a81ee97821e438e8db188d93d1d34af0b1b) 的 Agent manifest 已声明 `^0.36.0`、锁文件解析 `0.36.0`，Code Mode manifest 为 `^0.5.7`，Dongtaiworkers manifest 为 `emdash ^1.7.1`（adapter 声明 `^1.3.1` 不是它的实际解析版本）。[独立两站仓 `cc53090d`](https://github.com/isuyee88/multi-emdash/tree/cc53090d9f6eb1fd9fc9d76a1799bcb4d2a8abc0) 的两个 manifest 仍声明 `^1.3.0`，待核各站锁文件。进一步解析三个远端 Git 锁文件的 `packages`：Dongtaiworkers 的 EmDash 与 adapter 仍锁在 `1.3.1`，其中 EmDash manifest 和锁文件不一致；LiveAndLetsFly 与 ShopAtHouse 两项均锁在 `1.4.0`。旧记录不能整体判假：Agent Hub 远端源码和锁吻合，三个内容站均未核实部署版本或迁移台账。Tracker 远端主线随后回读为 `f507d8bc`，与此评审源码基线之间仅改变旧历史进度文档，不影响上述源码定位。

## 专项审查：前端、分发、缓存

补充本地复核：直接调用 [灰度求值器](../../../ops/scripts/dev/cf-gradual-deploy.mjs#L82-L95)（未启动部署 CLI）时，合法值、三个阈值分别相等的一组值、以及 `NaN / Infinity / -1` 的一组值均返回 `pass=true`。这独立于 CLI 没有接上求值器的问题：修正单元判据和接线必须分别验证。

### 前端：已经有主题适配层，不能把“双轨”归结为没装好框架

- [认证页外壳](../../../web/src/components/AuthenticatedLayout.tsx#L10-L23) 已经共享 Provider 和 AppShell。[Provider](../../../web/src/components/TcMantineProvider.tsx#L39-L89) 已接一部分 `--tc-*` token，但只统一了部分颜色和默认值：一侧是 [原生 `.tc-btn` 高度、边框、动效和动作色](../../../web/src/styles.css#L298-L365)，另一侧是 [Mantine Button 的默认尺寸与圆角](../../../web/src/lib/mantine-theme.ts#L33) 及 [实体列表自己的 variant/size](../../../web/src/components/MantineEntityList.tsx#L2090-L2134)。例如编辑页 [关闭与提交](../../../web/src/pages/EntityEditor.tsx#L2311-L2342)、[自定义报告](../../../web/src/pages/CreateReport.tsx#L695-L727)、[趋势工具栏](../../../web/src/pages/Trends.tsx#L446-L452) 仍直接使用原生样式。此证据证明组件与表现有多套入口；尚未取得浏览器截图矩阵，不外推为每一页视觉都坏。
- 建议保留 Mantine，复用现有主题桥与外壳。先收敛业务动作语义（主、次、危险、图标、切换），和布局语义（标题/工具栏、工作区、表单/抽屉、状态区）；每个主题值只在 token 源维护，页面不自己决定颜色或按钮高度。供迁移的薄适配最终删除，导航和真实链接仍用链接语义，其余原生按钮不需要一刀切禁用。
- 样板选四类场景：联盟/流量实体列表→编辑抽屉、Campaign/Flow、报告/趋势工具栏、告警确认。先用现有浏览器栈冻结深浅色、桌面/移动、键盘、加载/空白/错误/禁止/待确认、保存重开，再逐页替换。参考 [Mantine Styles API](https://mantine.dev/styles/styles-api/)、[W3C WCAG 2.2](https://www.w3.org/TR/WCAG22/)、[Storybook 开源源码](https://github.com/storybookjs/storybook) 的组件状态目录做法，优先现有 Playwright，不为工具另建第二套真源。shadcn/Radix 等换栈选项只有在样板对照证明明显降低成本或真实体验改善时才重开评估，不能与 Mantine 长期并存。

### 路由：过滤算子已有共享，分发编排才是主要双轨

- [原路径](../../../src/lib/click-legacy-snapshots.ts#L112-L151) 和 [纯内核](../../../src/core/click-kernel/evaluator.ts#L60-L75) 均调用 `evaluateFlowFilters`。不能说过滤引擎全是两份。不同点在输入依赖和候选选择：[点击入口](../../../src/routes/click.ts#L1450-L1546) 优先尝试金丝雀、命中即提前返回；原路径才加载 `limit_clicks` 计数并区分 OR、IS_NOT 和不可用条件。金丝雀调用未填充该计数依赖，命中处理返回 `capReservationId: null`；这是源码显示的需要优先复现的**语义差异风险**，不据此断言线上已超限。一处另需检验：[内核适配器](../../../src/lib/click-kernel-canary.ts#L203-L214) 将内核输出映射回已有 Flow 对象，不能把它当作最终投放完整迁移。
- 建议用一个可解释的确定性决策入口：归一化 → 候选排序/过滤 → 仅真实点击原子预留/回退 → 最终投递与归因。模拟器/影子读取同一决策，外部 I/O 通过不同端口或禁止副作用，`unavailable` 不当成 `no_match`。对照样本覆盖显式 Flow、强制/普通/默认流、OR 与 IS_NOT、计数缺失、权重和绑定、paired/independent 的兼容输入，比较最终 Offer、caps、reason 与副作用次数，不只比 Flow ID。不为此引入通用规则平台；参考 Keitaro 行为标准，保留现有业务语义。

### 缓存：存储访问、读策略和一致性是三件事

**新增可复现反例（本地，`4958223d`，单一 L0 key）**：[TieredCache](../../../src/lib/tiered-cache.ts#L89-L129) 的旧 SWR loader 完成后无条件调用 `set`。固定时钟和手动控制 Promise：进入 SWR 后推送 `rev2`，回读确认为 `rev2`；再放行早先启动的 `rev1` 刷新，下一次回读降回 `rev1`。这证明通用读口缺少进程内写入栅栏，不证明 Landing 或其它调用方的线上请求一定可触发旧版本复活。

**最小修正设计**：用已有 pending flight 的身份作为栅栏；`set`/精准失效/全量失效解绑受影响的 flight，旧请求可结束但不得缓存回填或清除较新的 pending。精准失效同时检查缓存条目和冷加载 pending，不新增无限增长的代次表。L0 栅栏不替代跨 isolate 的发布 revision。先通过旧刷新覆盖、失效后冷读不借旧 flight、旧任务结束不清掉新 flight 三个定序测试，再迁消费者。

- [CachedReader](../../../src/lib/read-cached.ts#L49-L75) 的抽象真实存在；本基线生产源码搜索 `new CachedReader` 只查到 [Landing HTML](../../../src/lib/live-config-cache.ts#L139-L169) 实例，同一文件 live-config 内容、epoch、刷新队列仍有自身 Map，[Offer capacity](../../../src/lib/offer-capacity-cache.ts#L90-L124) 也自管 memo 和并发。已有 [SWR 契约](../../../src/lib/cache-swr-contract.test.ts) 能证明被测行为，不证明所有消费者走同一读口，也不证明跨地区写入生效。
- 建议把读策略放现有基础设施边界：统一结果区分 fresh/stale/miss、刷新与代次守卫，策略按用途声明；先落写端提交 revision 与定向失效的往返契约，再迁 live-config，最后迁容量边缘提示。公共内容可以有限 SWR，停用/隐私/权限/硬容量不由旧缓存授权。D1 是配置事实源，KV/Cache API 是可重建投影；官方 [Workers KV 一致性](https://developers.cloudflare.com/kv/concepts/how-kv-works/) 明确跨地区旧读与未命中都可被缓存，故不能把版本键/TTL 当成全球即时撤销。硬一致只交给已验证的权威端口。

## 本地完整基线的未通过项

`4958223d`、2026-12-13 Asia/Shanghai，Windows 隔离 TEMP/TMP，本地 490 个文件；不是生产性能抽样。D1 初始化报内部错误的套件为 [alarm-rules-store](../../../src/lib/alarm-rules-store.test.ts)、[conversion-history-workerd](../../../src/lib/conversion-history-workerd.test.ts)、[offer-capacity-d1](../../../src/lib/offer-capacity-d1.test.ts)、[assets-navigation](../../../src/routes/assets-navigation.test.ts)、[click-offer-values-workerd](../../../src/routes/click-offer-values-workerd.test.ts)。[click-attribution-workerd](../../../src/lib/click-attribution-workerd.test.ts) 和 [click-context-workerd](../../../src/lib/click-context-workerd.test.ts) 的 7 项测试失败；QA 段未由该全量命令执行。短路径对照也未恢复基线；未证实进一步根因，不将失败笼统归为应用或操作系统缺陷。

### 渐进发布的互操作约束

- [现有本地发布器](../../../ops/scripts/dev/local-deploy.mjs#L185-L236) 持有 Git common-dir 锁并验证生产快照、D1/DO/capture、单次上传和恢复路径。其当前收据模型由 [activeDeployment](../../../ops/scripts/ci/release-record.mjs#L8-L39) 明确要求恰好一个 100% 活跃版本；[对应测试](../../../ops/scripts/ci/release-record.test.mjs#L95-L112) 验证会拒绝 split。
- [另一个早期 TTL 工具](../../../ops/scripts/dev/versions-progressive.mjs#L84-L149) 有真实 Wrangler 写入路径，与新灰度预览曾并存；需要为它的旧配置变体和 rollout / promote / rollback 引用做兼容盘点。
- 所以本轮将新工具改成严格 preview-only，没有把部分流量部署偷接入本地发布器。要实施受控灰度，必须先给 release record 定义独立、有限时的渐进状态：标明 stable/candidate/deployment identity、实际 percentage、capture 规则、候选与对照窗口、Reader floor、恢复责任；永久活跃单版本 100% 不变量仍保留。把 split 输出塞进当前单版本函数会被正确拒绝，切忌删除守卫解决不兼容。

## 一手对标

- [Cloudflare DO 渐进部署](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/with-durable-objects/)：生命周期变更不能按普通版本切流，且不能回滚到迁移前版本；[版本亲和与静态资产](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/version-affinity/)：管理台验证旧 HTML 与散列资源交错，不能只测 API。
- [Google SRE 金丝雀发布](https://sre.google/workbook/canarying-releases/)：以候选/对照同期比较、分版本分组观测，以及证据不足不晋级为发布准则。
- [OpenFeature 规范](https://openfeature.dev/specification/sections/flag-evaluation/#14-detailed-flag-evaluation)：用求值详情区分正常值与默认值，不用值相同推断来源。
- [Keitaro Flows](https://docs.keitaro.io/en/campaigns-and-streams/streams.html)：以强制/普通/默认流、优先级、过滤、权重、访客绑定、批量编辑、导入导出、模拟等作为行为对照；文档不提供可直接采用的性能成绩。

实施顺序、模块责任和本轮回写见[全项目实施计划](../../superpowers/plans/2026-12-13-tracker-strangler-program.md)。
