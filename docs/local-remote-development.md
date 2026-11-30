# 本地代码 + 模拟生产远端数据联调

模块远端业务联调使用 `npm run dev:remote`。网络路径按实际环境验证，开发脚本不自动改变 TUN 或代理。日常本地 D1 与本次开发工具模块采用 [本地 fixture 与远端契约分层验证](local-fixture-development.md)，不需要下载或复制远端数据库。

## 域名查询与候选远程预览

`npm run dev:domain` 的默认入口为 `http://127.0.0.1:8816`，上游固定为 `https://p.isuyee.com`。它让本地前端读取已部署的后台 API，适合登录和点击、转化查询；它不执行尚未部署的候选后端。历史通过记录不能代替本次候选 Worker 的保存、Flow 与 AE 验收。

当 Vite 逐绑定的远程传输不可用时，Bot UA 模块增加受约束的 `remote-preview` 验收模式。运行器从当前构建产物生成临时配置，使用 Wrangler `dev --remote --host p.isuyee.com`，通过独占回环端口访问 Cloudflare 上实际执行的候选 Worker。D1、KV、AE 保持根配置的模拟生产资源，三个 DO 绑定显式指向当前已部署 Worker 的类。预览不部署生产版本，也不创建永久 Worker 服务。

该模式只认证与已部署 DO、协议和迁移保持兼容的 Bot UA 模块。运行器比较实际安装版本与候选源码范围；DO、迁移、协议、锁文件或其他业务模块发生变化时拒绝使用该模式。归档分别记录候选产物与配置摘要、资源身份、安装版本、业务脚本和真实 API/AE 结果；原有 `local-remote` 与 `local-fixture+remote-contract` 收据仍按原语义校验。

```powershell
$env:BOT_UA_STAGE_CREDENTIAL_FILE = '<本机受限的开发凭据文件>'
$env:BOT_UA_STAGE_FIXTURE_FILE = '<受控 Campaign 与两个 Flow 的 JSON 文件>'
node ops/scripts/dev/stage-verify.mjs --mode remote-preview --base http://127.0.0.1:8814 --check ops/scripts/dev/bot-ua-stage.mjs
```

先冻结并提交模块、完成确切 HEAD 的完整 preflight，再执行上述命令；端口须空闲，运行器自行启动和关闭预览。验收使用唯一测试规则并保留测试点击，完成后禁用该规则，不删除远端数据。Bot 设置通过 `botSettingsRevision` 与 `If-Match` 条件保存，冲突返回 412，避免覆盖验收期间管理员的修改。此模式的通过不代替安装版本 reader-floor 证明或生产发布后的最小只读核验。

fixture 文件只包含专用对象的字符串 ID，例如 `{"campaignId":"53","botFlowId":"75","controlFlowId":"76"}`。Campaign 应关联两个启用的 Flow：优先的 Bot Flow 筛选 `isBot=true`，普通 Flow 作为无筛选的兜底；两者指向受控测试 Offer。不要将日常 Campaign 用作验收对象。凭据文件使用被忽略的开发环境文件格式，包含既有 `ADMIN_USERNAME` 与 `ADMIN_PASSWORD`，不得提交该文件或把 token 写入报告。

## 逐绑定远程模式

- `npm run dev` 保留根配置的本地模拟入口；`npm run dev:local` 自动准备完整迁移与合成关联 fixture，使用本 worktree 隔离状态、专用测试凭据和外发阻断。
- `npm run dev:remote` 从根 `wrangler.jsonc` 生成被 Git 忽略的 `.wrangler.dev-remote.jsonc`。Worker 和 Vite HMR 仍在本机运行，D1、三个 KV、CLICK_AE、PROGRESSION_AE 和 Analytics SQL 连接模拟生产远端资源；Durable Object 与限流仍在本机模拟。

远程模式把 `ENVIRONMENT` 固定为项目规范值 `prod`，因此点击报表、明细、归因和小时汇总查询都使用 `keitaro_click_events`，progression 查询使用 `keitaro_progression_events`，各自与写入数据集一致。资源内是用于联调的模拟生产数据，允许本地代码读写；删除、purge 或清理操作仍需单独批准。

2026-11-14 用户修订：这里是模块完整业务验收的主要环境。同一模块用一组受控对象贯通编辑/保存/重开、入口/Flow/CTA、回传与查询，结果可同时支撑关联 Issue，不为每项重复造数据、登录、点击和外发。模块冻结后一次性归档最终 HEAD 的结果，正常 PR 合并和部署。每次上线只核验实际版本、健康和关键资源；全部模块完成后，再对照原 HTML 做一次完整线上复查，覆盖真实边缘路由、WAF、DO、限流等本地不能证明的行为。详见 [模块交付契约](module-delivery-plan.md) 和 [本地发布手册](../ops/runbook/local-release.md)。

完整切换、配置生成和 `cf` 只读诊断说明见 [Cloudflare 联调手册](../ops/runbook/cloudflare-dev.md)。资源 ID、dataset、迁移目录和相对路径以根配置为唯一来源；改绑定后重启开发进程，普通源码继续热更新。构建与 preview 不启用开发覆盖，即使继承 `CF_REMOTE_BINDINGS=1` 或传入 `--mode remote`。

启动前将本地开发密钥写入被 `.gitignore` 忽略的 `.dev.vars`。远程模式的 D1/AE 操作是真实写入模拟生产数据，测试前记录对象 ID、预期写入和回滚方式；不得执行未获批准的删除或 purge。

```powershell
npm run dev:remote
```

Windows 上，如果启动终端早于用户级 `CLOUDFLARE_API_TOKEN` 的设置，子进程可能未继承它，Wrangler 会回退到缓存 OAuth 登录。确认想使用既有用户级令牌时，只把它加载到当前 PowerShell 进程，不回显值，也不写入 `.dev.vars`：

```powershell
if (-not $env:CLOUDFLARE_API_TOKEN) {
  $env:CLOUDFLARE_API_TOKEN = [Environment]::GetEnvironmentVariable('CLOUDFLARE_API_TOKEN', 'User')
}
& node_modules/.bin/wrangler.cmd whoami
```

2026-11-23 直连对照：加载既有令牌后 `whoami` 退出 0，远端 D1 CLI 只读查询退出 0（`schema_version=1.33.0`），`dev:remote` 也启动成功；但本机 `/api/health` 仍为 `degraded/db=unreachable`，不能把认证成功计为绑定验收。该次本机 `7897` 代理并未监听。

2026-11-30 直连对照（G1 #443 根因更新，全部用 Node/undici，schannel 在本机不可信）：生产 `/api/health` 直连 fetch 200、`status=ok`、`db=1.60.0`、`cloudflareVersion=gh-2980c650063ef6eb580f6c0b27bca20570225f10`；Wrangler CLI `whoami` 经用户级 `CLOUDFLARE_API_TOKEN` 退出 0（邮箱 suyee88@163.com）。绑定链路断点仍在本机出站而非凭据：`7897` 端口可连，但 CONNECT `p.isuyee.com` 失败（`ProxyAgent`/`curl -x` 均 000/超时），此前记录的 `*.workers.dev` SNI 层 RST 仍适用于 workerd 原生 fetch 的边缘交换（edge-preview exchange），因此 `dev:remote` 的 D1/KV/AE 绑定传输仍可能不可达，`/api/health` 表现为 `degraded/db=unreachable`。诊断顺序：① `whoami`（认证）→ ② 生产直连 health（出站/域名）→ ③ 远端 D1 CLI 只读查询（API 层）→ ④ `dev:remote` 本地 health（本地 binding 传输，workerd 原生 fetch 不受 Node 代理环境变量影响）。①–③ 全绿不能代替 ④；④ 绿的唯一判据是 `status=ok` 且 `db=实际 schema_version`。`mk-prod-storage.mjs` 硬编码 `ProxyAgent(http://127.0.0.1:7897)`，在本机代理失效时登录失败；直连（清除 dispatcher）可登录，token 仅写 `tmp/prod-storage.json`。

同日只读 D1 核查：`d1-drift-check.mjs` 和 `expand-only-guard.mjs` 均退出 0，台账记录 57 条、最新为 `0056`，待应用 `0057`–`0061`。但 `sqlite_master` 中的 `users` 建表定义已与 `0057` 一致，而该迁移没有台账记录；`0057` 使用不带 `IF NOT EXISTS` 的 `CREATE TABLE`。实际库仍保留 Offer URL 唯一索引，域名 NS 和 Flow 自定义 UA 列尚不存在。当时的门禁只检查文件名和受限语句，未识别这类差异。现在 [expand-only 守卫](../ops/scripts/dev/expand-only-guard.mjs) 在同一次只读查询中读取台账和 `users` 对象是否存在：`0057` 待应用且已有同名对象时退出 1，证据无法取得或格式无效时退出 2。更新后真实远端复验：文件名对照退出 0，expand-only 守卫按预期退出 1，未运行迁移。该专项检查不代替完整的结构漂移对账。对账处置经过独立审查前，不运行整批迁移、不手填迁移记录。

同一候选的 `npm test` 在本地完整迁移链上以退出码 0 完成（主项目 4,930 项，Landing QA 16 项）。本地末版校验为 `1.59.0`，并验证 Flow UA 列存在；这是本地测试结果，不是远端已迁移或绑定联调证据。

远程启动会检查并应用一个限定版本的 Analytics Engine 开发适配器补丁。2026-11-13 在 Vite plugin `1.67.0` 实际解析的 Miniflare `5.20261101.0-beta` 中复现：调用 `writeDataPoint()` 后立即返回空体（包括正常的 `302`）时，本地适配器可能在 RPC 转发前结束请求；非空体对照能写入。补丁仅将开发包装器的原有 RPC Promise 注册到 workerd 的 `waitUntil`，保留同步返回、原错误处理和生产跳转行为。生产 Worker 代码不包含该补丁。

`ops/scripts/dev/analytics-engine-lifecycle.mjs` 从本 checkout 的 Vite plugin 解析实际 Miniflare，只允许本 checkout 的 `node_modules`，同时核对两个版本及原文件/补丁文件的 SHA256；不匹配就中止启动并要求审核，不能手工放宽哈希。首次原子替换，后续识别同一补丁而不重复写入；`npm ci` 恢复原依赖后，下次远程启动会重新应用。普通本地模式、build 和 preview 不触发此步骤。升级到官方修复版时先重跑本地空体 collector 回归和真实 AE 写入验收，再移除此兼容补丁。仅有跳转或 D1 成功不能证明 AE 采集成功。

网络受限时可以先让 Wrangler/Vite 的外部请求走本机代理 `7897`，同时保留本地回环直连：

```powershell
$env:HTTP_PROXY = "http://127.0.0.1:7897"
$env:HTTPS_PROXY = "http://127.0.0.1:7897"
$env:ALL_PROXY = "http://127.0.0.1:7897"
$env:NO_PROXY = "localhost,127.0.0.1,::1"
npm run dev:remote -- --host 127.0.0.1
```

代理验证必须同时检查启动耗时和 `/api/health` 的内容。`HTTP 200` 只表示健康路由可响应；只有返回 `status: "ok"` 且 `db` 为实际 `schema_version` 才表示 D1 已连通。

当前工具链的 remote binding 桥接包含由 `workerd` 原生 `fetch()` 发出的远端请求；上面的 Node 代理环境变量没有覆盖这段出站。因此，CLI 能通过 `7897` 查询 D1，并不证明本地 remote binding 的传输链路已经连通。遇到此情况，可使用同一代理运行以下只读查询，区分 D1 API 与本地 binding 链路：

```powershell
npx wrangler d1 execute keitaro-benchmark-db --remote --command "SELECT value FROM app_meta WHERE key = 'schema_version'" --json
```

若代理支持 TUN/透明路由，需要让它覆盖 `workerd.exe` 的远端出站，继续保留本地回环直连。TUN 会影响本机网络路由；本次用户仅授权临时验证并恢复，开发脚本不会自动修改系统代理或 TUN 设置。

2026-11-10 在同一运行中的 Vite 会话完成以下只读对照；版本为 Node 24.13.1、Wrangler 4.157.0、Miniflare 5.20261103.0-beta、Cloudflare Vite plugin 1.67.0：

| 链路 | 网络配置 | 实测结果 |
| --- | --- | --- |
| 生产 `/api/health` | 显式使用 `127.0.0.1:7897` | 665 ms，`status=ok`，`db=1.30.0` |
| Wrangler D1 CLI | 设置代理环境变量 | 5.521 s，exit 0，`schema_version=1.30.0`，SQL 服务端耗时 0.332 ms |
| 本地 `/api/health` | 代理环境变量 + `NODE_USE_ENV_PROXY=1`，TUN 关闭 | 42.631 s，HTTP 200，但 `status=degraded`、`db=unreachable` |
| 同一本地 `/api/health` | 保持规则模式，临时开启 TUN | 连续三次 1579 / 271 / 256 ms，均为 `status=ok`、`db=1.30.0` |

验证结束已通过代理的实时控制 API 确认恢复为规则模式、TUN 关闭。应读取实时状态确认代理模式；本次磁盘缓存曾显示 Direct，与运行中的规则模式不同。

官方 [D1 本地开发文档](https://developers.cloudflare.com/d1/best-practices/local-development/) 明确支持通过 D1 binding 的 `remote: true` 访问远程数据库；[Workers remote bindings](https://developers.cloudflare.com/workers/local-development/#remote-bindings) 适用于 Wrangler 和 Cloudflare Vite plugin。[D1 Remote development](https://developers.cloudflare.com/d1/best-practices/remote-development/) 介绍的是 Dashboard 在线编辑器，不能替代本地 remote binding 的连通性验证。

如需查看当前 Vite/Worker 绑定状态，启动后打开 Wrangler Inspector；先访问 `/api/health`，再用受控 Campaign 验证 CRUD、点击采集、AE 查询和报表展示。自动化测试继续使用固定 fixture，避免把远端数据当成稳定断言。
