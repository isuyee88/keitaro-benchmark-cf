# AGENTS.md — 本仓库操作契约

> keitaro-benchmark-cf：跟踪平台对标基准仓（独立私有仓）。全局《协作准则》见全局 CLAUDE.md；平台仓（isuyee88/affiliate-cloudflare-stack，本机 cloudflare 工作副本）另有其根 AGENTS.md。

## mem0 记忆写入约定（2026-11-07 起）

mem0 插件仅在已安装并启用它的客户端会话边界自动抽取记忆（PreCompact/SessionEnd flush）。Codex 接入的通用 `memory` 图服务不等同 mem0，也不保证自动抽取；检索须按实际 adapter 支持的 category/entityTypes 精确过滤，不能用全图读取冒充精确检索。能力不可用时以仓库文档为准并说明缺口。记忆写入还须遵循当前会话的用户授权。

| mem0 类目 | 本仓记什么 |
|---|---|
| `project_knowledge` | D1 表结构演进（迁移文件链）、Cron 唯一落点约定、KV 语义（含墓碑坑）、Workers Builds 行为 |
| `decisions_and_constraints` | 已定案的取舍及理由（expand-only 迁移守卫、禁裸 `wrangler deploy`、本地只判通断/T02 硬门槛留云端） |
| `workflows` | CI 红绿判据、PR 收敛路径、MaxConv 同步流程、里程碑三要素评审 |
| `problems_and_fixes` | 根因+修法成对的条目（0020 两段式拦截、lint-staged 8191、secrets 禁 job-if 等）；无修法的悬案不记 |
| `results` | 验收数字带命令与退出码出处（e2e 绿数/耗时、TTFB 阈值） |

不记：可从 git history / 计划文档 / GitHub Issue 直接恢复的事实、一次性调试过程、Issue 已跟踪的内容。

## Codex CLI 工作流（2026-11-08 起）

- 阶段入口：项目 Skills 在 `.agents/skills/`，规范正文在 `.codex/.agents/skills/`；`codex-lifecycle` 路由工具、记忆、计划、执行、验证与评审，`track-delivery` 约束完整交付，`d1-migrations` 约束 D1 变更。
- 项目 MCP：`.codex/config.toml` 启用 Cloudflare API MCP（仅 search/docs，OAuth）、OpenAI/Cloudflare 官方文档、Context7 和只读 GitHub 工具；GitHub 写操作继续走已认证 `gh` CLI。不得向账户 MCP 注入宽权限 Cloudflare token，也不得绕过迁移、Preview 和发布门禁。
- 项目审查角色 `.codex/agents/` 为只读。实现后使用 `reviewer`；Worker/D1、CI/发布变更分别加入对应只读专项审查。
- Codex 配置检查与负向测试由 `npm run check:codex`、`npm run test:codex` 执行；二者纳入精确 HEAD 的 `local/preflight` 收据，CI 验收该收据后继续现有云端门禁。有效合并配置检查为 `npm run check:codex:effective`，实际只读端点烟测为 `npm run smoke:codex`。
- 配置检查通过仅证明配置策略；工具发现、实际调用、CI/Preview 与生产验收分别记录，不互相替代。Windows 用户配置变更先备份。

## 模拟生产资源联调授权（2026-11-10 起）

当前生产绑定内的数据是开发测试用的模拟生产数据。用户已授权本地开发服务器直接读写现有生产 Worker/D1/AE 资源，包括新增和更新测试数据；无需逐次申请写入批准，也无需改连 Preview 资源。staging 与生产共享 Worker/D1 是资源拓扑事实，不构成联调写入禁令。删除数据、purge 和其他不可逆清理仍须单独取得用户明确批准；自动化验证不得自动删除远端测试数据。迁移守卫、PR/CI 与发布验收门禁继续生效。开发入口见 [本地远程联调](docs/local-remote-development.md)。

## 验证分层（2026-11-08 起）

husky pre-commit 仅运行 lint-staged；pre-push 运行一次本地快速检查：lint（含格式）、typecheck、unit 和 ops 脚本自检。仅对干净工作树的确切 HEAD SHA + tree 写入 Git 内部 receipt，同一 HEAD 再推复用，提交变化自动失效；`--full` 强制重跑。

正常推送后运行 `node ops/scripts/dev/preflight-push.mjs --publish`，将该 SHA 的通过凭据发布为 `local/preflight` commit status。CI 仅在 PR 触发，先确认 head 已包含当前 base，再校验该 status，保留 build/bundle、远程 D1 drift、完整 Preview E2E；不重复 lint/typecheck/unit。

生产部署在迁移前验证确切 merge commit 所属 main PR 的本地 status 和云端 verify/preview-e2e 均通过，继续执行 expand-only 迁移守卫与生产验收/回滚。独立审查、staging 和迁移约束仍见 runbook。本地快速检查默认不连接远程 D1、不跑完整 Playwright；人工联调使用 `npm run dev:remote` 连接模拟生产资源，`--e2e` 用于主动调试浏览器问题。

直推 main 仍触发红痕与告警，且缺少已合并 PR 证据时生产发布阻断。`--no-verify` 仅跳过本地 hook，不能生成通过凭据；门禁定义不变时，云端仍拒绝缺证据的发布。细节见 ops/runbook/cicd.md §6。

## 清理与替代（2026-11-12 起）

- 无用即删：孤立/无引用/已被后继覆盖的代码、脚本、文档、分支、Issue 直接清理，交付说明附清理清单与判定证据（引用检索、PR 合并记录、Issue 覆盖关系）。
- 落后即换：确认存在能完整替代现有功能逻辑的更优方案时，先报告（旧→新、范围、迁移与回滚路径）再替换。
- 目标是**完整替代 Keitaro**，不止对齐：优先用 Cloudflare 原生能力做 Keitaro 做不到的事（账户域名/三级域名管理、`request.cf` 全字段 Bot 判定、Workers 原生性能），并按需配置 MCP/工具提升效率。
