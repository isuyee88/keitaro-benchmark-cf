# ops/runbook/cicd.md —— CI/CD 操作手册（CICD 线 #74–#80）

> 本仓 CI/CD 全量方案见 `docs/cicd-automation-plan.md`；本文只落操作级 SOP。

---

## 1. workflow 文件变更通道（唯一合法通道）

`.github/workflows/**` 的**新建/修改**推送需要 token 含 `workflow` scope：
`GITHUB_TOKEN` / `GITHUB_PERSONAL_ACCESS_TOKEN`（本机默认 gh 凭据）均无此 scope，直接
`git push` 会被远端拒绝（refuse to allow a PAT without workflow scope）。

**通道**：`GITHUB_classicPCtoken`（用户环境变量，2026-11-06 实测 12 scopes 含 workflow）
一次性 extraheader 推送——token 不落盘、不进 history、不回显：

```bash
AUTH=$(printf 'x-access-token:%s' "$GITHUB_classicPCtoken" | base64 -w0)
HTTPS_PROXY=http://127.0.0.1:7897 git \
  -c http.https://github.com/.extraheader="Authorization: Basic $AUTH" \
  push origin main
unset AUTH
```

注意：

- 分支 push 若**不改动** workflow 文件（分支上只是携带已有文件副本）不触发该限制；
  只有 push 内容实际新建/修改 workflow 文件时才必须走此通道。
- 推送后 GitHub 侧 workflow 生效语义：**新 workflow 随引入它的 push 即生效并触发**
  （2026-11-06 实测，push-main-guard 首跑即由引入 push 触发；先前"引入 push 不自触发"
  的假设已被该实测推翻）。

## 2. CI 门禁地图（ci.yml，CI-3 交付）

- 触发：push + pull_request 双触发，concurrency 按 ref 取消旧跑。
- verify job 六步：lint（eslint+prettier）→ typecheck → vitest → build → check:bundle。
- drift-gate/drift job：`CLOUDFLARE_API_TOKEN` secret 存在才跑 drift（远程 d1_migrations
  ⊄ 本地 migrations 即硬失败；remote ⊆ local 放行并打印 pending）。
- secrets 已配：`CLOUDFLARE_API_TOKEN`（本机宽 token，用户裁决 2026-11-06）、
  `CLOUDFLARE_ACCOUNT_ID`。
- KPI-1 基线（2026-11-06）：verify 1m13s–1m24s（npm ci 冷缓存 ~40s 占大头）。

## 3. main 直推告警（push-main-guard，CI-2 交付）

GitHub Free 私仓无分支保护/rulesets（403），guard 是补偿层：

- **触发条件**：push 到 main 的 commit 无 PR 关联（API `/commits/{sha}/pulls` 为空且
  subject 不含 `(#N)` squash 惯例），或 force-push。
- **动作**：自动开 `[guard] 直推 main：<sha7>` Issue（label `ops`，同 commit 指纹查重），
  workflow run 置红。
- **处置**（告警 Issue 二选一后关闭，禁"改完顺手关"式忽略）：
  1. **授权直推**（用户批准的紧急/工具链操作）：Issue 评论附授权语境与理由后关闭。
  2. **未授权**：`git revert <sha>` 走 PR 重新合入，Issue 附 revert PR 链接后关闭。
- 红路径演练证据与"经 PR merge 不误报"证据见 #75 评论。

## 4. int-ids expand/contract 两段式迁移（0020 改写 + 0022 收缩，#60/#78）

背景：原 0020（方案 A，9 表 DROP 重建）含禁改语句被 CI-5 守卫拦截（run 42192709652 云上实证，
2026-11-06）。用户裁决选项 2 改写为两段式：

- **0020（expand 段，自动通道可 apply）**：`*_int` 影子表（INTEGER 主键终态列集）+
  `legacy_id` 回填保址；旧表原样保留，应用照常读写。
- **0022（收缩段，含 RENAME——守卫按设计拦截）**：旧表→`*_legacy`、`*_int`→正名、
  引用全量重指向（对象间 + conversions/conversion_attribution/click_stats_hourly，悬空原值保留）。

**收缩段人工 apply SOP**（前置：canonical 状态 = 活表 TEXT 主键 + 0020 已回填）：

```bash
# 1) 备份先行（三契约：回滚演练依赖真实备份）
npx wrangler d1 export keitaro-benchmark-db --remote --output d1-backup-$(date +%Y%m%d-%H%M).sql
# 2) 人工审阅 migrations/0022_int_ids_swap.sql 后 apply（守卫拦的就是它，人工通道）
npx wrangler d1 migrations apply keitaro-benchmark-db --remote
# 3) 验收：对象行数 live==legacy==回填前；引用列已变整数字符串；health db=1.20.0
```

**不兼容库处置**（apply 过原 0020 DROP 版的库，无 `*_int` 影子，0022 会撞 `no such table`）：

- CI preview 库：已随改写重建（2026-11-06，新 id 见 wrangler.jsonc previews 块）。
- 本地 dev 库：删 `.wrangler/state/` 下 D1 状态（或 `npx wrangler d1 delete <db> --local`）后
  重新 `d1 migrations apply --local`；本地对象数据按方案 A 语义本就允许重置。

## 5. 红路径全量演练（red-path-drill.mjs，CI-7 #80）

```bash
node ops/scripts/dev/red-path-drill.mjs   # exit 0 = 5/5 被拦；任一 OPEN → exit 1
```

矩阵与拦截判据（全部无副作用：临时目录 + EOG_MOCK_APPLIED 注入 + workflow 语义断言，不碰源码/不推 git/不调远端）：

| 红路径 | 拦截层 | 判据 |
|---|---|---|
| 红1 故意类型错误 | typecheck（tsc --noEmit） | exit 1 + `error TS2322` 原文 |
| 红2 改坏 vitest 断言 | vitest run | exit 1 + `AssertionError` 原文 |
| 红3 直推 main | push-main-guard workflow 语义 + docs/cicd-guard-drill.md 实际演练（#82） | 触发 main + 告警 Issue + exit 1 均在 |
| 红4 禁改迁移（DROP/RENAME） | expand-only-guard（EOG_MOCK_APPLIED 注入） | 禁改用例 exit 1 + 反向 expand-only 用例 exit 0（防恒 fail 假拦截） |
| 红5 冒烟失败自动回滚 | deploy.yml rollback/issue step 语义 + hook `wrangler rollback` → ask | 真触发需 prod 演练部署，人工闸已实测 |

**红5 真触发挂账**：自动 rollback 的端到端真值需一次 prod 演练部署（失败注入），按 §6 硬信号人工执行；脚本只断言语义 + hook 人工闸，不断言云上 rollback 真值。

## 6. KPI 三件套基线（CI-7 #80，2026-11-06 落档）

| KPI | 基线 | 计时口径 | 数据源 |
|---|---|---|---|
| KPI-1 管线时长（ci.yml verify） | 1m13s–1m24s（npm ci 冷缓存 ~40s 占大头） | verify job 起点→check:bundle 完成 | run 日志（#76 评论落档） |
| KPI-2 e2e 时长 | [未验证] 首次 preview-e2e run 后回填 | playwright 起点→报告回填完成 | preview-e2e run 日志 |
| KPI-3 回滚耗时 | [未验证] 端到端真值待红5 真触发；语义已落档 | 冒烟开始 → rollback 完成（deploy.yml issue step 已打点） | deploy run 日志 |

KPI-2/KPI-3 待首跑/真触发后回填本表（判据已预注册：KPI-2 < 10m 门禁不阻断；KPI-3 < 5m 判回滚链健康）。

## 7. 已知限制（挂账见对应 Issue）

- 本地 pre-commit 钩子（lint-staged + typecheck + vitest）单批 >~200 文件时命令行撞
  Windows 8191 字符上限（全仓首格场景，日常提交不触发）。
- react-hooks v7 新规则（refs / set-state-in-effect）存量 ~27 处 warn 未清。
- checkout@v6 / setup-node@v4 未按 commit SHA pin（CI-7 收口）。
