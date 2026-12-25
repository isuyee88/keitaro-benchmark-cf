# 本地验证与 Cloudflare 发布

2026-11-13 起，本文件是当前发布操作源。用户已授权用本地真实远程联调替代 GitHub Actions。GitHub 保存代码、PR 和审查记录；不运行 workflow，不生成虚假的 Actions check。原 `deploy.md` / `cicd.md` 保留历史事故和资源背景，旧自动发布命令不再适用。

## 1. 阶段边界与验证复用

每个阶段先确定 Issue、受影响页面/API、真实业务结果和回滚边界。开发时只跑缺陷的 RED/GREEN 与受影响用例；阶段冻结后在干净的确切 HEAD 上运行一次完整 preflight。push hook 只有在工作树干净、待推送提交等于 HEAD、HEAD/tree 一致、本地完整五段收据与 common-dir 归档的全部 JSON 内容相同时才复用（兼容现有写入器的尾部换行差异），不借旧提交结果证明新提交，也不生成或发布新证据。

缺失、失效或不匹配的收据会回到 fast 检查（lint、typecheck、并发上限 4 的 hermetic ops），不自动运行主业务全量 Vitest。`node ops/scripts/dev/pre-push-fast.mjs --full` 只强制这些 fast 检查；需要重做完整认证时使用 `node ops/scripts/dev/preflight-push.mjs --full`。实际 Git hook 还校验 stdin 的每一条 ref 更新，其他提交、无效或空的 ref 输入不能复用当前 HEAD 的检查。普通推送不自动发布 `local/preflight`；仍按第 3 节在推送后显式发布。

hook 不再使用 `PREFLIGHT_PUBLISH=1` 启动后台发布：后台进程无法可靠绑定本次 remote/ref，可能把另一提交当作已推送。请在目标分支正常推送成功后显式执行 `--publish`。

本地 HTTP 集成测试验证测速结果与退出码的一致性，不把繁忙开发机的响应时间当生产性能门槛。测速器的真实严格模式仍要求全部请求成功且客户端 P95 <300ms，阈值边界由确定性测试覆盖；这不降低线上性能验收标准。

| 阶段 | 必须证明 | 不证明什么 |
| --- | --- | --- |
| preflight | lint/format、typecheck、unit、ops/Codex 自检 | 远程绑定、真实数据与生产部署 |
| local-remote stage | build/bundle、真实远程业务、源树与构建产物 hash | 本地模拟 DO/限流等于生产行为 |
| remote-preview stage | Bot UA 候选构建在 Cloudflare 实际执行，真实 D1 保存、Flow 点击和 AE 回读，安装版本与外部 DO 兼容性 | 其他业务模块、候选 DO/迁移/协议变化、安装版本 reader-floor authority |
| local-fixture+remote-contract stage | 本工具模块真实本地应用旅程、完整迁移/fixture、独立只读远端 API 契约及实际部署身份，全部 hash 绑定 | 新后端云端业务、真实 D1 session/batch、AE/DO/边缘行为 |
| PR | 精确 head 的证据、独立审查、正常 main 合并 | GitHub 未运行的 Actions 通过 |
| production | 真实 version/deployment/tag/message、健康、关键绑定与 DO namespace 连续性的只读核验 | 重新执行模块业务、全站 HTML 对标或点击/转化测试 |

已有 mock UI 回归按源码/环境复用，但不能代替真实保存、回读、点击、归因和回传。变更影响哪些边界，就补哪些用例；不要让各 agent 重复执行全套测试。

按 2026-11-15 定案，以完整业务模块为交付单位：在 `dev:remote` 完成该模块所有业务流程并正常合并 PR 后发布，线上仅做最小只读核验。一个模块收口后再进入下个模块；全部模块完成后只运行一次全系统 HTML 对标，不把它附加到每次部署。

## 2. 本地远程联调

### 2.0 自有域名联调（无 TUN）

当候选前端需要验证现役 Worker/D1 数据，而本机不适合启动 TUN 时，可使用固定的只读业务转发入口：

```powershell
npm run dev:domain
```

该入口只监听 `127.0.0.1:8816`，本地页面经固定的 `https://p.isuyee.com` API 访问现役 Worker。首版允许健康、品牌、运行时货币、管理员登录、当前 Clicks/Conversions 读请求；登录只接受 JSON 用户名/密码，读请求只转发 Bearer，其他 API 路径、重复/未知查询参数、非本地 Origin、写方法和上游重定向均拒绝。入口不暴露任意 URL 或 SQL，也不创建 Wrangler remote-binding 会话，因此其证据只表示“本地前端 + 现役远端后端”，不能替代候选 `dev:remote` 的原生 D1/KV/AE 绑定 stage。

关闭该 Vite 进程即停止转发。联调时记录线上版本、schema、登录、日志读回和拒绝项；不要把 token、密码、Cookie 或原始请求写入证据。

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

### 2.1 迁移台账与实际结构不一致

当守卫报告 `0057` 待应用而 `users` 已存在时，先对账再放行。文件名对照通过只说明台账引用的文件在本地存在，不证明实际结构与台账一致。2026-11-23 同一生产绑定的只读查询确认：`0057` 台账记录为零；`users` 建表定义经空白归一后与仓库原 SQL 一致，存在一项唯一约束、无关联触发器；`app_meta.schema_version` 为 `1.33.0`。这些证据不证明迁移历史，也不授权手写台账。

处置走 [0057 对账计划](../../docs/0057-users-reconcile-plan-2026-11-23.md) 方案 A：`0057` 已改为幂等 `CREATE TABLE IF NOT EXISTS`。守卫在同一次只读查询中读取台账、全部同名对象及关联索引/触发器。`0057` 待应用而对象已存在时，要求恰好一张 `users` 表与其 `sqlite_autoindex_users_1` 唯一索引，无其他关联对象；表定义按 SQL token 比较，忽略注释、引号外空白及 `IF NOT EXISTS`，保留字符串和引号标识符的完整内容。定义及对象一致才由标准 `ops/run.mjs deploy prod` 正式登记台账，不手填记录。结构不一致退出 1；无法获取完整有效证据退出 2，不输出原始远端错误。已登记的 `0057` 不按旧结构约束后续合法迁移。

[Cloudflare D1 迁移文档](https://developers.cloudflare.com/d1/reference/migrations/#features) 列出创建、列出与应用迁移；未找到官方文档化的补登记或修复命令。守卫判「定义不一致」时不要改已发布迁移、重建 `users`、还原整库或绕过守卫；先向 Cloudflare 确认受支持的处置路径。若只能做一次性台账修复，须另有明确授权与独立审查，不作为常规发布能力。审查材料应包含同一目标库的账户与绑定标识、原迁移哈希、完整台账、表结构和约束对照、实际版本以及 [Time Travel 恢复点](https://developers.cloudflare.com/d1/reference/time-travel/)；仅在独占维护窗口内处理，范围限本条，超时后先只读复核、不盲目重试。处置后重新跑两项门禁并比对待应用列表，不自动接续后续迁移或部署。

### 2.2 Shared Flow 验收写入结果不明

Shared Flow 验收的远端单次请求上限为 60 秒，浏览器等待响应上限为 70 秒，业务脚本总上限为 15 分钟。发生错误时，在 Git common directory 的 `shared-flow-stage/<run-id>/` 查阅对应的 `*.failure.json`。诊断记录包含固定阶段、耗时和可用的 HTTP 数字状态。转化与点击回读分别有 60 秒和 180 秒的总窗口。HTTP 200 且响应结构有效、目标 ID 尚未出现时，每隔 5 秒重读，分别最多 12 次和 36 次。归因不符、响应错误和请求失败立即中止。回读诊断另记尝试次数、回读耗时和可用行数。出现 `pending` 而没有 `done` 时，保留原记录并先做只读对账。

当且仅当断点在 `create-flow-f`，且核实该 Flow 的直接 Offer、Campaign 关联、创建收据和发布代次均已提交，操作者才可封存原始只读响应。证据需对应固定的九项查询，并绑定原 journal 文件哈希、run ID 和 Git 源。将本地证据的 SHA-256 和确认人一起传入封存命令：

```powershell
node ops/scripts/dev/shared-flow-stage.mjs --reconcile-create-flow <原-run-UUID> --evidence <本地-JSON> --expected-evidence-sha256 <SHA256> --confirmed-by <确认人>
```

封存命令持有共用 journal 锁，记录操作者的本地确认，保留原始八个文件。原运行仍为失败且 run ID 不可复用。封存后只允许使用新 run UUID 和新样本走完整浏览器验收。缺失或不一致的证据、其他未完成步骤、或原步骤同时出现 `done` 和对账记录，均继续阻断。对账记录仅证明所查到的持久化结果，原浏览器响应状态仍未知。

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

### 3.1 本地 fixture + 远端契约（2026-11-27）

开发/发布工具模块可使用 v2 `local-fixture+remote-contract`；运行命令、覆盖与来源详见 [分层验证手册](../../docs/local-fixture-development.md)。`npm run dev:local` 一键准备全迁移与合成关联 fixture，真实应用 CRUD/保存/重开/共享关联及 Chromium UI 检查在本机执行。固定 `p.isuyee.com` GET API 只验证已部署版本的 schema 读取与鉴权边界；记录 `transport=http-api`、installed version/tag/schema，不能声称该响应执行了 candidate 后端。

v2 仅允许 `development-tooling` 范围，基线与变更路径经 Git 对象重验，生产代码/迁移/生产配置变化拒绝认证。本地 `remoteBindings=false` 保持原义；不要改 JSON 冒充远端。stage、业务与远端契约独立归档，失败撤销当前成功证书并分类 environment/contract/business；未变 build 与本地旅程可复用，网络恢复只补只读契约。部署和 reader floor 重新核对封存的 `fixture-stage-archive.json` 与源码。旧 v1 local-remote 收据继续使用原验证路径。

云端独有能力由所属模块真实检查覆盖；不能把健康结果升级为 session/batch、AE、DO、边缘或新业务后端证明。严格发布的 preflight、干净 exact-main、merged PR 同树、D1 drift/expand-only、DO/capture、单次上传门禁均不变。

### 3.2 Bot UA 候选远程预览

Bot UA 模块可使用固定脚本 `ops/scripts/dev/bot-ua-stage.mjs` 和 `--mode remote-preview`；启动参数及凭据、fixture 输入见 [本地远程联调](../../docs/local-remote-development.md#域名查询与候选远程预览)。运行器从确切候选产物生成临时 Wrangler 配置，使用 `p.isuyee.com` 的 edge preview；Worker 实际在 Cloudflare 执行，三个 DO 使用现役 Worker 的类。临时入口只监听独占回环端口，登录前要求本次 Wrangler 子进程的 `DEV_SERVER_READY` IPC 确认请求的 IP/端口，运行结束关闭进程；不运行生产上传。

固定业务验收保存并重开唯一规则，验证重复导入保留编辑，再检查禁用、启用、字面非命中和再次禁用时的实际 302、Flow、`isBot/list:ua` 与 AE 回读。测试对象及点击保留，临时规则最终禁用。设置采用版本条件写入，冲突只重读并合并本次拥有的规则。

该 profile 对照安装版本的 Git 来源和当前候选范围；DO、迁移、协议、依赖锁文件及其他模块变化拒绝认证。`remote-preview.json` 与业务原始字节分别由 stage 摘要绑定，发布重新校验资源身份、安装版本来源及业务脚本。业务报告保留 `environment=remote/remoteBindings=true`，表示真实远端绑定；stage 的 `mode=remote-preview` 及独立预览档案说明实际执行位置。健康检查和空版本 metadata 不能单独证明候选身份；还需运行器拥有的生命周期、产物、配置和实际业务结果。

新成功 strict 发布的 `release.json` 固定保存 `stageMode`（bypass 记录 `stage: null` 且不写 `stageMode`）。若为 `remote-preview`，Reader floor 在任何验收 profile 下都要求来源证据和预览附件，二者缺失不能降级为历史 strict-eight。没有该字段的旧归档维持原兼容规则。源码范围检查包含 Vite 根入口 `index.html`，其变更不属于 Bot UA 范围。

原 v1 local-remote 与 v2 fixture 收据保持原验证语义。这个 profile 不放宽 strict 发布的 reader-floor 条件；已部署 bypass 版本仍须具备其精确部署对应的独立 authority。

## 4. 正常 PR 合并

PR 描述应列出关联 Issue、环境、命令、退出码、独立审查与已知边界。合并前使用 `readLocalPrEvidence()` 读取精确 PR head 的远端 status 和本地归档，并确认 head 包含当前 main。开放 PR 的证据只能用于审查，不能授权生产上传。

正常合并，禁止直推 main。本机 strict 发布须在合并后抓取 main，在同一发布主机/同一 Git common-dir 中检出确切 merge commit；必须干净，且 merge tree 与已验证 PR head tree 相同。若 main、源树或产物改变，应重新验证相关阶段，不复制/编辑收据。当前 Actions 方案 C 按 §5.2 经 main CI 完成事件触发部署，其身份与证据边界按该节核对。

### 4.1 前端触控 / 横向溢出工程门禁（`check-ux-gates.mjs`，#881 Phase 4）

`npm run lint` 尾链新增 `node ops/scripts/dev/check-ux-gates.mjs`，与 `check-design-gates.mjs` 并列，
扫描 `web/src/**/*.tsx` 的触控目标 / 横向溢出 / 可读性。base 解析与「新增 diff 行」基础设施
复用 `check-design-gates.mjs` 导出的 `resolveBase` / `iterAddedLines`，不重复造。

**严重度口径（只报告不自动改，防止误伤既有用户能力）：**

| 检查 | ERROR（exit 1 阻止 merge） | WARN（仅提示） |
| --- | --- | --- |
| 触控目标过小（交互元素显式 height/width 任一 `< 36px`） | 仅**新增 diff 行** | 存量既有代码 |
| 横向溢出（显式 `overflow-x`，或固定宽度 `> 375px` 超窄屏视口） | 仅**新增 diff 行** | 存量既有代码 |
| 可读性（`line-height < 1.4`、`font-size < 13px`） | 永不 | 始终 |

- 交互元素指 Mantine 控件家族（Button/ActionIcon/Input/Select 等）或原生 `button/a/input/select/textarea` 或 `data-mantine-component`；
  纯展示元素的小高度不触发触控检查，避免误报。
- base 解析顺序同 `check-design-gates.mjs`（`--base <ref>` > `$DESIGN_GATE_BASE` > `$GITHUB_BASE_REF` >
  `origin/main` > `main`）；解析不到 base 时 fail-open 跳过，不误伤 lint。
- 独立回归测试：`node --test ops/scripts/dev/check-ux-gates.test.mjs`（已并入 `test:ops`）。

### 4.2 ops 自测全量接线（`test:ops`，#1196 D10 F4）

`npm run test:ops` 不再维护手工文件白名单，而是执行 `node ops/scripts/ci/ops-test-runner.mjs`：

- 用 `ops/scripts/**/*.test.mjs` glob 全量发现；文件数由 runner 输出的 `matched` 行为准。
- 减去 `OPS_TEST_EXCLUSIONS` 中的显式排除项（精确文件路径 + 非空原因；每项都会打印原因）。当前排除清单为**空**：全部 ops 自测均为本地、确定性执行，不依赖生产凭据或外网。
- fail-closed：排除项无原因、重复、未命中 glob（文件重命名/路径写错）、发现 0 个测试或全部被排除时，执行器直接 exit 1，不静默跳过。
- 并发上限 4，与 `pre-push-fast.mjs` / `preflight-push.mjs` 的 hermetic ops 一致（#562）。

`fixture-stage` / `local-reader-floor-asn-evidence` 等守卫会用 `git show 3eaad254…:` 绑定已批准安装版本，因此 CI 的 `ops-gate` 必须使用 `actions/checkout` 的 `fetch-depth: 0`。浅克隆会让这些守卫误红，报错形如 `path '…' exists on disk, but not in '3eaad254…'`，看起来像缺文件，实际是缺 Git 对象。

新增排除时必须同时更新执行器的 `OPS_TEST_EXCLUSIONS` 注释与本节，写明为何不能进无凭据 CI。本执行器的排除清单只作用于 `npm run test:ops`；`pre-push-fast.mjs` / `preflight-push.mjs` 仍独立发现全部 ops 自测并排除 5 个显式 live smoke 文件，行为不变。

## 5. 唯一生产发布入口

发布前设置 `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`，不在命令行或日志回显值。默认 `deployment-smoke` 复用本次生命周期/version/health 实证，不要求管理认证和 Campaign/Flow/Offer 点击 fixture。

跟踪 Worker 的发布和健康检查默认直接连接 Cloudflare。需要显式 HTTP 代理时设置 `PROXY_URL`。读取 GitHub 发布证据时，仅对已识别的连接中断用 HTTP/1.1 重试同一条只读 GET 一次。

```powershell
node ops/run.mjs deploy prod --yes
```

`--yes` 只省略终端确认，不省门禁。`deploy staging` 是共享生产资源的兼容别名，不是独立环境。禁止裸 `wrangler deploy`。

### 5.1 本机手动双模式部署入口

2026-11-28 用户已书面授权当前项目模块迭代遇到同类证据门禁阻塞时使用现有 guarded bypass，无需逐批重复确认。仍先完成适当测试和独立审查，保留真实失败记录；授权范围和安全步骤见根 `AGENTS.md`。本次授权不修改 strict 判据或收据，不把 bypass 发布变成 reader-floor authority。

- **strict（默认）**：`node ops/run.mjs deploy prod --yes`。要求 local/preflight、PR head 本地 stage/business 归档、reader floor 与精确 main/tree，全部通过才上传。
- **bypass（显式）**：`node ops/run.mjs deploy prod --yes --bypass`。仅限用户书面授权的事故/阻塞场景；跳过 preflight/stage/floor 证据门禁，但仍要求：
  - 干净 checkout 的 HEAD 等于远端 main；
  - 正常已合并 PR 对应当前 main merge commit，checkout 的源树等于精确远端 main tree；方案 C 当前未比较 PR head tree 与 merge tree，不能据此声明两者同树；strict 仍要求该比较；
  - PR 和源树校验通过后执行 `npm run build` 和 `npm run check:bundle`，构建后再次校验工作树和远端 main；
  - 标准 Cloudflare version metadata：`--tag gh-<40 sha>`、可被 `parseReleaseProvenance` 解析的 `--message`；
  - D1 drift/expand-only、DO lifecycle、上传前 capture 撤销、单次上传、健康核验、capture 注册全部保留。
  - 成功 `release.json` 写入 `evidenceMode=bypass`、`bypassReasons`、`stage: null` 与 `floorEvidenceSha256: null`，不伪装 strict 证据；bypass 失败收据同样记录 `evidenceMode=bypass` 与 `bypassReasons`。
  - `delivery-protocol-plan.json` 的 `floorEvidenceSha256` 写 `null`；`local-source-evidence.json` 只记录真实已核验的 merged PR、exact main/PR tree、构建产物 sha256 及 `stage: { skipped: true, reason }`，不再包含 `stage.mode=local-remote`、`business.mocked=false`、`remoteBindings=true`、`checks[].status=0` 或 `digest("user-approved-gate-bypass")` 等 pass 形状。
  - 默认 `deployment-smoke` 的 `verification.json` 以 `evidenceMode=bypass`、`source.stageSkipped=true`、`source.stageScriptSha256=null` 显式标明 stage 被跳过，四项只读检查结果仍如实记录。strict 的 preflight/stage/business 与 reader-floor 判据不变。
- 两种模式共用同一 `deployLocalRelease`；bypass 不会跳过 D1/DO/上传/回滚安全步骤，也不允许无 PR 的“裸提交”。

入口按顺序执行：

1. common-dir 排他锁、Cloudflare 认证前置、精确远端 main 和已合并 PR 证据。
2. 原部署快照、DO 生命周期与 Landing 协议计划、stage 产物匹配与 artifact manifest。
3. 真实 D1 drift、expand-only 与待执行迁移；撤销旧 capture 发布资格。
4. 再次核实 main、产物和线上基线，只上传一次。
5. 复用实际 Cloudflare version/deployment 与生命周期健康观测，执行 `deployment-smoke`：`release-version`、`health`、`key-bindings`、`do-continuity` 四项具名只读检查，真实 `passed=4 failed=0 skipped=0`。绑定精确源树、stage/脚本、产物、Git 配置及前序版本；允许候选配置明确增加绑定，保留既有 DO namespace 身份。
6. 注册新 capture 资格并写本地发布记录。模块业务以发布前 `dev:remote` 验收为准；部署不再登录管理端或发出点击/转化。

tag 为 `gh-<merge SHA>`；message 明确 `commit=… source=local pr=… release=<UUID>`，不冒充 GitHub run。证据在 common-dir 的 `local-releases/<UUID>/`，失败包含固定 `failedStep`、安全错误码和恢复状态。不要把 token 或原始平台响应复制进 PR。

历史 `verification.json` 的严格 8/0/0 继续按原口径解释，不能把四项冒烟伪记为八项。显式 `RELEASE_VERIFICATION_PROFILE=strict-eight` 仅保留旧严格检查的兼容入口；它才要求 `AUTH_VARS_FILE`、`SMOKE_CLICK_FIXTURE_FILE`，其中 fixture 字段为 `campaignId`、`flowId`、`offerId`、`expectedLocationOrigin`。不自动运行该配置，也不把它作为日常部署前提。新冒烟归档包含实际具名结果和可重算观测，计数或 profile 字符串本身不能授予资格。

### 5.2 GitHub Actions 自动部署（`.github/workflows/deploy.yml`）

2026-12-04 重新启用 GitHub Actions 生产部署。当前按用户授权的方案 C，workflow 只调用一次 `node ops/run.mjs deploy prod --yes --bypass`，自身不执行 `wrangler deploy`，也不改 tag/message。

- 自动触发（`ci` 在 `main` completed）与手动 `workflow_dispatch` 均显式走 **bypass**。成功收据记录 `evidenceMode=bypass`（`stage: null`、`floorEvidenceSha256: null`，见 §5.1），不能作为后续 strict 的 reader floor，也不能替代模块业务验收。
  - 精确 main、正常 merged PR、本地 build/bundle、标准版本身份、D1 drift/expand-only、DO 生命周期、capture、单次上传与上线核验仍由发布器执行。方案 C 当前未比较 PR head tree 与 merge tree，不得声称两者同树。
  - 部署门禁的阻塞/非阻塞判定复用 `ops/scripts/dev/delivery-gates.mjs` 的 canonical 映射（`deploy-gate.mjs`）：`quality/ops/qa/unit/cloudflare` 失败阻塞；`e2e/perf/codex` 失败允许；**未映射的新 job 名一律阻塞（fail-closed）**，不得用任务名子串放行。
- 发布步骤不重试整个命令，直接保留完整输出和退出码。白名单只读查询沿用有界重试；失败先检查 `failedStep`、`uploadAttempted`、`recovery` 与 Cloudflare 权威版本。目标已激活时禁止重传，上传结果未知时按原收据恢复。
- strict 仍是本地命令的默认模式，要求 `<git-common-dir>/local-release-evidence/<head>/` 的 preflight、stage/business 与 reader-floor 证据。workflow 不生成这些 strict 证据。
- 存量缺口仍待独立修复：跨运行补发忽略失败运行、手动触发跳过 CI 步骤、额外健康探针传播延迟、失败收据缺发布模式与 runner 收据未归档。工作流失败本身不能证明上传失败，也不能授权补发。

对应实现：`.github/workflows/deploy.yml` 的 `gate` / `deploy` / `verify_active` 步骤和 Failure summary。`gate` 只处理 `workflow_run` 的阻塞任务 failure/cancelled；手动触发不经过该步骤。双模式判据见 `ops/scripts/dev/manual-release.mjs` 与 `ops/scripts/dev/local-release-evidence.mjs`。

### 5.3 双 Worker 同步发布与防错配规则（#1899 / #1906）

2026-12-25 起生产采用双 Worker 物理拆分（详见 [双 Worker 架构权威手册](../../docs/dual-worker-hot-path-architecture.md)）：

- **Worker A（`keitaro-benchmark-cf`，`wrangler.jsonc`）**：数据面点击热路径（`src/index-click.ts`）与公网域 `p.isuyee.com`，边缘就近运行（无 Smart Placement、无 Cron），`/assets/*` 由边缘资产层零调用直出，未命中控制面路径经 `ADMIN_WORKER` Service Binding 转发至 Worker B。
- **Worker B（`keitaro-benchmark-admin`，`wrangler.admin.jsonc`）**：控制面管理端 SPA、报表、对外 API 与唯一 Cron（`*/5 * * * *`），开启 Smart Placement 贴近 D1。
- **强制同版资产同步**：`node ops/run.mjs deploy prod --yes` 在完成 Worker A 受保护发布与健康核验后，由 `ops/scripts/dev/sync-admin-worker-deploy.mjs` 使用本次构建的**同一份 `dist/client`** 自动同步发布 Worker B（相同 `gh-<sha>` tag 与 release provenance）。严禁只发 Worker A 不发 Worker B，或在旧依赖目录（如 Vite 7 与 Vite 8 混用）构建 Worker B，否则 Worker B 的 `index.html` 与 Worker A 的 `/assets/*` 哈希漂移会导致后台白屏无登录界面。
- **Secret 与 Cron 归属**：
  - `triggers.crons` 仅归属 `wrangler.admin.jsonc`（Worker B），严禁加回 `wrangler.jsonc`。
  - 管理登录鉴权（`/api/admin/auth/login`）由 Worker B 执行；变更 `ADMIN_PASSWORD` / `JWT_SECRET` / `CLICK_TOKEN_SECRET` / `POSTBACK_SECRET` 等密钥时须同步更新 Worker B，避免只改 Worker A 导致登录失败或跨端验签不一致。

## 6. 并发、历史版本与恢复

同一时刻只允许一个发布执行者。common-dir 锁防止同仓不同 worktree 并发发布，不是跨主机分布式锁；不得从本机和 Actions runner 同时发布。Actions 中的 `deploy.yml` 使用同一发布器及已授权的方案 C（见 §5.2），其失败不能授权本机重传。遗留锁必须先核查 owner、进程和 Cloudflare 状态，不自动抢锁。

只有线上版本明确由 secret 更新创建、无 tag/message，且一个显式指定的更早合法版本与其完整资源一致（只排除 `secret_text` bindings），才接受历史来源证明。操作人可设置 `LOCAL_RELEASE_BASELINE_VERSION=<已核实参考 version UUID>`；未知字段、脚本、运行时、非 secret 绑定或 etag 不一致都阻断。保留真实现役 version/tag 原貌，回滚目标仍是实际部署前版本，不改成参考版本。

upload 即使非零退出也要核实 Cloudflare 的真实结果。仅确认同一发布归属且 DO 边界允许时自动回滚；不确定或跨 DO migration 边界则停止并保留人工恢复证据。回滚前再次核验与撤销 capture，之后须实际目标 version UUID 与边缘健康（prod、数据库可用、版本一致）均通过才确认恢复。D1 扩展列不回退，数据/票据格式兼容影响必须单独写入阶段说明。没有证据时不得盲目重发或宣称恢复成功。

### Landing v2 的两阶段兼容发布

先发布 A：完整执行器编译 `LANDING_DELIVERY_READER=2`，配置 `LANDING_DELIVERY_PUBLISHER="1"`。A 支持既有 v1/v2 配置及有效 continuation，但阻止新 v2 配置和 capability 发布。publisher 只控制新发布，不控制既有配置执行。缺失或无效 publisher 在运行时保守返回 1；发布入口要求源码与产物显式声明 1 或 2。

A 经真实远端联调、正常 PR 合并、守卫发布和生产验收成功后，才能通过独立 PR 发布 B，把 publisher 改成 2。B 的实际前序版本必须已是 reader2，因此 B 签发的 `cta2` / `cte2` 在失败回滚到 A 后仍可执行。不得将只有 parser、未完成 executor 的构建当作 A，也不得把 A 的 publisher1 验收描述为 v2 真实远端签发已通过。

守卫要求 candidate reader 不低于现役 reader、candidate publisher 不高于现役 reader。reader 来源是精确 Git 源码中的编译常量，不接受环境变量自报能力；同时绑定健康端点真实 version/tag、源树、stage 产物及生成部署配置。`delivery-protocol-plan.json` 记录基线/候选协议与源码哈希；reader2 基线还须有对应成功发布、完整 `deployment-smoke` 实证（或历史严格 8/0/0）、协议计划和 artifact 归档。新冒烟同时归档 `local-source-evidence.json`，重读时校验对应 merged PR 与 stage/source/artifact 绑定。仅已核实的旧版本 `c680e05290be95207f189fe89824a6aa70b96e90` 可以通过真实健康及版本证据识别为 reader1；未知旧构建缺少声明会阻断，不能默认为 reader1。

上传前、上传后、失败上传 reconciliation、回滚前和回滚确认都重验协议证据。DO 同边界本身不再足以授权回滚；实际 candidate 协议或已验收 reader floor 不明时保留人工恢复状态，不重复上传。D1 扩展 schema 保留，密钥保留窗口仍覆盖所有未过期 capability。

成功回滚会保留恢复后的真实 deployment ID，不能假称回到原 deployment。确认后在失败发布归档写入 `rollback-protocol.json`、恢复 deployment 与 health 证据，并在 common-dir 的 `local-release-restorations/<实际 deployment UUID>.json` 建立哈希索引。后续发布只有在原成功 reader floor、失败发布归属、已确认恢复、协议及同一 DO 边界完整匹配时，才接受此恢复部署；单独 version 相等、缺失或篡改归档均会阻断。连续恢复按完整归档链验证，循环或过长链拒绝自动处理。

### 已上传跟踪版本的独立确认

仅限原始归档证明单次上传完成、在 `lifecycle-after-upload` 失败且保留 `manual` 恢复状态的同 DO 边界发布。正常 `deploy` 失败后不可盲目重发。新的、独立审查并合并的 ops PR 必须完成自己的确切 HEAD preflight 和真实只读目标 stage；干净 checkout 等于远端 main，且安装版本至工具版本只含明确允许的运维路径。

```powershell
node ops/run.mjs confirm-upload <原始-release-UUID> --yes
# INSERT 结果或本地最终落盘不明时，只读续验；不可再运行普通确认重放效果。
node ops/run.mjs confirm-upload <原始-release-UUID> --observe
```

该入口与 deploy/QA 共用 common-dir 锁，不上传、不迁移、不回滚、不撤销 capture。它完整重验原始 merged PR、stage/script/产物、旧成功 reader floor；再核实精确账户、Worker、100% deployment/version、tag/message、DO migration/namespace、非秘密资源与真实健康。原始失败归档八个文件保持字节不变。

首次确认先落盘并 fsync 验证意图（保留历史 journal 名称 `strict-intent`），默认复用前序 snapshot/health 执行四项 `deployment-smoke`，不登录、不点击，也不读取 auth/fixture 文件。结果明确记录实际 profile、四项结果、精确版本/协议和 stage/source/artifact/Git 配置绑定；历史 `strict-*` 文件名不表示运行了严格业务检查。重新核实目标与 capture 关闭状态后，先落盘并 fsync `capture-intent`，只执行一次精确候选 INSERT。旧 capture 行必须已撤销，且没有候选行或其他生产 active 行。INSERT 超时视为可能已生效，不重试、不声称关闭，不调用会撤销全体 active 行的原注册 catch 路径。

`--observe` 只在已封存的成功验证输出和 capture-intent 存在时读取后续状态，沿同一 profile 重算已封存证据，绝不重跑业务验证或 INSERT；无法证明则保持未完成。最终核对唯一 active 候选、远端稳定和完整归档后，先 fsync 所有证据，再排他发布最后的 deployment 索引。失败或部分落盘不能授予资格。

新增证据位于 `local-upload-confirmations/<原始-release-UUID>/`，authority 种类为独立的 `confirmed-upload`；最终索引位于 `local-upload-confirmed-deployments/<deployment-UUID>.json`。它不把原 `release.json` 改成 success。后继发布通过完整原始/工具双身份、源码、前序 floor、journal、strict、capture、健康与索引链承认该 reader floor。定向业务验收使用独立检查脚本及 `readTrackerUploadAuthority` 本地 API，不能改写或冒用旧冻结 stage 脚本。

### 人工恢复回滚的证据补录

自动回滚把 `rollback-protocol.json`、`rollback-deployment.json`、`rollback-health.json` 与 `local-release-restorations/<deployment-UUID>.json` 写入后，后继发布才承认该恢复部署为 reader floor。若操作人已按上文边界手工恢复线上版本（例如自动恢复因 capture 状态无法确认而中止），用下列入口补齐同一套证据：

```powershell
node ops/run.mjs recover-rollback <失败发布-release-UUID> --yes
```

该入口只读：不上传、不迁移、不改流量、不撤销 capture、不改 D1。它要求干净 checkout 等于远端 main 且该 HEAD 有已合并 PR 与真实 preflight/stage 收据；随后从线上 active 版本的 release message 定位失败归档，重新验算 `rollbackAllowed`、同 DO 边界、精确回滚目标（version/deployment/tag/message/migration tag）、用门禁同一 reader 重算 floor 与叶子哈希并与归档记录的 `floorEvidenceSha256` 比对、真实边缘健康与 active deployment 快照。全部通过后它只把恢复决定从 `manual` 标为 `rollback`、写入三件套与索引；任一不一致即拒绝写入并保持现场。它不能替代正常 deploy，也不能把失败发布改成 success。

#### 恢复「成功版本」的索引（2026-11-16 新增）

手工回滚可能落在**从未失败的成功版本**上（例如为在线事故止血）。该场景没有失败归档与 recovery 记录，`failed + confirmed rollback` 形状不可用。此时同一入口按 `release.status === "success"` 走另一分支：

```powershell
node ops/run.mjs recover-rollback <成功发布-release-UUID> --yes
```

它只读核验：线上 active 版本的 version id/tag/message 与该成功发布记录一致、当前 active deployment 快照一致、真实边缘健康与协议一致，并用**合成 plan**（`base=candidate=release.sha`）按门禁同一 reader 计算该版本自身的 floor 叶子哈希。通过后写入 `local-release-restorations/<deployment-UUID>.json`，`kind` 为 `success-release-restore`；不修改原归档、不改流量。

门禁读取该索引时执行等价核验：`restored` 精确等于当前 active、deployment 与 health 快照哈希自洽、`successfulFloorSha256` 与叶子口径一致。该分支只承认「当前部署就是该成功版本的精确恢复」，不能用于把任意版本说成恢复。

注意：该索引只解除 reader floor 死锁，不改变「干净 checkout == 远端 main + 已合并 PR + 收据」等发布前置。

Cloudflare deployment/version/service 快照只对精确白名单只读请求的明确 timeout 有限重试，最多三次；401/403/404、身份/JSON/协议错误均立即阻断。上传、D1 写与严格验收没有自动重试。

### #453 现役 bypass 的独立 reader floor 证明

此专项入口仅批准账户 `d1215a30b84b673ef0367010b0e78c10`、Worker `keitaro-benchmark-cf` 的 release `e517e6f1-b89e-4125-8595-64067be7d82c`（源 `3eaad254fd6957fae919115dfabd561494315144`、PR #585）、version `08cf8f61-8845-44d9-a1cc-1bb5e7bb0fbc`、deployment `0f1e3d9e-ec98-4e2e-8fbe-02bf7dab7ecc`。该版本原 `success+bypass` 记录永远不是 strict 成功证据，`confirm-upload` 与 `recover-rollback` 不可代为补足。

在工具 PR 独立审查、正常合并且 exact-main 的 preflight/stage 收据有效后，从干净 checkout 执行：

独立审查由合并前流程核验：保留独立 agent 的原始最终结论、完整 head SHA/tree 和审查范围，并在该 head 的 PR 记录原件来源与结论。代码更新后须对最终 head 完成增量复审。当前恢复 CLI 校验 merged PR、源码和归档，但不机械验证独立审查身份；同一作者转发的 PR 评论不是另一名 GitHub 用户的审批，也不能取代独立审查原件。

```powershell
$env:READER_FLOOR_ARTIFACT_ROOT = '<原 SHA 的干净 checkout，保留原 dist>'
$env:READER_FLOOR_BUSINESS_FILE = '<固定受审 collector 的完整 business JSON 路径>'
node ops/run.mjs verify-reader-floor e517e6f1-b89e-4125-8595-64067be7d82c --yes
```

使用既有 `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN` 管理面读取身份；凭据不进入参数或归档。原产物可从原 checkout `dist` 取得（现场曾定位 `asn-582`）；每个文件字节、路径、长度、SHA-256 必须逐项等于原 `do-lifecycle-artifact.json`，不得拿工具 HEAD 的新 build 替代。原归档与当前 GET 同一 version 的 `resources.script.etag` 独立比较，ETag 不是本地产物 SHA-256，也不代表已取得按版本源码下载。缺少任一链路则失败。

入口只有两条固定 D1 SELECT（迁移台账及 production capture 行）、版本/服务 metadata 和 health GET，不含远端 upload、traffic、migrate apply、capture INSERT/revoke 或 rollback。锁内两次取证必须一致：唯一 100% active、完整 deployment/version/tag/message、reader=2/publisher=1、DO namespace 与 migration tag、D1/KV/AE 身份、现役迁移链无漂移、唯一匹配的 active capture 与旧行撤销。原 PR head 的有效历史 preflight 可复用，事后重采不得改写历史 commit status；工具 HEAD 的测试不冒充原 head。

业务由固定 `ops/scripts/dev/reader-floor-business.mjs` 在入口外采集，原始 HTTP 文件按 hash/bytes 引用。reader 自行解析 302 的短 subid 到 UUID、现役 workerVersion、点击与转化查询中的五项归因、回传 meta、两次独立点击的 cache header 与精确 `context.d1From`。缓存不要求首击一定走 D1，至少一次 capacity 非 D1。ASN 可以是真实正命中日志，或固定 `reader-floor-asn-contract.mjs` 的原 installed 源码加真实 IP_DB_CACHE 受控输入证明；后者必须保留源闭包/锁文件、真实 KV GET 和完整分类/读取序列，由无网络重放重算，并另有现役点击的真实分类。不得声称受控 ASN 是自然出口命中，也不制造真实 KV 故障。collector 及 reader 脚本字节必须属于同一受审工具源；半成品报告的 `incomplete` 不为空就拒绝。

Landing 只接受 `current-independent-v1`：固定 `reader-floor-landing.mjs` 的全新 Chromium context 访问真实入口，HTML 发出的 `/cta/cta1.<payload>.<sig>` 与实际点击一致，302 短 ID、installed 点击、回传和五项归因一致。D1 原始 SELECT 必须证明同 scope/generation 的 epoch 覆盖入口至报表时段，且登记仍为现役唯一部署；AE 固定 SELECT 必须读到同 click/scope/generation 的 `landing_view` 和 `offer_visit` 两种真实事件（`lpClicks` 由 `offer_visit + fromLanding` 派生）。四参数 progression report 必须通过原 source 的实际 schema、capture available、coverage complete、query ready、source ae 和正指标校验。无合格历史 Landing authority，不用 health/fixture 或任意 `pass` JSON 顶替，也不打开 v2 publisher。

原 PR 的既有 exact-head preflight 必须仍存在且匹配。工具 PR 的 preflight、stage 和 business 原始字节也由 reader 重读。此批使用标准 local-remote stage，固定验收脚本 `ops/scripts/dev/reader-floor-stage.mjs`；fixture 工具白名单不为恢复入口扩大。

恢复 reader 强制核验固定脚本路径、三项检查的完整结构、原安装版本及数据库 schema，并将检查中的业务报告与原产物 SHA-256 绑定到本次恢复输入。这个固定 stage 不复用仅以候选源码和构建产物为键的通用缓存；每次显式运行都会重新执行只读验收，避免更换外部报告或原产物后误用旧成功记录。普通部署的既有 v1 规则不变。

采集 journal 支持进程中断续跑；主机掉电后必须先对账，不承诺 rename 等价于掉电持久化。采集器异常文本可能含浏览器签名 URL，须与原始业务档一样仅保留在受限本地目录，不能粘贴到 PR 或公共日志。异常输出清洗作为后续采集器加固处理，不改写本批已验收的 collector 与原始报告。

工具提交冻结并通过 preflight 后，设置上述原产物、业务报告路径及 `READER_FLOOR_CREDENTIAL_FILE`（既有 admin 凭据文件），执行 `node ops/scripts/dev/stage-verify.mjs --base http://127.0.0.1:8815 --check ops/scripts/dev/reader-floor-stage.mjs`。端口须空闲，脚本自己从确切工具源码启动 remote-mode Vite，结束时关闭。它重验原安装产物、三个 collector 的 Git 哈希和完整业务原始字节，核对生成配置的 D1/KV/AE 实际远程绑定，再通过 loopback 健康、登录和只读查询重读相同点击与转化及归因。此证据证明工具的校验和真实远程读通路；不冒充工具 HEAD 新增点击、线上 DO 行为或最终全系统验收。脚本不调用恢复入口、发布索引或 merged-PR 判定，避免合并前 stage 与合并后恢复入口形成循环依赖。上述 installed 真实业务报告独立保留，任一层缺失或变动都拒绝。

新证据在 Git common directory 的 `local-reader-floor-recoveries/<release>/<deployment>/`，封存原产物字节、业务原始观察、工具/原 source 身份及前后只读快照；不修改 `local-releases`。所有文件 fsync、读回重验后才排他创建 `local-reader-floor-verified-deployments/<deployment>.json`。reader 重新计算所有必要哈希和语义，返回独立 `verified-installed-floor` kind/digest。同一输入和部署重复执行为重验后 no-op；损坏、冲突、半成品、残留锁或状态漂移均拒绝，不覆盖、不抢锁。该锁仅覆盖本机所有 worktree，不能声称跨机器原子。

固定 stage 的 CLI 仅在全部验证、证据写入、Vite 和 HTTP 客户端关闭完成后显式以 0 退出，避免开发工具保留的远程连接句柄让已完成进程一直存活。验证或关闭抛错仍以 1 退出；关闭未完成仍受外层超时阻断，不能用强制成功退出替代关闭或业务验收。

此 kind 只认原 deployment UUID，同版本重部署、secret successor、restoration 不继承。下一发布若失败，不自动回滚到它创建未经证明的新 deployment；recover-rollback 的成功和失败恢复分支同样在写入恢复归档前拒绝此 kind，保留人工对账。原 strict/confirmed-upload/restoration 语义不变，下一 strict 成功后恢复既有流程。证据未齐时保持 #453 开放，禁止降级、重传或删除现场数据。

### c7c28eb 门禁补齐与 302 P95 复测基线（G1 #443/#453）

2026-11-30 G1 只做证据路径恢复与实测，不改 `ops/run.mjs` 发布门禁（仍由唯一发布协调器维护）。

- 网络/证书链路实测：Node 直连 `https://p.isuyee.com` 200（health `status=ok`、`db=1.60.0`、`cloudflareVersion=gh-2980c65…`）；本机 `7897` 端口开放但 CONNECT 到 `p.isuyee.com` 失败（Node `ProxyAgent`/`curl -x` 均 000/超时），schannel（`curl.exe`/`Invoke-WebRequest`）直连同域 000——本机 HTTP 证据一律用 Node/undici，不用 schannel。
- `c7c28eb` 的 preflight/stage 补齐必须由协调器在干净 exact-main 上通过 `ops/run.mjs deploy prod`（或受控 `--bypass`，须用户书面授权并如实记录）执行；本包只核验证据链工具（`preflight-evidence.mjs`/`local-release-evidence.mjs` 校验器）并记录缺口，不声称已补齐发布。
- 302 P95 复测（2026-11-30，严格探针 `ops/scripts/dev/latency-probe.mjs`）：真实活跃链接 `https://p.isuyee.com/c/22` 100/100 次 302，Worker 侧 p50=162ms / p95=198ms / p99=281ms（**worker 达标 <300ms**），客户端 TTFB p50=392ms / p95=944ms（不达标）；`/c/41` 100/100 次 302，客户端 p95=1235ms、worker p95=332ms。客户端 302 P95<300（或三角色契约 200ms）仍未达标，保留给性能模块；历史 355ms Worker 口径已更新为本轮两组实测。
- 下次发布禁止默认沿用 bypass；需要时重新取得用户明确指示并同步更新本 Issue 与 `release.json` 的 `evidenceMode=bypass` 记录。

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

QA 上线只证明接收器可用。真实外部 LP → CTA → Offer → conversion/outbound 在所属业务模块的本地远程联调中统一验收；最终线上全系统复查覆盖边缘与跨模块行为，不能凭接收器健康关闭相应 Landing 需求。

## 8. 退役清单

`ci.yml` 承担 PR/push 校验；`deploy.yml` 于 2026-12-04 重新启用，当前采用方案 C（见 §5.2）。此前仅允许自动 strict 的描述已过时。`ci-autofix.yml`、`issue-verify.yml`、`push-main-guard.yml` 以及无人调用的 dispatch 校验脚本已移除。旧 Actions 只读证据解析和历史测试可保留作历史核查；它们不在本地发布授权链。旧红路径演练依赖已退役 workflow，已由 local-deploy、local-release-evidence、stage-verify 和 preflight 的执行型负向测试替代。

不再自动触发 Preview、push-main 告警和 Issue 关闭；发布入口拒绝缺少正常合并 PR 的 main。独立审查、真实验收、Issue 更新由阶段负责人明确完成。恢复 Actions 属于另一项流程变更，不自动开启。

## 9. 发布证据归档与远端同步（issue #1196）

发布证据（`release.json` + `cloudflare-release.json` 等）默认只落本机 `<git-common-dir>/local-releases/<releaseId>/`，CI 无法读取。为让 CI 也能核验 exact receipts，`ops/run.mjs evidence` 把该证据树打包成**确定性**归档（同一输入 -> 同一 `treeSha256`），并存到 `<git-common-dir>/local-release-archives/<releaseId>/`，附 `MANIFEST.json`（逐文件 sha256 + treeSha256，仅由文件内容与相对路径决定，不受归档时间戳影响）：

```powershell
node ops/run.mjs evidence archive <releaseId|latest>   # 归档（deploy 成功后也会自动执行）
node ops/run.mjs evidence list                         # 列出已归档 release
node ops/run.mjs evidence read <releaseId>             # 回读并逐文件校验（供 CI exact-receipt 核验；失败即拒绝）
node ops/run.mjs evidence sync <releaseId> --r2-bucket=<name> [--r2-prefix=release-evidence]
```

`evidence read` 只回读哈希与元信息，不把可能含平台响应/身份的原始字节外泄；归档内任一文件被篡改、缺失或 `treeSha256` 不符都会抛错退出（非 0）。`evidence sync` 是**尽力而为**的远端同步：仅当提供 `--r2-bucket` 或环境变量 `CLOUDFLARE_RELEASE_EVIDENCE_R2_BUCKET` 时，才会用 `wrangler r2 object put` 把归档（`MANIFEST.json` + 全部证据文件）上传到 `<prefix>/<releaseId>/…`；未配置 bucket 时安全跳过。未配置 R2 时，本地确定性归档本身即为可复现、可同步的校验证据。本功能是纯增量：不改动 `local-releases` 本体读写，不改变任何部署门禁判定。
