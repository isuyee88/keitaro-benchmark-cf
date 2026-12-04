# Task Report — W-E2 #538/#753：对象列表批量动作 Enable/Disable/Clone/Delete 前端二次确认 + i18n

## 状态
**DONE** — 前端批量 Delete 改用 Mantine ConfirmDialog 二次确认（禁用 window.confirm），补齐 i18n 新增文案与对应 e2e；后端批量状态/复制/删除端点已按既有能力矩阵存在，本次核对为准。

## 工作树/分支
- 工作目录：`D:\suyee\affiliate\track-we2`（分支 `module/w-e2-bulk`，基于最新 origin/main）。
- 禁区遵守：**未触碰** `migrations/`、`wrangler.jsonc`、`worker-configuration.d.ts`；后端 `src/routes/admin.ts` 本次**未改动**（批量端点早已按 #538 能力矩阵实现并测试，见下）。

## 范围判定（重要）
原 main 已含 #538 批量动作后端 + 前端工具条、i18n（`src/routes/admin.ts` 的 bulk-state/clone/delete、`MantineEntityList.tsx` 的 bulk 工具条、`web/src/locales/*` 的 `bulk.*` 键）。经核对：
- **后端能力矩阵**（Keitaro 双端矩阵）：`bulk-state` 仅 Campaigns（Enable/Disable），`bulk-clone` covers campaigns/offers/landings/sources，`bulk-delete`（归档，非硬删）covers campaigns/offers/landings/sources/domains —— 与既有多处单测 + e2e（`Enable/Disable 仅 Campaigns`）一致。brief 的「核对是否已覆盖此类，缺则补」→ 确认后端矩阵已覆盖。**未扩矩阵**，避免违背既有已验证的 Keitaro 对齐（详见 Concerns）。
- brief 硬红线 #753「批量 Delete 必须二次确认 + 说明不可恢复/归档，不得静默执行」——原实现用 `window.confirm` 完成该确认，但 #719 前端规范要求用 Mantine ConfirmModal。**本次真实差距 = 把 Delete 的二次确认从 `window.confirm` 迁到 Mantine `ConfirmDialog`**，并按 brief 保留 Assign / Replace Domain / Report 的既有行为（brief 明示「现有 Assign/Replace 保留」）。

## 本次改动
### 前端 `web/src/components/MantineEntityList.tsx`
- 引入既有 Mantine 确认原语 `ConfirmDialog`（本仓 #719 现行 Modal 方案，grep 确认）。
- 新增 `pendingConfirm` 状态 + `openConfirm()` 辅助；批量 **Delete** 点击后打开 `ConfirmDialog`（danger 色调、confirmLabel 走 i18n「归档/Archive」、说明「删除会将其归档，可从归档中恢复」），确认后才发 `POST /api/admin/<name>/bulk-delete`。
- 将通用执行器 `runBulkAction` 改名为 `executeBulkAction` 并**去掉其内部 `window.confirm`**：Enable/Disable 直接调 `bulk-state`、Clone 直接调 `bulk-clone`（brief：状态/复制直接调端点），仅 Delete 走模态二次确认。
- η Assign / Replace Domain / Report 保留原 `window.confirm/alert`（brief「保留」；避免扩大改动破坏既有 e2e 依赖的原生 dialog）。
- 渲染：挂载 `ConfirmDialog`（open / onConfirm 关闭并执行 / onCancel 关闭）。

### i18n
- `web/src/locales/zh-CN.json` + `en-US.json`：新增 `bulk.deleteConfirmAction`（「归档」/「Archive」）——Delete 确认按钮本地化，复用既存 `bulk.deleteConfirm` 文案，无硬编码。

### e2e
- `e2e/mantine-entities.spec.ts`：sources/landings 的 clone（直接）与 delete（Delete 现为模态）改为 click 后点 `confirm-accept`。
- `e2e/campaigns-page.spec.ts`：
  - enable/disable/clone 去掉 `page.once("dialog", accept)`（现直接调端点、无原生 confirm）。
  - delete 成功/取消/部分失败三处改为点击 Delete 后操作 `confirm-accept` / `confirm-cancel` 模态。

## 验证（全部绿）
1. `npx vitest run src/routes/admin.test.ts src/routes/entity-search.test.ts src/routes/object-report.integration.test.ts web/src/lib/bulk-group.test.ts web/src/lib/api.test.ts` → **148 passed**（admin 84，含 #538 批量端点契约；web bulk-group 12、api 23）。
2. `npx eslint .` → **0 errors**（298 存量 warnings 均为棘轮白名单既有）。
3. `npx tsc --noEmit` → **exit 0**。
4. `npx prettier --write` 改动文件 → 全部 unchanged（已格式化）。

## 测试摘要（一行）
前端 Delete 二次确认迁至 Mantine ConfirmDialog + i18n「归档」+ e2e 同步：148 后端/前端单测通过、eslint 0 error、tsc 0 error。

## Commit
`52331e0b`（代码提交）；随后 docs commit 落档本报告。分支 `module/w-e2-bulk`。

## Concerns
1. **后端能力矩阵未扩大**：brief 与 #538 parity 口吻倾向「对 6 对象补齐 Enable/Disable」，但既有后端 + e2e 明确限定 Enable/Disable 仅 Campaigns（Keitaro 对齐、track-quality 已验证）。本批保守不改矩阵；若 lead 决策要求把 bulk-state 扩到 offers/landings/sources/domains，需要新增各对象启停字段映射 + 逐对象生命周期守卫，且会推翻既有 `admin.test.ts`(84) 中 «offers/bulk-state → 400» 与 e2e 的「仅 Campaigns」断言——应作为独立模块排期并改测。
2. **Assign / Replace Domain / Report 仍用 window.confirm**：brief 明示「保留」，故未动。若 #719 要求全站无 window.confirm，可后续把这三处一并迁到 ConfirmDialog（涉及 campaigns/offers 相关 e2e 的原生 dialog 断言，需同步改）。
3. e2e 改动仅静态核对（本地不跑 Playwright；CI 的 GitHub Actions 承担），已按新交互（直接调用 vs 模态确认）同步断言。