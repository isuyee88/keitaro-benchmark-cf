# 历史 CI/CD 操作记录（CICD 线 #74–#80）

> **2026-11-13 起 GitHub Actions 已停用，本文的 workflow、直推示例、CI 门禁和旧红路径演练均为历史材料，不再执行。** 当前 SOP 见 [本地验证与 Cloudflare 发布](local-release.md)。保留以下事故与历史判据用于调查，不能把历史 run 作为新版本验收。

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

- 触发：仅 pull_request，concurrency 按 ref 取消旧跑，避免分支 push 与 PR 双跑。
- verify job：先核验确切 PR head 的 local/preflight status，再 setup-node/npm ci/build/check:bundle；lint/typecheck/unit/脚本自检仅在本地运行。
- drift-gate/drift job：`CLOUDFLARE_API_TOKEN` secret 存在才跑 drift（远程 d1_migrations
  ⊄ 本地 migrations 即硬失败；remote ⊆ local 放行并打印 pending）。
- secrets 已配：`CLOUDFLARE_API_TOKEN`（本机宽 token，用户裁决 2026-11-06）、
  `CLOUDFLARE_ACCOUNT_ID`。
- KPI-1 基线（CI-3 交付时）：verify 1m13s–1m24s（npm ci 冷缓存 ~40s 占大头）；已被 §5 定稿基线（54–75s，缓存命中）取代。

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


## 5. 红路径演练与验收证据（CI-7 #80 收口）

**红路径矩阵（5/5 被拦，脚本编排，2026-11-06）**——一键复跑：

```bash
node ops/scripts/dev/red-path-drill.mjs          # 全量（含 GitHub API 证据核对）
node ops/scripts/dev/red-path-drill.mjs --offline # 离线（跳过 API，本地红2/红4 现场触发仍跑）
```

| 红 | 场景 | 触发方式 | 证据 |
|---|---|---|---|
| 红1 | 坏类型 / 坏 bundle | 证据核对 + 现场配置检查 | #81：`check:bundle` 拦截真实超限（2026-11-06，commit 54c3cfa 起）；ci.yml verify 六步含 check:bundle |
| 红2 | 坏测试断言 | **现场演练**（注入 → 红 → 还原） | 注入 `expect(true).toBe(false)` 到 `src/lib/entities.test.ts` → vitest exit=1 → 文件还原；CI-3 起同判据在 ci.yml verify 步 |
| 红3 | 直推 main 无 PR 关联 | 证据核对（GitHub API） | push-main-guard 告警 Issue 存量 4 条（#82 演练 + #88/#90 真实检出），处置闭环 |
| 红4 | 含 RENAME/DROP 的迁移 | **现场演练**（mock 远程名单） | `EOG_MOCK_APPLIED` 模拟远程停在 0019 → guard exit=1 并逐行列出 0022；云上实证 run 42192709652（0020 9×DROP 拦截、生产零影响） |
| 红5 | 冒烟失败 → 自动回滚 | 证据核对（GitHub API） | run 42199760587 / 42209038855：`verify=failure` + `rollback=success`（真实触发）；KPI-3 6s。历史 run 中 issue 步 failure（`defect` 标签当时不存在）——标签已补建 + workflow 加兜底，修复后行为待下次真实触发回归 |

**脚本实现红线（复跑时勿踩，均为本机/云上实证坑）**：

- vitest 直调用 `process.execPath` + `node_modules/vitest/vitest.mjs`——Windows 下 `.cmd` shim 无 shell 触发 `EINVAL`、加 `shell:true` 触发 DEP0190，两条路都不可用。
- `gh run view --json jobs` 的 `steps[].name` 是**运行命令文本**（如 `Run echo "::error::部署后验收/迁移失败——自动回滚上一版本"`），不是 YAML 里的 step `id`——按 `id` 匹配必然落空，须按命令串匹配。

**KPI 三件套基线（实测口径，2026-11-06，供后续对比）**：

| KPI | 定义 | 实测基线 | 阈值 | 来源（复算命令） |
|---|---|---|---|---|

| KPI-1 CI 验证时长 | ci.yml `verify` job（lint + typecheck + vitest + build + check:bundle，六步含 npm ci） | **54–75s**（四次绿：74s / 72s / 54s / 54s） | ≤10min（PR 管线全链口径，plan §7 定） | `gh api repos/…/actions/runs/<id>/jobs` |
| KPI-2 e2e 时长 | PR 上 `preview-e2e` job（Playwright @ Preview URL；完整发现嵌套业务态与用户任务，不含 Windows-only visual snapshots） | **146s**（136 绿，run 42217466208 为旧根目录 glob 基线；完整套件基线待本 PR CI 记录）/ 首跑含 `playwright install` 766–831s | ≤5min（稳态） | run 42208488589 / 42217466208 |
| KPI-3 回滚时长 | verify 开始 → `wrangler rollback` 完成 | **6s**（10:04:40 verify fail → 10:04:46 rollback 完，step 时间戳复算） | ≤5min | run 42199760587 |


> 注：KPI-3 按「verify 步开始 → rollback 步结束」复算 = 3s（verify）+ 3s（rollback）≈ **6s**；早期会话记录的 `<1min` 与 `4s` 为更粗口径，均远低于 5min 阈值，以本表 6s 为准。KPI-2 的 116–146s 为「浏览器已缓存」稳态，首跑含 `playwright install` 的 12–14min 不构成稳态基线。CI-1 基线处的「1m13s–1m24s」为 CI-3 交付时的早期记录（含 lint 接入首跑），已被本表取代。

## 6. 推送/合并前自检清单（2026-11-07，失败拉扯削减）

历史失败五类归因（2026-11-06 单日 25 条失败 run 全量实证，run 号可溯）：

| 类 | 失败指纹 | 实例 | 前移措施 |
|---|---|---|---|
| A 设计内红/拦 | guard 直推红痕；expand-only 守卫拦 RENAME/DROP | #84/#85/#43 直推红痕；CI-5 0020、#110 0024 | 远程迁移守卫在发布端强制执行；本地跑守卫脚本自检；非授权不直推 main |
| B 开发迭代中间态 | PR/push CI 红后收敛 | CI-4 五红线 ×5、#101/#50 分支 CI | pre-push 一次完成 lint/typecheck/unit，云端跑完整 Preview E2E；本地仅定向调试 |
| C 链路自举迭代 | `[prod-verify] fatal fetch failed` | CI-5 PROXY_URL/BASE ×5（10:03–11:16） | 已修（5cc9d93）；部署链变更先 `deploy --dry` 或单跑 verify 脚本 |
| D 环境竞态/传播误杀 | health `env=local-dev` → 自动回滚 | #100、#110 rerun#1（部署后 2.2s 命中旧边缘快照） | prod-verify health 30s 有界重试；根治 = 断开僵尸 Workers Builds（用户侧挂账） |
| E 挂账空转 | ci-autofix 启动即失败 | ×5 | `ANTHROPIC_API_KEY` secret 配置（#79，用户侧）；未配前 autofix 红可忽略 |

**本地**（pre-commit 仅 lint-staged；pre-push 自动跑）：

```bash
node ops/scripts/dev/preflight-push.mjs          # lint、typecheck、unit、ops 脚本自检；同 HEAD 复用
node ops/scripts/dev/preflight-push.mjs --full   # 强制重跑本地快速检查
git push -u origin <branch>
node ops/scripts/dev/preflight-push.mjs --publish # 向该 SHA 发布 local/preflight success
# 2026-11-12 起 pre-push 钩子自动完成上一步：push 成功后后台进程等远端出现该 HEAD 再 --publish-after-push，
# 日志在 `git rev-parse --git-path local-preflight-publish.log`；手动 --publish 仍可用作兜底（钩子被 --no-verify 跳过时）。
```

receipt 位于 `git rev-parse --git-path local-preflight.json`，绑定确切 HEAD SHA 与 tree。工作树必须干净；提交变化、缺项、失败均不能发布凭据。`--publish` 与运行检查的参数互斥。receipt 是已授权开发者的本地通过声明，不能代替独立审查。

**GitHub**：ci 仅 PR 触发，读取该 PR head 的 `local/preflight`，允许推送后最多 90 秒发布 status；缺失或失败就阻断，不重新跑 lint/typecheck/unit。云端负责 build/bundle、D1 drift、完整 Preview E2E。Preview E2E 使用 Playwright 的配置发现，不再使用顶层文件 glob；manifest gate 要求 object fields/line 与嵌套 parity states/user tasks 均进入发现清单。Win32 visual snapshots 不跨平台比较；Preview/Linux 排除该套件，本地仍运行。分支 push 不再重复跑 ci。

如需本地调试浏览器，显式用 `--e2e` 额外跑 build/bundle/Playwright（排除 prod-review）。远端 AE 可能需要代理；脚本保留 NO_PROXY/no_proxy 回环豁免。默认本地无远程 D1 检查。

**合并前**（PR 面上）：

1. `gh pr checks <N>` 全 pass（local/preflight / drift / drift-gate / verify / preview-e2e），并完成独立审查。
2. 本 PR 含生产迁移 → 须 expand-only，或已走人工通道预案（备份 + Issue 挂账）。
3. merge 后 deploy 先查确切 merge commit 对应的已合并 main PR：其 head 本地 status 与最新 verify/drift/preview-e2e 必须成功。直推或缺证据在任何迁移/部署前失败。随后守卫/迁移/部署/验收链照常运行。生产 verify 失败先查 run 日志区分「误杀（health env 窗口，rerun 即绿）」
   与「真回归（断言/功能坏，须修）」，勿盲目 rerun 三次以上。

提交关联 PR 接口成功返回空列表时，发布证据读取器会改查 `closed`、`base=main` 的 PR 列表（每页 100 条，最多 10 页），完整扫描后只接受唯一匹配 merge SHA 的候选，再通过 PR 详情复核 merged 状态、仓库、base、head 与 merge SHA。非空但无效的关联结果、分页重复/不完整、查询失败、歧义或详情不一致均阻断。该备用入口只用于发现 PR；精确 head 的本地 status、云端 run/attempt/job/check 与源码 tree 校验继续执行。

## 7. 已知限制（挂账见对应 Issue）


- 本地 lint-staged 批量提交单批 >~200 文件时命令行撞
  Windows 8191 字符上限（全仓首格场景，日常提交不触发）。
- react-hooks v7 新规则（refs / set-state-in-effect）存量 ~27 处 warn 未清。
- ~~checkout@v6 / setup-node@v4 未按 commit SHA pin~~ → **CI-7 已收口**：全仓 4 个第三方
  action 均按 commit SHA pin（附版本行注释）；升级须人工改，禁 `@vN` 浮动 tag。
- ci-autofix（CI-6 #79）触发链路已验证工作，但 `ANTHROPIC_API_KEY` repo secret 未配 →
  修复 PR 生成段未跑通；配置后须补 #79 四项验收演练。

门禁信任边界：receipt/status 是已授权开发者声明；工作流和检查脚本仍可被有写权限的主体修改。缺少分支保护时，仓内门禁只约束定义未被更改的路径，并非不可绕过的外部安全边界。发布前读取生产 commit 与 PR head 的 Git tree SHA，必须完全相同；main 推进造成差异时，应更新 PR 分支并重新验证，不能用旧 head 的绿灯代替。

### 人工发布与共享生产迁移

`node ops/run.mjs deploy prod`（以及共享Worker的staging兼容别名）不再本地上传。入口要求干净HEAD等于远程main，并复用 `readReleaseEvidence` / `mergeGatePasses` 核对merged PR、local status、CI和tree，随后派发同一 `deploy.yml`，用唯一dispatch ID找到run并等待退出结果。云端校验dispatch的请求SHA等于该main事件SHA，再跑相同证据、迁移、验收、capture和rollback链。未找到run时不得误报发布成功或自动重复派发。

`d1 migrate staging|prod` 入口自身执行真实expand-only守卫，不依赖调用者先读清单；拒绝 `EOG_MOCK_APPLIED` 测试注入。GHA保留独立guard步骤，入口apply前再次复核，避免人工调用遗漏守卫。备份和破坏性收缩的独立授权流程不变。

生产smoke无认证时记录PARTIAL及逐项skip，而非完整PASS；有认证但缺少显式测试fixture则失败。配置化真点击和严格模式详见 `deploy.md` §5.0。

### 发布证据 API 契约（#185）

发布门禁通过显式 REST GET 分页读取关联 PR、exact-head check runs、commit statuses 和 Git tree。只接受指定 ci.yml / pull_request / exact head 的 workflow run：按 run_number 选择最新运行，使用 run_attempt 指定 jobs，再逐项绑定 check_run_url、check suite 与 github-actions app；缺失或歧义身份一律阻断，不依赖时间戳排序。任何 pending/running 重跑仍阻断，并保留最终源码树一致性要求。PR verify 使用与 deploy 相同的 contents/statuses/pull-requests/checks/actions 只读权限，对已合并 base commit 执行同一门禁；此步骤不触发迁移、部署或业务写入。

若读取失败，先看脚本保留的脱敏错误摘要，再核对失败 endpoint 与 workflow 权限；不要用本机广权限 token 的成功结果代替 workflow token 验收。#185 的原失败定位在 gh pr view 路径，原日志未保留 stderr，不能据此认定具体权限错误。

Squash 合并不以 PR head 为 merge parent；发布身份通过关联 PR 的 exact merge_commit_sha、两端 Git commit SHA 及完全一致的 Git tree 绑定。不得增加与 squash 策略矛盾的 parent 守卫。combined status 中 local/preflight 必须唯一且成功；重复上下文不靠响应数组顺序选绿灯。无效 JSON/分页形状仅报 endpoint，不输出原响应正文；最终 local/tree 失败分别报告原因。
