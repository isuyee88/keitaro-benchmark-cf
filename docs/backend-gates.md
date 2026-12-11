# 后端单一入口自动约束 audit gate（#1185 归一化）

把 AGENTS.md §1/§3 已确立的「D1 / KV / 缓存单一入口」「管理侧 requireAdmin 全局守卫」自动化为
可在 CI 跑的后端约束门禁：[`ops/scripts/dev/check-backend-gates.mjs`](../ops/scripts/dev/check-backend-gates.mjs)
及其被动回归 [`check-backend-gates.test.mjs`](../ops/scripts/dev/check-backend-gates.test.mjs)。

**原则：只审计、报告，不自动改代码（防误伤）。**

## 挂载点

- `npm run lint`：在既有 `check-design-gates.mjs` 之后链跑本 gate（CLI 直接扫描 `src/**`）。
- `npm run test:ops`：纳入 `check-backend-gates.test.mjs`（纯函数回归）。
- 单独运行：`node ops/scripts/dev/check-backend-gates.mjs [--strict] [--json]`。
  `--strict` 把 W1/W2 升级为命中即 exit 1；`--json` 输出机器可读 JSON。

## 分级与判据

| 级 | 项 | 判据 | 行为 |
|---|---|---|---|
| ERROR | G1 | 非 infra/非测试业务代码直接 `.prepare/.batch/.withSession`（补充 ESLint 只拦 `.prepare` 的空档） | exit 1 |
| ERROR | G2 | `/api/admin/*` 未经 `requireAdmin` 全局守卫；app.ts 之外新增 `/api/admin` 挂载 | exit 1 |
| WARN | W1 | 绕过 `src/infra/cache` 直接对 KV binding 调 `.get/.put/.delete/.list`（存量名单） | 报告，不阻止 |
| WARN | W2 | 写入端点读 `req.json()` 但无 zod parse/safeParse 也无手写 parse（「写宽松读严格」风险点候选） | 报告，不阻止 |

## 异常自愈 + 主动报告

- 纯静态扫描无网络调用，故不引入网络重试；文件级瞬时读错按单文件 try/catch 跳过并记入
  `unreadable`，不整批崩溃。
- 每个 gate **独立 try/catch**：某 gate 抛错只把它标 `failed`（结构化、截断错误、计为 error），
  其余 gate 照常跑完、结果互不覆盖。
- 最终总是打印/输出分层汇总：每个 gate 的 status/count + errors/warns + 元信息；CLI 退出码保留
  （0=通过，1=有 error 或 strict 下 warn，2=src 不可读）。
- 错误消息截断（200 字符），不打印密钥/敏感信息。

## 当前扫描结论（基线 `main`，2026-12-11）

- G1/G2：**通过**（0 error）。`src/lib/click-api-token.ts`（自写 `primary()` 调 `withSession`）与
  `src/lib/flow-click-ledger-lifetime.ts`（`db.batch`）为**上线前已存在的存量债**，已在 `D1_SUPPRESSED`
  明示按「只报告不自动改」放行，新代码不得新增此类调用。
- W1：38 处直接 KV binding 调用（`src/lib/ip-*`、`landing-site/store.ts`、`runtime-settings.ts`、
  `runtime-snapshot-repair.ts`、`modules/landings/routes.ts`、`routes/branding.ts`）。属存量、需人工
  评审分批收敛，不在此门禁内擅自改动。
- W2：2 处候选（`routes/exports.ts`、`routes/ip-dbs.ts`）读 `req.json()` 写入端点未用 zod 形式化——
  二者**已具备手写边界校验**（非真正「宽松」），仅未集中到 zod+shared；按「先报告、不擅自扩」留待
  人工决策，本门禁不改路由。