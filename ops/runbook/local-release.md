# 本地验证与 Cloudflare 发布

2026-11-13 起，本文件是当前发布操作源。用户已授权用本地真实远程联调替代 GitHub Actions。GitHub 保存代码、PR 和审查记录；不运行 workflow，不生成虚假的 Actions check。原 `deploy.md` / `cicd.md` 保留历史事故和资源背景，旧自动发布命令不再适用。

## 1. 阶段边界与验证复用

每个阶段先确定 Issue、受影响页面/API、真实业务结果和回滚边界。开发时只跑缺陷的 RED/GREEN 与受影响用例；阶段冻结后在干净的确切 HEAD 上运行一次本地快速门禁。push hook 复用相同 HEAD + tree 的收据，不能借旧提交结果证明新提交。

| 阶段 | 必须证明 | 不证明什么 |
| --- | --- | --- |
| preflight | lint/format、typecheck、unit、ops/Codex 自检 | 远程绑定、真实数据与生产部署 |
| local-remote stage | build/bundle、真实远程业务、源树与构建产物 hash | 本地模拟 DO/限流等于生产行为 |
| PR | 精确 head 的证据、独立审查、正常 main 合并 | GitHub 未运行的 Actions 通过 |
| production | 真实 version/tag、8/0/0 严格冒烟、定向业务验收 | 未列入本阶段的功能全部完成 |

已有 mock UI 回归按源码/环境复用，但不能代替真实保存、回读、点击、归因和回传。变更影响哪些边界，就补哪些用例；不要让各 agent 重复执行全套测试。

## 2. 本地远程联调

按 `docs/local-remote-development.md` 准备被 Git 忽略的 `.dev.vars`。D1/KV/AE 采用根 `wrangler.jsonc` 的生产绑定，`.wrangler.dev-remote.jsonc` 由开发入口生成；DO 和限流仍在本地模拟。验收脚本必须验证配置的资源 ID 与 `remote: true`，并核实真实读写结果，不能只填 `remoteBindings: true`。

```powershell
npm run dev:remote -- --host 127.0.0.1 --port 8810
```

若新代码需要新增列，先记录待应用迁移、独立审查、drift 和 expand-only 结果，再通过受控入口做兼容扩展：

```powershell
node ops/scripts/dev/d1-drift-check.mjs
node ops/scripts/dev/expand-only-guard.mjs
node ops/run.mjs d1 migrate prod
```

这允许先验证新代码再发布 Worker；旧线上代码必须仍可使用扩展后的 schema。此路径仅用于本阶段已经授权且审查过的扩展。破坏性迁移、删除、purge 必须另外批准。不得设置 `EOG_MOCK_APPLIED`，不得用裸 Wrangler 绕过入口。读取远端失败是环境失败，不能记通过。

## 3. 生成与归档证据

先提交已审查的代码与文档，再认证最终 HEAD：

```powershell
node ops/scripts/dev/preflight-push.mjs
node ops/scripts/dev/stage-verify.mjs --base http://127.0.0.1:8810 --check .gstack/<stage>/verify-stage.mjs
git push
node ops/scripts/dev/preflight-push.mjs --publish
```

stage 入口运行一次 build/bundle 和指定 Node 业务验收脚本。脚本从 `LOCAL_STAGE_BASE_URL`、`LOCAL_STAGE_HEAD`、`LOCAL_STAGE_TREE` 读取上下文，将真实结果写入 `LOCAL_STAGE_EVIDENCE_FILE`：

```json
{
  "base": "http://127.0.0.1:8810",
  "environment": "remote",
  "sourceTree": "<实际 Git tree>",
  "remoteBindings": true,
  "mocked": false,
  "checks": [{ "name": "actual-business-check", "status": 0 }]
}
```

业务脚本是受信任的验收实现，必须独立审查；该格式不是任意生成成功 JSON 的许可。保存脱敏请求结果、对象 ID、检查过程和失败记录，不记录密码、完整签名 URL 或全局密钥，不自动删除远端测试对象。

归档位置为 `git rev-parse --git-common-dir` 下的 `local-release-evidence/<PR-head>/`，包含 `preflight.json`、`stage.json`、`business.json`。stage 绑定真实报告字节 SHA256、验收脚本 SHA256、HEAD/tree 和 dist 文件清单 hash；执行期间变化则拒绝。仅当所有条件一致时复用，否则先撤销旧 stage 再验证。GitHub `local/preflight` 只表示本地快速检查，不是 Actions/业务/生产证据。

## 4. 正常 PR 合并

PR 描述应列出关联 Issue、环境、命令、退出码、独立审查与已知边界。合并前使用 `readLocalPrEvidence()` 读取精确 PR head 的远端 status 和本地归档，并确认 head 包含当前 main。开放 PR 的证据只能用于审查，不能授权生产上传。

正常合并，禁止直推 main。合并后抓取 main，在同一发布主机/同一 Git common-dir 中检出确切 merge commit；必须干净，且 merge tree 与已验证 PR head tree 相同。若 main、源树或产物改变，应重新验证相关阶段，不复制/编辑收据。合并本身不触发部署。

## 5. 唯一生产发布入口

发布前提供已存在、已验真的专用 Campaign/Flow/Offer fixture 文件和管理认证文件路径；内容均留在忽略目录。设置 `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`，不在命令行或日志回显值。

```powershell
$env:AUTH_VARS_FILE = '<本地忽略的认证文件>'
$env:SMOKE_CLICK_FIXTURE_FILE = '<本地忽略的 fixture.json>'
node ops/run.mjs deploy prod --yes
```

fixture 字段是 `campaignId`、`flowId`、`offerId`、`expectedLocationOrigin`。`--yes` 只省略终端确认，不省门禁。`deploy staging` 是共享生产资源的兼容别名，不是独立环境。禁止裸 `wrangler deploy`。

入口按顺序执行：

1. common-dir 排他锁、认证/fixture 前置、精确远端 main 和已合并 PR 证据。
2. 原部署快照、DO 生命周期与 Landing 协议计划、stage 产物匹配与 artifact manifest。
3. 真实 D1 drift、expand-only 与待执行迁移；撤销旧 capture 发布资格。
4. 再次核实 main、产物和线上基线，只上传一次。
5. 读取实际 Cloudflare version/deployment；严格冒烟要求 `passed=8 failed=0 skipped=0`，并匹配真实 version/tag。
6. 注册新 capture 资格，写本地发布记录；补充本阶段定向线上业务验收后才收口。

tag 为 `gh-<merge SHA>`；message 明确 `commit=… source=local pr=… release=<UUID>`，不冒充 GitHub run。证据在 common-dir 的 `local-releases/<UUID>/`，失败包含固定 `failedStep`、安全错误码和恢复状态。不要把 token 或原始平台响应复制进 PR。

## 6. 并发、历史版本与恢复

当前采用**单发布主机**。common-dir 锁防止同仓不同 worktree 并发发布，不是跨主机分布式锁；不得同时从另一台电脑或旧 CI 发版。Actions 已停用，仓库自动 workflow 已退役。遗留锁必须先核查 owner、进程和 Cloudflare 状态，不自动抢锁。

只有线上版本明确由 secret 更新创建、无 tag/message，且一个显式指定的更早合法版本与其完整资源一致（只排除 `secret_text` bindings），才接受历史来源证明。操作人可设置 `LOCAL_RELEASE_BASELINE_VERSION=<已核实参考 version UUID>`；未知字段、脚本、运行时、非 secret 绑定或 etag 不一致都阻断。保留真实现役 version/tag 原貌，回滚目标仍是实际部署前版本，不改成参考版本。

upload 即使非零退出也要核实 Cloudflare 的真实结果。仅确认同一发布归属且 DO 边界允许时自动回滚；不确定或跨 DO migration 边界则停止并保留人工恢复证据。回滚前再次核验与撤销 capture，之后须实际目标 version UUID 与边缘健康（prod、数据库可用、版本一致）均通过才确认恢复。D1 扩展列不回退，数据/票据格式兼容影响必须单独写入阶段说明。没有证据时不得盲目重发或宣称恢复成功。

### Landing v2 的两阶段兼容发布

先发布 A：完整执行器编译 `LANDING_DELIVERY_READER=2`，配置 `LANDING_DELIVERY_PUBLISHER="1"`。A 支持既有 v1/v2 配置及有效 continuation，但阻止新 v2 配置和 capability 发布。publisher 只控制新发布，不控制既有配置执行。缺失或无效 publisher 在运行时保守返回 1；发布入口要求源码与产物显式声明 1 或 2。

A 经真实远端联调、正常 PR 合并、守卫发布和生产验收成功后，才能通过独立 PR 发布 B，把 publisher 改成 2。B 的实际前序版本必须已是 reader2，因此 B 签发的 `cta2` / `cte2` 在失败回滚到 A 后仍可执行。不得将只有 parser、未完成 executor 的构建当作 A，也不得把 A 的 publisher1 验收描述为 v2 真实远端签发已通过。

守卫要求 candidate reader 不低于现役 reader、candidate publisher 不高于现役 reader。reader 来源是精确 Git 源码中的编译常量，不接受环境变量自报能力；同时绑定健康端点真实 version/tag、源树、stage 产物及生成部署配置。`delivery-protocol-plan.json` 记录基线/候选协议与源码哈希；reader2 基线还须有对应 `release.json` 成功记录、`verification.json` 的 8/0/0、协议计划和 artifact 归档，匹配实际 Cloudflare 版本。仅已核实的旧版本 `c680e05290be95207f189fe89824a6aa70b96e90` 可以通过真实健康及版本证据识别为 reader1；未知旧构建缺少声明会阻断，不能默认为 reader1。

上传前、上传后、失败上传 reconciliation、回滚前和回滚确认都重验协议证据。DO 同边界本身不再足以授权回滚；实际 candidate 协议或已验收 reader floor 不明时保留人工恢复状态，不重复上传。D1 扩展 schema 保留，密钥保留窗口仍覆盖所有未过期 capability。

成功回滚会保留恢复后的真实 deployment ID，不能假称回到原 deployment。确认后在失败发布归档写入 `rollback-protocol.json`、恢复 deployment 与 health 证据，并在 common-dir 的 `local-release-restorations/<实际 deployment UUID>.json` 建立哈希索引。后续发布只有在原成功 reader floor、失败发布归属、已确认恢复、协议及同一 DO 边界完整匹配时，才接受此恢复部署；单独 version 相等、缺失或篡改归档均会阻断。连续恢复按完整归档链验证，循环或过长链拒绝自动处理。

## 7. 隔离的 Landing QA 辅助服务

`keitaro-landing-qa` 是固定在 `landing-qa.isuyee.com` 的验收接收器，不是跟踪 Worker 的替代发布路径。其唯一状态资源为一个 SQLite DO；禁止绑定跟踪平台的 D1、AE、KV、Cron 或其他服务。行为及容量边界见 `docs/parity/landing-qa-acceptance.md`。

该服务首次发布前没有远端实例，因此独立 QA stage 验证最终编译产物在真实本地 workerd、SQLite 和 Chromium 中的行为。报告明确 `trackerChainTested: false`、`remoteBindings: false`；不能用它代替跟踪平台真实远程联调或外部 Landing 完整业务验收。

```powershell
node ops/scripts/dev/preflight-push.mjs
node ops/scripts/dev/landing-qa-stage.mjs
git push
node ops/scripts/dev/preflight-push.mjs --publish
```

通过独立审查并正常合并 QA PR 后，检出干净且等于远端 main 的合并提交。设置现有 Cloudflare 认证变量，并令 `QA_RELEASE_SECRETS_FILE` 指向本工作区被忽略的 `.gstack` 内 JSON 文件；只含两个不同的 URL-safe 秘密 `QA_ADMIN_TOKEN`、`QA_RECEIVER_TOKEN`，各 32–128 字符。仅执行固定辅助入口：

```powershell
node ops/scripts/dev/landing-qa-release.mjs --yes
```

入口与跟踪 Worker 共用 Git common-dir 发布锁，核对真实 merged PR、同树、本地 status、preflight、QA stage 及固定双文件产物，使用归档产物和 secrets-file 单次上传。归档位于 `local-qa-release-evidence/<PR-head>/` 与 `local-qa-releases/<release-id>/`；后者保留原始收据、验收脚本、产物及其哈希。不能直接运行 Wrangler 发布或借 QA 入口发布跟踪 Worker。

发布前重新检查账户 Zone、固定服务及域名占用；升级、异常结果对账和回滚均保持 DO namespace 身份。线上验收要求实际版本健康、管理接口拒绝匿名/允许认证 SQLite 查询、receiver 拒绝匿名/允许认证查询不存在的 run。凭据不进入 URL、版本消息或成功/失败报告。

首次 SQLite DO 创建不能通过删除资源或跨创建回滚撤销；上传状态不明时只读对账并保留前滚/人工处理记录，禁止盲目重发。既有已验收版本的同边界回滚必须重新验证认证和资源，记录真实新 deployment ID。后续发布仅接受原始成功归档、严格的首次失败确认和完整已确认恢复链，不能仅凭 version 相同或一份成功 JSON 接受基线。

仅当原首次上传已完成、失败恰在 `verify`、原 `before.state.exists=false` 且 recovery 为保留首次 DO 的 `forward` 时，才可在独立审查后使用确认入口。该入口没有上传、迁移、回滚、资源删除或注册业务 fixture 能力；它不会重新部署，也不会把原 `release.json` 改成成功。命令必须绑定原 release UUID：

```powershell
node ops/scripts/dev/landing-qa-confirm.mjs --release <原失败-release-UUID> --yes
```

执行时须为干净的当前远端 `main`，原 merged PR/head/tree、本地 preflight、原 QA stage、原验收脚本及最终产物全链仍有效。当前 `qa/landing-receiver/`、package/lock/tsconfig、QA stage 与构建证据脚本必须与原 merge 的 Git 对象和工作字节一致；无关跟踪平台变更不要求假称重新部署 QA。新的确认 validator 单独归档并哈希，不能冒充原 `verify-local.mjs` 的 stage 结果。

确认与发布共用 common-dir 排他锁，拒绝已有确认或歧义记录。原 cloudflare/reconciliation 与实际 deployment ID、version、tag/message、DO namespace、migration 和固定绑定必须相同；同 version 的新 deployment 不能复用确认。完整五项线上检查使用诚实应用 User-Agent、JSON 和安全响应头断言，明确拒绝 Challenge Page；认证 receiver 的唯一 POST 仍只查询原 release 专属不存在 run，不注册或写入业务 fixture。

源、secrets 文件、原归档及新 validator 的原始字节哈希须在验证前后及持久化前一致，实际资源快照亦须一致。成功记录和 validator 源码写入独立 `local-qa-confirmations/<confirmation-UUID>/`，以 `wx` 创建并 `fsync` 后才将 pending 记录发布为 `confirmation.json`；失败只留下新的 failure/pending 诊断，原失败归档保持原样。共享 `readQaAcceptedArchive` / `qaAcceptedArchiveBase` authority 重新核验全部证据后才接受确认基线，业务 consumer 不得只筛选原 `release.status=success`，也不得另造成功文件。确认仍为 `trackerChainTested:false`，不是外部 Landing 链验收。

QA 上线只证明接收器可用。随后仍须独立完成真实外部 LP → CTA → Offer → conversion/outbound 的生产验收，才可关闭相应 Landing 需求。

## 8. 退役清单

移除 `ci.yml`、`deploy.yml`、`ci-autofix.yml`、`issue-verify.yml`、`push-main-guard.yml`，以及无人调用的 dispatch 校验脚本。旧 Actions 只读证据解析和历史测试可保留作历史核查；它们不在本地发布授权链。旧红路径演练依赖已退役 workflow，已由 local-deploy、local-release-evidence、stage-verify 和 preflight 的执行型负向测试替代。

不再自动触发 Preview、push-main 告警和 Issue 关闭；发布入口拒绝缺少正常合并 PR 的 main。独立审查、真实验收、Issue 更新由阶段负责人明确完成。恢复 Actions 属于另一项流程变更，不自动开启。
