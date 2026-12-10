## 摘要

issue #1192 (D6 安全) F4-P1：对外 REST API 此前是死路——无密钥迁移、对外端点 503、无鉴权消费者。
本 PR 交付**最小可行的对外只读 REST API + API 密钥签发/鉴权**，增量实现，不破坏现有管理端点。

## 改动

### 迁移（expand-only）
- `migrations/0082_external_api_keys.sql`：新增 `external_api_keys` 表（只加表/索引，`CREATE TABLE IF NOT EXISTS` + `CREATE INDEX` + `UPDATE app_meta`，不改不删既有对象）。
  - 密钥**只存 SHA-256 哈希**（`key_hash`，64 位 hex + UNIQUE + CHECK），不存明文；`key_prefix` 仅展示用。
  - 只开放最小只读 scope：`read:overview`（CHECK 硬约束，fail-closed）。
  - 命名 `external_api_keys`：避开管理与在途用户密钥特性占用的 `user_api_keys` 表（见 `src/lib/users.ts`），互不冲突。

### 鉴权（新增）
- `src/lib/api-key-auth.ts`：SHA-256 哈希、256 位密钥生成、Hono 中间件 `requireApiKey(scope)`（Bearer 鉴权，撤销/过期 → 401，scope 不符 → 403，缺/无效 → 401，DB 不可达 → 503）。

### 管理端端点（受既存 `/api/admin/*` 守卫保护）
- `src/routes/admin/api-keys.ts`：
  - `POST /api/admin/api-keys` 签发（返回 `{ key, token }`，**明文仅此一次**，库中只存哈希）
  - `GET  /api/admin/api-keys` 列表（不含 token/hash）
  - `DELETE /api/admin/api-keys/:id` 软撤销（set `revoked_at`，不物理删除）

### 对外只读端点
- `src/routes/v1/overview.ts`：`GET /api/v1/overview`，`Authorization: Bearer <api-key>`（scope `read:overview`），返回**非敏感**只读汇总：
  `total_clicks / total_uniques / today_clicks / active_campaigns / approved_conversions`。不暴露 admin/财务/敏感字段。

### 挂载与测试夹具
- `src/app.ts`：挂 `/api/v1/overview`（`/api/admin/*` 守卫之外）；`/api/admin/api-keys`（守卫之内）。
- `src/lib/testing/sqlite-d1.ts`：迁移链补 `0082_external_api_keys.sql`。
- 单测：`src/routes/admin/api-keys.test.ts`（签发/匿名 401/参数 400/列表不泄露/撤销）、`src/routes/v1/overview.test.ts`（缺/无效 401、撤销/过期 401、有效 200 形状与非敏感字段）。

## 安全纪律
- API 密钥只存哈希，绝不存明文（代码注释自证）。
- 只给最小只读 scope `read:overview`。
- 不暴露 admin/敏感字段；撤销为软撤销便于审计。

## 验证
- `npx tsc -p tsconfig.json --noEmit` → exit 0（worker 类型检查）；`tsc -p tsconfig.web.json` / `qa/landing-receiver` 亦 exit 0
- 单测（新增两个文件 + 受影响的 users / indexes / auth-permissions 特性）→ 全部通过
  - 全仓单元测试：**459 测试文件通过 / 7150 用例中 7147 通过**；唯一失败 `vite.config.test.ts`（3 例）为**环境性**（本机 wrangler 远端绑定/配置读取不可达，与本次改动无关，不触碰 wrangler.jsonc / vite.config / host-policy）
- eslint（含全仓）→ 0 error / 0 新增 warning；prettier 对变更文件 → 通过；design-gates → PASS
- `api-keys` 段设为 **admin-only**（与 users/privacy 同级，见 `src/lib/auth.ts`），`member` 角色不得签发/撤销密钥
- 迁移守卫 `d1-drift-check.mjs` / `expand-only-guard.mjs` → **exit 2（环境失败）**：本机无 `CLOUDFLARE_API_TOKEN`、远端 D1 不可达，未触达远端台账校验；本迁移按 expand-only 规范编写（仅 CREATE TABLE IF NOT EXISTS / CREATE INDEX / UPDATE app_meta → schema_version 1.68.0），需 CI/已授权远端再核。

## 范围
- 不改 web / e2e / .github / ops/test:ops 白名单；未部署、未 publish、未动门禁。