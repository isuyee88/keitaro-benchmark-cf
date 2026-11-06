# AGENTS.md — 本仓库操作契约

> keitaro-benchmark-cf：跟踪平台对标基准仓（独立私有仓）。全局《协作准则》见全局 CLAUDE.md；平台仓（isuyee88/affiliate-cloudflare-stack，本机 cloudflare 工作副本）另有其根 AGENTS.md。

## mem0 记忆写入约定（2026-11-07 起）

mem0 插件在会话边界自动抽取记忆（PreCompact/SessionEnd flush）。分类由 LLM 驱动，质量靠本节口径约束；检索时优先按 category 精确过滤（全类目搜索是兜底不是默认）。

| mem0 类目 | 本仓记什么 |
|---|---|
| `project_knowledge` | D1 表结构演进（迁移文件链）、Cron 唯一落点约定、KV 语义（含墓碑坑）、Workers Builds 行为 |
| `decisions_and_constraints` | 已定案的取舍及理由（expand-only 迁移守卫、禁裸 `wrangler deploy`、本地只判通断/T02 硬门槛留云端） |
| `workflows` | CI 红绿判据、PR 收敛路径、MaxConv 同步流程、里程碑三要素评审 |
| `problems_and_fixes` | 根因+修法成对的条目（0020 两段式拦截、lint-staged 8191、secrets 禁 job-if 等）；无修法的悬案不记 |
| `results` | 验收数字带命令与退出码出处（e2e 绿数/耗时、TTFB 阈值） |

不记：可从 git history / 计划文档 / GitHub Issue 直接恢复的事实、一次性调试过程、Issue 已跟踪的内容。

## 推送前关卡（2026-11-07 起）

husky `pre-push` 自动跑 `node ops/scripts/dev/preflight-push.mjs`，按未推送变更文件镜像 CI 检查：

| 变更命中 | 检查 | 对应历史失败类 |
|---|---|---|
| `migrations/` | expand-only-guard + d1-drift-check | 0020/0024 守卫转人工、0023 漂移 |
| `src/ web/ shared/` 或构建配置 | build + check:bundle | #81 bundle 预算越界 |
| `e2e/ web/src/` | 本地 playwright（排除 prod-review） | #99 UI 改列忘同步 e2e 断言 |

直推 main 红痕预警常驻（不阻断；push-main-guard 仍按设计置红 + 开告警 Issue）。授权跳过 = `git push --no-verify`（须留授权语境）；远程 D1 不可达时脚本 exit 2 属环境问题非检查红。失败类归因全表与合并前清单：ops/runbook/cicd.md §6。
