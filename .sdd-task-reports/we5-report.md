# W-E5 交付报告 — Users 模块补齐 Language/Time zone/API keys 列与行内密钥管理（#468）

分支：`module/w-e5-users`（基于 `origin/main` @ f3f77302）
工作树：`D:\suyee\affiliate\track-we5`

---

## 1. 列补齐（#468 diff #1）

Users 列表新增 **Language / Time zone / API keys** 三列：

- **Language / Time zone**：读取用户记录的 `language` / `time_zone` 字段。核验现状：
  `users` 表（migration 0057）**没有**这两列（仅有 username/password_hash/role/permissions/timestamps/archived_at，token_version 在 0065）。按简要「若缺则不做迁移，显示「—」并说明」，前端统一渲染 `—`，后端只读既有列、未加任何 schema 变更。
- **API keys** 列：显示活跃 key 数量摘要（数量或「无」/「None」），administrator 才显示行内「Manage」入口。数量来自后端列表接口新增的 `apiKeyCount`（活跃 `user_api_keys` 行数；存储未就绪时安全回落 0，不阻断既有列表）。

## 2. API keys 行内管理（#468 diff #1）

- 全仓检索 `apiKey|api_key|API_KEY`：**不存在任何既有 API-key 存储/端点**（仅有 `capi.ts:81` 的脱敏正则）。故按简要实现**最小后端端点**，复用全局 `requireAdmin`（`/api/admin/*`，app.ts:192）。
- **存储**：哈希存储到 D1 `user_api_keys` 表（仅存 sha256 十六进制摘要 + 展示前缀 + 名称/状态/时间戳；**明文只在创建响应返回一次**，`raw` 超 4 字符后日志脱敏）。
- **端点**（`src/routes/users.ts`）：
  - `GET /api/admin/users/:id/api-keys` → 列出该用户 keys
  - `POST /api/admin/users/:id/api-keys` `{name}` → 创建，返回 `{ apiKey, raw }`
  - `POST /api/admin/users/:id/api-keys/:keyId/revoke` → 撤销（改 status，写 revoked_at）
  - 用户不存在/已归档 404；重复撤销 409；payload 非法 400。
- **打点**：创建/撤销各写一条 `admin_logs`（category=maintenance，action=`api_key_create`/`api_key_revoke`，entity=user，metadata 记录名称 + 脱敏 key 前缀）；审计写入失败不阻断主流程。
- **无 migration 说明（交 lead）**：
  - 生产/测试当前 D1 均**没有** `user_api_keys` 表。按禁令**本任务不新增 migration**。
  - 管理端点做了防御式校验：表未就绪时返回 `503 {"error":"API key storage not provisioned yet"}`；列表 `apiKeyCount` 回落 0。
  - **待 lead 评估的 DDL（评估通过后单独迁移）**：
    ```sql
    CREATE TABLE IF NOT EXISTS user_api_keys (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL,               -- 关联 users.id
      name       TEXT NOT NULL,
      key_hash   TEXT NOT NULL UNIQUE,           -- sha256 十六进制摘要，明文不入库
      key_prefix TEXT NOT NULL,                  -- 展示前缀（含 8 字符）
      status     TEXT NOT NULL DEFAULT 'active'  -- active|revoked
        CHECK (status IN ('active','revoked')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      revoked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_api_keys_user ON user_api_keys(user_id, status);
    ```
  - **测试专用**：`user_api_keys` 表仅在用例内 `DB.exec` 落表（`src/routes/users.test.ts`），未触碰 `migrations/`，故单测绿而生产在 lead 落表前返回 503——功能契约已就绪，持久化待 lead 迁移。

## 3. i18n / 混语（#468 diff #2）

- 新增文案全部进 `web/src/locales/en-US.json` + `zh-CN.json`（`users.columns.*`、`users.apiKeys.*`，共 16 键），React 组件统一 `useTranslation()`，不硬编码可见字符串。
- 本任务涉及的列标题与 API-key 管理弹窗均走 i18n（Language/Time zone/API keys/Manage/创建/撤销/状态等）。既有页面其余英文文案不在本任务范围，保持单语一致（#474 家族口径）。

## 4. 涉及文件

- 后端：`src/lib/users.ts`（api-key helpers：`sha256Hex`/`generateApiKey`/`apiKeyPublic`/`ApiKeyRow`）、`src/routes/users.ts`（列表 `apiKeyCount` + 三个 API-key 端点）
- 前端：`web/src/lib/users.ts`（`ApiKey` 类型 + `fetchApiKeys`/`createApiKey`/`revokeApiKey`）、`web/src/pages/Users.tsx`（三列 + Manage 入口 + ApiKeysModal 接线）、**新增** `web/src/pages/users/ApiKeysModal.tsx`
- i18n：`web/src/locales/en-US.json`、`web/src/locales/zh-CN.json`
- 测试：`src/routes/users.test.ts`

## 5. 验证

| 项 | 命令 | 结果 |
|---|---|---|
| 单测 | `npx vitest run src/routes/users.test.ts` | 10 passed（含 3 新增） |
| 相邻 | `npx vitest run src/routes/auth.test.ts` | 25 passed（`src/lib/users.ts` 共享） |
| lint | `npx eslint .` | **0 error**（301 warning 均为既有棘轮白名单） |
| typecheck | `npx tsc -p tsconfig.json --noEmit` | 0 |
| typecheck | `npx tsc -p tsconfig.web.json --noEmit` | 0 |
| 格式 | `npx prettier --write <改动文件>` | 已写入 |

新增文件 `web/src/pages/users/ApiKeysModal.tsx`：[191 行] / 函数 ≤80（`CreateKeyForm`/`KeyList`/主组件均拆分）/ complexity ≤15，通过 max-lines 硬门。

## 6. 验收逐条核对

| 简要条目 | 状态 | 说明 |
|---|---|---|
| 补 Language/Time zone 两列 | ✅ | 渲染 `—`（users 表无此列，未迁移） |
| 补 API keys 列（数量/「无」+ Manage N） | ✅ | `apiKeyCount` + admin-only Manage 入口 |
| 行内弹窗：列表/创建/撤销、哈希存储、created/revoked 打点 | ✅ | ApiKeysModal + 3 端点 + admin_logs 打点 |
| 复用既有存储/端点 | ✅（无既有，按简要新建最小端点） | 检索确认无 apiKey 存储/端点 |
| 复用 requireAdmin | ✅ | 挂 `/api/admin/users` 下，全局守卫 |
| 不做 migrations | ✅ | 未加迁移；DDL 写入本报告第 2 节待 lead 评估 |
| i18n 新增进 zh/en | ✅ | `users.*` 16 键双语 |
| 验证全绿 | ✅ | 见上表 |

---

commit hash: `b2047c28`（`feat(users): Language/Time zone/API keys columns + inline API-key manage (#468 w-e5)`）。