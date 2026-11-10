# 全仓审计与修复记录 · 2026-11-11

> 后续状态：用户已批准 R01–R18 建议实施。新 main 基线上的整合与验证正在独立工作树进行，范围与开放 Issue 依赖见 [全平台改进计划](platform-improvement-plan-2026-11-11.md)。下文结果保留为原分支审计证据，不代表新工作树的当前测试状态。

状态：**DONE_WITH_CONCERNS**。确定性修复已落地；当前工作树仍有未完成采集功能造成的类型/测试失败，不能发布。本文件是本次审计证据快照；后续排期与完成状态仍以 GitHub Issue/PR 为准。

## 1. 审计对象与边界

- 工作目录：`D:/suyee/affiliate/track`。
- 工作分支：`fix/161-163-object-edge`，起点 `7b573925`。
- 已用 `git ls-remote origin refs/heads/main` 核对远端 main：`b9d9dfd0def409a267841af09f2f10aef81654dd`。
- 两个提交树相差 **701 个文件、57,575 行新增、3,127 行删除**，这不是本次修改量。本地迁移至 0032，main 至 0045。
- 工作树在审计前已经包含大量未提交改动和新文件，涉及 Filters、AE/请求上下文、报表、文档、CI、Codex 工具。本次保留它们。开始前 tracked patch、status 和 358 项代码/测试清单位于 `.gstack/audit-2026-11-11/`；这个清单不是逐行审阅证明。
- 本轮采用 benchmark 测量、CEO 产品取舍评审、engineering 数据流与失败边界评审；执行模式是“有把握的修复，不确定的列出”，没有采用技能中通用的逐项等待批准流程。
- 深入检查关键链路：鉴权→点击/DO→配置→AE→报表→转化/归因→出站回传→导出，以及前端路由、筛选、日期、列表状态、CI、迁移、发布门禁。结合全量测试、文件检索与三路专项审查。没有声称逐行证明全部代码正确。
- 未部署、未应用迁移、未提交或推送、未清理已有临时/未跟踪文件。删除范围仅为已证实无引用的两个 Git 跟踪占位组件。浏览器使用本地服务和受控 fixture；没有将本地测量当作云端 T02 验收。

## 2. 已修复的确定问题

| 编号 | 问题及用户影响 | 修复位置与方式 | 验证 |
|---|---|---|---|
| F01 | CT3 畸形签名或空轮换密钥抛异常，使无效点击 token 变 500 | `src/lib/ct3.ts`：校验格式/签名长度/负载，安全解码，跳过未配置密钥，异常返回 null | malformed、正常/旧钥、过期、调用链回归 |
| F02 | JWT 非法 base64、null header/claims、非有限时间字段未安全拒绝 | `src/lib/jwt.ts`：结构及有限数值校验，解码/验签异常返回 null | 恶意输入与正常 JWT 回归 |
| F03 | 登录 JSON null 导致 500 | `src/routes/auth.ts`：只接受对象和合法字段，返回 400 | null/数组/标量/正常登录 |
| F04 | 自定义 conversion types 写入 KV 后静默读回默认值，别名及统计开关失效 | `src/lib/runtime-settings.ts`：数组按 `{items: ...}` 校验，保留自定义类型 | 真正写→读 round trip |
| F05 | 搜索 Referrer 中有关键词但提取为空；调用签名还导致 TS 错误 | `src/lib/dimensions.ts`：传递 Referrer、保留显式 keyword 优先级 | 修前失败，修后8/8；非搜索来源、坏URL、参数优先级 |
| F06 | iOS Edge 被识别为 Safari | `src/lib/dimensions.ts`：识别 `EdgiOS/`，保留 Edge/EdgA | UA 回归 |
| F07 | 双月日历右侧标题取前月补位日期，可能两侧同名 | `web/src/components/DateRange.tsx`：标题取 nextMonth(cursor) | render 回归 |
| F08 | 非法 URL 日期导致 RangeError 白屏，2月30日静默滚入3月 | `web/src/lib/calendar.ts`：有限数值及日历日期 round trip 校验 | 非法月份、日期、闰年、合法范围 |
| F09 | API 超时只覆盖响应头，响应体卡住时无限等待；外部取消信号被覆盖 | `web/src/lib/api.ts`：计时覆盖 body、转发 caller abort、清理 listener，正确合并 Headers | body延迟、caller abort、Headers 回归 |
| F10 | Create Report Refresh 重设相同 queryKey，不产生刷新请求 | `web/src/pages/CreateReport.tsx`：refetch 已应用查询；尚未创建禁用 | 浏览器连续刷新及草稿改变后仍刷新已应用查询 |
| F11 | ObjectList 模块缓存保留首次 URL/列偏好，SPA 返回丢失设置或搜索词 | `web/src/components/ObjectList.tsx`：移除模块缓存，每次挂载读取当前 URL/localStorage | SPA 导航回归，不依赖整页 reload |
| F12 | Dashboard 前期 KPI 查询包含本期；主 KPI 忽略 until 和活动；Recent Clicks 越出日期窗 | `src/routes/stats.ts`、`src/lib/report.ts` summary 函数、前端 stats/Dashboard：AE+D1 统一 `[since,until)`、活动参数绑定、完整缓存与 queryKey | 后端范围/活动/坏参数/缓存、前端请求参数回归 |
| F13 | expand-only 迁移守卫放过跨行、多空格、注释分隔 DROP 和 ALTER TABLE ... DROP | `ops/scripts/dev/expand-only-guard.mjs`：屏蔽 SQL 字面量/注释后跨行扫描，保留语句边界 | 新增15个隔离fixture；修前13失败，修后全通过；原5个用例保持通过 |
| F14 | production 的 DEV=false 仍满足 typeof boolean，启动时打印全路由 | `src/index.ts`：仅 DEV===true 执行 | 构建产物检查 |
| F15 | 过时文字称成本恒0、出站回传未实现、归因表尚未建、double4是平台采样权重 | `ae.ts`、attribution lib/route、IntegrationDetail、Logs；更正能力说明，不改变槽位或行为 | 对照现有 writer/reader/出站队列 |
| F16 | CI 探活宣称最长120秒，实际最多30×(10+4)秒 | `.github/workflows/ci.yml`：更正为30次、最坏约420秒 | 仅注释与错误信息，无流程改变 |
| F17 | Geo DBs 将未探测的 Bot Management 写成OK/realtime，误导可用性判断 | `web/src/pages/settings/GeoDbs.tsx`：显示 Not verified、更新时间— | 只修状态文案，不假设套餐权限 |
| F18 | 旧 placeholderRoute helper及两个占位组件已不在任何实际路由引用中 | 删除 `router.tsx` 的未使用helper与 `PlaceholderRoute.tsx`/`Placeholder.tsx` | 全仓代码引用检索、独立review、构建验证 |

F01–F04、F13 已经独立只读安全评审；未发现阻断问题。评审发现登录数组测试的 `it.each([])` 实际传了 undefined，已改对象测试行以真实覆盖数组。

第二轮独立review发现 F10 刷新后结果变少时未重置页码；已补修复及浏览器回归，避免第3页刷新后出现“51–10 of 10”。

## 3. 需要人工确认的事项

优先级是影响排序，不是未经批准的实施承诺。下列问题不应通过删除测试、填假数据、随意扩槽或同步整个 main 来掩盖。

| 编号 / 优先级 | 证据与影响 | 建议及需要决定的内容 | main 状态 |
|---|---|---|---|
| R01 / P1 | 当前工作基线远落后主线，混有多轮未完成改动 | 先保留完整快照，按修复/Filters/规划分类，在独立整合分支迁移到 main，逐项解决冲突；不能在共享脏目录直接 reset/rebase | 已核对远端 |
| R02 / P1 | `click-request-context.test.ts` 引用不存在模块；clicks测试要求未实现 requestContext；table-filters测试要求 metadata 存 blob14。现规划却分配 b14–18 给 Sub1–5 | 批准一个 versioned 字段注册表，约束 writer、reader、filter、export、文档一起改。保留10个Sub ID、至少5个独立筛选（Issue #276）。禁止为过测试把 b14 双重占用 | 当前未提交工作冲突 |
| R03 / P1 | `cache.ts`、各 config writer、`loadRuntimeSettings`：热路径只读KV但 offer/flow/campaign 1小时、landing 10分钟、settings 5分钟过期；无人刷新可404/302回退/采集开关恢复默认 | KV 配置应区分“持久发布快照”和“可丢失缓存”；决定版本、发布确认、缺失降级、修复重试。不能只把TTL加大当完成 | 仍存在；main新增独立LP版本路径不代表全部旧路径已解决 |
| R04 / P1 | `rollupQuery` LIMIT10000，`rollupHour` 无截断判定仍记ok；历史查询将成功小时视为完整 | 先确立“不完整不得标成功”，再决定分区/分页/覆盖重跑。用>10000组合数据验收，验证失败不会产生“完整”历史结果 | 仍存在 |
| R05 / P1 | `conversions.ts` 同tid更新click/campaign/offer；attribution UPSERT保留首次campaign/offer | 选择“归因不可变”或“允许修正并同步归因/报表”的契约；增加同tid更换click/offer的事务回归 | 仍存在 |
| R06 / P1 | 当前工作分支 `/report`、`/stats`、`/attribution` 无主线已有的 requireAdmin；本地 deploy缺主线合并门禁、E2E根目录枚举漏子目录 | 以已存在的 main 实现整合，保留其私有缓存和验收门禁；旧分支不得直接发布 | main已修，不能声称生产仍有此漏洞 |
| R07 / P2 | `UniqueShard` seen_*键含原始IP/UA且持久层未清理，内存LRU不等于存储过期 | 明确唯一性窗口、哈希策略、存储TTL/清理及容量；与访客/指纹方案一起定，避免行为改变导致UV跳变 | seen_*仍存在；main清理了其他visitor前缀 |
| R08 / P2 | postback入库后同步drain全局outbox，会等待其他转化重试；发送timeout可配置很长 | 响应与持久投递解耦，确定重试、延迟SLO、单次预算；已有Cron drain可复用 | 仍存在 |
| R09 / P2 | postback部分entity override缺边界类型验证，返回原始DB错误 | 先确认override能否改签名归因；再用统一schema和稳定错误码收口，避免零散修复 | 当前路径确认，未完整核对main |
| R10 / P2 | ObjectList导出后续页失败会退回当前页下载；5000行上限缺明确“部分导出”状态；CreateReport还有独立上限 | 决定“失败不下载”或“明确部分结果并列缺口”；大导出采用异步任务。不能将截断CSV标完整 | 当前路径确认 |
| R11 / P2 | `conversionsSummarySql` 把“所有类型include关闭”回退approved，可能违背设置意图 | 区分“未配置使用默认”与“明确全关闭得到0”，统一summary、report和导出口径 | 当前路径确认，业务语义待确认 |
| R12 / P2 | 搜索引擎hostname规则 Google/Yahoo/Yandex 过宽，类似 google.evil.example 可误命中 | 用经维护的域名规则与测试列表；显式se参数标为访客声明，不能变可信BOT依据 | 当前路径确认 |
| R13 / P2 | 全仓格式检查已有大量失败；夹杂临时抓取、scratch、新功能未收口文件 | 整合后确定统一行尾及格式基线，仅隔离确属生成物的目录。不要全仓format覆盖其他工作，也不删除旧scratch | 本地现状 |
| R14 / P2 | 日期预设Today实际为rolling24h，This month排除今天；月初1号产生since==until，summary严格校验返回400 | 先确认日历日/滚动窗口定义，再统一所有页面和服务端空窗语义；不得暗改指标时间范围 | 当前代码确认 |
| R15 / P2 | Dashboard活动、对象flow计数、EntityEditor关联选项只取前200条 | 统一分页选择器；flow数量由后端聚合，超过200条的场景必须验收 | 当前代码确认 |
| R16 / P2 | ClickLog排序模式refetch保留原until快照，新点击可能仍不显示 | 确认“刷新”重建快照并回第一页的产品契约；保持普通翻页使用稳定快照 | 当前代码确认 |
| R17 / P2 | 图表按返回数组下标对齐比较数据，缺失桶可能错位；全负利润的归一化可能失真 | 先加缺桶/全负数fixture，按时间键对齐及正负尺度处理。尚未完成可执行复现，不列作已修缺陷 | 静态风险候选 |
| R18 / P3 | FilterDialog逐键请求，CreateReport先拉最多20000组且请求取消未接通 | 基于真实数据量测请求数、取消和首次展示时延后决定防抖/分页/取消；不凭感觉承诺性能收益 | 待性能专项 |

## 4. 产品与工程评审结论

**产品目标：先做到可信的流量闭环。** 点击、转化、成本、筛选、导出、日期窗必须是同一口径。界面存在一个字段不等于后端采集并能查询；无数据、未采集、不支持和真实0必须分开。

对标 Keitaro 的验收单位建议从“页面/列数量”改为实际任务：创建流量→点击→分流/落地→转化回传→指定日期和活动复盘→导出同一结果。每条路径同时核对正常、无数据、失败、重复回传、跨日、分页、缓存和权限。

工程顺序：

1. **整合可靠基线。** 将本轮确定修复与已存在的主线安全/发布能力结合；先恢复 typecheck、完整测试和格式门禁。不能以当前工作树 build成功作为可发布依据。
2. **修复数据生命周期。** 决定 R03–R05，消除“配置保存但过期丢行为”“汇总截断但标完整”“同一转化两套归因”的风险。
3. **收口采集与筛选契约。** 按 Issue #276 和 traffic-intelligence-plan 审批结果建设注册表。每字段列 source、producer、存储槽/JSON路径、schemaVersion、reader、筛选运算符、缺失原因、保留期、权限、最大UTF-8字节数。
4. **性能按真实路径治理。** 保留入口gzip门禁，补页面实际加载总量/图表分包与API预算；点击热路径保持无需逐击写D1。云端确认T02，而不是用本地SPA TTFB代替。
5. **再扩展BOT能力。** 将代理风险、自动化证据与业务处置分开；落地页浏览器事件独立于302点击，避免双计数；先shadow观测误判率，再启用动作。之前方案中的Queue/R2/ClickHouse、AE新槽位与指纹采集仍需单独批准。

不建议本轮新增一个“总清理重构”或删除看似闲置脚本。两个旧占位组件已证实只有未调用helper相互引用，安全移除；旧对标截图、维护脚本和scratch没有足够删除证据，均保留。

## 5. 性能基准

gstack browse 两次启动超时；日志显示固定 BROWSE_PORT 占用/欢迎页导航超时，未改全局配置或杀死已有浏览器。采用已安装 Playwright 作为等效测量工具。

环境：Windows、headless Chromium、1440×1000、en-US、Asia/Shanghai；`dist/client`真实构建页面，loopback静态HTTP、无压缩、禁止缓存，每页3个新浏览器context；API为空数据fixture。数据用于页面加载/资源数量比较，**不是生产网络、Worker、AE/D1性能或点击T02结论**。没有测真实用户INP，也没有测大表数据压力。

首轮结果（三次中位数）：

| 页面 | TTFB ms | FCP ms | LCP ms | 资源传输字节 | 子资源数 |
|---|---:|---:|---:|---:|---:|
| Login | 1.7 | 116 | 116 | 437427 | 3 |
| Dashboard | 1.0 | 72 | 136 | 861524 | 21 |
| Clicks log | 1.3 | 96 | 176 | 477675 | 15 |
| Conversions log | 0.9 | 68 | 116 | 477007 | 14 |
| Create report | 0.9 | 72 | 124 | 486124 | 16 |
| Campaigns | 0.9 | 68 | 128 | 492388 | 18 |

首轮18次页面无pageerror。Dashboard资源数包含图表分包；入口gzip=120.89 KiB，预算128 KiB，图表gzip=110.33 KiB。这里按check-bundle脚本使用1024换算，不能与Vite十进制kB输出直接混用。

修复后结果（三次中位数）：

| 页面 | TTFB ms | FCP ms | LCP ms | 资源传输字节 | 子资源数 |
|---|---:|---:|---:|---:|---:|
| Login | 1.6 | 112 | 112 | 437654 | 3 |
| Dashboard | 1.2 | 80 | 152 | 862082 | 21 |
| Clicks log | 0.8 | 72 | 128 | 478047 | 15 |
| Conversions log | 1.0 | 84 | 136 | 477379 | 14 |
| Create report | 1.0 | 88 | 156 | 486453 | 16 |
| Campaigns | 1.3 | 80 | 176 | 492737 | 18 |

修复后18次仍无pageerror；最大CLS中位数0.00319，子资源数未增加。各页面LCP中位数变化为-48至+48ms；样本少且本地后台任务并行，不能据此宣称加速或确定性能回归。可确定的是请求数稳定、资源体积仅小幅增加、入口包体仍在门禁内。性能后续重点是Dashboard图表分包、真实大表和云端链路，而非优化loopback的1ms TTFB。

基准脚本、原始每次测量和截图：`.gstack/audit-2026-11-11/benchmark.mjs`、`benchmark-before.json`、`benchmark-after.json`。

## 6. 验证记录

开始前：build通过；Vitest 781测试、778通过、3个断言失败，另有1个文件无法导入（总计4个失败文件）；typecheck失败；ESLint无error但有warning，Prettier报告178文件问题。

已完成专项：

- 生产依赖 `npm audit --omit=dev`：本次查询返回0个已知漏洞，不能据此证明整个应用安全。
- `npm run check:codex`：配置检查通过。
- `npm run test:codex`：28/28通过。
- 迁移守卫原有/新增及issue工具测试：Node runner 17/17通过（原守卫文件内部另有5个fixture断言）。
- 安全修复已独立review；字段槽位冲突没有通过实现未经批准的架构来消除。

最终主要验证：

| 检查 | 结果 | 实际含义 |
|---|---|---|
| 全量Vitest | 818测试，816通过、2断言失败；另1个测试文件导入失败 | 剩3个失败文件均为 R02：missing click-request-context、blob14 metadata filter、ClickDetailRow.requestContext。没有跳过或删除测试 |
| 全量Playwright | 231例中229通过、2失败，约236秒，无自动重试 | 日期/列表/报表等以本地Vite dev+fixture验证；首次失败为StrictMode页码及Logs旧文案断言 |
| 修复后浏览器重测 | 相关5/5通过；新增audit文件3/3通过 | 两处首次失败已绿；Dashboard9请求边界、SPA偏好、刷新均覆盖。未虚称最终全量重新执行 |
| typecheck | 后端失败2项，前端单独通过 | 缺失请求上下文模块、ClickDetailRow.requestContext；都是R02未完成契约 |
| build / bundle | 通过；入口gzip120.99 KiB / 128 KiB | 比初始120.89 KiB增加0.10 KiB。构建不执行类型检查，不能抵消typecheck失败 |
| production DEV | 构建产物搜索无showRoutes | 验证F14生产分支已被去除 |
| ESLint | 0 errors、39 warnings | 既有正则/unused等警告保留；本轮临时测量脚本的浏览器全局声明已修正，无新lint error |
| Prettier全仓 | 157个文件仍不符格式 | 初始178；包含既有行尾/临时文件问题，不对共享工作树做批量重排 |
| git diff --check | 通过 | 未发现空白错误；Git有既有LF/CRLF转换提示 |

抽查 `src/lib/cache.ts`、`e2e/a11y.spec.ts`、`web/src/router.tsx` 的初始Prettier差异均只是CRLF→LF；因此不能把178个格式失败都当业务代码错误。完整格式与ESLint结果见同目录最终日志。

本次没有执行云端staging发布、真实支付/回传、远程迁移、云端T02或全量覆盖率检查，因此不声称通过生产验收或80%全仓覆盖率。

最后追加的刷新缩页回归：先用60条翻到第3页，再刷新到10条；修复前复现“51–10 of 10”，补setPage(0)后1/1通过，并继续验证未应用的草稿分组不会改变刷新目标。

## 7. 复查入口

- 本轮原始证据：`.gstack/audit-2026-11-11/`，包含初始status/patch、Vitest JSON、完整及定向E2E JSON、build/bundle/typecheck/lint日志、浏览器逐次测量和截图。
- 新增应纳入后续交付的测试：`e2e/audit-frontend.spec.ts`、`ops/scripts/dev/expand-only-guard-tokenization.test.mjs`、`web/src/lib/api.test.ts`、`web/src/lib/date-range-render.test.ts`、`web/src/lib/stats.test.ts`。它们目前与所有其他改动一样尚未提交。
- 采集/AE规划仍参考 `docs/traffic-intelligence-plan.md`、`docs/ae-json-capacity-assessment.md` 和 Issue #276；本次未实现这些文档中的新存储架构。
- 建议人工先审 R01/R02 确定整合基线和字段契约，再定 R03–R05 数据生命周期方案。其他新增功能不应抢在这几项前面。
