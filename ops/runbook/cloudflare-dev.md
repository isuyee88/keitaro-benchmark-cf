# Cloudflare 本地开发切换与只读诊断

资源配置唯一来源为根 `wrangler.jsonc`。本流程参考 #256 的开发工具实现；运行、构建、迁移、Preview 与发布仍使用本仓 Vite/Wrangler 和既有门禁。`cf` 用于结构化只读诊断。

| 命令 | D1 / KV | AE / Analytics SQL | DO / 限流 |
| --- | --- | --- | --- |
| `npm run dev` | 根配置本地模拟 | AE 本地写入丢弃；SQL 无本地实现 | 本地模拟 |
| `npm run dev:local` | 完整迁移 + 合成关联 fixture，按 worktree/hash 隔离 | 本地 AE，省略远端 SQL；Worker 外发阻断 | 本地模拟 |
| `npm run dev:remote` | 现有模拟生产资源 | 现有远端 datasets，读写对齐 | 本地模拟 |
| `npm run build` / `npm run preview` | 原发布配置 | 原发布配置 | 原发布配置 |

首次本地回归可用 `npx wrangler d1 migrations apply DB --local` 初始化本机状态。远端开发直接使用已获授权的模拟生产测试数据，允许新增与更新；删除、purge 和不可逆清理仍需单独批准。自动化验证不得删除远端数据。

`dev:remote` 生成根目录的 `.wrangler.dev-remote.jsonc`，对当前 D1、KV、AE binding 增加 `remote: true`，保留资源 ID、dataset、相对路径和 DO 配置。该文件被 Git 忽略；不手工维护第二套资源，也不复制 `.dev.vars` 内容。环境标识使用 `prod`，不能写为 progression 不识别的 `production`。本地应用认证及签名仍从 Git 忽略的 `.dev.vars` 读取。

远程入口使用 Wrangler 实际加载规则核实有效 `ENVIRONMENT=prod`；若本地变量覆盖为其他值，或进程与当前 Vite mode 的 `.env` 文件选择了命名 Cloudflare 环境，启动直接失败且仅输出固定提示，不修改或复制密钥文件。离线、build 和 preview 不运行这项远程入口检查。

独立生成文件避免 Vite 插件 callback 数组合并造成重复绑定。改根配置后重启开发进程；普通源码由 HMR 更新。构建和 preview 即使传 `--mode remote` 或继承 `CF_REMOTE_BINDINGS=1`，也使用原发布配置并关闭开发 remote binding 开关。`dev:local` 使用 Vite 合法的 `offline` mode，并优先于继承的远端开关；Vite 保留的 `local` mode 不可使用。

Vite 的依赖预构建缓存放在各 worktree 自己的 `.wrangler/vite-cache`。本机共享 `node_modules` 时不再共用依赖优化缓存，避免另一个 worktree 重建缓存后浏览器出现 `504 Outdated Optimize Dep` 空白页。

## 网络与连通性

本机可能存在 **2 个常用本地代理端口**（以当前 Windows 系统代理 `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings\ProxyServer` 实际监听端口为准）：

1. **`127.0.0.1:7897`**（默认 Clash / 运维脚本预设：`http://127.0.0.1:7897` 或 `socks5h://127.0.0.1:7897`，后者用于避免 GitHub HTTPS CONNECT 断流）。
2. **`127.0.0.1:10808`**（v2rayN / 系统常见本地代理端口：`http://127.0.0.1:10808`）。

若任一端口提示连接被拒绝（如 `.git/config` 固定写了 `7897` 而当前系统实际运行 `10808`），可通过环境变量或命令行参数临时覆盖，无需改动公共配置：

```powershell
# 查看当前 Windows 系统代理端口
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings" /v ProxyServer

# 按实际端口设置代理（7897 或 10808）
$env:HTTPS_PROXY = "http://127.0.0.1:10808" # 或 http://127.0.0.1:7897
$env:HTTP_PROXY = $env:HTTPS_PROXY
$env:NO_PROXY = "localhost,127.0.0.1,::1"
npm run dev:remote -- --host 127.0.0.1

# Git 临时覆盖代理端口推送示例
git -c http.proxy=http://127.0.0.1:10808 -c https.proxy=http://127.0.0.1:10808 push -u origin <branch>
```

HTTP 200 或 Vite ready 不代表 D1 已连通。访问本地 `/api/health`，必须确认 `status: ok` 且 `db` 为真实 schema 版本。管理 API 与 remote binding 数据通道分别验证：本机 workerd 原生出站不受 Node 代理变量完整覆盖，CLI/doctor 成功不能代替本地 binding 成功。

本任务 2026-11-10 的实测：仅代理变量时本地 D1 42.631 秒后 `unreachable`；经用户批准临时开启现有代理 TUN 后，同一会话三次为 1579 / 271 / 256 毫秒，均 `ok/db=1.30.0`。验证后已恢复 TUN 关闭、实时规则模式。脚本不改变系统代理/TUN；后续开启须符合用户授权。完整对照保留在 [联调记录](../../docs/local-remote-development.md)。

不得关闭 TLS 验证、修改 node_modules 绕过网络，或重试结果未知的写请求作为连通探针。本地 DO 不共享线上去重历史，本地延迟和唯一性结果不能替代云端验收。

## cf 只读诊断

```powershell
npm run --silent doctor:cloudflare
npm run test:cloudflare
```

诊断复用本机可信安装的 `cf`，本任务实际版本为 `1.0.0-beta.12`。也可用 `CF_CLI_PATH` 指向可信 `cf/bin/cf` Node 入口；找不到时返回环境失败，不自动安装或登录。要求显式 `CLOUDFLARE_ACCOUNT_ID`，认证复用当前环境，凭据不进参数、输出或配置文件。

只允许两条固定命令：D1 名称/UUID 读取；当前 CLICK_AE dataset 最近一分钟、最多一行的 SELECT。每条最多 20 秒、输出最多 1 MiB，直接 Node 启动，禁 shell。JSON 输出不含原始响应、业务行、token 或错误堆栈。

| exitCode | 含义 |
| --- | --- |
| 0 | D1 身份与配置一致，AE 查询响应有效，空结果允许 |
| 1 | 配置、参数或资源身份不符 |
| 2 | cf 不可用、认证/网络/超时或无法验证响应 |

本任务已执行：24 个 Node 诊断/配置测试通过；5 个 Vite 配置测试通过；经 7897 的在线 doctor 两项均 pass、exit 0。此次在线诊断未迁移、删除、创建业务实体或部署，且不证明 PROGRESSION_AE 端到端采集或 remote binding 传输已连通。

不执行整体 `cf migrate`；它涉及 D1 migrations_dir、DO 迁移与 Preview 转换，需要单独评估。退出联调运行 `npm run dev:local`；它自动准备隔离的完整本地 fixture，不修改远端资源。分层 stage 见 [本地 fixture 手册](../../docs/local-fixture-development.md)，发布继续遵守 [当前本地发布手册](local-release.md)。
