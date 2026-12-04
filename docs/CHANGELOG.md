# 交付变更日志（合并自 2026-11-27 ~ 2026-11-28 交付报告，#669）

---

<!-- source: conversion-history-delivery-2026-11-28.md -->
# 转化状态追溯与对账交付（#495）

## 批次边界

本批把转化入站、CSV 导入、D1 状态审计、日志详情和交易时间对账作为一个业务流程交付。已上线的默认七天、分页、排序、URL 重开和详情分组直接复用；不重复实施 #594、#600。

保留规范类型、原始状态、Payout、Currency、Attributed、Unique 和原始访问上下文。`conversionId` 仍是既有交易幂等键，界面标注 Transaction ID (tid)，不新增含义重复的交易字段。`clickDatetime` 来自已经验证的点击凭据 `issuedAt`（短引用使用现有归因记录的时间），独立于联盟上报的转化时间和 `contextCapturedAt`；旧转化与未提供可信点击凭据的导入行保持缺失，不用转化时间或上下文时间伪造。

目录数量验收采用本批书面范围豁免：当前十槽参数协议不在本批扩成三十槽，也不为满足 ≥95 列添加无消费者字段。完整 Sub ID 11–30、AE/DO/导出及筛选兼容由开放的 #584 一并交付。该范围划分不声称三十槽已经完成。

## 数据与并发契约

`0064_conversion_status_history.sql` 只扩展 conversions 三列并新增审计表、索引和触发器，不删除或改写历史迁移、既有转化和状态规则。新写器每次实际转换写入携带独立 token。触发器只在该 token 被新写器写入时记录初始状态或实际类型/原始状态/计量桶变化，与原 conversion/outbox/capacity batch 同提交或同回滚。先读旧状态再从应用追加历史的竞态被避免。

完全相同的回传重放不写；纯金额调整不产生状态记录；非法状态迁移和归因冲突不产生成功历史。时间戳是数据库观察接受写入的时间，不是外部请求声称的历史发生时间。旧行不回填凭空构造的初始历史；首次受审计的变化只保存事务当时实际存在的前态。审计界面明确提示早期历史不可恢复。

D1 的语句 metadata 包含触发器写入计数，新写器把至多一行 conversion 的正计数归一为 1。批内 SQL `changes()` 仍用于原有 outbox/capacity 门控。旧安装版本及回滚版本不会改变新 token，因而不触发历史写入，也保持原 metadata 语义；该兼容窗口内不声称有完整审计。

## 读取与界面

鉴权沿用 `/api/admin/*`。`GET /api/admin/conversions/:id/history` 只接受正整数内部行 ID，默认 50、最大 100 条，按不可变自增 ID 倒序及 `before_id` 翻页。未知转化返回 404，历史存储失败返回固定 502 错误，不把故障伪装成空记录。页面仅打开详情后查询历史，状态记录不塞入每一行日志响应。

历史是实时审计视图；日志 `context_snapshot_iso` 只固定原始访问上下文，不把当前状态或审计伪称为历史时点快照。所有显示按文本渲染，原始状态不解释成 HTML。失败可重试，较早记录可继续加载。

## 验收与上线

先执行缺失行为 RED，再验证真实 SQLite 和本地 workerd D1：导入、初态、合法变更、原始状态变更、重放、金额变更、拒绝、事务回滚、并发前态、旧写器兼容与有界授权读取。浏览器验证与真实候选 remote 数据验收分别记账。

迁移必须先经独立只读审查、真实 drift 和 expand-only 守卫，再由 `node ops/run.mjs d1 migrate prod` 应用，才能运行依赖新表的候选远程旅程。测试只新增和更新本轮独有的模拟业务记录，不自动删除远端数据。远程不通属于环境失败，不签成功收据。

最终冻结 clean HEAD 后执行一次完整 preflight，通过独立审查、正常 PR 合并，再从 clean exact-main 使用唯一 guarded 发布入口。发布仅作真实版本、健康、资源和 DO 连续性的最小只读核验。严格证据与 bypass 授权按发布手册实记，不把域名转发或安装版本观测冒充候选后端执行。实际 PR、源码、验收及版本身份回填 #495 和交付总账 #589。

## 固定候选远程验收入口

`ops/scripts/dev/conversion-history-stage.mjs` 启动自己拥有的 Vite `mode=remote` 回环服务器，检查干净 HEAD/tree、生成配置的真实 D1/KV/AE 绑定与数据库健康。输入使用本地受限文件，不把密码、回传密钥或完整下游 URL 放进日志：

```powershell
$env:CONVERSION_HISTORY_STAGE_CREDENTIAL_FILE = '<本地凭据 env 文件>'
$env:CONVERSION_HISTORY_STAGE_FIXTURE_FILE = '<只含授权样本标识的 JSON 文件>'
$env:CONVERSION_HISTORY_STAGE_RUN_ID = '<本次新 UUID>'
node ops/scripts/dev/stage-verify.mjs --base http://127.0.0.1:8817 --check ops/scripts/dev/conversion-history-stage.mjs
```

样本结构为 `{campaignId, flowId, offerId, expectedLocationOrigin, tokenParam}`：三个正整数 ID 使用字符串，目标是无凭据的 HTTPS origin，`tokenParam` 为该已存在独有测试 Campaign 的点击引用参数名（通常 `subid`）。不自动创建或修改 Campaign、Flow 或 Offer。入口请求一次实际点击，只接收 302、不访问目标域；然后使用实际点击引用发送 lead、sale 和一次精确 sale 重放。逐一检查 HTTP 响应、变更计数、精确归因、两条有来源/观察时间的历史、可信点击时间；额外导入一条无点击凭据记录并证明它的时间仍缺失。候选浏览器只读打开本轮交易详情并核对历史与点击时间。AE 事件摄取、云端 DO 执行不在本 stage 认证范围。

每次点击、回传和导入前，在 Git common directory 的 `conversion-history-stage-runs/<run UUID>/` 用现有 durable journal 排他写入 pending，明确成功后才写 done。业务写入不重试；任何未完成 pending 阻止后续 run，必须人工只读对账，不能改名或删除绕过。发生健康/网络失败时不发布成功证据；浏览器、Vite 和 journal 关闭成功后才写完整证据。本固定入口禁用 stage 缓存复用，每次调用都执行选定的新 UUID 与样本旅程。生成绑定配置在启动后验证并记录 SHA-256，在旅程结束和证据发布前重验字节不变。浏览器禁止 Service Worker，只允许本轮交易筛选与精确行历史读取，详情必须匹配本轮交易与点击 UUID。

---

<!-- source: cross-session-delivery-2026-11-27.md -->
# 2026-11-27 跨会话交付台账

盘点窗口为 2026-11-24 至 11-27 盘点时（America/New_York），向前覆盖最近三天及窗口边界。按本机 Claude 和 Codex 会话文件的修改时间及工作目录筛选，再用 T3 项目线程、34 个 Git worktree、GitHub PR、Git common-dir 发布档案和生产 `/api/health` 交叉核验。同一工作流下的主线程、导入线程和审查子任务按业务归并。机器外和未接入的会话不在可见范围内。会话中的测试数字保留其原有运行环境与范围。

## 当前生产与发布记录

- 本次生产回读 `status=ok`，tag 为 `gh-8fb9f0007a3103b5f9aabbb5e5153e89a92bc82b`，与当次 `origin/main` 一致。Worker version ID 为 `dd7f8cdb-ffd4-4fc4-9b36-f7d0f790920f`，匹配 #581 的成功 bypass 档案 `b951e9cb-3067-4c87-a19e-57ae43be2218`。其后一份 #581 档案在 `artifact-check` 停止，`uploadAttempted=false`。以线上读回和匹配档案为准。
- 活跃版本的树已包含 #559 列表读延迟、#558/#563 Mantine、#567 短出站 ID、#574 回传归因、#564/#568/#570/#571 Geo/IP、#569 登录兼容、#576 B1、#578 B4、#579 B5、#583 B2a 及 #581 302 优化。#575/#577 的分支卫生和工具链改动也已合入。上述功能无需逐个重新发布。B2a/B5 的独立业务验收、#581 冷击性能、原始回传 400 的具体归因各自留有待办。
- #581 会话报告真实 302 验收稳态 P95 119 ms（33 样本），冷击 P95 2,836 ms（14 样本）。若继续优化，沿用冷热分组和样本数，复用稳态已有证据。
- 当前 bypass 记录不满足 `local-reader-floor.mjs` 的 strict 接受条件。现有归档可见较早的非 bypass 成功 #563，但其线上的恢复资格、兼容性与回退影响仍需核对。#583 head `2ba388f` 的本机归档仅看到 preflight 收据。上线前由一个发布负责人先查明受支持的 strict 恢复路径。涉及流量恢复或另一次 bypass 时依发布契约处理，禁止用旧成功版或局部测试代填现行证据。

## 会话与交付队列

| 工作 | 进度与位置 | 提交、验证与发布安排 |
| --- | --- | --- |
| B2b 共享 Flow 工作台 | `feat/b2b-flows-page`，worktree `.claude/worktrees/b2a-campaign-flows`。本轮正式提交 `1888cf6`，同步 `origin/main` 后 HEAD `db21f93`。此分支暂无远端 PR。历史 mock 相关用例 43/43，扩大范围 94/96，两项为 B5 filter 预期。 | 先补以下独立审查项。定向回归、真实联调与精确 HEAD preflight 收据齐备后开一个模块 PR。 |
| 对标审计中的点击链路 #582 | 共享根目录有未提交 ASN memo 恢复补丁。历史目标集 74/74，含压力的广义运行另有两项失败。`8fb9f00` 已带部分 ASN/热路径修改。 | 第一优先提取：以 `8fb9f00` 为底逐 hunk 对照 #581 与根目录，保留 #582 独有修复和对应测试。独立审查失败、缺键、负缓存过期、坏值、恢复与查询成本，串行记录 302 冷热性能。 |
| 对标审计中的 Clicks/Conversions #141 | 共享根目录保留分页游标、历史恢复和排序修改。另一个 `codex/287-report-row-details` worktree 也有日志文件改动。 | 确认两边补丁并去重，保留每条业务用例的归属。整包提交游标、刷新、前进后退、切排序清理以及旧 URL 兼容。历史 50/50 等结果仅供回归选择。 |
| 对标审计中的 Mantine / Entities / Reports | 根目录保留 Sources/Networks 汇总 #46/#486、对象指标与排序、Trends、Settings/Privacy、Simulate 修订。已有阶段测试，文件仍混在同一工作树。 | B2b 先占用重叠的 Flow/列表文件。随后按 Sources/Networks 列表筛选→汇总与排序、Reports/Trends、Settings/Maintenance 功能链分别提取提交。#580 巡检 harness 单独归 ops。已跟踪基线见 `docs/parity-sweep-coverage-2026-11-24.md`。11 月 26 日的审计草稿仍在共享工作树，归并时需核对重叠证据。 |
| Tiny out-subid、Postback 400、联盟模板与 Sub ID 槽 | #567/#574 已进当前线上树，历史请求原样仍待业务核验。#584 是新增的长链路需求，计划已落本地。 | 单独核对供应商宏、请求日志、短引用到 UUID 的归因。新测试只用授权的合成夹具，覆盖出站→回传→报表并记录版本。模板与 #584 共用一个业务负责人。 |
| Bot/TLS、点击质量、Geo/IP | Geo/IP 与 B5 已进入当前生产树。Bot #557 仍 open。`track-tls-filter` 有另一路未提交，运营规划中亦有点击质量设计。老 TLS/UUID 会话中断。 | 三方对齐后保留一个 Bot/TLS 主线。先比对迁移编号，#557 旧支的 `0062_campaign_bot_policy.sql` 与 main 的 `0062_ip_db_state.sql` 并存会冲突。等 #582 稳定，再验证只读判定、缺信号、策略变化和真实边缘行为。 |
| 运营效率、域名库存、分支卫生 | `88f612e` 提交了设计。索引和五份计划仍在共享根目录。运营会话在实现前结束。#575 已交付只读卫生盘点。#451 是仍 open 的旧待办文档 PR。 | 先独立提交已确认的计划文件，工作台改动使用上面 Mantine/Entities 现有交付。Cloudflare 域名库存按读库存→平台内用途映射验证。#451 做内容查重和接续判断。合并清理前按 worktree、补丁和 PR 证据核准。 |
| 发布工具、开发工具与会话基础设施 | 根目录有已暂存的 expand-only guard 两文件。旧 `offer-auto-ui` worktree 同时修改发布脚本。多份 preview、benchmark 和 hook 模拟产物留在 worktree。编码与 T3 Connect 安装会话属环境维护。`affiliate-cloudflare-stack` #73 属另一仓。 | 守卫单独审查来源、正式负向测试和兼容边界。先对齐既有发布脚本修改，再判断是否需要恢复工具 PR。环境维护和外部仓分别记录。保存诊断证据后再审批清理。 |

B2b 已收到独立审查，当前不具备发布条件。优先修复 legacy mirror-only association 的 PATCH/DELETE 与同步语义、最后一个可执行路由保护、单一真实引用仍可归档、共享归属未知时可直接保存。同时补齐三条投放一致性回归。关联写入后清理点击读取使用的缓存，拒绝附加到自身目标 Campaign 的 Transfer Flow，并防止已经打开的 Flow 编辑器保存旧镜像关系。统一 association state 与 effective state、Campaign B 克隆目标，以及 D1 同快照的 membership 和索引查询。修正旧 object-line E2E 对跳转页面的断言。加两 Campaign 的真实联调夹具，覆盖 attach、编辑路由权重/顺序/状态、拒绝危险 detach、合法 detach、重开、投放与回传。B5 的两项历史失败先与 `origin/main` 上 B5 语义及 fixture 比较，再跑定向用例。引用归档和路由保护也要判断是否影响已经上线的 B2a。

## 会话索引

- `eee6fd8e` 与本次续接 `01a21a6d` 对应 Postback、Campaign 和 B1/B4/B5/B2。`b4e0a2ef` 与 `00d8f235` 对应 Bot/TLS、Geo/IP 和 UUID 讨论。`da3c96a3` 对应短 ID 与登录恢复。
- `7e09032a` 对应列表读延迟和 Mantine 上线。`ddea136c` 对应 #581 生产时延和跨仓 #73。`a648b58c` 对应发布双模式和对标待办。
- `01a21753` 对应根目录的对标审计与产品补丁。其审查子任务（含 `7237235b`）按原模块登记。`01a21888` 对应运营五项计划。`066347e2` 对应本机 T3 Connect，`d8879d12` 只定位到模型启动报错。`01a2164f` 记录到续推请求，未找到可独立归属的交付物。
- 在 `origin/main` 上也看到关联 API 的同步处理与单关联归档分类，因此将最后路由、缓存和归档保护列为 B2a 线上风险的优先只读排查项。线上可复现性和存量暴露范围仍需实际核对。

## 跨会话执行顺序

1. **集中登记。** 每项记录负责人、源会话、源 worktree、已暂存和未暂存范围、基线 SHA、目标 PR、依赖、验收记录与发布状态。共享根目录盘点时有 53 个已跟踪改动和 29 个未跟踪文件，含他人暂存。提取之前记录 index/unstaged 的差异，将同文件不同业务 hunk 单独核对。每个业务模块由一个会话写入其 worktree，其他会话提交只读发现给该负责人。
2. **并行准备，串行合入。** 优先处理 #582 独有补丁并确认 B2a 的现网风险，同时推进 B2b 的定向修正。#141 日志和运营计划文档可在各自范围内准备。计划合入顺序为 #582 → B2b → 日志与工作台模块 → 后续 Bot/TLS、模板/Sub ID 与域名模块。发布恢复若需工具 PR，安排在第一次业务发布前。每个模块合入前重读 `origin/main`，发生交叉改动时由排在后面的模块重新整合。
3. **明确互斥文件。** B2b 先拥有 `src/lib/entities.ts`、`src/routes/admin.ts`、`src/routes/admin.test.ts`、`web/src/components/MantineEntityList.tsx`、`web/src/components/ObjectList.tsx`、`e2e/campaigns-page.spec.ts`、`e2e/object-line.spec.ts` 的共享 Flow 相关 hunk。工作台和实体批次以 B2b 合入后的树为底。#582 对照 #581 的点击热路径文件后再提交。日志 worktree 先核对 `ClickLog`、`ConversionLog`、log-query 与测试。Bot/TLS 批次由同一负责人处理共享过滤规则与迁移顺序。
4. **复用验证。** 每模块先跑变动范围内的回归。历史记录用于选择回归及核对行为。可复用的正式收据以 exact HEAD/tree、环境、脚本和产物哈希匹配为准。对候选提交执行一次 preflight 和一次必要的真实远程 stage。修复后先复跑失败或受影响的用例，最终只生成一份与发布候选匹配的归档。合并前确认 PR head 与候选收据一致，合并后确认 merge tree 一致。
5. **一个发布负责人。** 指定本机 clean exact-main checkout 使用 `node ops/run.mjs deploy prod --yes` 和 Git common-dir 发布锁。每次上传前对照当前线上 version、release journal 和必要的 reader floor。上传后核实 version tag、部署 ID、边缘健康和关键绑定。全模块稳定后执行一次系统级真实投放与回传验收。并行会话登记各自完成状态，由负责人维护这个顺序。

本轮 B2b 已完成本地提交与同步。未执行推送、合入 PR 或生产写操作。线上状态通过健康读回核对，本轮未重跑产品测试矩阵。

## 2026-11-27 续交付核验

- #582 从 `8fb9f00` 单独提取到 `fix/582-asn-memo-recovery`。`5d17542` 修复暂时失败后的恢复，`7786de1` 补并发顺序与持续错误重试间隔。旧版复现 7 项失败，第一版点击相关回归 199/199，最终提交的 ASN 和 Vite 配置定向回归 17/17。首次完整预检使用了共享依赖 junction，触发 checkout-local 约束，已改用独立 `npm ci`。
- B2b 本地 `d0e1bfa` 修复未知归属确认和旧编辑器提交镜像字段，弹层定向 E2E 3/3。`9552816` 修复旧镜像解除语义，关联单测 23/23。最后可用路由保护、投放缓存同步、自环、归档引用及余下独立审查项仍属于发布前待办。
- 运营文档可独立交付。#141 日志、实体和报表修补需按模块从共享根目录提取，对照现有 worktree 去重。迁移守卫补丁与 Bot/TLS #557 继续等待原有运维边界与迁移号核验。

---

<!-- source: csv-export-delivery-2026-11-28.md -->
# CSV 下载与历史可靠性

本批收口 #536，基线为已上线的 Maintenance Logs 搜索 main `3e08e54793ea932d9ec0bc36c8da6e7cde368c28`。范围覆盖 Clicks、Conversions、Trends、Create Report，以及 Legacy ObjectList 和 MantineEntityList 的批量及行级导出，共六类消费者、八个入口。

统一助手接收原始行和当前页面的 CSV 序列化函数，以实际下载和历史 POST 的同一份含 BOM 内容计算 2 MiB 上限。保留能容纳的最长完整行前缀，不按换行切字符串，保证带引号换行、转义和中文不被破坏。表头过大或没有任何完整数据行可容纳时，明确失败，不下载只有表头的文件。字节裁剪和日志 5000 行触顶均显示实际行数与上限提示，不断言还有未查询的剩余行。

下载与历史保存分别反馈。历史失败时本地文件仍保留，固定提示无法确认历史是否保存，建议先检查历史再决定是否重试，不公开上游错误正文；用户发起导出时、异步取数前登记请求；同页面旧请求的失败不得覆盖较新一次导出的提示。对象目录超过 5000 行时仍沿用拒绝导出的既有行为，Create Report 对上游截断数据仍禁止导出。筛选、观察窗口、排序、可见列和公式防护保持各页面原契约。

实施顺序：先复现 BOM/边界/失败提示 RED；实现共享字节守卫及下载助手；浏览器复现各页面历史失败后接线所有入口；冻结提交并完成独立审查和一次 exact-head preflight；正常 PR 合并后受控发布并记录实际身份。无迁移，无导入、删除或 purge 变更，可随 Worker 兼容回退。

单元验证和实际 SQLite 往返覆盖含 BOM 恰好 2 MiB、超一字节、完整多字节行、引号内换行、历史失败和旧请求竞争。隔离浏览器使用本地 fixture/API mock，明确区分真实远端验收。生产发布只做实际版本、健康、关键绑定与 DO 连续性的只读核验；按用户持续授权处理同类证据门禁阻塞，缺失的 native remote stage 不冒充成功。

本批不关闭 #497 的国际化、报表命名及保留策略，也不关闭 #494 的异步大数据导出、列目录和偏好同步。最终跨模块线上验收继续由 #589 承接。

验证：共享边界RED为8失败/18通过；新增竞争和无法容纳单行RED为2失败/14通过；Trends浏览器RED在下载与503都完成后缺少提示。GREEN六套Vitest 42/42 exit0，web类型检查及定向ESLint exit0。隔离浏览器八项已分别通过：首轮7通过，Create Report仅测试预期未包含既有无名称实体的`#`前缀，修正后该项单独复跑1/1 exit0；不将首轮记作全绿。浏览器mock API不代表远端业务stage。

清理：所有八个生产调用点迁移到共享行导出助手；检索证明旧log-export字节常量、注释包装和说明包装仅剩测试引用，已删除这些转发并将测试改为直接验证共享实现。底层下载/记录函数仍由新助手和既有字节一致性测试消费。

---

<!-- source: list-recovery-delivery-2026-11-28.md -->
# 列表和报表加载恢复

本批归属 #550，总账 #589。按“完成一批、上线一批、通知一批”交付对象与报表查询失败的恢复路径，不涉及创建、保存或后台业务规则。

## 统一范围

- 默认 Mantine 与旧版 ObjectList：列表、统计和 Campaign Flow 数量分别提示、分别重试，成功列表不因统计失败消失。
- 点击与转化日志：查询请求失败时原地重试，保留筛选、列和 cursor/snapshot 观察。无效 URL 的既有 Reset query 单独保留。
- 创建报表、Trends、导出历史：查询失败时直接重读当前查询，保留分组、过滤和分页，避免误用会重置页码的刷新动作。
- 统一中英文、安全原因和禁用中的重试按钮，不显示上游原始异常。401 继续由现有 API 客户端清 token 并跳登录，无重试按钮；403 提示权限，其他4xx提示检查查询；网络/5xx提示暂时不可用。

本轮选择手动恢复，不新增自动重试或修改全局 QueryClient。查询使用既有参数与独立 refetch，保留用户所选日期范围、筛选与分页；有固定 snapshot 或 cursor 的查询沿用原观察范围，不重放写入。全局通知 #541 与表单写入错误不归本批。

## 实施和验证

先提交浏览器 RED：阻断 Campaign 列表请求后，真实渲染旧 `Load failed: Failed to fetch` 且缺少错误恢复入口。再实现共享提示并接入全部上述消费者。浏览器检查覆盖390/1440、默认/旧版、查询URL及API参数不变、统计单独恢复、中英文、403、401、日志观察、报表和可访问性。

失败注入使用隔离 `dev:local` 的 Playwright 请求 mock，证明候选前端行为，不冒充真实 D1/AE 故障或 native remote 成功。真实发布依用户2026-11-28项目范围授权走既有guarded bypass；上线仍完成D1/DO/capture、单次上传及4项只读deployment-smoke，不故意破坏线上服务制造失败。最终命令、head/tree、检查结果、PR和release身份统一回填GitHub #550/#589。

本地验证结果（2026-11-28）：

- `playwright test --config .gstack/list-recovery.playwright.config.mjs`：26/26，通过，exit 0；包含12项导出历史分页回归，以及首次失败重试期间禁用按钮的检查。
- `playwright test --config .gstack/list-recovery-regression.playwright.config.mjs --grep '#223|错误态' --update-snapshots`：5/5，通过，exit 0。两张新增 Windows 错误态截图已逐一查看。
- API、报表分页、Campaign 列表状态、日志查询和报表 URL 的5组定向 Vitest：66/66，通过，exit 0。
- `tsc -p tsconfig.web.json --noEmit`、改动文件 ESLint、Prettier、`git diff --check` 均通过。

重试提示独立于查询的 error 字段挂载，持有本次 refetch 的等待状态，避免 React Query 开始重试时清空 error 导致提示和禁用按钮消失。查询成功后撤去提示；失败仍保留安全原因与手动恢复入口。

## 回滚

没有schema/API/存储变更，共享错误展示和refetch调用可随Worker兼容回退。旧版读取逻辑与现有用户配置兼容；发布仅由标准入口控制，不手工切换deployment或复制收据。

---

<!-- source: log-details-delivery-2026-11-28.md -->
# 点击与转化详情查阅交付

本批承接 #551，在现役 main `f6a5887` 上完成点击与转化共用的详情查阅流程。两类日志复用现有显式字段读取器；按 IDs、Data、Device、GEO、Connection & IP、Parameters、Finance、Calendar、Metrics 固定顺序分组。组内沿用字段目录顺序，空组隐藏，未来字段显示在末尾 Other details，字段值与 available/empty/not_collected/unavailable 语义保持来源约束。

可用的 Click UUID、IP、User agent 提供原生复制按钮，支持 Tab、Enter、Space 和可读状态反馈；剪贴板被拒时保留文字并提示手动复制。未捕获或隐私禁采的原访客字段不提供复制。Missing fields 的计数、展开、分组及原值保留。

验收从两类日志的行操作进入详情，覆盖全部现有字段恰好出现一次、零值和否定值、未捕获上下文、文本惰性渲染、复制成功与失败、Esc 返回焦点、390px 长 UA 无弹窗内部溢出及无 serious/critical axe 结果。先验证 RED，再完成最小实现；定向回归后独立审查并在最终干净 HEAD 执行一次完整 preflight，正常 PR 合并与受控生产发布。

本批没有 API、D1、AE 或字段目录扩展；#495 的状态变更历史与 #584 的 Sub ID 扩展仍按原归属跟踪。Mock 浏览器验收、候选前端配现役只读 API 观察及部署后最小核验分别记账，不将自有域名 API 观察写成原生 remote binding 成功。

## 本地验证记录

- RED `712c0ce`：两类日志浏览器均因缺少分组标题失败；单元两例因分组函数缺失失败，原有 12 例仍通过。
- GREEN `4cf2708`：详情与字段目录单元 24/24；web TypeScript 检查退出 0。详情浏览器首轮 28/30，仅两例手机 axe 被既有弹窗 Documentation 对比度 3.67 阻断；修改该非交互文字为正文颜色后，两例复跑 2/2、退出 0。本轮 30 个用例均已有通过结果，未把首轮失败写成全绿。
- 候选前端 + 现役 API：干净 `4cf2708` 通过自有域名读取现役 `gh-f6a5887…` 的真实点击与转化，两类详情、全字段唯一性、真实剪贴板匹配显示值及 390px 无弹窗内部横向溢出均通过；5 次真实 API 读取、0 拒绝、退出 0。观察前后部署身份一致。
- 本地原档 `.gstack/log-details-observe-4cf2708b4f32b30111df1475bc3723511e0d15ba.json` 保留源 HEAD/tree 和采样标识摘要；截图仅在本机保留。该观察的 `candidateBackendExecuted=false`、`formalLocalRemoteStage=false`，不生成或替代原生 stage 证书。

最终 preflight、独立审查、PR 与实际 Cloudflare 发布身份在 GitHub #551/#589 及合并 PR 回记，避免为发布身份再次改源码并产生第二次发布。

---

<!-- source: logs-delivery-2026-11-27.md -->
# 点击与转化日志查阅流程交付

本轮交付边界是打开日志、筛选、翻页、排序、查看详情、刷新、浏览器前进后退、重开书签及当前条件导出。对应 #589 的日志批次，推进 #141、#494、#495 中的日志查阅范围；这些 Issue 还包含其他需求，不随本轮合并自动关闭。

## 行为变化

- 两种日志的 URL 保存观察窗口、筛选、排序、列和页状态。游标历史放在 URL fragment，深页书签不再把整段历史发送给 HTTP 服务器；有效旧链接会迁移，非法或不完整游标安全归一到首页。
- 刷新明确发起新查询；固定历史区间保留，滚动区间推进。浏览器返回旧查询后再刷新，不复用已失效的请求状态。
- 转化默认查询最近七天，点击默认最近二十四小时。转化分页、旧书签返回首页及 CSV 导出共用上下文观察时点，避免同一查询的上下文可见性漂移。
- 排序、筛选和页大小变化重置旧分页状态。详情保留完整 IPv6 与已采集字段，缺失字段不伪装有值。
- 未登录或会话过期后登录，恢复日志书签的原分页；游标仍留在浏览器片段中，登录请求不携带超长游标链。

本轮没有改变 Click UUID、转化身份、归因算法、数据库结构或 Landing 发布协议。

## 验证与体验

在日志工作树合入 Shared Flow 主线后的候选 `d14d0023b4565e1ec2bfae41ad1335b45bde9746` 上，七套定向 Vitest 93/93，四份日志 Chromium 测试 91/91，生产构建及 bundle 检查均退出 0。Chromium 回归使用真实本地产物和模拟 API，覆盖多页、极深链接、排序、过滤、CSV、详情、错误态及窄屏；它与真实远端查询分开记账。最终冻结 SHA、独立审查、远端结果及实际部署身份记录在本轮 PR 和 #589。

独立审查发现登录跳转会丢失分页片段，新增 API 回归先复现失败，再修复两条登录入口和返回目标校验。修复后 API/返回目标 17/17，点击和转化各自的未登录、401 深页登录浏览器回归 4/4，均退出 0。

远程只读验收入口为 `ops/scripts/dev/logs-stage.mjs`，通过固定窗口和已有合成记录验证候选绑定、分页 API、实际页面排序、重开、刷新及详情。现有样本为 31 次点击、9 次转化：点击覆盖真实第二页，转化用 API 每页 2 条覆盖游标；转化 UI 只有一页，多页 UI 仍以本地回归记录。此脚本不执行导出历史写入，不把本地 CSV 回归记为远程导出验证。通过 `LOGS_STAGE_MANIFEST` 和 `LOGS_STAGE_CREDENTIAL_FILE` 指定本机忽略文件，由正式 stage 入口注入源树及证据路径。

上线后建议依次体验：进入 Clicks 或 Conversions，选定时间与筛选，翻页后复制链接并重开；更改排序、返回上一页并刷新；展开行详情；导出相同条件的 CSV 并核对范围。

## 后续独立批次

- Reports/Trends 的完整视图状态、复杂 AND/OR 过滤及跨 Campaign UC 语义继续归报表流程。
- 异步大导出、任务失败恢复和更多格式继续归导出任务流程；本轮保留现有有界导出上限。
- 转化状态历史及 Sub ID 11–30 的完整存储和消费者契约继续归数据/回传流程。
- 历史长 query 已被 HTTP 服务器拒绝的链接无法靠客户端代码救回；新链接避免该传输问题。

只在相关验收和部署证据成立后关闭对应范围，不以本轮上线宣称平台全部对标完成。

---

<!-- source: maintenance-search-delivery-2026-11-28.md -->
# Maintenance Logs 搜索一致性

本批承接 #535，基线为已上线 #550 的 main `6df9b09568697a2a911de42e9412203d3f9cb77f`。完整范围是 System、Received postbacks、Traffic log 三类维护日志的搜索、切页和固定观察窗口；不涉及 S2S、SSL、清理动作或通用报表筛选。

切换 tab 同步清空搜索输入、有效搜索词、System 级别和分页游标，首条目标请求就不携带旧条件。只对非空输入作300ms去抖，清空即时生效，并撤销旧输入的定时器。重试仍使用当前观察窗口。

三类搜索统一采用字面子串；跨三种后端明确承诺ASCII字母不区分大小写，不承诺非ASCII字母的跨后端折叠相同。System现有SQLite LIKE保留转义；两个ID列表新增独立、单值、最多64字符的q参数，服务端trim与校验，查询绑定参数。通用CONTAINS/NOT_CONTAINS、已保存报表和CSV筛选语义不变。System搜索文案明确覆盖当前快照之前的小时记录，避免冒称七天限制。

先记录旧tab级别残留的浏览器RED，再实现前端与有界后端。验证包含目标tab首条请求、去抖到期不反带旧搜索、混合大小写、字面百分号/下划线/反斜线的命中与近似反例，以及三个端点相同整点since/until返回400。真实SQLite执行与AE查询生成分别记账，浏览器mock不冒充真实AE执行。

Cloudflare官方Analytics Engine字符串函数文档在2026-11-28核对；先前实际Workers binding `/accounts/{account}/analytics/sql` 的只读探针验证 `lower('ABC_Ä')` 得 `abc_ä`，反斜线/下划线绑定子串匹配得到1。该探针不是候选完整旅程；原始临时响应已清理，不作为正式stage归档。API的另一个原生 `analytics_engine/sql` 不是本Worker绑定方言，不能把它的规则直接套用。

本批验证：新增API测试先复现5项失败，再运行 `npx vitest run src/routes/maintenance-search.test.ts src/routes/admin-rollup.test.ts src/routes/clicks.test.ts src/routes/conversions.test.ts`，58/58通过、exit0；真实SQLite完成特殊字符命中与反例。`npx playwright test --config .gstack/maintenance-search.playwright.config.mjs` 的隔离浏览器10/10通过、exit0，API使用fixture，不冒称远程数据。Worker与web类型检查、定向ESLint和diff检查通过。浏览器RED与API RED分别保存在本地`.gstack/maintenance-search-red.log`与`maintenance-search-api-red.log`。

本轮 `npm run dev:remote -- --host 127.0.0.1 --port 8810` 启动成功，但真实loopback健康返回HTTP200、`status=degraded`、`db=unreachable`；登录探针失败，Vite服务器日志进一步确认登录HTTP500、D1远程响应解析失败。没有生成候选远程stage成功收据；受控bypass发布与最小生产健康/身份核验单独记录，不能用已部署API冒充候选联调或完整业务验收。最终跨模块线上验收继续由#589承接。

没有迁移或写入链变更，可随Worker兼容回退。按用户已给出的项目持续授权，模块审查和适当检查后正常PR合并，遇同类证据阻塞使用既有guarded bypass，保留完整D1/DO/capture、单次上传与最小生产核验，结果回填 #535/#589。

---

<!-- source: mobile-search-delivery-2026-11-28.md -->
# 移动端全局搜索（#548）

本批交付手机端从顶栏打开搜索、查询现有对象和页面、跳转到带名称筛选的列表、关闭并继续原操作的完整流程。复用桌面的导航目录及 Campaign、Offer、Source、Domain 只读联想；Landing 保持既有页面导航，不把它描述为新增对象名称检索。#541 通知聚合和账户版本信息属于独立流程，继续开放。

## 交互与实现

`GlobalSearch` 在 768px 断点使用一份活动搜索表单。桌面保持既有位置和回车跳转；手机显示 40px 搜索按钮及全宽弹层，打开时关闭侧栏，初始焦点落在输入框。打开搜索新增同页路由历史，浏览器返回先关搜索且保留当前页；Escape、关闭按钮或点击遮罩也关闭并恢复焦点。选择结果先退出搜索历史再导航，返回列表来源页时不会重开弹层。结果可滚动；跨断点关闭手机弹层，不并行挂载两套联想请求。

手机与桌面共用页面/操作匹配、250ms 对象联想和列表 `q` 参数。点击对象使用它的名称，回车使用输入词；没有对象命中时仍可进入导航页面。切换输入后不沿用另一关键词的首个对象结果。原有权限、对象 API、数据模型及写入路径不变。

## 验收与发布边界

先以 390×844 的真实浏览器失败用例证明移动搜索入口缺失，再实现并检查触屏、键盘、焦点限制和恢复、侧栏配合、空结果、重开、语言、768px 断点及 1440×900 桌面回归。隔离本地应用的 API mock 只证明界面行为；真实 native remote 验收单独记账，使用现有 Campaign 样本、只读接口和单次登录，不创建业务数据。

候选经独立代码/安全与 stage 审查后冻结精确 HEAD，执行一次完整 preflight，正常 PR 合并并由唯一 guarded 入口发布。远程失败不签成功收据，域名转发仅证明候选前端访问已部署 API。若现役 bypass 部署缺少 strict reader-floor authority，按发布手册记录具体阻断及所需本批授权，不继承前一批 #495 的单次 bypass 授权。实际版本、证据和关闭状态回填 #548 与总账 #589。

---

<!-- source: settings-mobile-delivery-2026-11-28.md -->
# Settings 手机表单布局交付

本批处理 #547，将 Main、System、Branding 作为同一个设置查阅与编辑流程交付，从已上线的 Sources/Networks 主线 `d9f2d8578bfebcb14a6d6373167b4f6c26fd7e53` 接续。

## 范围与验收

390×844 下，三页文档宽度不得超过设备宽度，表单标签在控件上方；标题、帮助和保存入口可见、可操作。已配置 Logo/Favicon 时，预览和元信息也不能撑宽文档。Main/System 的编辑及保存载荷保留现有行为，真实远端验收只读；本地有状态 API 夹具验证编辑、保存和重开。1440×900 保留标签 211px、控件 374px 的双列几何。

只调整表单布局，不改变设置字段、保留期执行、上传校验、认证和持久化协议。远端的归档保留期或品牌清除会产生额外影响，不通过这些操作验证布局。

## 实施顺序

1. 新增真实浏览器的三页手机/桌面回归，在旧布局上复现溢出，保存 RED 检查点。
2. 用共享行的响应式布局与可收缩容器修复，Branding 同步处理预览和元信息。相同浏览器测试转绿，复核既有设置保存与品牌交互。
3. 独立只读审查，冻结候选后运行一次完整 preflight。通过本地候选前端与现役 API 做只读布局观察，分别记录实际前后端身份；该结果不是 strict local-remote stage。
4. 正常 PR 合并，经仓库唯一发布入口上线，记录实际 Cloudflare version/deployment/release 与最小生产核验。生产仍以此前授权的受控 bypass 处理原生绑定及 reader-floor 阻断，不伪造联调成功证据。
5. 三页验收和生产部署均确认后关闭 #547，回记 #589，再进入下一模块。

## 证据归属

新 `e2e/settings-responsive.spec.ts` 验证实际浏览器几何与交互，API 为本地有状态夹具。候选前端与生产 API 的只读观察明确标为 `local-frontend/deployed-http-api`、`candidateBackendExecuted=false`。部署时的健康与绑定核验独立于页面回归，不声称重跑了完整设置业务矩阵。最终命令、退出码、精确 SHA/tree 和上线身份在 PR 与 #547 记录。

---

<!-- source: sources-networks-delivery-2026-11-28.md -->
# Sources / Networks 查阅流程交付

本批从已部署的 `5465bc76cfb0146c36a783e65e4b6b8b2f198b87` 接续，处理 #46 的筛选汇总、#486 与 #491 的目录重复请求，并补充 #539 的分页和 URL 恢复证据。旧根工作树中的未提交补丁只按所属片段移植；Shared Flow、读副本、写后 fresh 读取和生命周期防护沿用主线。

## 用户流程与边界

进入 Sources 或 Networks，选择日期，搜索并组合状态与分组条件，查看全部匹配对象的 Σ。点击 Clicks 列按数值升降序排列，翻到第二页，刷新或重开分享链接后仍能恢复同一范围和顺序。无匹配对象时，计数和金额为零；比率按现有分母约定显示。数据请求失败须保留错误状态，不能把失败伪装成零数据。

指标排序仅开放本批已验收的 Sources 和 Networks。已有普通字段排序保持原路径，`page=1` 继续代表第二页。Networks 的联盟指标继续按当前 Offer 归属计算，不改写历史归因。Sources 的排序与显示共用日期、转化状态、成本及 traffic-loss 口径。现有 CSV 与批量选择在指标排序下使用相同的时间和筛选参数。

本批不关闭 #491 的 Bot/UC/状态收入列和编辑器本地化，不包含 #538 的新批量业务操作；#539 的其他对象、跳页与键盘要求按实际结果保留。#46 如仍有其他对象范围未完成，记录本批证据后继续开放。

## 实施顺序

1. 在干净候选分支运行新增回归，确认旧实现会在过滤汇总、指标排序或目录请求上失败，提交 RED 检查点。
2. 移植后端匹配 ID 查询、聚合与稳定排序分页；移植前端参数、统计作用域、缓存失效和按需目录读取；同一组测试转为 GREEN。
3. 本地真实应用和浏览器验证非零两页、无匹配、并列值、零值、日期切换及 URL 恢复。mock UI、真实本地数据库和真实远端业务分别记账。
4. 受审的固定业务脚本通过候选 `dev:remote` 核对真实 D1/AE/KV、匹配 ID、排序与总计。已完成或结果未明的远端写入不重放，新增样本使用单次写入意图日志，不自动删除测试对象。
5. 独立审查后冻结候选，运行一次完整 preflight，正常推送并发布真实 status；合并 PR 后经受控发布入口部署，再核对真实线上版本、健康、关键绑定和 DO 连续性，回记 Issue。

## 验收矩阵

| 场景 | 通过条件 |
| --- | --- |
| 匹配全集 | 至少 26 个匹配对象，另有带指标的排除对象；Σ 对应匹配全集，不随当前页变化 |
| 空结果 | 全局有指标但筛选零行时，计数和金额为零，刷新后相同 |
| 双向排序 | 10 与 2 按数值排序；同值以稳定 ID 顺序排列；零和缺失指标保留 |
| 两页 | 每页 25 条，第一页与第二页 ID 不重叠，合并恰好覆盖匹配集合 |
| 日期与缓存 | 日期、筛选、排序列和方向进入缓存语义；fresh 绕过缓存，成员或对象编辑后不复用错误范围 |
| URL | 搜索、状态、分组、日期、方向、每页条数和第二页能在刷新或重开链接后恢复 |
| 请求收敛 | Sources/Networks 首屏不额外获取自身完整目录；必要筛选目录按需读取并缓存 |
| 失败边界 | 非法日期、未知排序、超限、D1/AE/KV 故障按契约处理；不输出私有查询或上游响应 |

真实远端样本使用明确的记录清单和预期总计；本地固定夹具可使用 35 次点击等已知总计。不能把本地样本数字直接写作远端结果。`dev:domain` 当前执行已部署后端，只可补充前端与现役 API 联调，不能认证本批候选后端。

2026-11-28 无 TUN 探针已完成一次完整启动、健康请求和关闭：候选 remote-mode Vite 约 77 秒进入 ready，本地健康在约 100 秒返回 HTTP 200、`status=degraded`、`db=unreachable`；关闭完成。该环境失败不授予 local-remote stage。自有域名直连的现役健康则为 `ok`、schema `1.60.0`。独立只读观察已选出同一固定历史窗口内 30 个活跃 Sources（181 点击）和 39 个匹配 Networks（160 点击），原始观察及清单保留在被忽略的本地证据目录，没有新增远端对象。

若原生绑定仍受阻，沿用用户已明确授权的受控 `--bypass` 发布模式，在独立审查、正常 PR、真实 preflight 及 D1/DO/capture/上传/健康保护完成后发布，随后单独核验已部署版本的真实只读业务。该路径不生成 strict stage，不授予 reader floor；发布后业务结果也不能回填为发布前候选验收。Issue 只按实际覆盖范围收口。

独立后端审查保留两项数据规模边界，由 #46 续跟：聚合在筛选前遇到全局超过 20,000 组会受控返回 502，继续收窄对象筛选不能消除该上限；第二次取行对超过 JavaScript 安全整数范围的实体 ID 仍可能丢失精度。当前选定的实际样本未触发这些边界，不将其描述为已经修复。#486 还包含其他对象排序矩阵与对标性能范围，本批只回记 Sources/Networks 的实际验收，不自动关闭整项。

## 状态

已提交本分支的 RED 检查点 `5cef82e6d4dfea76284222f85a8fa852866c5a99`。相同 5 项后端回归已转绿，相关 7 套共 139 项通过；前端定向 Vitest 14 项通过；新验收脚本及既有 stage 包装器 23 项通过。后端与前端分别完成类型、格式及 ESLint 检查。上述均为本地结果，浏览器 mock、真实数据业务验收和部署继续独立记账。

具体最终 SHA/tree、完整 preflight、浏览器命令与退出码、真实远端证据、独立审查和部署 UUID 在本批 PR 与 #589 回记。环境失败不记为通过，未执行的验收保留待完成。


