# 着陆页「中间页（Redirection Middleware）」实现规划

> 参考：<https://maxconv.com/docs/advanced/re-middleware/>
> 状态：**规划中，未实施**。所有 `[未验证]` 项需在 P0 阶段确认。

---

## 1. 现状核实（修正「空白」的前提）

着陆页管理**已有相当完整的实现**，不是空白：

| 层 | 已有内容 |
|---|---|
| 数据 | `landings(id,name,type,html,url,redirect_type,state,archived_at,action_type,action_payload)`；`flow_landing_pool`、`flow_schema_rows.landing_id`、`flows.landing_id` + `landing_offer_mode`；迁移 `0049_landing_delivery_versions` / `0051_landing_publication_guard_snapshots` / `0055_landing_action` |
| 类型 | `type ∈ {local, redirect, preload, action}`；`redirect_type ∈ {302, meta, js, double_meta, without_referrer}`（`src/lib/entities.ts:581,593`） |
| 交付运行时 | `src/lib/landing-delivery-runtime.ts`：`prepareDeliveryEntry`（入口→着陆页）、`prepareDeliveryContinuation`（CTA→Offer）、`prepareLandingBridge`（double_meta 第二跳） |
| CTA | `src/lib/landing-cta.ts` `rewriteLandingCta`；签名内部 token / 加密外部 token（`cta-token.ts`） |
| 站点资源 | `src/modules/landings/site-routes.ts` → `GET /lp/site/<landingId>/<path>`；ZIP 上传（`modules/landings/routes.ts`） |
| 管理端 | `entityRoutes("landings")` 全套 CRUD / 归档 / bulk-state / bulk-clone / bulk-delete / ZIP |
| 观测 | progression 事件 `landing_view`（含 `responseKind: html|http302|meta|js`） |
| 验收 | `e2e/landing-delivery.spec.ts`、`e2e/landing-navigation-workerd.spec.ts`、视觉快照 `landing-editor-1280` / `landings-1280` |
| 文档 | `docs/parity/landing-delivery-contract.md`、`docs/parity/landing-qa-acceptance.md` |
| 工具链 | `ops/scripts/dev/landing-qa-{stage,confirm,archive,release,evidence,readonly}.mjs` |

### 真实缺口（这才是要做的）

1. **完全没有 middleware / `{target}` 概念**——全仓 `src/` 检索只有 Hono 鉴权中间件的无关提及。
2. **`preload` 与 `action` 类型未接线**：`landing-delivery-runtime.ts:360` 的 `eligible()` 只放行
   `type IN ('local','redirect')`，所以这两种类型**永远不会被交付**。
   `0055_landing_action.sql` 注释亦写明「action 运行时接线由 #104 S3 跟踪」。
3. **没有「重定向方式（redirection method）」这一配置维度**——MaxConv 把它放在 rotator 上，我们没有对应概念。

---

## 2. MaxConv Redirection Middleware 规格（原文要点）

1. **Settings >> Redirection Middleware** 设置一个 middleware URL（含 `{target}` 占位符）。
2. 在创建表单的 **redirection method** 里选 "redirection middleware"。
3. 行为：访客访问 rotator 时，**不直接 302 到目标**，而是先 302 到
   `https://www.mydomain.com/jump?url={target}`，其中 `{target}` 是 **url-encoded** 的真实目标。
   由 middleware 负责跳到真实目标。
4. 官方 `go.html` 模板：页面用 JS 读 `url` 参数 → `window.location.href = target`。
5. **关闭方式**：清空 middleware URL；此时仍设为 middleware 的 rotator 回退到
   **Meta Refresh - No Referrer**。
6. 付费功能（Free plan 不可用）。

---

## 3. 适配设计

### 3.1 两种形态（建议都做，分阶段）

**形态 A — 托管中间页（推荐先做，风险低）**

新增 `landings.type = 'middleware'`。着陆页 HTML 由我们托管，页面内 JS 读 `{target}` 并跳转
（即 MaxConv 的 `go.html` 模板）。

- 不依赖外部站点；归因链路完全在我们手里。
- **安全（已决策：先用简单版，见 D2）**：目标以 **url-encoded 裸 URL** 放在 query 里，
  与 MaxConv 一致，**不做签名/加密**。这带来**开放重定向风险**（见 §5），
  因此必须配 §5 的非签名护栏：仅 `https:`、可选主机白名单、kill switch、异常监控。

**形态 B — 外部中间页（MaxConv 原生，后做）**

每着陆页（或全局）配外部 middleware URL 模板；302 到它，`{target}` = url-encoded 目标。

- 风险高于 A：开放重定向、归因丢失、Referer 泄露。
- 需要白名单主机校验 + 归因透传（clickId / subid 必须带到最终目标）。

### 3.2 关键决策点

| # | 决策 | 建议 | 理由 |
|---|---|---|---|
| D1 | 全局 vs 每着陆页 | **每着陆页 + 全局默认** | 我们已有 per-landing 配置面；MaxConv 只有全局是它的产品取舍，不必然最优 |
| D2 | `{target}` 承载方式 | **已决策：简单版——url-encoded 裸 URL，不签名** | 与 MaxConv 一致，先跑通链路。**开放重定向风险已知并接受**，靠 §5 非签名护栏缓解；后续可平滑升级到签名 token（query 参数名与语义不变） |
| D3 | 与 `double_meta` 的边界 | middleware **不做第二跳校验** | `double_meta` 已是「外部页 + 我们校验第二跳」（`prepareLandingBridge`）；middleware 是「一跳到中间页，中间页自己跳」。两者语义不同，不要重叠 |
| D4 | 关闭/不可用时的回退 | 复用现有 `without_referrer` | 对应 MaxConv 的「Meta Refresh - No Referrer」，无需新造 |
| D5 | 归因 | clickId / subid 必须透传到最终目标 | 否则转化归因断裂 |
| D6 | `action` / `preload` 未接线 | **单独排期，不混进 middleware** | 独立缺口，混做会让回滚粒度变粗 |

### 3.3 运行时接线点

- `src/lib/landing-delivery-runtime.ts`
  - `eligible()`（L352-368）：`type IN ('local','redirect')` → 需加入 `'middleware'`。
  - `prepareDeliveryEntry`（L624）：`landing.delivery.kind === "local"` / `else`（redirect）二分 →
    需加 middleware 分支（产出中间页 HTML 或 302 到外部 middleware）。
  - `prepareDeliveryContinuation`（L745）：CTA 继续跳 Offer 时同样要能套 middleware。
  - `prepareLandingBridge`（L822）：**不动**（double_meta 专属）。
- `src/lib/entities.ts` `landingSchema`（L567-620）：`type` 枚举加 `middleware`；
  `superRefine` 里补「middleware 必须有 url 或 html」的校验。
- `src/lib/runtime-delivery-versions.ts`：`loadLandingDeliveryVersion` 的 `delivery.kind` 需支持新 kind。
- 迁移：确认 `landings.type` **无 DB CHECK**（`[未验证]`）；若有，走 expand-only 重建约束。

---

## 4. 实施阶段

### P0 · 调研与定标（不写代码）
1. 读 `docs/parity/landing-delivery-contract.md` 与 `landing-qa-acceptance.md`，确认既有契约边界。
2. `[未验证]` 确认 `landings.type` / `redirect_type` 是否有 DB 层 CHECK（决定是否需要迁移）。
3. `[未验证]` 确认 `runtime-delivery-versions` 的 `delivery.kind` 联合类型与所有 switch 分支。
4. 盘点 `eligible()` 放行新类型对既有投放的影响面（是否有存量 `preload`/`action` 着陆页正被引用）。
5. 定 D1–D6 决策（默认按上表建议，需用户确认 D1/D2）。

### P1 · 数据模型与配置面
- 迁移（expand-only）：如需新增列（`middleware_url` / `middleware_target_param`），只加列不改语义。
- `landingSchema` 加 `middleware` 类型与校验。
- 管理端 CRUD + UI（复用既有 landing 编辑器，**不得新造设计体系**——沿用 `--tc-*` 令牌与 Mantine 主题）。

### P2 · 交付运行时
- `eligible()` 放行 `middleware`。
- `prepareDeliveryEntry` / `prepareDeliveryContinuation` 加 middleware 分支。
- 中间页 HTML 渲染（形态 A）或 302 到外部 middleware（形态 B）。
- 归因透传：clickId / subid 带到最终目标。

### P3 · 安全（简单版，非签名护栏）
- 中间页读 `{target}` 后**必须校验**：
  - 仅接受 `https:`（拒绝 `javascript:` / `data:` / `http:` / 相对路径 / 协议相对 `//host`）；
  - 可选**主机白名单**（配置项，默认关闭；开启后不在白名单的目标直接不跳并展示错误页）；
  - 解析失败 / 非法目标 → 渲染错误页，**绝不 fallback 到任意跳转**。
- 形态 B 的外部 middleware URL 主机白名单（配置时校验，不接受访客输入）。
- 明确「目标不可由访客控制」的测试——注意：简单版下这条**做不到**，
  测试应改为断言「非法/非 https 目标被拒绝」与「白名单生效」。
- **升级路径**：后续若改签名 token，query 参数名与语义保持不变（`{target}` 位置换成 token），
  中间页与外部 middleware 都无需改 URL 结构。

### P4 · 观测与回退
- progression `landing_view` 的 `responseKind` 增 `middleware`。
- 开关：middleware 未配置 / 不可用 → 回退 `without_referrer`（D4）。
- 结构化日志事件，便于线上核对。

### P5 · 验收
- e2e：入口 → 中间页 → 最终目标全链路；关闭 middleware 后的回退路径。
- 归因链路核对：clickId 在最终目标可解析。
- 视觉快照更新（沿用既有 `e2e/parity/visual.spec.ts` 基线）。
- 独立只读 `reviewer` 复核。

---

## 5. 风险与回滚

| 风险 | 缓解 |
|---|---|
| **开放重定向（已接受，2026-12-08 用户决策用简单版）**：中间页读裸 `{target}` 跳转，可被当钓鱼跳板 | 非签名护栏：仅 `https:`、可选主机白名单、非法目标渲染错误页而非跳转、kill switch、异常监控（见 P3）。**后续升级到签名 token 时 URL 结构不变** |
| 归因断裂 | clickId/subid 透传 + e2e 断言 |
| 与 `double_meta` 语义重叠 | D3 明确边界；不动 `prepareLandingBridge` |
| 存量 `preload`/`action` 着陆页被意外放行 | P0 盘点引用面；`eligible()` 改动单独 PR，可独立回滚 |
| 迁移不可逆 | expand-only，只加列；回滚 = `git revert` |

**回滚粒度**：数据模型（P1）、运行时（P2）、安全（P3）分 PR 提交，互不阻塞。

---

## 6. 已决策（2026-12-08）

- **D1**：middleware 配在**每着陆页 + 全局默认**。
- **D2**：**简单版**——`{target}` 为 url-encoded 裸 URL，**不签名**；开放重定向风险已知并接受，
  靠 P3 的非签名护栏缓解；保留升级到签名 token 的平滑路径（URL 结构不变）。
- **D3**：middleware 不做第二跳校验（那是 `double_meta` / `prepareLandingBridge` 的职责）。
- **D4**：middleware 未配置 / 不可用 → 回退 `without_referrer`。
- **D5**：clickId / subid 必须透传到最终目标。
- **D6**：`action` / `preload` 未接线**单独排期**，不与 middleware 同批。

## 7. 仍待确认

- 是否同时支持形态 A（托管中间页）与形态 B（外部中间页），还是先只做 A？（建议先只做 A）
