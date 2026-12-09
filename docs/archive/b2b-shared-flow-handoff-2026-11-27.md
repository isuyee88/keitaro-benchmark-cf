# B2b 共享 Flow 模块候选交接（2026-11-27）

> 📦 **已归档**：历史快照，保留原文与当时证据，不再维护、不再作为当前事实来源。归档策略与旧→新映射见 [archive/README.md](README.md)。

本候选继续 #589 的完整共享 Flow 模块，范围为 Flow 页面、Campaign 内关联编辑、API、存储及运行时一致性。它是供主线程独立审查和统一认证的本地候选，尚未完成真实远端模块 stage、PR 或发布。

## 基线与整合

- 工作分支：`t3/1d9b7739`，仅写系统分配的隔离 worktree。
- main 基线：`7d2c64ce474946801a7f67c59ded64c31594d7a7`。
- 整合本地 `feat/b2b-flows-page`：`00fdeb4d036a6ffe0822c3e3e2c3a3a34d0379ca`；保留 main 的后续修订。整合 main 时六份规划文档的 add/add 冲突保留 main 内容。
- 原有 `d0e1bfa`、`9552816`、`3478862`、`0d5611f`、`00fdeb4` 的未知 membership 确认、legacy detach、归档/镜像保护、关联状态分离、点击配置失效修复已复用。
- 只读核对共享根的重叠文件。其独有 hunk 是分页、指标排序、筛选汇总及对应测试等其他模块；未整文件覆盖，也未搬入无关改动。旧 worktree 保持只读。
- 本轮没有 schema、迁移守卫、发布门禁、日志/报表、Settings 或 Bot 的实现变更。

相对 main 的完整 diff 为 41 个文件：22 个生产文件、17 个测试文件、2 份文档。文件清单如下（包含既有 B2b 分支成果）：

```text
src/lib/campaign-flows.ts
src/lib/campaign-lifecycle.ts
src/lib/entities.ts
src/lib/flow-config.ts
src/lib/flow-drafts.ts
src/lib/flow-visibility.ts
src/routes/admin.ts
src/routes/flow-favourites.ts
web/src/components/AppShell.tsx
web/src/components/FlowAttachDialog.tsx
web/src/components/MantineEntityList.tsx
web/src/components/ObjectList.tsx
web/src/components/icons.tsx
web/src/lib/api.ts
web/src/lib/entity-ui.ts
web/src/lib/flow-associations.ts
web/src/lib/flow-clone.ts
web/src/lib/flow-membership.ts
web/src/lib/use-flow-creation.ts
web/src/locales/en-US.json
web/src/locales/zh-CN.json
web/src/pages/EntityEditor.tsx
src/lib/campaign-flows.test.ts
src/routes/admin.test.ts
src/routes/flow-association-safety.test.ts
src/routes/flow-attachments.test.ts
src/routes/flow-membership-snapshot.test.ts
src/routes/flow-removal-lifecycle.test.ts
web/src/lib/flow-clone.test.ts
web/src/lib/flow-membership.test.ts
web/src/lib/use-flow-creation.test.ts
e2e/campaign-flow-modal.spec.ts
e2e/campaigns-page.spec.ts
e2e/flow-attach.spec.ts
e2e/flow-detach.spec.ts
e2e/flow-shared-fixture.spec.ts
e2e/flows-page.spec.ts
e2e/object-line.spec.ts
e2e/shell.spec.ts
docs/superpowers/plans/2026-11-27-b2b-flows-page.md
docs/b2b-shared-flow-handoff-2026-11-27.md
```

## 本轮行为修复

1. Campaign 关联 PATCH/DELETE 验证有效路由，活跃 Campaign 失去最后一条可执行路由时返回 409；零权重关联不误算成可用的 weighted 路由。合法 fallback、备用 Flow 或已停用 Campaign 仍允许解除关联。
2. 检查后的写入绑定 Flow revision、Campaign 配置和 publication generation。父 Flow 更新、关联字段传播在同一 batch；验证之后并发改 fallback、关联或 Transfer 目标不能穿过检查。
3. attach、关联编辑和全局 Flow 保存都阻止 Transfer 自环。首次共享 legacy Flow 时先补齐原 Campaign 的真实关联，保留原投放路由。
4. 全局路由字段按字段传播：本 Campaign 的 override 保留，其他仍继承旧值的字段正常跟随。Default/Forced 的占位检查在写入 SQL 内执行。
5. 任何仍被 Campaign 引用的 Flow 都拒绝归档，包括仅一条真实 association；legacy PATCH 会落成真实关联。Campaign B 内克隆固定归 B，副本 inactive。
6. Flow 列表的 rows、total、membership 使用同一 read session/batch；详情父行及 membership 同一 SELECT。membership 从当前请求的 Flow id 相关查询，并经查询计划确认使用 `idx_campaign_flows_flow`，避免全表关联扫描。
7. Campaign 页面提供 attach、关联权重/顺序/type/state/collect、detach 及共享编辑器。保存后重读，拒绝的数字输入恢复服务器值，保存重开保留值。
8. 真实 workerd 暴露了 `meta.changes` 包含 trigger 写入、导致一次 attach 被计成两次的问题。现使用同 batch 内紧随 INSERT 的 `SELECT changes()` 计数，UI 显示实际新增关联数。

## RED/GREEN 轨迹

| RED 提交 | 复现内容 | GREEN 提交 |
| --- | --- | --- |
| `d4a083d` | 最后路由、Transfer、legacy 及 membership 快照/索引，16 项中 13 项失败 | `ddbb2a0`，16/16 通过 |
| `b20a2ef` | 首次 legacy 共享、全局 Transfer、字段覆盖及并发 attach，4 项失败 | `6ca96d8`，相关 58/58 通过 |
| `a46850c` | 父写入与传播之间的 race、membership race、拒绝输入恢复 | `a4bb8e2`，72 项 API 和 5 项浏览器测试通过 |
| `c6c5516` | 本地 workerd 中一次 attach 的计数错误 | `b5bfa72`，26 项 storage 测试及随后真实本地旅程通过 |

这些历史样本说明修复轨迹，不与下面的最终定向回归重复相加。

## 已运行的定向验证

生产实现最后修改于 `b5bfa7289936d09aa00bdf90bb0390541707dd15`。之后仅补全测试、更新旧 UI 定位及本文；以下不是 exact-HEAD preflight/stage 收据。最终候选 SHA 以交接消息和 Git HEAD 为准。

### 单元/API/存储

```powershell
node node_modules/vitest/vitest.mjs run src/lib/campaign-flows.test.ts src/lib/flow-config.test.ts src/lib/flow-visibility.test.ts src/lib/entities.test.ts src/routes/admin.test.ts src/routes/flow-association-safety.test.ts src/routes/flow-membership-snapshot.test.ts src/routes/flow-attachments.test.ts src/routes/flow-removal-lifecycle.test.ts src/routes/campaign-lifecycle.test.ts src/routes/flow-atomicity.test.ts src/routes/flow-runtime-revision.test.ts src/routes/flow-send-save.test.ts src/routes/flow-creation.test.ts src/routes/flow-default-boundary.test.ts src/routes/flow-favourite-insert.test.ts web/src/lib/flow-clone.test.ts web/src/lib/flow-membership.test.ts web/src/lib/use-flow-creation.test.ts
```

20 文件、335/335 通过，exit 0，169.74 秒。包含 Node SQLite 真实 SQL、受控并发注入、membership 查询计划、API 和前端 helper 测试；不代表云端 D1 session/batch 或 DO/AE。未重新统计全仓覆盖率。

`npm run typecheck`：通过，exit 0，包含 Worker、Web 与 QA 配置。

### 浏览器与本地应用

本 worktree 运行 `npm run dev:local -- --host 127.0.0.1 --port 8823`，全套迁移和隔离合成 fixture；测试显式检查 `remoteBindings=false`、`outbound=blocked`。未使用任何真实 postback secret。

```powershell
$env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:8823'
node node_modules/@playwright/test/cli.js test e2e/flow-detach.spec.ts --retries=0 --workers=1
```

5/5 通过，exit 0，26.8 秒。API mock 的浏览器行为验证。

```powershell
$env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:8823'
node node_modules/@playwright/test/cli.js test e2e/flows-page.spec.ts e2e/flow-attach.spec.ts e2e/campaign-flow-modal.spec.ts e2e/campaigns-page.spec.ts e2e/shell.spec.ts --retries=0
```

首轮 82/83 通过，exit 1，6.8 分钟。唯一失败为 `campaigns-page.spec.ts` 的表头拖拽测试在表头出现前超时（30 秒、列数组为空）；未改通用列表实现。下面同一测试单 worker 复验通过，保留首次失败，不记作首轮全绿。

```powershell
$env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:8823'
$env:FLOW_LOCAL_FIXTURE='1'
node node_modules/@playwright/test/cli.js test e2e/flow-shared-fixture.spec.ts e2e/object-line.spec.ts e2e/campaigns-page.spec.ts --grep 'shared Flow local application|#105/#161|B3 archiving|dragging a header label' --retries=0 --workers=1
```

4/4 通过，exit 0，40.6 秒。其中：

- 真实本地应用旅程 1 项，18.7 秒：API 创建 Offer、A/B、共享/备用 Flow → UI attach → 激活 A/B → B 的权重/顺序修改与刷新 → 拒绝危险停用和 detach → 共享改名、保存重开 → B 内 Clone 归属 → 真实 `/c/B` 跳转与 subid → 本地 postback → conversions 回读 → 有备用路由后停用、恢复和 detach → A 保留引用、archive 409。
- 3 项 API mock 浏览器验证：旧 Campaign Flow 行操作、归档引用错误提示、表头拖拽复验。

`e2e/flow-shared-fixture.spec.ts` 默认 skip，只有 `FLOW_LOCAL_FIXTURE=1` 且身份确认是隔离本地服务时执行。它不会作为远端验收脚本使用。

### 范围检查

```powershell
$flowChanged = @(git diff --name-only origin/main...HEAD -- '*.ts' '*.tsx')
node node_modules/eslint/bin/eslint.js @flowChanged

$flowChanged = @(git diff --name-only origin/main...HEAD)
node node_modules/prettier/bin/prettier.cjs --check @flowChanged

git diff --check
```

范围内 ESLint、Prettier 与 `git diff --check` 全部通过，exit 0；最后新增的 fixture 断言已按 Prettier 修正。`node C:/Users/isuye/.aisafe/verify.mjs` 的 8 项编码检查全部通过。最终提交正常运行 lint-staged hooks。未运行全量 preflight、build/bundle certification 或远端 stage。

## 供下一次真实远端 stage 使用的 fixture 与端点

最终候选完成统一 preflight 后，在该工作树运行 [Shared Flow stage](../../ops/scripts/dev/shared-flow-stage.mjs)。脚本自行启动回环 remote Vite，核对 HEAD、tree 和生成的 D1/KV/AE 绑定配置。Chromium 必须已安装，端口 `8816` 须空闲。Vite 按仓库的常规 remote 模式读取本工作树的秘密。

```powershell
$env:B2B_STAGE_RUN_ID = [guid]::NewGuid().ToString()
$env:B2B_STAGE_CREDENTIAL_FILE = '受保护凭据文件的绝对路径'
node ops/scripts/dev/stage-verify.mjs --base http://127.0.0.1:8816 --check ops/scripts/dev/shared-flow-stage.mjs
```

凭据文件使用 dotenv 格式，含 `ADMIN_USERNAME`、`ADMIN_PASSWORD` 和 `POSTBACK_KEY`。脚本只对本次新建的对象执行写入，每步先在 Git common directory 的 `shared-flow-stage/<run-id>/` 写入待确认记录，收到并校验预期响应才记为完成。若出现 `journal_locked` 或 `journal_unresolved`，先确认上一进程是否仍在运行，再用记录中的唯一名称或 ID 到远端对账。只有在对账和记录结果后处理陈旧锁或未决记录。进程或主机中断时，结合 `B2b-stage-<run-id>` 对象及点击、转化记录核对最后一步。已消费的 run ID 不可再次执行。

隔离 workerd 上的 [浏览器回归](../../e2e/flow-shared-stage-fixture.spec.ts) 已通过 27 项检查，journal 的 25 个待确认记录均有对应的完成记录。隔离环境核对真实本地转换归因。正式 stage 另要求 AE 点击查询证实同一笔记录，远程验收待执行。

标准 Playwright 配置通过 `FLOW_LOCAL_FIXTURE=1` 选择此单项旅程，自行启动 `dev:local` 于 `http://127.0.0.1:8811`，拒绝复用已有服务器或其他 base URL。运行命令：

```powershell
$env:FLOW_LOCAL_FIXTURE = '1'
npx playwright test e2e/flow-shared-stage-fixture.spec.ts --reporter=line
```

浏览器请求和 Node 请求分别受范围检查。Node 写入只有在 journal 已落盘待确认记录后才能消费一次精确 method/path/body 许可，点击 GET 同样视为写入；不同对象、请求体、查询参数、外部 origin、重复请求或自动跟随重定向均拒绝。异常后许可释放，任何越界都会阻断旅程成功。首次页面导航允许 Vite 冷编译，但不重试业务写入。CLI 在浏览器、Vite、journal 关闭并写完证据后显式退出，关闭失败仍返回失败。

**对象隔离：** 使用唯一前缀 `B2b-stage-<run-id>`，新建两个 Campaign A/B、一个 Offer O、共享 Flow F、备用 Flow S；脚本记录服务端返回的 id。不得借用或更改 reader-floor 保留的 Campaign 43/44、Flow 62/63、Offer 124/125、Landing 17。所有输入凭据经现有受保护环境传入，不写入 fixture/evidence，不打印 token、key 或完整带凭据 URL。

**保存证据：** 记录 candidate HEAD/tree、base、远端绑定身份、每一步状态及无秘密的对象 id/关键字段。保留创建的数据，不执行 purge 或清理；下表的 detach 是待验收的关联业务操作，归档请求预期被拒绝。

| 顺序 | 端点或 UI 动作 | 输入与断言 |
| --- | --- | --- |
| 1 | `GET /api/health`、管理端登录 | 候选本地服务器连接真实远端资源；记录绑定/环境证据。登录响应 token 只在内存使用。 |
| 2 | `POST /api/admin/offers` | `{name: prefix + ' O', url: controlledOfferUrl + '?subid={subid}'}`，201。Offer 出站 URL 必须是`https://p.isuyee.com/api/health`，点击检查只读 302 目标。 |
| 3 | `POST /api/admin/campaigns` 两次 | `{name: prefix + ' A/B', state: 'inactive'}`，201。记录新 A/B id。 |
| 4 | UI `/campaigns/A` 创建 F；全局 `/flows` 创建 S | 选择 O 作为真实可执行目标，F 初始归 A、S 尚无关联；创建后保存重开，API 详情核对 schema 和 membership。若用 API 预建，必须另保留 UI 创建步骤的真实证据。 |
| 5 | B 页面 Attach Flow；对应 `POST /api/admin/flows/F/attach` | `{campaign_ids:[B]}`，201，`attached=1`。A/B 的 Flow 列表都包含 F；详情 membership 为 A/B、count=2。 |
| 6 | `PUT /api/admin/campaigns/A`、`.../B` | `{name: originalName, state:'active'}`，200；两边都以 F 投放。 |
| 7 | B UI 修改 weight=42、position=7；对应 `PATCH /api/admin/flows/F/attach/B` | 保存、刷新、重新打开，B 返回 42/7，A 仍为初始值；`GET /api/admin/flows?campaign_id=B` 的 rows/total/membership 一致。 |
| 8 | B UI 停用 F、weight=0、Detach | 无其他路由时 PATCH/DELETE 都为 409；错误说明需保留路由，输入恢复，关联仍在，B 点击仍可执行。 |
| 9 | B 内 Edit F，改名并保存重开 | `PUT /api/admin/flows/F` 200；显示影响 A/B 的确认；B 仍保持自己的权重/顺序 override，A 和全局 `/flows` 看到新名字。 |
| 10 | B 内 Clone | 新建副本详情 `campaign_ids=[B]`、`state='inactive'`；原 F membership 不变。使用现有 UI `duplicateFlow` / `cloneFlowPayload` 保留完整 schema。 |
| 11 | `GET /c/B`（禁止自动跟随） | 302，Location 指向 O，取得短 subid。请求不得打印完整 Location 或跟随第三方。 |
| 12 | `POST /api/postback` | 使用受保护 key，body `{clickId:subid, conversionId:uniqueId, revenue:3.5, status:'sale'}`；200，`meta.inserted=true`、`campaignId=B`。 |
| 13 | `GET /api/admin/conversions?campaign_id=B&conversion_id=uniqueId`；真实 clicks 查询 | 转化归属 B/F/O；点击按 B 和本次时间窗发起有界轮询，AE 读回须匹配同一 clickId 和 B/F/O。 |
| 14 | B attach S，随后停用 F、刷新、恢复、Detach F | S 保证 B 仍可投放；`PATCH .../attach/B` 与 `DELETE .../attach/B` 200，F 详情只剩 A，B 列表只有其余关联。 |
| 15 | `DELETE /api/admin/flows/F` | A 仍引用，409 且 `referencedBy` 包含 A，证明仅一条真实 association 不误判 legacy。 |
| 16 | 新建 Transfer T（目标 B），尝试 attach B | `POST .../T/attach` `{campaign_ids:[B]}` 返回409。在第 14 步 detach 前，也在 F 上尝试全局保存 Transfer→B，预期 409。失败前后 Offer 与关联保持一致。 |

真实远端资源中不要通过直接 SQL 构造 legacy 或竞态。legacy materialization、并发 CAS、事务中传播、索引计划已有定向 SQLite 测试；云端 D1 session/batch 语义仍需主线程专项审查及受控远端验证。DO、AE、edge/cache 的真实部署行为以及最终全系统线上验收仍未覆盖。

## 冻结后的责任

父线程复验 `flow-drafts.test.ts` 时复现两项旧归档用例失败：夹具默认关联 Campaign，却预期允许归档。已改用明确无关联的 Flow 验证池的归档、恢复和 purge，并断言归档确实成功，避免 retention 用例绕过前置失败。48/48 通过；现有被引用 Flow 的 409 保护不变。独立后端审查针对 `15df6c0`，后续 stage 与这些测试修订须按最终提交增量复审。

主线程接手独立 reviewer/Cloudflare 数据路径审查、统一 exact-HEAD certification、真实模块 stage、PR 和受控上线。实现者交接后停写，不 push、不创建 PR、不部署、不运行全量 gate，也不对远端数据执行清理。
