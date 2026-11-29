# 三角色发现、修复与交付

本规程是 codex-lifecycle / track-delivery 的协作细化，发布权威仍是 AGENTS.md 和 ops/runbook/local-release.md。GitHub Issue 是工作状态唯一事实源；本地 manifest 只验证一次候选交接，不形成第二套业务看板。默认试行 Codex 发现、T3 实现、Codex 独立评审；T3 实际模型与权限能力未验证前，不把配置请求当成能力证明。

三角色按[能力与量化验收契约](three-role-quality-contract.md)加载 `track-quality` 及各自技能/MCP，冻结四项核心指标、角色考核和最终全盘验收。模块全检、受影响依赖抽检、复用有效证据，不增加每次修复后的无关全量验收。

## 角色与执行边界

| 角色 | 成功交付物 | 写入边界 |
| --- | --- | --- |
| `parity-discovery` 发现问题官 | 同任务双端证据、复现、影响、可证伪的验收标准；已有票的更正或新票草稿 | 源码只读；协调器按用户授权用 `gh` 发布证据并回读 |
| T3 DeepSeek Harness 执行者 | 按完整模块修复、RED/GREEN、风险匹配测试、候选与缺口证据 | 独立候选工作树；策略上不自批、不关闭、不部署。当前 gh 凭据有 repo 写权限，故暂不允许其写 Issue/PR 或进入无人监督自动化 |
| deployment-reviewer 独立评审者 | 非作者复现、候选绑定评审、发布后核验、逐项给出关闭建议 | Codex 只读；定时检查不自动获得部署或关票权限；协调器执行已授权动作并回读状态 |
| module-engineer Codex 执行者 | 仅在 T3 不可用、能力门禁失败或用户明确要求时作为备用执行者 | 默认闲置；启用须记录原因，不能与 T3 同时写一个模块 |

T3 试点请求使用 acpRegistry_deepseekharness / taotokennet, deepseek-flash，但必须读取已完成 run 的 executedModel；为空、缺失或与请求不符时，保留代码候选但不得将该样本用于模型质量/成本结论。Codex 发现和评审使用其会话实际模型。新配置需在实际支持的会话重新发现；配置文件不会改变已运行会话的角色或权限。

角色名和 prompt 都不是凭据隔离。T3 实测可用 gh account token 的 repo scope 读写仓库，不能由指令保证不会关票；其 Cloudflare 部署权限尚未验证。自主执行前需提供仓库限定的最小权限凭据，禁止 T3 读取其他 checkout 的本地秘密，并通过写 Issue/关闭/非目标仓库操作的拒绝探针。缺少可隔离身份时，T3 仅返回本地候选，Codex 协调器收口 PR、Issue 与发布写操作。不要为此增发 Cloudflare 宽权限 token。

## 一个模块的循环

1. **发现与对账。** 先读现有票的正文和最新评论，查询当前 GitHub 主线、PR 和真实部署身份。逐条把已交付、候选实现、尚缺功能和缺验收分开。对标同视口/语言/主题/时间窗，操作到真实结果。加载壳层、空数据、HTTP 200 或一个成功 helper 都不能证明完整业务语义。性能记录缓存、colo、样本和客户端/Worker 两种口径。
2. **冻结验收与责任。** 一个完整业务模块一个候选，必要时关联多个 Issue。明确源码所有权、用户任务、正反例、mock/远端/边缘要求、回退与已有授权。确认新 checkout 以最新 main 为基线，不直接搬入旧工作树全部补丁。一个模块内相关 Issue 共用一个 T3 执行会话；试点串行，未来完成扩容评估后也仅允许源码/数据写集不相交的独立模块并行。
3. **认领与实现。** T3 先证明能读取任务材料、确认实际 checkout、基线 SHA、分支和路径所有权，再开始修改。认领记录 T3 thread/run、模块、Issue 列表、branch、base SHA、允许路径和认领时间。当前 T3 Issue MCP 返回缺少 issues capability；自带 gh 已成功读取 #539，但凭据隔离尚未落实，由 Codex 协调器提供从 GitHub 回读的冻结任务包。单票读取不能证明已自主分拣全量 Issue。实现者复现失败、修复并跑回归，保留失败原件。
4. **候选冻结与交接。** T3 停止源码写入并提供本地候选、PR 草稿文本及证据；当前由协调器收口 PR，并把候选链接、测试结果、环境、模型/run 和缺口回填 Issue。后续若要让 T3 创建 PR，须先完成相应最小权限验证。协调器记录真实 run 身份、候选、基线、差异/新文件及产物哈希、证据、授权和未覆盖项。评审核对同一精确候选。任何改变都使旧候选失效；新候选使用新交接 ID。
5. **独立评审。** Codex 评审者不是作者；对照原始验收、关键失败路径及当前候选，必要时加只读 Cloudflare/发布专项审查。输出 changes-requested、accepted-local、ready-for-release-gates 或具体阻塞。run 仍 running/timed-out 不能推进；标签建立后定时扫描仅对 ready-for-review 候选开展验收，其他 OPEN 变化只用于识别交接和状态差异，不因重复扫描重跑已有效的全量验收。
6. **发布与结案。** 需要上线的候选评审通过后进入 ready-for-release，由唯一发布协调器按现有 exact-main、锁、收据、构建、迁移、DO、capture、单次上传与健康核验执行。评审者随后独立核对版本及验收并提出关闭建议；只有部署和该 Issue 范围都满足时，协调器才回填、关闭并回读。纯文档或本地工具按适用范围完成合并和验收，明确记录 Worker 部署不适用，不为关票上传无关 Worker。部分/最终系统验收仍保持 OPEN；不得用 Closes 自动提前结案。

## Issue 状态与恢复

主状态采用 status/claimed、status/ready-for-review、status/ready-for-release、status/blocked、既有 status/needs-verification，五者互斥；status/partial 是范围未完的补充标记，可与一个主状态并存。OPEN/CLOSED 仍是是否结束的最终状态。2026-11-29 协调器已创建并回读四个新标签，#539 曾按返工 run 标记 claimed，run 结束后因浏览器环境阻塞转 blocked；后续以 Issue 实时状态为准，没有批量重标其他 Issue。

| 阶段 | 进入条件与负责方 | 下一责任人 |
| --- | --- | --- |
| 待认领（无主状态） | T3 可读全量队列后提出模块分组；发现者核对重复、依赖和验收，协调器登记认领 | T3 |
| claimed | 协调器确认原任务无活动写入者，记录模块及 run/写集 | T3 实现和测试 |
| ready-for-review | T3 停止修改且 run/子任务终态明确，协调器回读并冻结候选后设置 | Codex 独立评审者 |
| ready-for-release | 独立评审通过同一候选；协调器登记决策及尚需满足的发布门禁 | 唯一发布协调器 |
| needs-verification | 已有代码或部署，但缺某项明确业务/发布/系统证据，评论注明缺项 | 对应验收责任人 |
| blocked | 失败原因、所需输入及下一责任人明确；保留前一阶段 | 可解除阻塞的责任人 |
| CLOSED | 非作者逐项核实原票范围，协调器回填并关闭后回读 | 无活动实现者 |

评审退回同一个实现会话，协调器改回 claimed 并记录返工原因；新修改产生新交接 ID。标签只由协调器按上述条件维护，T3 通过交接材料申请转移。状态转移期间先回读最新评论/PR/run，避免覆盖其他人的交接。

标签是可见状态，不是并发锁。试点阶段每个时刻只允许一个活动实现模块，发现和只读评审可以并行；前文的独立模块并行是后续扩容条件，须先明确排期/认领约束并完成试点评估。认领前协调器检查同模块活动分支/PR。认领记录 thread/run、模块、Issue 列表、branch、base SHA、路径写集和时间。超时不自动释放；先核对原 run、PR、worktree 和已执行副作用。

“重启”不是 Issue 状态，而是同一任务的恢复事件。新 run 须注明前一 run、原因、原分支/候选指纹、已执行外部动作和待补验收；未确认原 run 终态和副作用前不得并发启动第二个实现者。

## 定期只读评审

本会话已建立每两小时运行一次的 Codex heartbeat「跟踪平台 Issue 交接评审」。它只读扫描新增/变化的 OPEN Issue、交接评论、相关 PR 和实际 run；标签未建立时依据明确交接评论找候选。无变化不重测、不重复通知。候选通过也仅给出可发布/可关闭建议，由唯一协调器执行写操作。本轮没有启用定时部署、自动关票或 T3 无人监督写入。

扫描按 Issue 更新和候选指纹去重，保留最后观察时间而不建立第二业务看板；调度成功不等于完成评审。候选变化、原始证据缺失、实际工具不可用分别记录，不能反复消耗完整验收预算。恢复/认领登记仍由本会话协调器串行处理。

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

指纹绑定实际root/gitDir/commonDir、base/HEAD/tree、索引及全部受Git跟踪/非忽略新增文件的原始内容。忽略文件不进入源码指纹；产物须另存独立哈希。未合并索引、submodule、源码符号链接及父目录穿透链接拒收，不能用链接目标文本冒充目标内容认证。捕获不是并发编辑的原子快照，交接期间必须停写。该CLI只核对origin的owner/repo路径（允许SSH别名），不认证远端主机、账号、Issue或agent身份；真实GitHub URL、授权与运行身份仍由协调器独立回读。

## 设计评审取舍

这套流程采用明确验收、最小工具权限、可观察状态和负例驱动，避免只靠角色提示词接力。发现与修复可以讨论；独立验收保留不同执行者。模块实现默认串行，发现和评审只在不争写共享文件且证据相互独立时并行。发布只有一个执行者；问题数量、提交次数和关票速度都不能代替完成质量。

至少观察3个完整模块后再决定扩大：首次独立评审通过率、重开/回归率、认领到验收的中位数与P95、重试数、并发冲突数、重复工作量和每个通过模块的总成本。硬门槛为候选/run/模型/测试/环境/缺口证据完整率100%，未经独立审查的合并、部署、关票为0；skip/blocked 不计通过。先用一个模块校准，再完成3至5个模块比较基线；不据此启用无人监督发布或关票。
