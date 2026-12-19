# 多租户 / Workspace 隔离边界设计（T4.1 / #1192 / D6）—— 待产品决策，尚未实施

> 状态：**设计草案，等待 owner 决策**（不阻塞已交付项）。基线：`origin/main` `04fdf49f`（2026-12-17 核对）。
> 目标：把「多租户」从抽象需求落成可评审、可迁移、可回滚的边界；在 owner 拍板前不改 schema / 鉴权 / 查询层。

## 1. 现状（源码核验）

| 维度 | 现状 | 证据 |
|---|---|---|
| 账号体系 | 单 Worker / 单 D1（`keitaro-benchmark-db`），用户表 `users`（`role IN ('member','administrator')` + `permissions` JSON），无 tenant/org 表 | `migrations/0057_users_roles.sql:9-18` |
| 管理面鉴权 | `/api/admin/*` 全局挂 `requireAdmin`；无行级/租户级作用域 | `src/app.ts:248` |
| 外部 API Key | `external_api_keys` 仅 `scope='read:overview'`，全局只读，无租户列 | `migrations/0082_external_api_keys.sql:10-25` |
| 「account」概念 | 仅存在于 v2 三平面：`zone_conv_hourly.account_id`、`zone_account_conv_hourly`（成本/转化多账号归因）；**不是租户隔离**，也非所有业务表共有 | `migrations/0083_v2_three_plane_foundation.sql:67-89`、`src/lib/v1-ports.ts:158,240` |
| 业务表 | campaigns/flows/offers/landings/sources/conversions/clicks 汇总等 ~45 张表均无 `tenant_id`；全部按「当前唯一账户」全量可见 | `migrations/*.sql`（表清单见 `docs/README.md` / 迁移链） |
| 数据隔离边界 | 生产为测试模拟数据；写入授权已给本地直连（AGENTS §6）；`requireAdmin` 管理员即全权 | AGENTS.md §6；`src/lib/auth.ts` |

结论：当前是「单租户 + 管理员全权」。要做多租户，最小可行边界不是给每张表加一列，而是先定义**隔离单位**与**强制点**。

## 2. 关键决策点（需 owner 回答）

1. **隔离单位是什么？**
   - A. `tenant` = Workspace（一个 Workspace 拥有自己的 campaigns/flows/offers/landings/sources/users/API keys）；
   - B. `tenant` = 现有 `account_id`（广告账号级），一个 Workspace 可含多个 account → 报表/优化按 account 细分，管理面仍共享；
   - C. `tenant` = 独立 D1/Worker 部署（物理隔离，运营成本最高）。
2. **用户与租户关系**：一人可属多租户（需 `memberships` 表 + 当前租户切换），还是一人一租户？
3. **外部 API Key 语义**：按租户签发、scope 仍 `read:overview`（先只读），还是需要按 campaign/offer 细分？
4. **PII/合规边界**（联动 #1198）：租户间是否要求字段级隔离（如 `conversion_click_context` 内的 IP/UA）？保留期是否按租户配置？
5. **是否接受两阶段**：先「逻辑隔离（查询层强制 + 审计）」，后「数据/部署物理隔离」？

## 3. 推荐方案（若 owner 选 A + 两阶段）

### Phase 1 — 逻辑隔离（低成本、可回滚）
- 新增 `tenants`、`memberships(user_id, tenant_id, role)`（expand-only，`migrations/0096+`）；现有用户/数据回填为 `default` 租户。
- 所有「用户可写/可读」业务表加 `tenant_id TEXT NOT NULL DEFAULT 'default'`（expand-only，默认值保证旧行/旧写路径兼容）；**先覆盖 8 张核心表**：campaigns、flows、offers、landings、sources、conversions、optimization_proposals、alarm_rules；再按读路径逐步补齐。
- **强制点放 `src/infra/db/` 与鉴权中间件**（SSOT）：`requireTenant` 由 JWT claims 解析 `tenantId`（JWT 签发时写入）；新增 `tenantScopedDb`/查询辅助（或 `queryAll` 的强制参数）在**所有**读写注入 `tenant_id = ?`；裸 SQL 检查纳入 `check-backend-gates`（禁止新增不带租户条件的业务表查询）。
- 唯一性索引调整为 `(tenant_id, ...)`（如 `campaigns` 的 name 唯一约束、`external_api_keys.key_hash` 保持全局唯一）。
- 报表/AE：AE `index1` 目前存 campaign_id；若需按租户聚合，新增独立 index 或把 tenant 编码进 `blob`（需评估 index 96 字节与查询白名单，`src/lib/ae.ts:1-20`）。
- 审计：`admin_logs` 增加 `tenant_id`；跨租户访问返回 404（不泄露存在性）。
- 回滚：Phase 1 只加列/表 + 鉴权默认 `default` 租户，行为等价单租户；回滚只需撤应用层强制（列保留）。

### Phase 2 — 物理隔离（可选，按合规/规模触发）
- 每租户独立 D1（或 D1 分库 + Worker 路由）与独立 AE dataset/index 前缀；`tenants` 记录路由元数据；发布/迁移按租户分片编排。
- 代价：迁移链 × N、备份/恢复（T1.2）按租户、KV/DO key 前缀、成本归因（FinOps）按租户；不建议在第一阶段做。

## 4. 影响面与工作量估算（Phase 1）

- 迁移：`tenants`/`memberships` + 8 核心表加列/索引/回填（~1 个迁移，expand-only）。
- 鉴权：JWT claims + `requireTenant` + 租户切换（1–2 天）。
- 查询层：`infra/db` 强制注入 + 约 40–80 处读路径改造（3–5 天，需 `check-backend-gates` 防回归）。
- UI：租户切换器 + 成员管理（2–3 天）；可选先隐藏。
- 测试：跨租户隔离矩阵（A 读不到 B、写不到 B、API key 不可跨租户）、迁移回填、审计（2–3 天）。
- 合计：**约 8–13 人日**（不含 Phase 2）；显著大于 Wave 1–3 的单项，需要独立 PR 系列（建议拆 3 个 PR：schema+鉴权、读路径、UI/API key）。

## 5. 风险与未决

- **跨租户泄漏是最高风险**：任何遗漏 `tenant_id` 的读路径都可能越权；必须有 gate + 隔离测试 + 非作者评审。
- AE 侧租户维度：AE 只有 1 个 index，当前 `index1=campaign_id`；如租户需在 AE 层隔离，需要重新设计（或在 D1 视图按 campaign→tenant 映射过滤，代价是跨租户 campaign 查询需先取租户 campaign 列表）。
- `external_api_keys` 与 `/api/v1/*` 需同步按租户收窄；已发布契约变更需版本说明。
- PII/保留期按租户（#1198）若同时做，会放大迁移面；建议独立排期。
- 本文件不构成实施批准；在 owner 回答 §2 前不写迁移/代码。
