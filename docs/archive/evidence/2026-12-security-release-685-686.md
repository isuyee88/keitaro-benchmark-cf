# 安全加固发布证据（#666 / #680 会话吊销 + 续期 + postback 常量比较）

> 📦 **已归档**：历史快照，保留原文与当时证据，不再维护、不再作为当前事实来源。归档策略与旧→新映射见 [archive/README.md](../README.md)。

## 批次内容

本批次为管理会话与回传鉴权加固，共两个独立安全补丁，先后合并入 main：

| PR | 内容 | merge commit | 关联 |
|---|---|---|---|
| #685 | JWT 吊销（token_version）+ 到期前 30min 静默续期；users 表新增 `token_version`（迁移 0065） | `44ef7aea` | #666 A3 / #680 |
| #686 | POSTBACK_KEY 鉴权改常量时间比较（`safeEqual`） | `793431bd` | #666 A1 |

两个补丁合并后 main 的最终合并 commit 为 `793431bd`（即 #686 的 merge commit），tree `db617c9e…`，已同时包含迁移 0065 与 postback 常量比较。

## 为什么用两个先后 merge 而非单一 PR

- #685（会话吊销+续期）先合并，后 #686（postback 常量比较）。两个改动区域不同（#685 动 migration/requireAdmin/jwt/users/auth；#686 只动 postback 鉴权一行），分 PR 便于独立回滚。
- 每个 PR 都基于当时 main（`99db8a88`），故 #686 head 不含 #685 的 0065 迁移，导致绕过 release 脚本对『最后合并 PR 的 head tree == 当前 main tree』的安全追溯时无法匹配。为满足该安全边界，本证据 commit 作为基于最新 main 的收尾 merged PR 提供可追溯 head。

## 验证（两个 PR 各自独立完成）

### #685 会话吊销 + 续期
| 检查 | 结果 |
|---|---|
| `tsc -p tsconfig.json --noEmit` | 0 |
| `tsc -p tsconfig.web.json --noEmit` | 0 |
| `npm run build` | 0 |
| `eslint`（改动文件） | 0 errors |
| `vitest` auth/users/jwt/session-expiry | 43/43 过 |
| `expand-only-guard`（0065） | OK，1 条 expand-only 放行 |

负向：吊销后（token_version 递增）旧 token → 401 `session revoked`；旧 token 不能 refresh → 401；DB 不可达 → 503 不误放行。

### #686 postback 常量比较
| 检查 | 结果 |
|---|---|
| `tsc -p tsconfig.json --noEmit` | 0 |
| `vitest run src/routes/postback.test.ts` | 63/63 |
| `eslint` / `build` | 0 / 0 |

负向：密钥长度不同 / 前缀相同余不同 → 仍 401（safeEqual 恒定时长，不因长度/前缀提前退出）。

## 本批次收敛说明（计划 #684 复核后）

原计划 #684 的其余项经实码复核，多数已由既有合入覆盖或收益存疑，未做实体改动：

| 计划项 | 结论 |
|---|---|
| #665 第一优先（CSP/采样/静态免计费） | 已在 main 合入（#674/#675/#656）|
| #681 flags SVG 体积 | /icons/* 已被 #665 P8 免计费；COUNTRY_FLAGS 是整套授权资产，SVGO 无实质收益，不强行改 |
| #682 E2 cron 空转 | 各 drain 已 LIMIT-1 单查+空集早退，空队列近零开销；加空检查在非空时反增读 → 不做 |
| #682 E3 max_execution | 已被 #665 M1 的 `limits.cpu_ms=30000` 覆盖 |
| #682 E1 workers_dev/preview_urls | 十余个本地 dev/验收脚本默认 BASE 指 workers.dev；wrangler.jsonc 注释明示保留用于 staging 冒烟/回滚对照 → 不做 |

## 待发布核验

- 生产 `GET https://p.isuyee.com/api/health` 返回本次 Cloudflare version。
- 迁移 0065（users.token_version）已 apply 到生产 D1（expand-only，OK）。
- `POST /api/admin/auth/login` 签发 token 带 `token_version`，`/me` 回传；吊销后旧 token 401。

## 回滚

- `wrangler rollback` 回到上一版本；迁移 0065 为纯 ADD COLUMN（expand-only，可安全重放/不回滚数据）。
- 代码回退后旧 token（无 token_version）走兼容路径，行为与合入前一致。