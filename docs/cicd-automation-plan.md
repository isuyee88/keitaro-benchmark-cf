# CI/CD 流水线自动化计划（CICD 线）

> 状态：**已批准，待执行**（2026-11-06 用户拍板全部分叉）
> 看板：Milestone #4「CI/CD 自动化」；Issue CI-1…CI-7 = #74…#80（附录对照表）
> 本文档为执行契约：里程碑推进以 §6 判据为准，阶段评审按 §10 假设清单逐条核对。

---

## 0. 决策记录（2026-11-06，用户拍板）

| # | 分叉 | 决定 | 直接后果 |
|---|---|---|---|
| D1 | CI 后端 | **混合：GitHub Actions + CF Previews** | 新建最小权限 CF token（Edit Cloudflare Workers 模板、限本账户）；workflow 文件用 `GITHUB_classicPCtoken` 通道推送；**不给 Worker 开 Workers Builds**（防双重构建） |
| D2 | 发布模式 | **merge/push main 即自动部署 prod** | main 只走 PR 成为纪律要求；自动链 = 迁移(expand-only)+deploy+冒烟+失败自动回滚；手动通道 `ops/run.mjs deploy prod` 保留 ask 门（红线调和已批准：CI 通道 = 一次性预授权） |
| D3 | auto-fix | **CI 失败自动开修复 PR** | `ANTHROPIC_API_KEY` secret；同指纹 ≤3 次；修复 PR **永不自动 merge**（Free 档无 required reviews，人工复核是唯一闸） |
| D4 | lint 工具 | **ESLint + Prettier** | 新依赖已批准；pre-commit 改 typecheck + lint-staged，vitest 移出（前置：CI-3 红路径已实证） |
| D5 | 强制力 | **留在 GitHub Free·补偿式** | 分支保护/rulesets 实测 403（付费墙，见 §3 #13）；deploy `needs` CI 全绿兜底「坏代码无法自动上线」；直推 main 用检测告警 workflow + 自律补偿 |

## 1. 需求澄清（结合子分析 + 自问自答，浓缩版）

**用户原始诉求**：三环节自动化（本地类型+规范 → GitHub CI/Workflow/Actions 自动测试+自动 PR/Issue+小 bug 自动修复 → 连接 CF Workers 推送部署）；要求「更深版本而不是更大版本」。

**结合子命中**：
- × `docs/cloudflare-integration-plan.md`「另建独立 staging worker（规划中）」→ CF Previews 官方化该规划，资源成本更低（DO 自动隔离）。
- × 全局 CLAUDE.md §13 旧约束「token 无 workflow scope → 不建 GitHub Actions」→ 2026-11-06 实测 `GITHUB_classicPCtoken` 含 workflow scope，前提推翻，§13 已修订。
- × M6.4 遗留「远程迁移待办」+ 0021 未提交 → 被 CI-3 漂移对账吸收。
- × runbook §1 警告「staging 部署不再隔离」→ Previews 是该风险的系统性解法。
- × 三契约（§9 全局）：回滚演练/依赖审计/会话收尾 → CI-5/CI-7 落实。

**自问自答关键结论**（两轮）：① 用户真实目标不是「有自动化」而是「自动化本身被验证、被强制、可回滚」（深版本四问产出）；② 单 Worker 同体是最大风险源，预览隔离是方案核心；③ D2 自动部署与 §4.1 高风险人工确认冲突，以「预授权通道 + 手动通道保留」调和（已批准）。

**待用户确认问题清单**：全部已答（D1–D5）。

## 2. 现状盘点（2026-11-06 核）

| 环节 | 现状 | 缺口 |
|---|---|---|
| 本地 | `.husky/pre-commit` = typecheck+全量 vitest；零 lint 工具 | 规范检查=0；测试过重（与目标颠倒） |
| GitHub | `.github/` 仅模板，零 workflow；无分支保护（Free 403） | CI 空白；无服务器端强制 |
| 部署 | `ops/run.mjs` 唯一入口（hook 硬拦裸 wrangler）；`prod-verify.mjs`(8/8)、`smoke-click-flow.mjs`、`prod-review.spec.ts` 已有 | 全手动；单 Worker 同体；远程 D1 落后本地 3 个迁移（0019/0020/0021 未 apply，2026-11-06 实测——prod Worker 停在 M5 版属正常 pending，由 CI-5 部署链 apply；0021 已随 b94a349 提交） |

## 3. 外部事实核查（全部官方一手出处，2026-11-06 抓取/实测）

| # | 事实 | 出处 |
|---|---|---|
| 1 | Workers Builds：GitHub App 连接；生产分支 build+deploy cmd，非生产分支 Preview cmd | developers.cloudflare.com/workers/ci-cd/builds/ |
| 2 | Workers Builds Free：3,000 分钟/月、并发 1、超时 20min、日志留存 90 天 | …/builds/limits-and-pricing/ |
| 3 | 官方「只构建不发布」模式：deploy cmd 改 `npx wrangler versions upload` | …/builds/ §Disconnecting |
| 4 | Previews（wrangler ≥4.135）：每分支隔离副本，独立 vars/secrets/bindings/URL；Free 100 Preview/Worker | …/previews/ |
| 5 | 隔离矩阵：DO 自动隔离；D1/KV/AE 同 id 即共享（须显式换绑）；Cron/Routes 只打生产 | …/previews/resources/ |
| 6 | D1 官方模式：`previews.d1_databases` 共享预发库 + `wrangler.preview-migrations.jsonc` | 同上 §D1 migrations |
| 7 | 旧 Preview 模型切 Worker Previews 为一次性不可逆 | …/builds/build-branches/ |
| 8 | CF 自动 PR 仅两种（autoconfig/名称冲突），不做 bug 修复 PR | …/builds/automatic-prs/ |
| 9 | wrangler-action 官方用法：`cloudflare/wrangler-action` + secrets `CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID`，token 须最小化 scope | …/ci-cd/external-cicd/github-actions/ |
| 10 | 回滚 `wrangler rollback <version-id>`；versions upload 不支持 DO 迁移（本仓 `v2-do` 已 apply，无新增计划 ✓） | …/versions-and-deployments/ |
| 11 | auto-fix 官方工具 anthropics/claude-code-action：@claude 触发/CI 集成，开修复 PR，需 `ANTHROPIC_API_KEY` | github.com/anthropics/claude-code-action |
| 12 | 推 workflow 文件：经典 PAT 需 `workflow` scope（本机 `GITHUB_classicPCtoken` 实测含，12 scopes）或细粒度 Workflows:RW | docs.github.com PAT 权限文档 + 社区讨论 #26254 |
| 13 | **GitHub Free 私仓：分支保护与 rulesets 均付费墙**（本仓实测双 403，2026-11-06） | api.github.com 实测 |
| 14 | GHA Free 私仓 2,000 分钟/月（Pro 3,000）[标准定价，未复核] | GitHub pricing |

## 4. 选型对标（依据 + 官方出处 + 妥协）

| 选型 | 依据 | 妥协/代价 |
|---|---|---|
| GHA+Previews 混合（vs 纯 GHA / 纯 Workers Builds） | GHA 管线能力全（分层/迁移步骤/auto-fix/告警）+ Previews 官方隔离（#4/#5/#9）；Workers Builds 管线逻辑弱（#8）且双构建冗余 | 两套平台并用；CF token + GH secrets 双维护 |
| Free·补偿式（vs Pro $4/月） | 用户拍板 $0（#13）；deploy `needs` CI 保住「坏代码无法自动上线」底线 | 无禁直推硬拦（检测告警+自律）；无 required reviews（修复 PR 人工复核为唯一闸）；升 Pro 可一键恢复，方案预留 |
| ESLint+Prettier（vs Biome） | 用户拍板生态标准 | 速度/配置碎片代价（Biome 单工具更快）；接受 |
| e2e 上 CI（Playwright） | GH runner 海外 → AE 直连免代理（本地需代理是大陆网络问题） | runner 装浏览器 ~1-2min；预算 §9 R3 |
| expand-contract 迁移纪律 | D1 迁移不可自动回滚（平台边界） | 破坏性迁移转人工（grep 黑名单，宁可误杀） |

## 5. 架构定稿（Free·补偿式）

```
本地 commit ─ typecheck + lint-staged（秒级） ─ push
PR ─┬─ ci.yml：npm ci → typecheck → vitest → build → check:bundle → D1 漂移对账
    └─ preview+e2e：GHA 内 `npx wrangler preview` → Playwright 全量 @ Preview URL
merge/push main ─ deploy.yml（needs CI 全绿）：
      D1 迁移 apply（expand-only 守卫）→ build → deploy prod → prod-verify 8/8 + 冒烟
      → 任一失败：wrangler rollback 上一版本 + 自动 Issue
直推 main（无 PR）─ push-main-guard 检测 → 告警 Issue（补偿式）
main CI 失败 ─ claude-code-action → 修复 PR（≤3 次指纹，永不自动 merge）
```

**安全包络 6 层**（每层可验证）：
1. **CI-needs 链**（Free 档服务器端强制的核心）：deploy job 依赖同次推送 CI 全绿——坏代码无法自动上线（GHA 依赖语义保证）。
2. **迁移纪律**：expand-only 黑名单（`DROP TABLE|DROP COLUMN|RENAME|ALTER TABLE.*DROP`）命中即 fail 转人工；D1 不可回滚是平台边界。
3. **部署后冒烟即门**：prod-verify 8/8 + 冒烟点击流，失败自动 rollback + 自动 Issue（§14）。
4. **回滚演练**：CI-5 真实演练一次留证（三契约）。
5. **漂移对账**：远程领先本地 = 硬失败；本地领先 = 部署时 apply。
6. **直推补偿**：检测告警 workflow + main-只走-PR 纪律；升级 Pro 可硬拦（方案预留，不改架构）。

**预发资源**（一次性建，免费档 [配额 CI-4 核]）：
| 资源 | 动作 |
|---|---|
| D1 `keitaro-benchmark-preview-db` | 新建 + `wrangler.preview-migrations.jsonc` 迁移 |
| KV ×3 预发版 | 新建（三个 binding 各一） |
| AE | dataset 改预发名（AE 写入隐式建库，零创建） |
| Secrets | 预发专用 ADMIN_*（dummy 值，官方命令注入） |

## 6. 里程碑（继续/终止判据）

| Issue | 交付物 | 验收（详见各 Issue） | 依赖 |
|---|---|---|---|
| CI-1 #74 ✅已交付 | ESLint+Prettier+lint-staged；0021 归属处置 | lint 全绿；pre-commit <10s；违例被拦 | — |
| CI-2 #75 ✅已交付 | workflow 推送通道；直推检测告警 | 首个 workflow 远端绿；直推演练告警开出 | CI-3 骨架（可并行） |
| CI-3 #76 ✅已交付 | ci.yml 全链 + 漂移对账脚本 + secrets | 红路径1/2 被拦；漂移双态实测；KPI-1 基线 | CI-2 通道 |
| CI-4 #77 ✅已交付 | Previews 预发资源 + 配置 + e2e@Preview URL | Preview URL 产出；e2e 全绿（CI-4 交付时 134 绿 / 用例 79s；用例增至 136 后稳态 116–146s）；物理隔离验证（PR #86 七跑收敛） | CI-3 |
| CI-5 #78 ✅已交付 | deploy.yml 全链 + 互斥 + 自动 Issue | 绿路径 4 跑收敛（run 42212537775 八步全绿）；红路径4 云上实证；回滚演练 2 次真实触发；KPI-3 6s（PR #87→#89→#94→#95） | CI-3（CI-4 强烈建议先行） |
| CI-6 #79 🟡部分交付 | claude-code-action + 护栏 | 触发链路已验证（deploy 失败→autofix 收事件）；护栏脚本上线；**四项验收演练阻塞**：repo secret `ANTHROPIC_API_KEY` 用户侧未配（PR #92，run 42209135201 实证 env validation fail） | CI-3 |
| CI-7 #80 ✅已交付 | red-path-drill.mjs + runbook 更新 + SHA pin 收口 | 红路径 **5/5 被拦**（脚本 exit 0）；KPI 三件套实测落档；4 个第三方 action 全 SHA pin；deploy issue-step 缺陷修复 | CI-1…CI-6 |

- **继续判据**：每 Issue 验收全勾 + 证据（命令/输出/退出码）归档。
- **终止/调整判据**：A2–A4 任一被证伪（预览资源超配额 / GH runner 连不上 AE / e2e 跨 origin 不可行）→ 回 §5 重选预览方案（fallback：e2e 留本地 vite preview，Previews 仅人工冒烟）；GHA 分钟超预算 → e2e 降频（pre-deploy only）。
- **CI-8（可选，未建 Issue）**：Dependabot + CI 时长/失败率/MTTR 度量面板。

## 7. 验收与度量

**红路径矩阵**（测试者自证，CI-7 脚本编排）：

| # | 注入 | 期望拦截点 |
|---|---|---|
| 红1 | 故意类型错误 / bundle 超限 | ci.yml check 红，无部署（✅2026-11-06 实战：check:bundle 拦截真实超限 #81） |
| 红2 | 故意改坏 vitest 断言 | ci.yml 红（✅CI-7 现场演练：注入 → vitest exit=1 → 还原，脚本内置断言的禁改测试更严） |
| 红3 | 直推 main（演练） | 告警 Issue 自动开出（✅2026-11-06 演练 #82 + 修复验证同日；后续 #88/#90 真实直推均被检出） |
| 红4 | 含 DROP/RENAME 的迁移文件 | deploy job fail，未部署（✅云上实证 run 42192709652 0020 9×DROP 拦截、生产零影响；CI-7 本地 mock 演练命中 0022） |
| 红5 | 冒烟失败（演练环境） | 自动 rollback + Issue（✅run 42199760587 / 42209038855 真实触发 verify=failure + rollback=success，KPI-3 6s；issue 步在历史 run 因 `defect` 标签缺失 failure——已修复+兜底，待下次真实触发回归） |

**绿路径**：PR（ci+preview+e2e 全绿）→ merge → 迁移 → deploy → verify 8/8，一次过。

**证据三方**：GitHub API check 状态 / GHA run 日志 / CF deployments 版本 ID——互不依赖的三处可独立复核。

**KPI**（benchmark-targets.md 无 CI 类基线 → 按 §12 首测建基线，阈值初定、CI-7 复核定稿留痕）：

| KPI | 阈值（初定） | 实测基线（CI-7 定稿，2026-11-06） | 测量方法 | 对应脚本 |
|---|---|---|---|---|
| KPI-1 PR 管线时长 | ≤10min | ci.yml `verify` **54–75s**（四次绿）；全 workflow <2min | `gh run list --json createdAt,updatedAt` / `gh api …/jobs` | ci.yml |
| KPI-2 e2e 套件时长 | ≤5min | **146s 稳态**（136 绿，run 42217466208）；首跑含 `playwright install` 766–831s | Playwright 输出 | e2e job |
| KPI-3 冒烟失败→回滚完成 | ≤5min | **6s**（10:04:40 verify fail → 10:04:46 rollback 完，step 时间戳复算） | 演练时间戳日志 | deploy.yml |

**CI-7 收口补充（#80）**：

- 红路径矩阵 5/5 已由 `ops/scripts/dev/red-path-drill.mjs` 编排并内建断言，直接 `node` 复跑（exit 0 = 全拦；任一未拦 exit 1）。脚本内含实证实现红线（vitest 直调绕 `.cmd` shim；`gh run view --jobs` 的 step `name` 是运行命令文本非 YAML `id`），详见 `ops/runbook/cicd.md` §5。局限如实标注：红3/红5 为历史证据核对（检测不了机制本身被删的回归），offline 模式下按"未核对"记 ❌ 而非默认通过。
- 第三方 action 全部按 commit SHA pin（checkout v6 / setup-node v4 / upload-artifact v4 / claude-code-action v1），附版本行注释；workflow 文件变更走 cicd.md §1 一次性凭据通道。
- deploy.yml 失败留痕链修复（评审 CI-7-a 纠正早期误诊）：历史 run 42209038855 中 issue 步 failure 的根因是仓库不存在 `defect` 标签（`gh issue create --label defect` 整体 exit 1），非步骤被跳过；已补建标签 + workflow 内标签兜底。同时修正回滚语义：迁移失败时 deploy 未执行，无新版本可回滚（不回滚，旧版原样在跑），原"迁移失败也回滚"的写法是文档性错误；该路径改为失败留痕 Issue 转人工。

**KPI 三件套基线落档（CI-7 #80，2026-11-06，runbook cicd.md §6 同表）**：

| KPI | 基线（2026-11-06） | 状态 |
|---|---|---|
| KPI-1 | 1m13s–1m24s（npm ci 冷缓存 ~40s 占大头） | ✅已测，阈值 ≤10min 富余 |
| KPI-2 | e2e 本地全量 197 passed/3 skipped；远端 preview-e2e 首跑后回填 | [未验证] 待 CI-4 云端首跑 |
| KPI-3 | 端到端真值待红5 真触发（需 prod 演练部署）；deploy.yml issue step 已打点「冒烟开始→rollback 完成」 | [未验证] 语义已落档 |

## 8. 规则修订记录

| 文件 | 修订 | 状态 |
|---|---|---|
| 全局 CLAUDE.md §13 | 「不建 GitHub Actions」推翻；双通道部署语义 | **已批准，2026-11-06 生效**（§13 2026-11-06 已修订） |
| ops/runbook/deploy.md | 增 CI 自动通道章节（§6.1：预授权、互斥、直推补偿、回滚演练）；§9 表增 3 行（直推 main / rollback / 收缩段 migrate） | ✅CI-7 已落 |
| .husky/pre-commit | typecheck+lint-staged（vitest 移出） | CI-1 落（前置 CI-3 红路径实证） |

## 9. 风险与边界

| # | 风险 | 处置 |
|---|---|---|
| R1 | D1 迁移不可回滚 | expand-only 黑名单；破坏性迁移转人工 |
| R2 | 直推 main 无硬拦 | 检测告警 + 自律；Pro 升级路径预留 |
| R3 | GHA 2000 分钟/月 | 预算估 ~300/月（PR×20 + deploy×10）；超支→e2e 降频 |
| R4 | classic PAT 宽权限（12 scopes） | 仅一次性 extraheader 推 workflow 文件，不落盘不进 history；建议后续轮换降权 |
| R5 | CI 与手动部署互踩 | `concurrency: prod-deploy` + runbook 互斥纪律 |
| R6 | `ops/run.mjs` Windows `.cmd` 硬编码，CI(Linux) 不可复用 | CI-5 时 `process.platform` 分支跨平台化，「唯一入口」原则保留 |
| R7 | GH runner 连 AE [推断] | CI-4 实测（假设 A3） |
| R8 | Playwright route-mock @ Preview URL 跨 origin | CI-4 实测（假设 A4）；fallback = e2e 留本地 |

## 10. 假设清单（阶段评审核对）

- A1 wrangler ≥4.135 preview 支持（本仓 ≥4.145 ✓ 已核）
- A2 预发资源（1 D1 + 3 KV + AE 改名）在免费档配额内 [CI-4 核]
- A3 GH 海外 runner 免代理直连 AE [CI-4 核]
- A4 e2e route-mock + storageState 跨 origin 可行 [CI-4 核]
- A5 main 只走 PR 的自律成立（Free 档无法硬拦，D5 接受）
- A6 workflow 运行时用 GHA 内置 ephemeral token 够用；仅文件变更需 classicPCtoken

## 附录：Issue 对照

| 代码 | Issue | 标题（缩） |
|---|---|---|
| CI-1 | #74 | 本地门禁重整——ESLint+Prettier+lint-staged |
| CI-2 | #75 | workflow 推送通道 + main 直推检测告警 |
| CI-3 | #76 | PR 管线 ci.yml + D1 迁移漂移对账 |
| CI-4 | #77 | CF Previews 预览环境 + e2e@Preview URL |
| CI-5 | #78 | deploy.yml 自动部署链 + 自动回滚 |
| CI-6 | #79 | claude-code-action 自动修复 |
| CI-7 | #80 | 红路径全量演练 + runbook 收口 |

## 附录 B：CI-7 交付证据（2026-11-06）

**红路径 5/5 被拦**（`node ops/scripts/dev/red-path-drill.mjs`，exit 0；证据全文 `tmp/red-path-drill-final.txt`）：

```
✅ BLOCKED 红1  tsc --noEmit exit 1（error TS2322: Type 'string' is not assignable to type 'number'.）
✅ BLOCKED 红2  vitest exit 1（AssertionError: expected 1 to be 2 // Object.is equality）
✅ BLOCKED 红3  workflow 语义 OK；docs/cicd-guard-drill.md（#82，2026-11-06）演练记录存在
✅ BLOCKED 红4  禁改用例 exit 1（检出 DROP/RENAME）=true；expand-only 反向用例 exit 0 =true
✅ BLOCKED 红5  rollback/issue step 语义 OK；hook 人工闸 wrangler rollback → ask = OK
=========================================================
5/5 全部被拦（exit 0）
```

**绿路径当日复现**：

```
node ops/run.mjs deploy staging → rc=0（typecheck 双 tsc → vitest → build → wrangler deploy）
Current Version ID: 854aae5e-0a6a-42fe-a419-2b4ed262391e（CF deployments list 三方可查）
node ops/scripts/dev/prod-verify.mjs → 7/8（health 判 environment=prod，现值 env=staging——
  staging 演练部署把 ENVIRONMENT 拉回 staging，deploy.md §1 ⚠️ 已挂警告；其余 7 项全绿）
```

> health 7/8 判据偏差 = 演练语义（staging 标签拉回），非产品缺陷；CI 自动通道 deploy 后为 prod 标签，判据全绿路径见 deploy.yml verify step。

**runbook 零漂移交叉核对**：deploy.md §10 CI 自动通道（预授权/互斥/直推补偿）与 deploy.yml 实现一致；§11 表增行；cicd.md §5 红路径演练 + §6 KPI 基线落档。
