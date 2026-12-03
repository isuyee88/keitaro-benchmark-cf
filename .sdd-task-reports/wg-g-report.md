# W-G (G2/G3) 实现报告 — Admin JWT 静默续期验收补全 + #680 会话续期

- 分支：`module/w-g-security`
- 工作树：`D:\suyee\affiliate\track-wg`
- 范围：前端 `web/src/lib/session-renewer.ts` / `session-expiry.ts` 静默续期验收；未改后端（无 ⚑ 后端改动）。
- 未触碰：`migrations/`、`wrangler.jsonc`、`worker-configuration.d.ts`（lead 收口）。

## 结论

现有 `session-renewer.ts` 实现与测试**已覆盖 #703/#680 全部验收条件**，未发现需改实现的缺口。本任务在此基础上为 #703 两个回归重心（条件 1 新鲜会话首次两分钟检查、条件 4 旧续期响应不可回写）**补充了针对性回归测试并加固到期记录断言**。未改任何后端代码，因此无「需 lead+QA 把关」的后端改动。

### 逐条核对（5 项验收条件）

| # | 验收条件 | 核对 | 覆盖测试 | 落地说明 |
|---|---|---|---|---|
| 1 | 新登录至少经过第一次两分钟检查，令牌仍存在，页面不跳转登录 | ✓ | `keeps a fresh legacy login after the first two-minute check`；**新增** `#703: a fresh renewable login is not touched by the first two-minute check` | `renewIfDue` 在 `now < exp - 1800` 时提前返回，新鲜令牌（TTL 长、距到期远）不触发 refresh；两分钟 `setInterval` 与 `focus`/`visibilitychange` 均不误踢。新增用例验证**可续期**新鲜会话同样不被首轮检查触碰。 |
| 2 | 支持续期会话进入到期前 30 分钟时静默换发；短暂请求失败后可在令牌仍有效时重试 | ✓ | `renews once when the visible tab reaches the renewal window`；`retries a network failure on the next check while the token remains valid` | 进入窗口触发单次 refresh；请求失败走 `.catch` 不清 token，令牌仍有效时于下一轮（2 分钟）重试换发。 |
| 3 | 续期被拒绝不会误清理仍有效的会话；正常管理请求确认令牌已过期/吊销时仍要求重新登录 | ✓ | `keeps the session on refresh refusal but still logs out on a business 401` | refresh 401/拒绝：`.catch` 吞掉、不清 token 不跳转，会话保留；而后业务请求（`/me` 等）确认 401 时 `apiFetch` 清 token + 跳登录。语义与 #719/#666 结论一致。 |
| 4 | 主动退出或重新登录后，旧续期响应不能写回令牌 | ✓ | `ignores a late success after switching session to null\|new-login`；**加断言**到期撮不被覆盖 | `.then` 内 `if (getToken() !== token) return;` 以发起时的令牌为守卫，登出（null）或重登（新 token）后旧响应被丢弃。补充断言：旧响应即使成功返回也不会把到期撮改写为 NOW+1+TTL（null 分支持续为原 NOW+1200，重登分支持续为新 NOW+TTL）。 |
| 5 | PR 评审、合并、受控发布并回填部署版本及线上核验 | —（实施侧） | 不涉代码 | 本任务只负责实现侧；发布由 lead 收口，本分支不含发布动作。 |

### 测试结果

- `npx vitest run web/src/lib/session-renewer.test.ts web/src/lib/session-expiry.test.ts`
  - ✅ 2 files passed, **12 tests passed**（session-renewer 9，session-expiry 3）
- `npx tsc -p tsconfig.web.json --noEmit`（web 属类型检查范围）→ exit 0，无类型错误

### 改动清单

- `web/src/lib/session-renewer.test.ts`（+15 行，仅测试）：
  1. 新增 C1 回归用例：新鲜可续期会话首轮两分钟检查不被触碰。
  2. 加固 C4 用例：登出/重登后旧续期成功响应不得改写兑换到期撮。
- 未改生产实现、未改后端、未新增依赖。

### 偏离 / concern

- 无后端改动，无偏离。
- 观察（非本任务范围）：`apiFetch` 对 `/api/admin/auth/refresh` 的 401 已专门豁免“清 token 跳登录”（`authAction` 分支），这保证了 C3 的前半句；如未来 refresh 端点语义变化（如改用非 401 状态更明确表达“仅续期被拒、会话仍有效”），建议在联调时复核一次，避免跟业务 401 混淆。此项属观察，不阻塞。
- #703 回归重心（C1/C4）均有专门用例覆盖并通过，无需额外前端修复。

## commit

见回传的 commit hash（提交于 `module/w-g-security`）。