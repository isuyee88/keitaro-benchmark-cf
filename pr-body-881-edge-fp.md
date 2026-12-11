## 摘要

issue #881（Phase3 边缘首屏）：纯客户端 SPA 首帧是空壳，首屏会发起一串串行 `/api/admin/*`（及 `/api/runtime/*`、`/api/branding`）请求。本 PR 在 Worker 返回 `index.html` 首文档时，把**非敏感的公共展示配置**（currency / timezone / moneyDecimals / 品牌 logo·favicon 元数据）序列化进内联 `window.__DSH_INITIAL__`，前端 bootstrap 优先读它，减少对应首屏请求、抹平首屏串行瀑布。

只改动**管理端首屏文档与前端 bootstrap**，不触碰 302/点击热路径、迁移、e2e、`.github`。

## 改动

### Worker 边缘预注入
- 新增 `src/lib/edge-fp.ts`：
  - `collectEdgeFp`：从运行时设置 + 品牌 KV（`LANDING_PAGE_CACHE`）组装**非敏感**载荷（currency/timezone/moneyDecimals + 品牌元数据；**绝不含 token/密钥/PII/运营配置**，品牌资产只外泄 url/mime/size/etag，不外泄 data 本体）。
  - `safeSerializeEdgeFp` / `edgeFpInlineScript`：序列化时转义 `<`（→ `\u003c`），内联内容不会提前闭合 `</script>`（HTML 注入抵御）。
  - `isEdgeFpInjectionEnabled`：新增 env `EDGE_FP_INJECTION` **默认开**；设为 `false/0/off/no` 一键回退（去掉内联注入），无需重发。
- `src/app.ts` `hydrateSpaHtml`：保留既有 `__TC_BOOTSTRAP__`（时区/币种，e2e 契约不变），新增 gated 的 `window.__DSH_INITIAL__` 注入。CSP 中间件对最终 HTML 计算内联脚本哈希，自动覆盖新脚本（仍无 `unsafe-inline`，架构不变量 8 不破坏）。
- `src/types.ts`：`Env` 补 `EDGE_FP_INJECTION?: string`。
- `wrangler.jsonc`：`vars` 增 `EDGE_FP_INJECTION: "true"`（控制台改 `false` 即回退）。

### 前端 bootstrap
- `web/src/lib/bootstrap.ts` `hydrateEdgeBootstrap()`：**优先读 `window.__DSH_INITIAL__`**（预热 runtime-display + 品牌缓存，避免再发 `/api/runtime/currency` 与 `/api/branding`），缺失时回退旧 `__TC_BOOTSTRAP__` 元素（零破坏）。

### 测试
- `src/lib/edge-fp.test.ts`：安全序列化（`<` 转义、无多余 `</script>`）、env 回退开关、`collectEdgeFp` 载荷只含非敏感字段。
- `web/src/lib/bootstrap.test.ts`：`__DSH_INITIAL__` 优先读取 + 品牌/展示预热；旧元素回退。

## 安全纪律
- 只承载非敏感公开展示配置；品牌只外泄元数据（url/mime/etag），不外泄 base64 data。
- 序列化转义 `<`，防 HTML/内联注入。
- `EDGE_FP_INJECTION=false` 一键回退，风险受限。
- 不动 302/点击路径与任何鉴权端点。

## 验证
- `tsc -p tsconfig.json` / `tsconfig.web.json` / `qa/landing-receiver`（双 tsc + qa）→ exit 0。
- `npm run build`（vite build）→ exit 0。
- `npm run lint`（eslint 0 error + prettier + design-gates）→ exit 0。
- 相关单测（`src/lib/edge-fp.test.ts`、`web/src/lib/bootstrap.test.ts`）→ 全绿；全仓单测结果见交付收据。

## 范围
- 未改 migrations / e2e / .github / 门禁；未部署、未 publish。