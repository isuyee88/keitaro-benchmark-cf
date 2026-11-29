# 三角色协作实施计划

2026-11-28，Asia/Shanghai；2026-11-29 更新角色试点决策。用户选择：固化仓库角色和交接流程，以一个模块完成试跑。原方案中 Codex 三个执行角色的提议由下述 T3 执行者试点补充；Issue 对账仍以 GitHub 实时状态为准。

## 范围与分工

职责分为 Codex 发现者、T3 DeepSeek Harness 模块执行者、Codex 独立评审者。协调器负责模块归并、候选身份和唯一受控发布/关闭通路。T3 请求 provider/model 是试点配置，必须在完成 run 后核实 executedModel；权限隔离必须由实际拒绝探针证明。开发在隔离工作树进行，产品运行目标是 Cloudflare。

本轮工作树基于 `origin/main@598241db497ebefcfb821ee6b12af57cace40423`，分支 `codex/three-role-workflow`。原工作树落后该主线 156 个提交，其未提交补丁不直接移植。试跑归 #606 的本地候选交接校验，不新增重复票；#605 的 provider 路由、T3 项目映射及故障恢复验收继续开放。

| 责任人 | 所有权 | 验收 |
| --- | --- | --- |
| Codex 发现者 | 只读核实模块需求和 Issue 证据，冻结可证伪验收标准 | 去重准确；主线、部署和页面证据有版本边界 |
| T3 模块执行者 | 隔离候选里的完整模块修复和实际测试 | RED/GREEN、模块验收全检、失败保留；不自评、不部署、不关票 |
| Codex 评审者/协调器 | 独立审查、候选交接、受控发布和关闭 | 非作者复现、候选身份完整、门禁通过；T3 权限未证明前代理 Issue 写入 |

T3 Issue MCP 读取因缺少 issues capability 被拒；自带 gh issue view #539 成功，但 CLI token 为账户级 repo scope，可写仓库并关闭 Issue。实际 executedModel 元数据仍为空。T3 对 #539 的候选是受控本地交接样本，不证明自主 Issue 扫描、权限隔离或模型路由；本地运行的分页单测23/23、typecheck、lint/format通过，build因临时目录 Access denied 失败，浏览器测试未运行。#539 仍 OPEN，未推送或部署。扩大前须先建立最小权限身份并完成拒绝探针；每项性能数据按实际端点分类，管理 API p95 不替代客户端302 p95。

2026-11-29 后续独立审查确认：新增 E2E 对 Mantine/Legacy 共用 `page-range` 和 `pagination` 定位器，但 Mantine 只提供后者的实体前缀版本，前者没有 testid。已退回原 T3 会话补正并执行目标浏览器验收。此前 completed 的 run ordinal:2 是只读权限探针；新的返工 run ordinal:3 已启动，结束前不能接收新候选或更新通过数字。T3 会话为 `Issue #539 pagination module engineer`，thread ID `mcp:launch:30ec1dd1c8f54ba4ca46e944817cabe9afa2e69b19cd24259e9ecfc0210f8074`。当前工作树仍是 `C:/Users/isuye/.t3/worktrees/track/codex-issue539-deepseek-42dc21d36e7b5674`；临时性能探针不作为源码或302达标证据。

定期只读评审已建立：本会话 heartbeat「跟踪平台 Issue 交接评审」，每两小时扫描新增/变化交接；不写源码或 GitHub，不部署、关票。协调器已创建并回读四个新状态标签，#539 曾依返工 run 标记 claimed，终态见下方收口记录和实时 Issue。独立流程审查提出的队列入口、partial 补充标签、部署不适用范围和备用执行者语义已收口到规程；源码符号链接的候选指纹缺陷已有真实 RED 负例并修复。

## 实施与退出

1. 先复核已有规则与官方角色加载行为，再完成当前代码审查及 GitHub 主线/Issue 对账。
2. 工程师先写最小负例，再实现只读候选检查器。它不执行 PR、部署或关闭；自报 JSON 不产生发布权限。现有门禁保持原 authority。
3. 以 #539 作为 T3 单模块试跑候选，先由 Codex 冻结该票尚缺的跳页与 URL 兼容验收项，再交由同一个 T3 会话结束实现并提交证据。至少覆盖错工作树、源码在冻结后变化、新文件变化、错 handoff/run 和 output 已有但仍 running。
4. 按配置改动要求运行 `check:codex`、`test:codex` 及新的针对性测试，记录真实命令/退出码和源码身份。只做本地工具试跑，无需 Worker 上传。
5. 使用 GitHub 原 Issue 回记实际证据与未覆盖范围；没有满足 #606 整体验收就保持 OPEN。首轮试跑没有提交、推送、合并、部署或关闭；用户后续已授权持续交付，后续按常规 PR、独立评审和受控发布流程执行，不将首轮只读边界扩大为永久禁令。

回退：删除本轮独立新增角色、检查器及文档，恢复同批配置检查改动即可；无数据库、协议或线上资源变更。交接失败原件和原工作树补丁不删除。实现完成后由非作者审查设计和代码，按发现修订后再冻结证据。

## 2026-11-29 本轮收口

T3 返工 run ordinal:3 已于 03:42:55 UTC 完成，activeRunId 为空，返回的 executedModel 仍为空。已独立读取源码确认 Mantine 范围文本增加 `page-range`，E2E 按模式选择 `campaigns-pagination` / `pagination` 并固定语言。候选仍未通过浏览器验收：T3 工作树日志 `tmp-issue539-e2e/server-err.log` 记录 `spawn EPERM`，服务未启动。因此 #539 已转为 OPEN + `status/blocked`，保留前一阶段 claimed 和阻塞证据，不进入待发布。

交接检查器已拒绝实际源码符号链接及 Git 索引模式 `120000`（包括 Windows 检出为普通文件的情况）。该边界取得真实 RED/GREEN；本机最终 `npm run check:codex` exit 0，`npm run test:codex` 41/41、0 skip、exit 0（含交接测试9项）。这些是本地流程工具检查，不证明 T3 模型路由、凭据隔离、无人值守恢复或产品业务验收。

用户当前工作树 `C:/Users/isuye/.codex/worktrees/issue108-remote-offer/track` 的 HEAD 是 `598241db497ebefcfb821ee6b12af57cace40423`，8个修改文件为 REMOTE/CURL fail-closed 候选；本轮5文件282项测试通过，未发现新的高置信度审查问题。它与前述 D 盘旧树的历史审计范围不同，历史缺陷不直接套用到当前候选。#108 功能仍未闭环。

当前 GitHub 39个 OPEN Issue 未关闭任何一个；有局部交付的票保留具体余项，详见审计快照。流程及 T3 代码均未提交、推送、合并或部署。后续先解决试点测试环境、最小权限及实际模型可观测性，再用3至5个完整模块比较总交付耗时、成本和回归，决定是否扩大自治。定期评审每两小时只读扫描，候选验收入口为 `status/ready-for-review`，其他变化用于状态对账。

### 后续独立验证

协调器将本地应用进程的 TEMP/TMP 指向候选内隔离目录后，实际 Vite/workerd 启动成功。对 #539 的15项浏览器用例执行一次、无重试：13通过、2失败，exit 1。失败均是数据恢复后未刷新已知总数就尝试第三页的场景；已交原 T3 会话 ordinal:4 核对测试前提和缓存行为。该结果替代“协调器无法启动服务”的环境状态，不改写 T3 受限进程此前的失败，也不作为产品验收通过。

本地交接工具另外修复 Windows 从候选目录搜索 Git 可执行文件的风险：capture/verify 要求协调器固定候选之外的绝对 `--git-executable`。修复后 `check:codex` exit 0，`test:codex` 43/43、0 skip、exit 0（含交接测试11项）；独立评审已通过本地工具范围。正常提交 PR 后仍保留 #606 的实际模型、权限和恢复验收余项。
