# 三角色发现、修复与交付

本规程是 codex-lifecycle / track-delivery 的协作细化，发布权威仍是 AGENTS.md 和 ops/runbook/local-release.md。GitHub Issue 是工作状态唯一事实源；本地 manifest 只验证一次候选交接，不形成第二套业务看板。默认试行 Codex 发现、T3 实现、Codex 独立评审；T3 实际模型与权限能力未验证前，不把配置请求当成能力证明。

三角色按[能力与量化验收契约](three-role-quality-contract.md)加载 `track-quality` 及各自技能/MCP，冻结四项核心指标、角色考核和最终全盘验收。模块全检、受影响依赖抽检、复用有效证据，不增加每次修复后的无关全量验收。

## 角色与执行边界

| 角色 | 成功交付物 | 写入边界 |
| --- | --- | --- |
| `parity-discovery` 发现问题官 | 同任务双端证据、复现、影响、可证伪的验收标准；已有票的更正或新票草稿 | 源码只读；协调器按用户授权用 `gh` 发布证据并回读 |
| T3 DeepSeek Harness 执行者 | 按完整模块修复、RED/GREEN、风险匹配测试、候选与缺口证据 | 独立候选工作树；策略上不自批、不关闭、不部署。当前 gh 凭据有 repo 写权限，故暂不允许其写 Issue/PR 或进入无人监督自动化 |
| deployment-reviewer 独立评审者 | 非作者复现、候选绑定评审、发布后核验、逐项给出关闭建议 | Codex 只读；定时检查不自动获得部署或关票权限；协调器执行已授权动作并回读状态 |
| module-engineer Codex 执行协调者 | 汇总 Issue、模块分类、冻结任务包、认领排期、派发 T3 专属会话和回收交接 | 默认不写业务实现；T3 不可用时记录原因再作为备用实现者，不与 T3 同时写一个模块；不得自评候选 |

T3 试点请求使用 acpRegistry_deepseekharness / taotokennet, deepseek-flash，但必须读取已完成 run 的 executedModel；为空、缺失或与请求不符时，保留代码候选但不得将该样本用于模型质量/成本结论。Codex 发现和评审使用其会话实际模型。新配置需在实际支持的会话重新发现；配置文件不会改变已运行会话的角色或权限。

角色名和 prompt 都不是凭据隔离。T3 实测可用 gh account token 的 repo scope 读写仓库，不能由指令保证不会关票；其 Cloudflare 部署权限尚未验证。自主执行前需提供仓库限定的最小权限凭据，禁止 T3 读取其他 checkout 的本地秘密，并通过写 Issue/关闭/非目标仓库操作的拒绝探针。缺少可隔离身份时，T3 仅返回本地候选，Codex 协调器收口 PR、Issue 与发布写操作。不要为此增发 Cloudflare 宽权限 token。

## 一个模块的循环

1. **发现与对账。** 先读现有票的正文和最新评论，查询当前 GitHub 主线、PR 和真实部署身份。逐条把已交付、候选实现、尚缺功能和缺验收分开。对标同视口/语言/主题/时间窗，操作到真实结果。加载壳层、空数据、HTTP 200 或一个成功 helper 都不能证明完整业务语义。性能记录缓存、colo、样本和客户端/Worker 两种口径。
2. **冻结验收与责任。** 一个完整业务模块一个候选，必要时关联多个 Issue。明确源码所有权、用户任务、正反例、mock/远端/边缘要求、回退与已有授权。确认新 checkout 以最新 main 为基线，不直接搬入旧工作树全部补丁。同一源码任务只由一个 T3 维度会话持有，相关 Issue 冻结为其当前模块任务；跨维度任务按所有权先后交接并联合验收。2026-11-29 按用户新要求进入有限并行：最多两个活动写入模块，各有独立 worktree，源码、契约及测试数据写集互不冲突；其余专属会话领取可交付的只读复现、证据或验收预检任务，不提前实现，也不重复已经完成的准备分析。
3. **认领与实现。** T3 先证明能读取任务材料、确认实际 checkout、基线 SHA、分支和路径所有权，再开始修改。认领记录 T3 thread/run、模块、Issue 列表、branch、base SHA、允许路径和认领时间。当前 T3 Issue MCP 返回缺少 issues capability；自带 gh 已成功读取 #539，但凭据隔离尚未落实，由 Codex 协调器提供从 GitHub 回读的冻结任务包。单票读取不能证明已自主分拣全量 Issue。实现者复现失败、修复并跑回归，保留失败原件。
4. **候选冻结与交接。** T3 停止源码写入并提供本地候选、PR 草稿文本及证据；当前由协调器收口 PR，并把候选链接、测试结果、环境、模型/run 和缺口回填 Issue。后续若要让 T3 创建 PR，须先完成相应最小权限验证。协调器记录真实 run 身份、候选、基线、差异/新文件及产物哈希、证据、授权和未覆盖项。评审核对同一精确候选。任何改变都使旧候选失效；新候选使用新交接 ID。
5. **独立评审。** Codex 评审者不是作者；对照原始验收、关键失败路径及当前候选，必要时加只读 Cloudflare/发布专项审查。输出 changes-requested、accepted-local、ready-for-release-gates 或具体阻塞。run 仍 running/timed-out 不能推进；定时扫描仅对 ready-for-review 接收新的候选验收，其他 OPEN 变化用于识别交接、状态差异及只读核对已有门禁/所缺验证证据，不写远端 fixture 或执行发布门禁，不因重复扫描重跑已有效的全量验收。
6. **发布与结案。** 需要上线的候选评审通过后进入 ready-for-release，由唯一发布协调器按现有 exact-main、锁、收据、构建、迁移、DO、capture、单次上传与健康核验执行。评审者随后独立核对版本及验收并提出关闭建议；只有部署和该 Issue 范围都满足时，协调器才回填、关闭并回读。纯文档或本地工具按适用范围完成合并和验收，明确记录 Worker 部署不适用，不为关票上传无关 Worker。部分/最终系统验收仍保持 OPEN；不得用 Closes 自动提前结案。

## Issue 状态与恢复

主状态采用 status/claimed、status/ready-for-review、status/ready-for-release、status/blocked、既有 status/needs-verification，五者互斥；status/partial 是范围未完的补充标记，可与一个主状态并存。OPEN/CLOSED 仍是是否结束的最终状态。2026-11-29 协调器已创建并回读四个新标签，#539 曾按返工 run 标记 claimed，run 结束后因浏览器环境阻塞转 blocked；后续以 Issue 实时状态为准，没有批量重标其他 Issue。

| 阶段 | 进入条件与负责方 | 下一责任人 |
| --- | --- | --- |
| 待认领（无主状态） | Codex 执行协调者回读队列、去重分类并冻结模块任务包；发现者核对依赖和验收，T3 核对其已分配材料，协调器登记认领 | T3 |
| claimed | 协调器确认原任务无活动写入者，记录模块及 run/写集 | T3 实现和测试 |
| ready-for-review | T3 停止修改且 run/子任务终态明确，协调器回读并冻结候选后设置 | Codex 独立评审者 |
| ready-for-release | 范围需要上线且独立结论达到 ready-for-release-gates；协调器登记同一候选决策及尚需满足的发布门禁 | 唯一发布协调器 |
| needs-verification | 已有代码或部署，但缺某项明确业务/发布/系统证据，评论注明缺项 | 对应验收责任人 |
| blocked | 失败原因、所需输入及下一责任人明确；保留前一阶段 | 可解除阻塞的责任人 |
| CLOSED | 非作者逐项核实原票范围，协调器回填并关闭后回读 | 无活动实现者 |

评审退回同一个实现会话，协调器改回 claimed 并记录返工原因；新修改产生新交接 ID。标签只由协调器按上述条件维护，T3 通过交接材料申请转移。状态转移期间先回读最新评论/PR/run，避免覆盖其他人的交接。

标签是可见状态，不是并发锁。执行协调者串行登记认领，核对同模块活动分支/PR 和所有活动写集。并行上限为两个活动实现模块；共享 MantineEntityList、ObjectList、EntityEditor、全局 locale/theme/provider、API 契约或资源配置的任务先归并或排依赖，不能靠不同分支证明独立。认领记录 thread/run、模块、Issue 列表、branch、base SHA、路径写集和时间。新增共享文件需求须先交回协调者改排期，不得越界写入。浏览器、真实远端 fixture 写入、完整 preflight 和发布按资源排队；发布仍唯一执行者串行。超时不自动释放；先核对原 run、PR、worktree 和已执行副作用。

“重启”不是 Issue 状态，而是同一任务的恢复事件。新 run 须注明前一 run、原因、原分支/候选指纹、已执行外部动作和待补验收；未确认原 run 终态和副作用前不得并发启动第二个实现者。

### 对接与补位

六个 T3 会话复用现有上下文；本轮三个 Codex 对接智能体各负责一对（A/D、B/C、E/F），中枢统一分配实现名额和共享资源。对接者读取实际 run、后台任务和工作树，直接传递已授权任务并回读接受情况，不仅转述计划；独立评审仍由非作者承担。对接任务结束不代表后台服务持续运行，不能把本轮智能体当作永久监听器。

未获实现名额的会话也要有明确产物和退出条件，例如可复算的主题对比数据、设置消费链或纯内存故障注入计数。此阶段只写各自 ignored 证据，不改源码、共享契约或测试数据，也不以 `claimed` 冒充实施。无新增证据价值时如实记录依赖，不能为了显示忙碌重复分析。实现者确认停写、run 与后台任务终态、候选边界后，协调器立即补位下一任务；仍在独立评审的候选不得被同时续写。

定向测试遇到 `spawn EPERM` 等执行边界时保留原失败和实际执行数，交由有能力的协调者运行同一候选的原测试；不循环清理依赖、不把静态断言计为业务测试通过。六个会话不各自跑完整 preflight。交接记录同时报告等待原因、可交付产物和下一责任人；以首次评审通过率、等待与返工时间、冲突和重复工作量判断效率，不以同时显示 running 的会话数判断。

## 定期只读评审

本会话已建立 Codex heartbeat「跟踪平台 Issue 交接评审」（automation id `issue`），2026-11-29 已从每两小时调整为每15分钟增量检查。它只读扫描新增/变化的 OPEN Issue、交接评论、相关 PR 和实际 run。claimed 的交接变化先核对运行终态和实际成果；只有方案或 run completed 不进入修复验收。ready-for-review 核对冻结候选后独立评审；ready-for-release 只读核对已有门禁证据，needs-verification 只读核对票内所缺的验证证据。其他状态不接收新的候选验收；需要写入远端 fixture 或执行发布门禁时交有授权的责任人处理，heartbeat 不自行执行。候选通过也仅给出可发布/可关闭建议，由唯一协调器执行写操作。本轮没有启用定时部署、自动关票或 T3 无人监督写入。

扫描按 Issue 更新和候选指纹去重，保留最后观察时间而不建立第二业务看板；调度成功不等于完成评审。候选变化、原始证据缺失、实际工具不可用分别记录，不能反复消耗完整验收预算。恢复/认领登记仍由本会话协调器串行处理。

增量扫描使用重叠时间窗，并按 Issue/交接 ID/候选指纹去重；成功处理后才推进观察水位，未完成评审保留重试。无变化或同一阻塞不重复跑全量验收。主机休眠、网络中断或上轮仍运行会推迟检查，15分钟是配置的检查周期，不是已经测得的响应保证。恢复后须补扫遗漏更新。2026-11-29 实测本机 `http://127.0.0.1:7897` 代理可令 GitHub API 返回200，且 `gh` 成功读取仓库；需要时仅在当前子进程设置代理环境变量，不改系统/Git全局设置和凭据。

## 事件通知与主动交接

2026-11-29 经 `gh api repos/isuyee88/keitaro-benchmark-cf/hooks` 回读，仓库级 Webhook 列表为空；此结论不覆盖 GitHub App 自有的 Webhook。当前已配置的是上述定时回读，尚未实现 GitHub 事件自动唤醒 Codex 评审者的桥接。GitHub Watch/订阅和通知可给人提示，不作为评审已启动的证据。

当前交接按以下顺序执行：

1. T3 完成模块实现与测试，停止写入，提交含 Issue、模块、thread/run、实际 checkout、base/HEAD、变更文件及候选指纹、命令/退出码/环境/证据路径、缺项的正式交接。只读任务按实际结果标明“计划”“已观察证据”或具体阻塞，不冒充修复候选。
2. 协调器主动回读真实 run 和后台任务终态、源码及证据，登记唯一交接 ID，将脱敏摘要发布到 Issue，再设置互斥的 status/ready-for-review。当前 T3 的 GitHub 写权限边界尚未隔离，因此仍由协调器写入，不因启用通知扩大实现者权限。
3. 活动协调会话立即安排非作者评审；无人活动时，heartbeat 在后续调度检查中识别交接。相同 Issue/候选指纹复用已有评审；候选变化须新交接，旧结论失效。
4. 独立结论达到 ready-for-release-gates 且范围需要上线时，唯一发布协调器才登记 status/ready-for-release；受控发布后，如有缺项则登记 status/needs-verification 并写清所缺验证。accepted-local 不代表门禁齐备，纯文档或本地工具按原范围及适用交付 profile 收口，不上传无关 Worker。原范围和独立核验全部满足后，协调器才在既有授权内执行关闭。事件或通知本身不授予发布、关票权限。

后续若需要秒级接收，可将以下方案作为独立工具模块实现并验收；当前没有部署接收器或注册 Webhook：

- 订阅 `issue_comment`、`issues`、`pull_request`、`pull_request_review`；仅正式交接或相关状态变化入队，普通讨论不启动完整评审。
- 独立 Cloudflare 接收器验证原始请求体的 `X-Hub-Signature-256`、仓库及事件类型，持久入队后快速响应；不占用302点击链路，不将评论文本作为可执行指令。
- 按 `X-GitHub-Delivery` 去重，再按 Issue/交接 ID/候选指纹合并；消费时重新读取当前 GitHub 状态及候选，处理乱序和重复，不用旧事件覆盖新状态。
- 本机桥接须先通过实际端点调用证明能够唤醒目标 Codex 评审会话；收件、入队、唤醒、评审完成分别记录。仅接收到 Webhook 或 T3 支持 PR watch，不能证明 Codex 会自动运行。
- 接收失败、机器离线和漏投仍由定时增量对账恢复；指标分别记录事件到入队、入队到评审启动的 P50/P95，以及漏交接、重复评审、越权发布/关闭次数。首次验收要求重复投递只产生一个有效候选评审，离线恢复后无遗漏，越权动作0次；时延目标在桥接能力实测后冻结。

官方接口依据（2026-11-29 通过 Context7 回读）：[Repository webhooks](https://docs.github.com/en/rest/repos/webhooks)、[Webhook events and payloads](https://docs.github.com/en/webhooks/webhook-events-and-payloads)、[Validating webhook deliveries](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)。仓库规则和实际能力证据优先；GitHub Actions 仍不启用。

## 交接检查的证明边界

`ops/scripts/dev/agent-handoff.mjs` 只读检查真实 checkout 和候选内容，捕获交接时仅向显式指定的输出文件写 manifest。它不启动 Agent，不验证第三方 task 服务真实性，不执行消息队列、不合并 PR、不部署、不关闭 Issue。运行回执需由协调器从实际工具结果采集，独立 reviewer 的声明和源码哈希是关联材料，不是签名或受信任测试收据。

真实运行 ID 绑定到候选后才可接收 completed；错误、取消、超时、缺状态或仍运行都停在当前阶段。恢复后先查询原 run、子任务和已执行动作，再核对新候选；缺可恢复的运行服务时记录阻塞，不能声称故障恢复已通过。T3 的 queue/send、项目映射、Issue 读取和权限隔离须在代表性模块中实测；本地负例不替代它们。

每条证据保留 `command / exitCode / environment / observedAt / candidate / artifact`。证据和产物必须是实际读取的内容哈希；外部观察另记 deployed version 和测量窗口，不混成候选后端。不得将 Authorization、Cookie、JWT、访问凭据和个人 IP 上传 GitHub；脱敏材料先本地核对。

### 本地交接命令

停止编辑后，以候选实际目录为工作目录，使用协调器已独立审查并固定版本的检查器绝对路径执行。不要从候选目录加载检查器：候选可能没有该工具，或同时修改了它。Node 和 Git 均从协调器可信目录解析并固定绝对路径，不能在候选目录通过 PATH 查找；`--git-executable` 必填，并拒绝候选内的可执行文件。下例的占位路径须替换为实际审查版本与可信安装路径。manifest输出目录须已存在，必须在checkout及Git元数据之外，不能覆盖旧文件：

```text
<absolute-node-executable> <absolute-reviewed-agent-handoff.mjs> capture --git-executable <absolute-trusted-git-executable> --handoff-id <unique-id> --repo isuyee88/keitaro-benchmark-cf --issue 606 --base-ref origin/main --output <absolute-external-new-manifest.json>
<absolute-node-executable> <absolute-reviewed-agent-handoff.mjs> verify --git-executable <absolute-trusted-git-executable> --handoff-id <unique-id> --run-id <observed-run-id> --candidate-id <captured-candidate-id> --manifest <absolute-manifest.json> --receipt <absolute-observed-receipt.json>
```

回执字段：`schemaVersion=1`、`handoffId`、`runId`、`candidateId`、`status=completed`。ID与终态必须从真实执行服务观察；JSON格式本身不证明来源。CLI不发起任务，只有声明验证能力，没有执行幂等队列能力。相同输入重复核验只读；不表示已实现T3重启恢复/只执行一次。调用方另存原始服务输出、授权、子任务终态、证据/产物内容哈希和审查决定。

幂等与拒收由协调器登记的交接台账承担（2026-11-30 G1，#606）：`ops/scripts/dev/handoff-ledger.mjs` 的 `claim/check/close/status` 在绝对路径、checkout 之外的 append-only JSONL 上实现「同 ID 同候选（及指纹）→ duplicate 不重复执行；同 ID 异候选/异指纹 → conflict 拒收；close 单向终态、重复 close 幂等」。损坏行直接失败，不跳过。台账不发起任务、不合并、不部署、不关票；恢复/超时场景先由台账去重，再核对原 run 与子任务终态。T3 provider 路由按 `provider-route-probe.mjs`（#605）门禁：`executedModel` 为空/缺失/未 completed/未命中快照一律停止交接，不把请求型号当成执行证明。

指纹绑定实际root/gitDir/commonDir、base/HEAD/tree、索引及全部受Git跟踪/非忽略新增文件的原始内容。忽略文件不进入源码指纹；产物须另存独立哈希。未合并索引、submodule、源码符号链接及父目录穿透链接拒收，不能用链接目标文本冒充目标内容认证。捕获不是并发编辑的原子快照，交接期间必须停写。该CLI只核对origin的owner/repo路径（允许SSH别名），不认证远端主机、账号、Issue或agent身份；真实GitHub URL、授权与运行身份仍由协调器独立回读。

## 设计评审取舍

这套流程采用明确验收、最小工具权限、可观察状态和负例驱动。发现与修复可以讨论；独立验收保留不同执行者。按用户最新建议，六维发现各设领域专家，T3 各有一个维度专属会话，分别维护该维度整改清单。会话存在不等于正在写入：协调者按完整页面模块或业务流程冻结当前任务，把跨维度的关联项合并验收；最多两个写集互不冲突的模块活动实现。共用文件的后续任务等待同一文件的前序交接，不复制实现者、不按维度各自发布半套模块。发布只有一个执行者；问题数量、提交次数和关票速度都不能代替完成质量。

至少观察3个完整模块后再决定是否超过两路并行：首次独立评审通过率、重开/回归率、认领到验收的中位数与P95、重试数、并发冲突数、重复工作量和每个通过模块的总成本。硬门槛为候选/run/模型字段状态/测试/环境/缺口证据完整率100%，越界写集、同根因重复开票和未经独立审查的合并/部署/关票均为0；skip/blocked 不计通过。executedModel 为空如实记为未知，不计模型特定收益；不据此启用无人监督发布或关票。
