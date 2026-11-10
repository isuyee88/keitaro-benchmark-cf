# 审计修复实施与验证记录

> 2026-11-11，Asia/Shanghai。本文记录新 main 基线上的实施；[原审计](repository-audit-2026-11-11.md) 保留原分支的历史失败证据。[全平台计划](platform-improvement-plan-2026-11-11.md) 负责范围、依赖和后续验收。基础修复、独立复审及锁定依赖下的本地验证已完成；发布与真实浏览器验收由 Issue #277 跟踪，最终状态以该 Issue 的精确版本证据为准。R02/#276 的转化上下文关联等明确缺口保持开放，不能以本地结果代替生产放行。

## 工作范围与保护

用户批准 R01–R18 建议后，在独立工作树、分支 `codex/audit-remediation` 实施。基线为 `b9d9dfd0def409a267841af09f2f10aef81654dd`。原工作树保留，快照为 `1958241f8818327d558a79f09dfe52efc24e1757`。不将旧分支代码直接覆盖 main 的权限、Flow v2、Click API 或发布门禁。

## R01–R18 实施表

| 项目 | 本地实现 | 限制与验收重点 |
| --- | --- | --- |
| R01 基线 | 独立工作树整合、逐项解决冲突，保留原树和快照 | 尚未生产发布；最终以完整验证和独立评审为准 |
| R02 字段契约 | `shared/click-field-registry.ts`、统一过滤 AST；十槽采集、前五槽点击过滤；b19/b20 读写、IP 完整显示 | 转化上下文关联尚未完成，#276 保持部分完成；具体存储见下表 |
| R03 配置持久性 | 运行时快照不自然过期；统一 Cron 有界修复；D1 投影比对修复已有旧值 | KV 最终一致；Flow 保留发布租约，不能承诺跨地域瞬时生效 |
| R04 汇总完整性 | 饱和窗口递归时间拆分，完整 tuple 合并；同一 D1 batch 删除旧小时、写入全量结果并提交成功标记 | 最多 31 次 AE 查询、最小 1 秒；整批超时/后续写入失败回滚旧数据，失败小时不认证为完整 |
| R05 归因一致性 | 点击/对象身份不可变，合法金额/状态可更新；转化、归因、outbox 同一 D1 batch | 冲突 409；并发和异常以真实 SQLite 回归验证 |
| R06 权限与门禁 | 保留 main 管理员鉴权、私有响应、exact-HEAD 与 Preview 发布验证 | 不以本地测试代替云端验收；多用户资源权限仍见 #70 |
| R07 UV 存储 | 原始 IP/UA 键改为规范 tuple 摘要；记录固定过期时间、惰性旧键迁移和有界清理 | 保持既有 campaign UV 口径，不新增硬件身份或全局 UV |
| R08 回调时延 | 仅当前转化进入有界 `waitUntil` 尝试，Cron 保留持久重试；租约默认用 DB 时钟 | 入站确认不等于出站投递成功；#267 仍需云端正常门禁 |
| R09 输入与错误 | postback override 类型/长度/控制字符验证，禁止改已签署归因，错误不回传 DB 内容 | 出站 SSRF 既有保护继续保留 |
| R10 导出 | 后续页失败不下载部分文件；超上限显式失败；报告部分状态阻止导出 | 点击/转化当前页导出必须明确范围；大规模异步导出属后续阶段 |
| R11 统计开关 | 明确全部关闭产生 0，只有无配置时使用默认值 | report/summary/导出口径回归 |
| R12 搜索来源 | 精确 hostname 规则与关键词提取，修正 iOS Edge | UA/Referrer/显式搜索参数可被伪造，不作为单独强 BOT 证据 |
| R13 格式与验证 | 由各负责人格式化所改文件，保留已有临时材料 | 最终 lint/typecheck/unit/ops/build/browser 分别记录 |
| R14 日期 | Today 按 UTC+8 日界；本月含当前时刻；非法日期安全拒绝 | 图表沿现有 API UTC bucket 填充；可配置时区/DST 是 #232，不算已完成 |
| R15 完整选择器 | 分页取全实体选项，Flow 计数不再只数第一页；失败显示未知 | 大数据量任务仍需性能基准；不伪造 0 |
| R16 刷新快照 | 点击刷新建立新上界并回首页，普通翻页保持上界 | 覆盖新点击与排序场景 |
| R17 图表 | 保留负利润，按时间键补桶/比较 | 不以数组位置关联稀疏数据 |
| R18 请求控制 | 防抖、取消传播、分页无进展保护 | 不以减少请求数推断未经实测的云端提速 |

## 当前数据在哪里

业务配置在 D1，运行时读取发布到 KV 的快照。点击统计投影写 AE；UV/visitor 相关运行时状态在既有 Durable Objects。转化事实、归因读模型、出站 outbox 在 D1。当前没有完整点击原始事件归档，没有浏览器硬件画像库；文档里的 R2/Queue/精确查询层仍是方案。

| AE 位置 | 本轮写入内容 | 来源与生产者 | 读取/使用 |
| --- | --- | --- | --- |
| index1 | campaignId 原值 | 点击路由确定的 Campaign | AE 查询作用域；不改成摘要 |
| b1–5 | clickId、offerId、flowId、landingId、sourceId | `src/routes/click.ts` 的现有路由执行结果 | clicks、report、rollup；关联身份保持原值 |
| b6–10 | country、device、os、browser、isBot | 现有维度提取/路由判定 | 点击列、旧过滤/分组；不代表新风险引擎 |
| b11–13 | referrer、ISO 时间、legacy subId | 现有采集与兼容参数解析 | 旧读模型；b13 不推断为 Sub1 |
| b14–18 | Sub ID 1–5 | 共享 click-input 解析后的十槽数组 | 点击日志服务端组合过滤、列与导出 |
| b19 | 有界网络 JSON | `extractClickRequestContext` 从请求头与 `request.cf` 投影 | `clicks.ts` 解析，过滤白名单、日志列和导出 |
| b20 | 十槽、各槽状态、超限字段、UA/搜索等上下文 | 同一解析结果和点击维度，经 `boundedJson` | 点击详情/导出；Sub6–10 尚不独立筛选 |
| d1–4 | isUnique、cost、revenue、历史常量1 | 现有 UV/成本执行器 | 历史统计；d4 不等于平台采样权重 |
| d5–7 | 预留0 | 兼容原规划 | 不抢占旧成本/转化扩展语义 |
| d8 | schema version = 2 | AE writer | 新旧数据识别 |
| d9–20 | 未启用 | 无 | 不得把规划中的 BOT 得分当已有值 |

所有点击 AE 写入口经同一 `writeClickDataPoint`。物理槽位不是业务属性数量：b19/b20 可容纳多个属性，但没有因此获得任意 JSON 过滤、UPDATE 或精确明细能力。

### 网络字段、空值与可信度

| 字段组 | 实际来源 | 当前边界 |
| --- | --- | --- |
| IP | `CF-Connecting-IP` | 完整字符串显示/导出；受 Cloudflare 请求拓扑约束，不拿任意客户端头当已核实身份 |
| ASN / AS organization / colo | `request.cf` | AS 组织不是零售 ISP；colo 是处理请求的节点，不是“最近节点”承诺 |
| 国家/洲/地区/城市/邮编/metro/timezone | `request.cf` 可用项 | IP 地理时区不是设备真实时区；缺失不造默认值 |
| HTTP/TLS/RTT | 协议、cipher、TLS 片段哈希、Hello 长度、TCP/QUIC RTT 等可用项 | 不在 Worker 重建标准 JA3/JA4；片段不等于完整 ClientHello |
| CF BOT | `botManagement` 中可用 score、verifiedBot、staticResource、ja3Hash、ja4 等 | 套餐/环境不提供时保持缺失；不显示虚假已启用 |
| X-Requested-With / Accept-Language / model | 对应请求头 | 许多正常浏览器不发送 X-Requested-With；缺失不是 BOT 证明 |
| Search engine / keyword | Referrer hostname/搜索参数与显式输入 | 无搜索来源时可以为空；保留声明值与推断可信度差异 |
| 软件/硬件/Canvas/WebGL | 当前尚无 browser SDK | 不补造值、图片或 UUID；后续使用独立事件关联 |

AE 当前是白名单投影，`rawCfArchived=false` 与 `rawCfStatus=not_archived` 明示没有完整原始归档。未投影/超限字段记录 omission；不是把所有 CF 内容都保存了。嵌套属性的完整字段注册表、真实可用性覆盖率和明细归档仍需后续阶段。

### 容量与过滤语义

- 全部 blobs 按最终 UTF-8 字节合计，应用软上限 14 KiB；b19 最多 5,120B，b20 最多 4,096B。index 检查 96B。旧 b1–13 与 index 完整保留，不截断身份。
- 十槽单值以 JSON 编码大小 258B 为当前投影边界。超限不保存前缀冒充原值：context 为 null，状态 `not_projected`，对应物理槽为空；旧 flattened subId 无法恢复编号时为 `not_collected`。
- Sub1–5 不开放会混淆缺失/空值/未投影的 IS_SET/IS_NOT_SET。历史未采集值与超限值不能被解释成完整数据。
- 可选 JSON 有界处理后仍超过预算，则跳过该条 AE 投影，保住跳转，结构化日志只写原因/字节数。**当前没有可恢复完整事件，也没有报表内完整展示遗漏覆盖率**；需后续观测/明细链路补齐，不能承诺零丢失。
- 转化日志仍以 D1 转化事实和现有归因为准。没有在分页前完成点击上下文关联，因此没有假装提供 Sub/网络过滤，也没有拿回调服务器环境冒充访客。

## 独立复审推动的额外修正

1. Cloudflare 复审指出：移除快照 TTL 后，D1 保存成功而 KV 写失败会留下永久旧值，尤其隐私禁采开关。已补真实管理路由故障注入，并增加已有快照与 D1 投影比对，不能只靠同一 KV 的 dirty 标记。
2. 前端独立 QA 实际复现：UTC+8 标签提前一天、390px 日历层级受挡、Escape 同时关闭两层/焦点逃逸，以及当前页导出范围不明确。作者修复后由非作者重新验收。
3. AE 复核禁止旧 ID 截断、旧 subId 推断 Sub1、超限 Sub 前缀参与精确过滤。
4. outbox 复核确认多目标逐条 `changes()` 链存在缺陷；改为一次 `json_each` 写入集合，首目标冲突不能阻断后续目标。
5. 第二轮数据复审复现分批汇总中间态：原60、目标120，首批提交可读到110且仍标完整。现改为单个 D1 batch 原子替换，覆盖第51行失败、成功标记失败、旧值保留、消失维度和空小时；D1 30秒执行上限仍需云端规模验证。
6. 搜索关键词原本只修了提取函数，最终 b20 仍可能空白。现统一在共享 click-input 解析器 fallback，Campaign alias/显式空继续优先；真实点击路由断言落库。`se_referrer` 标记为客户端声明，并共享搜索域规则，避免路由和日志漂移。

发布审查另外识别出既有操作边界：`ops/run.mjs` 人工生产通道并不自动复核完整 PR/云端证据，手动 `d1 migrate staging` 也不内置 expand-only 检查。本文保留 main 的 GHA 门禁，不将人工通道宣称为等价强制门禁；本轮没有执行这些远程写入。

## 验证与未完成项

本地 offline 浏览器 fixture 验证 UI；Node/SQLite 验证路由与事务；不能替代真实 Cloudflare 权限、数据采样、冷启动、跨区域 KV 收敛、Preview 或生产验收。

| 检查 | 本轮实测结果 | 证据（工作树 `.gstack/remediation/`） |
| --- | --- | --- |
| 全量 unit / integration | 锁定依赖 `npm test`，2,933/2,933，通过，exit0 | `unit-locked.json`、`unit-locked.log` |
| 全量 Playwright | 锁定依赖、本地生产构建预览8793，324/324，134.38s；0重试、0跳过，exit0 | `e2e-locked.json`；命令设置 `PLAYWRIGHT_BASE_URL=http://127.0.0.1:8793`，`playwright test --retries=0 --workers=3 --reporter=json` |
| 前后端 TypeScript | 锁定依赖 `npm run typecheck`，exit0 | `typecheck-locked.log` |
| 全仓 lint / Prettier | 锁定依赖 `npm run lint`，0 errors、35 warnings；全部格式匹配，exit0 | `lint-locked.log` |
| 运维与 CI 脚本 | 锁定依赖 `node --test ops/scripts/dev/*.test.mjs ops/scripts/ci/*.test.mjs`，185/185，exit0 | `ops-locked.log` |
| Codex 配置与测试 | `check:codex`通过；`test:codex`28/28，均exit0；与185集合有重叠，不相加 | `codex-preflight-final.log`、`codex-tests-final.log` |
| 构建 / bundle | 锁定依赖 `npm run build` + `check:bundle`，exit0；入口 gzip123.34KiB /128KiB | `build-locked.log`、`bundle-locked.log` |
| 生产依赖公告 | 锁定依赖 `npm audit --omit=dev`，0项已知漏洞，exit0；不等于安全证明 | `audit-production-locked.json` |
| 独立运行时复审 | APPROVED；6文件106测试，exit0 | 本轮 reviewer 回执；快照/归档/恢复/UniqueShard/outbox/Cron |
| 独立数据复审 | APPROVED；5文件94测试，exit0 | 本轮 reviewer 回执；整小时事务与搜索链已复审 |
| 独立安全/发布复审 | APPROVED；鉴权32测试、守卫16测试，均exit0 | 本轮 reviewer 回执；保持人工通道边界 |
| 独立前端复验 | 四项 UX 缺陷 PASS，Clicks/Conversions、1440/390；额外共享弹窗键盘通过 | `design-qa/review.md`、`retest-results.json`及截图/CSV |
| V8 覆盖率 | 同2933测试全部通过；选定52个变更TS模块：lines91.63%、statements89.15%、branches83.34%、functions84.54% | `coverage-files.txt`、`coverage-run.log`、`coverage/coverage-summary.json` |

覆盖率分母为变更的 `src/`、`shared/`、`web/src/lib/` 非测试 `.ts` 文件，**不是全仓，也不包含 React TSX 页面/组件及 Playwright 的浏览器执行覆盖**。前端工具子集仍有未达80%的单个模块，尤其 dialog-layer 的交互由独立浏览器回归覆盖，不能把 E2E 执行数补进 V8 百分比。临时安装的 coverage provider 未写入 package.json/lock，但导致46个本地依赖版本与锁文件不同；差异已记录在 `coverage-dependency-drift.json`。随后已成功 `npm ci` 恢复，并逐依赖比对为0偏差（`locked-dependency-check.json`），正式检查以表中 `locked` 证据为准。覆盖率仍是临时工具环境的补充测量，不冒充锁定依赖下的百分比。

验证过程中的红色记录保留：首次整合 unit 的13失败包括作者仍在补回归及旧断言，随后3个旧缓存键断言已改为验证桶/metrics隔离并重新全量通过；首次 E2E 与覆盖率依赖安装重叠导致测试收集失败；另一轮 E2E 本地服务退出导致连接拒绝。稳定 dev 的314/324还暴露测试环境不适配：生产分包恢复依赖构建产物、StrictMode导致请求次数不同、缺本地鉴权测试密钥；另1个旧Flow断言错误要求新增条件不可同类型，已对齐现有Flow v2。构建预览加入仅本地合成密钥后324/324通过，再在恢复锁定依赖的构建预览执行最终验证。不放宽断言、不跳过实际失败，也不把环境失败当已修业务bug。

### 本地构建页面性能快照

使用本轮临时覆盖率工具环境生成的构建产物（依赖版本差异见上）、Windows headless Chromium、1440×1000、Asia/Shanghai、每页3个新 context、loopback无压缩静态HTTP、空API fixture；执行时存在并行测试负载。以下为中位数，不与旧分支数字作速度结论，也不代表 Worker/AE/D1、云端T02或真实用户INP。正式锁定依赖的包体门禁见上表。

| 页面 | LCP ms | 资源字节 | 子资源数 |
| --- | --- | --- | --- |
| Login | 260 | 446,564 | 3 |
| Dashboard | 416 | 892,873 | 22 |
| Clicks | 356 | 508,788 | 16 |
| Conversions | 356 | 491,742 | 14 |
| Create report | 456 | 517,426 | 18 |
| Campaigns | 396 | 522,274 | 20 |

18次页面均无 pageerror，最大页面 CLS 中位数约0.0032。脚本及原始样本：`benchmark.mjs`、`benchmark-stable.json`。真正的领先比较仍按全平台计划的固定任务和环境执行。

仍属后续计划：完整原始 CF/浏览器事件、PX7 数据管道、H/S/V 摘要与校准规则、转化上下文完整关联、统一可配置时区、资源级多用户权限、精确大规模导出，以及 Keitaro 同条件任务/性能比较。没有在本轮引入付费设施或宣布全平台领先。
