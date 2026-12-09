# Codex CLI：配置、工具验收与故障恢复

本手册约束本仓的 Codex 工具链；交付状态跟踪 [Issue #181](https://github.com/isuyee88/keitaro-benchmark-cf/issues/181)。生产 / D1 / DO 发布门禁以 [local-release.md](local-release.md) 与 `ops/run.mjs` 为准；CI 门禁以 `.github/workflows/ci.yml` 与 `ops/scripts/dev/delivery-gates.mjs` 为准（原引用的 `deploy.md`、`cicd.md`、`docs/github-workflow.md` 均不存在，已于 2026-12-10 清理）。

## 控制面与 PDCA

AGENTS.md 保存项目约束，config.toml 声明权限和工具，Skills 保存阶段方法，Agent 承担有界任务，脚本/CI执行可重复检查。指令不能替代技术门禁；本仓默认配置也不能证明当前宿主实际开启沙箱。系统、开发者和当前用户指示优先。

| 阶段 | 入口 | 可验收证据 |
| --- | --- | --- |
| Plan：搜索 | rg、Git、仓库文档；GitHub MCP 查实时工作项；Cloudflare 官方文档、Context7 查平台/API | 来源、版本或 commit、日期；假设与已验证事实分开 |
| Plan：记忆与规划 | memory 精确类别过滤；Issue 的范围、验收、回退；复杂变更使用 planner/architect | 不全图扫描冒充分类；可执行的验收条件 |
| Do：执行 | 适用 Skill、显式责任范围的实现 Agent、TDD；外部写入走 gh/仓库 wrapper | 最小差异、失败测试到修复的证据；保留其他任务变更 |
| Check：测试与评审 | 离线策略测试、构建/类型、实际只读 MCP 调用、独立 reviewer | 命令、退出码、环境、证据层次、已知缺口 |
| Act：发布与复盘 | 既有 PR/Preview/发布门禁；复盘改进回写 runbook/Skill | 云端验收后才能关闭发布目标；未通过的事项继续留在 Issue |

重复出现的故障按“触发条件 → 根因 → 修复 → 防复发验证”归档；只记录能长期复用的知识，不复制 Issue/Git 可恢复的流水账。

## 四层证据

1. 配置解析：文件结构、入口、URL、白名单、默认沙箱正确。
2. Codex 运行时发现：项目会话里真正初始化服务并列出允许的工具。
3. 实际调用：工具返回成功；记忆另验写入后重启读取，浏览器另验本地交互。
4. 交付验收：独立评审、CI、Preview，以及 runbook 要求的云端验收。

低层通过不能替代高层。认证标签 unsupported/notLoggedIn、资源列表为空、插件条目存在、模型自行声称成功，均不能单独证明工具不可用或已通过。通用图 memory 不等同 mem0，也没有本项目承诺的自动会话抽取。

## 仓库可复现检查

需要 Node 24 与 npm ci。离线检查无需 Codex、凭据或网络，已加入 CI verify 与 pre-push 对应变更类。

~~~powershell
npm run check:codex
npm run test:codex
npm run check:codex:effective
npm run smoke:codex
~~~

- check:codex：严格解析项目 TOML，检查五个 MCP（含 cloudflare_api 仅 search/docs）、GitHub 只读白名单及 X-MCP-Readonly、Skill入口、只读角色、部署路由和项目默认权限。
- test:codex：配置覆盖、敏感值不反射、SSE/JSON、超时、RPC/工具失败、缺失能力和部署拒绝路径。
- check:codex:effective：通过 codex mcp list/get 检查用户/项目合并结果；只声明配置层证据。
- smoke:codex：固定官方 HTTP 端点，initialize → tools/list → 一次只读 tools/call；输出无正文/凭据。独立 HTTP 检查不代表已通过 Codex 模型调用。

退出码：0 为检查通过，1 为策略/协议失败，2 为网络、认证或 CLI 环境不可用。每项独立报告；不能因部分成功把总结果改为通过。在线 smoke 使用 Node --use-env-proxy；不要为使其变绿而关闭 TLS 或放宽端点/工具白名单。

pre-push 从已提交而未推送的变更计算检查类；未提交文件需要手工运行上述命令。不要无目的运行 --full，它还会涉及远程 D1 检查。

## Windows 用户环境

本机用户级配置位于 $env:USERPROFILE/.codex，不能提交用户路径、令牌或记忆内容到仓库。初始化和升级保留时间戳备份；删除/清理及其他不可逆操作须单独获得用户明确授权。

- Windows Terminal 默认入口使用独立目录的 PowerShell 7。保留系统 PowerShell 5.1，避免影响系统组件。
- 两代 PowerShell 的用户 profile 调用 tools/Initialize-CodexUtf8.ps1：Console 输入/输出及原生命令管道 UTF-8；curl 指向原生 curl.exe；固定可执行入口顺序。
- PS7 新文本默认 UTF-8。PS5 文件读写必须显式指定 Encoding，JSON建议 UTF-8 无 BOM。不要全局覆写所有文件写入命令，避免向既有 GBK/UTF-16 文件追加时混合编码。
- -NoProfile 自动化应显式运行初始化 helper；在受限语言模式中 helper 不改变 .NET Console 编码。不能据此承诺所有旧程序或显式 GBK 文件自动变成 UTF-8。
- tools/start-codex.ps1 选择 npm 管理的 CLI；缺少 GITHUB_TOKEN 时从已登录 gh 的 keyring 临时读取，只注入本次子进程环境，退出后恢复原值。不会写入配置文件。底层凭据权限仍由 GitHub token 自身决定。
- Store/MSIX PowerShell 路径可能在 Codex 沙箱内拒绝访问；使用独立 runtime 路径。不要伪造不存在的 default_shell 配置键；升级时核对官方 schema、实际路径和严格解析结果。

~~~powershell
& "$env:USERPROFILE/.codex/tools/Test-CodexUtf8.ps1"
# 无 profile 的自动化：
pwsh -NoProfile -File "$env:USERPROFILE/.codex/tools/Test-CodexUtf8.ps1" -InitializeExplicitly
codex --version
Get-Command pwsh, codex, codex.exe
~~~

验收中文标准输入、JSON 双向管道、中文文件名以及原生 Node 读取；仅 chcp 显示65001不构成通过。新开终端/重启 Codex 才能继承新的启动环境；正在运行的 Desktop 内置 CLI 与终端 CLI 可以有不同版本，分别检查。

## 用户 MCP 基线

本机将 memory 与 Playwright 固定在用户 tools/mcp-runtime 的 package.json/package-lock.json，用绝对 node.exe 启动，避免 cmd/npx 启动解析及隐式升级。升级先备份锁文件、配置与数据，检查官方包来源、Node要求，再复验工具 schema；不能只改版本号。

- memory：数据在 .codex/memory/knowledge.jsonl，独立于 node_modules/npx 缓存。迁移前查实际 MEMORY_FILE_PATH 及旧默认位置，有旧数据先备份并复制，不删除源文件。只开放 create_entities/create_relations/add_observations/read_graph/search_nodes/open_nodes，不开放删除工具。这个白名单限制客户端工具暴露，不是底层文件访问隔离；同一图文件仅由一个服务实例写入，避免跨进程覆盖。
- 记忆检索使用 read_graph({entityTypes:["decisions_and_constraints"],observationLimit:...})，或 search_nodes 后 open_nodes；写入注明来源/适用范围。测试数据写独立 artifact 目录，不污染正式图。
- Context7：resolve-library-id 后 query-docs，选择与项目实际依赖相符的版本，保留源链接。公共匿名调用可用时不需要为了认证标签强行配置密钥；限流时明确归类。
- Playwright：官方 MCP，headless + isolated，使用独立 Edge 会话；禁用页面 WebMCP，不接管用户已有登录浏览器。客户端只暴露导航、快照和必要交互，不暴露 evaluate/run_code_unsafe/file_upload。浏览器交互依然可写远程页面，必须遵守对应业务操作授权。它不能替代仓库 Playwright Test 和 Preview E2E。
- GitHub：项目 MCP 使用服务端 X-MCP-Readonly 和客户端精确工具白名单；GitHub写操作仍走 gh。宽 scope token 不会因为 header 自动变成只读 token。
- Cloudflare：Docs MCP 不需要账户写权限。账户插件按实际需求启用，禁止向 MCP 注入宽权限发布令牌；插件商店列出条目不等于已安装。

本机确定性检查（不调用模型，结果含证据层次）：

~~~powershell
node "$env:USERPROFILE/.codex/tools/verify-local-mcp.mjs"
node "$env:USERPROFILE/.codex/tools/verify-codex-inventory.mjs"
# 可选：直接通过 Codex 运行时调用，不调用模型
node "$env:USERPROFILE/.codex/tools/verify-codex-runtime-calls.mjs" memory
~~~

前者在独立测试图里验证记忆持久化，再只读正式图，并使用本地 HTTP 页验证中文浏览器交互。inventory 脚本启动 Codex app-server 的临时项目会话，通过 mcpServerStatus/list 检查实际工具发现；runtime-calls 脚本通过 mcpServer/tool/call 发起预定义调用，可选 memory/context7/github/cloudflare_docs/playwright 范围。两者不消耗模型额度，不代替模型选择工具的行为验收。脚本和证据都保留在本机用户目录，属于可选环境验收，不进入仓库 CI。

## 故障归因、恢复与发布边界

| 信号 | 归因与处理 |
| --- | --- |
| 严格配置/白名单测试失败 | 配置缺陷；修复配置或入口后重新检查 |
| HTTP403、超时、缺少 token | 分开报告网络/认证可用性；保留状态码，不输出响应正文或令牌 |
| 工具发现成功但调用失败 | 按 RPC、工具 isError、输入 schema、版本逐层查；不把资源列表当工具列表 |
| 模型供应商 quota 已满 | 模型执行层受限；使用确定性检查继续验证，不归因到 MCP |
| 中文变问号/乱码 | 检查真实 shell 路径、profile/NoProfile、Console/管道/文件三个编码边界 |
| 升级后仍显示旧版 | Get-Command -All 检查多安装遮蔽；用启动器固定入口，保留旧文件供恢复 |

恢复使用已保留的 config/profile/Terminal/PATH 备份复制回原位置，再新开终端验证；记忆回退前保存当前数据，不用删除或清缓存作为常规修复。

npm run deploy 必须显式传 staging 或 prod 并经 ops/run.mjs。**本地混合联调可直接使用模拟生产 Worker/D1/AE 资源并读写测试数据；删除、purge 和其他不可逆清理由用户单独批准。** 缺失环境与生产确认拒绝由负向测试验证，不实际部署。远程迁移、发布、push/merge按现有明确授权与 runbook 运行，工具配置授权不代替生产操作授权。

本轮运行态证据与未通过项回填 Issue #181。特别是官方 OpenAI 文档端点在当前网络返回403时，保留该缺口，使用已获取的官方源码/schema和本地 help 佐证具体行为；不能关闭检查或声称全链路全绿。

## T3 provider 路由与三角色交接（#605 / #606）

T3 的模型名分三层：**显示名**（catalog label）、**请求 ID**（委托时传入的 catalog model id）、**实际执行元数据**（任务终态 `task_status.executedModel`）。请求 ID 不是执行证明；只有已完成任务上的 executedModel 才是实测。2026-11-30 `orchestrator_capabilities` 实测：`claudeAgent` provider 暴露 `deepseek-v4.1-flash-1017` / `deepseek-flash` 等网关名；`acpRegistry_deepseekharness` 提供 `["taotokennet","deepseek-flash"]` 与 `["taotokennet","glm-5.3-flash"]` 专用通道。型号映射快照与新的 probe 必须分别实测，不把旧快照当配置真理。

路由探针（[#605](https://github.com/isuyee88/keitaro-benchmark-cf/issues/605)）：

```powershell
node ops/scripts/dev/provider-route-probe.mjs validate --probe <probe.json> [--expect <snapshot.json>]
```

- probe.json 由执行者从真实 `delegate_task`（taskId）与 `task_status`（runId/executedModel/status）原样保存，不落密钥。
- executedModel 为空/缺失 → `unknown`，exit 1：该样本不得用于模型质量/成本结论，停止交接。
- status 非 completed → `not-completed`，exit 1。
- 提供 `--expect` 快照时 executedModel 未命中 → `mismatch`，exit 1：不静默降级。
- 无快照仅记录 → `recorded`，exit 0，证明边界=供应商自报元数据（执行者须注明）。

候选交接幂等台账（[#606](https://github.com/isuyee88/keitaro-benchmark-cf/issues/606)）：`agent-handoff.mjs capture/verify` 只做候选身份核验；`handoff-ledger.mjs` 补充**幂等与拒收语义**（协调器串行登记，append-only JSONL，必须绝对路径且在 checkout 之外）：

```powershell
node ops/scripts/dev/handoff-ledger.mjs claim --ledger <abs.jsonl> --handoff-id <id> --candidate-id <sha256> [--fingerprint <sha256>] [--run-id <id>] [--thread-id <id>]
node ops/scripts/dev/handoff-ledger.mjs check --ledger <abs.jsonl> --handoff-id <id> --candidate-id <sha256>
node ops/scripts/dev/handoff-ledger.mjs close --ledger <abs.jsonl> --handoff-id <id> --candidate-id <sha256> --status verified|rejected|released [--receipt-run-id <id>]
node ops/scripts/dev/handoff-ledger.mjs status --ledger <abs.jsonl> [--handoff-id <id>]
```

- claim/check：同 ID 首见 → `new`；同 ID 同候选（及指纹）→ `duplicate`（exit 0，**不重复执行**）；同 ID 异候选/异指纹 → `conflict`（exit 1，**拒收**，候选变化必须换新 handoff-id）。
- close：active → verified/rejected/released 单向；重复 close 同状态幂等；换状态/换候选拒收。
- 台账行损坏即整体失败（fail closed），不允许跳过。

A→B→C 候选流转边界（与 [AGENTS.md](../../AGENTS.md) §4 / §5 一致；原三角色文档已于 2026-12-10 删除）：A/B/C 各自显式绑定 checkout；C 使用冻结候选 + 实际路径/源码指纹核对（`agent-handoff verify`），路径、候选或前置状态不符即拒收；`threadId/runId` 与子任务终态必须来自真实执行服务观察。线程 settle、context transfer（t3_thread_transfer）与代码交接、worktree handoff（t3_worktree_handoff 结束活跃会话）是三种不同操作，不能互相冒充：merge/settle 只结线程状态，代码交接以候选 capture/verify + 台账为准，worktree handoff 之后原会话不再活跃。恢复/超时先查询原 run 与子任务终态，再走台账去重；未实现自动重启恢复的能力时如实记录缺口，不声称故障恢复已通过。
