# 本地 D1 fixture 与远端契约分层验证

关联 Issue：#587。此模块为本地开发与发布工具提供可执行证据；不下载远端数据库，也不新增线上 SQL 或健康接口。

## 日常开发

```powershell
npm ci
npm run dev:local
# 只准备数据库，不启动服务器：
npm run fixture:local
```

`dev:local` 默认监听 `127.0.0.1:8811`，执行仓库 `migrations/*.sql` 全链和 `ops/fixtures/local-development.sql`。迁移由 Wrangler 的 `--local` 入口应用，包含新库所需的历史表切换；它不调用生产 expand-only 入口，也不会远端迁移。fixture 包括 Network/Source/Offer/Landing/Campaign/Flow、双 Campaign 共用 Flow、global Flow、inactive independent pool、legacy id、成对 schema rows 和 fallback Offer。仅包含合成数据。

持久化位于本 worktree 的 `.wrangler/fixtures/<hash>/`。hash 绑定 worktree 绝对路径、迁移链、fixture SQL 和引导工具；来源变化使用新目录。首次初始化先写独立临时目录，全部成功才发布目录；失败目录保留用于诊断，已有数据不删除。再次启动复用同一目录，保留本地编辑。不要在同一个 worktree 同时运行两个开发服务器；不同 worktree 使用不同端口。默认样本 URL 为 `http://127.0.0.1:8811/__fixture/offer`，改端口时手动创建对象使用实际 base。

`.wrangler/fixture-config/` 保存专用配置和本地测试凭据。测试登录为 `fixture-admin` / `fixture-only-password`；这些值只用于本地。不会读取或复制根 `.dev.vars` 的生产秘密。配置没有真实资源 ID、Analytics SQL、外部 service binding、生产 route 或 Cron。Worker 的全局 `fetch` 被本地入口阻断，合成投放目标由本地接收器处理；浏览器验收只允许同源请求。D1/KV/AE/DO 均为本地模拟资源，AE SQL/生产 DO/边缘不具备本地证明。

正常 `build`、`preview` 即使传 `--mode offline` 也保留根部署配置；本地入口和 `/__fixture/*` 不进入生产 bundle。`dev:remote` 仍是显式的真实资源联调入口。

## 可重复应用旅程

```powershell
# 开发中的真实应用检查；结果标记 certifiable=false，不能用于发布：
node ops/scripts/dev/local-fixture-check.mjs --exercise
```

该脚本先确认本地 identity/fixture/schema，再经真实登录和业务 API 创建 Source、Offer、Campaign、Flow，保存并重新读取、附加/解除共享关联，验证 global/inactive/legacy 边界；真实 workerd D1 验证失败 batch 回滚和同一 session 写后读。Chromium 在真实界面登录、编辑 Offer、保存并重新打开。只在本地创建临时对象和执行本地归档；不会清理远端对象。原始检查结果写入被忽略的 `.gstack/local-fixture-exercise.json`。

## 固定只读远端契约

```powershell
npm run contract:remote
# 只有显式选择才使用回环 HTTP 代理；不改变系统代理或 TUN：
npm run contract:remote -- --proxy http://127.0.0.1:7897
```

仅 GET `https://p.isuyee.com/api/health` 和匿名 GET `/api/admin/campaigns`，不登录、不带秘密、不跟随重定向、不重试写入。单请求连接超时 5 秒、总超时 12 秒、响应上限 64 KiB。默认显式忽略继承的代理变量；stage 可用 `LOCAL_CONTRACT_PROXY` 选择同样受限的回环代理。

健康同时要求 HTTP 200、JSON/no-store、`status=ok`、有效 schema、`environment=prod`、真实 UUID/tag 及新鲜响应时间；200 degraded 属于 business 失败。网络/超时/不可访问属于 environment，结构/身份/schema/auth 边界不匹配属于 contract。失败只写固定类别与代码，不输出响应正文、头、子进程 stderr 或异常字符串。成功只证明 `d1-schema-read` 与 `admin-auth-boundary`。

## 严格 stage 与复用

完成提交及 exact-HEAD preflight 后，重启本地服务以更新启动源码身份：

```powershell
node ops/scripts/dev/preflight-push.mjs
npm run dev:local
# 在同一 checkout 的另一个终端：
node ops/scripts/dev/stage-verify.mjs --base http://127.0.0.1:8811 --check ops/scripts/dev/local-fixture-check.mjs --mode local-fixture+remote-contract --contract ops/scripts/dev/remote-contract.mjs
```

本次 profile 固定为 `development-tooling`。stage 记录基线 `origin/main` 和全部变更路径，重新读取 Git 对象核验；远端已部署 tag 必须是候选的祖先，且从该部署到候选的完整差异也必须符合此 profile。这允许 main 在部署后增加文档，但阻止未实测的生产改动藏在 main 基线中。允许工具、fixture、Vite 配置和文档改动；`src/`、`web/`、`shared/`、迁移及生产 Wrangler 配置改动拒绝进入此 profile。不能通过填写新 capability 字符串扩充授权。其他模块必须先设计、实现并独立审查对应真实能力的检查与验证器，或继续使用 `local-remote`。

范围同时受内容约束：`package-lock.json` 必须不变，package 的依赖、元数据和生产命令保持基线一致，仅允许精确的 `dev:local`、`fixture:local`、`contract:remote` 命令。Vite、`cloudflare-dev.ts` 与新增引导模块使用受审的基线/候选字节 hash 模板；调整这些模板必须重新审查生产构建分支，不能仅因文件属于工具目录而放行。其他脚本限于本模块明确列出的文件，排除无关的构建依赖和 deploy-retry。上述内容约束同时作用于 main 基线与已部署版本两个范围。

归档在 Git common-dir 的 `local-release-evidence/<HEAD>/`。`stage.json` v2 将 `business.json` 与 `remote-contract.json` 的字节 hash 独立绑定到 HEAD/tree、脚本、完整 schema/fixture/tooling 与构建产物。发布读取器重新核对 Git 中的脚本/fixture/迁移和基线差异，拒绝伪造、篡改或缺失的分层记录。远端保留实际 installed version/tag/schema，`executesCandidate=false`；本地 `remoteBindings=false`、`mocked=false` 表示真实本地应用使用合成数据库，不表示真实云端业务。

故障续验保留四类原始失败形状；v2 的 `fixture-stage-archive.json` 必须进入字节 manifest，并依据原始 stage 重新检查业务/远端 hash 与 Git 来源，缺失、改写或来源变化均拒绝。新 v2 确认还绑定 fixture 验证器源码；旧 v1 authority 清单保持原语义。旧 CLI 只能复用 `version=1/mode=local-remote`，不能绕过 v2 的当前远端重新探测。

`fixture-build.json` 与 `fixture-local.json` 是独立缓存，不是发布证书。未变 build 与本地旅程可在远端故障后复用；每次 stage 都重新做两个小范围只读契约请求，确认部署没有漂移。失败首先撤销 `stage.json` 并写脱敏 `stage-failure.json`，旧成功不能继续授权当前候选。fixture/schema/脚本/环境改变重跑本地旅程，源码或 artifact 改变重建。开发中的 exercise 报告永远不能认证。

部署把原始业务与契约字节封存到 `fixture-stage-archive.json`，reader floor 重验它与源树；旧 local-remote 和旧 reader-floor 哈希保持原语义。干净 exact-main、已合并 PR 同树、独立审查、preflight、D1 drift/expand-only、DO 生命周期、capture、单次上传与部署只读健康核验全部保留。健康探针不证明新后端、云端 session/batch、AE、DO、边缘路由或点击/转化。最终线上全系统验收仍独立执行。
