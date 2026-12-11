## #1185 后端 Hono+Zod/单一入口 自动约束 gate（归一化）

新增可跑 CI 的后端静态审计门禁 `ops/scripts/dev/check-backend-gates.mjs` + 被动回归 `check-backend-gates.test.mjs`，并挂进 `npm run lint` 链与 `test:ops`：

- **ERROR（exit1）**：G1 D1 单一入口——非 infra/测试业务代码禁止直接 `.prepare/.batch/.withSession`（补齐 ESLint 只拦 .prepare 的空档）；G2 管理侧鉴权——`/api/admin/*` 必须先经 requireAdmin 全局守卫，禁止 app.ts 之外新挂 /api/admin 路由。
- **WARN（只报不拦）**：W1 KV 绕过 src/infra/cache；W2 写入端点读 req.json() 但无 zod/手写 parse（"写宽松读严格"风险点）。
- **异常自愈+报告**（用户准则）：每 gate 独立 try/catch、单项失败只标 failed 不影响其它、文件读错跳过记 unreadable、最终汇总各 gate status/count/errors；退出码 0/1/2。

当前扫描：G1/G2 全 PASS；W1=38（存量 KV 直调名单，供收敛）；W2=2（exports/ip-dbs，已有手写边界校验，仅未 zod 形式化，按"先报告不擅自扩"留待人工）。未改 src/infra 核心、未删能力。文档见 docs/backend-gates.md。
