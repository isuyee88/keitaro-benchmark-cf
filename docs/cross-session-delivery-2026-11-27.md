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
