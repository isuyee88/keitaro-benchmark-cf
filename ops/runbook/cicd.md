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

## 4. 已知限制（挂账见对应 Issue）

- 本地 pre-commit 钩子（lint-staged + typecheck + vitest）单批 >~200 文件时命令行撞
  Windows 8191 字符上限（全仓首格场景，日常提交不触发）。
- react-hooks v7 新规则（refs / set-state-in-effect）存量 ~27 处 warn 未清。
- checkout@v6 / setup-node@v4 未按 commit SHA pin（CI-7 收口）。
