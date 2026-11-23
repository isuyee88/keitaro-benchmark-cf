# 投入运营的 10 大阻塞（2026-11-23，迭代执行版）

> 排序口径：先看是否挡住「能发布、能真实联调、数据与钱正确」，再看影响面。
> `[M]` = 本会话实测（命令 + 真实输出 + 退出码）；`[A]` = 代码/文档取证，未实测复核。
> 迭代机制：逐项「验证 → 修复 → 验收（命令 + 退出码）→ 下一项」；每项完成即更新状态列并附证据。

| # | 阻塞 | 证据 | 归属 | 验收 | 状态 |
|---|---|---|---|---|---|
| 1 | 已验证交付物滞留工作树（55 文件改动 + 13 未跟踪），无法进入 main | `[M]` `npm run lint` exit 0；`npm test` 286 文件 4945 + 16 全绿 exit 0；`git diff origin/main --name-only` = 55 | DevOps+QA | 原子提交 → PR → 独立审查 APPROVED → merge | 🔄 本 PR |
| 2 | 生产部署锁：0057 未登记但 users 表已存在，迁移守卫拦截 | `[M]` 2026-11-23 早前 guard exit 1；docs/0057-users-reconcile-plan（57 条台账止于 0056） | DevOps | 方案 A：0057 幂等化 + 守卫同定义放行；单测 12/12 exit 0；真实远端 guard exit 0；部署后 `d1_migrations` 含 0057–0061、users 仍 1 行、schema_version=1.59.0 | 🔄 本 PR（部署在合并后执行） |
| 3 | 真实联调链断：`dev:remote` `/api/health` = degraded/db=unreachable；点击 302 P95 无真实边缘实测 | `[M]` docs/local-remote-development.md 2026-11-23 直连对照（whoami 0 但绑定链路不通）；doctor API 层 d1/AE exit 0（API 直连 OK ≠ 绑定链路通） | DevOps+后端 | `dev:remote` `/api/health` status ok；`ops/scripts/parity/click-302-perf.mjs` 对真实链接 P95 < 300ms | ⬜ 下一迭代 |
| 4 | Limit clicks 名额泄漏：选定 Flow 即扣名额，转走/下游失败不退还 | `[M]` Issue #442（PR #441 独立审查 3 轮 P2 未关闭） | 后端 | Issue #442 验收：转走/失败不消耗名额的单测；并发 N 次对上限 K 恰好放行 K | ⬜ Issue #442 |
| 5 | 归因窗口不可配置；tid 回传去重规则不明 | `[A]` grep `src/routes/postback.ts` 无 attribution_window/window_minutes；docs/uniqueness-three-layer-design-2026-11-15.md | 后端 | 可配置归因窗口单测（窗口内外）+ 重复 tid 回传幂等单测 | ⬜ |
| 6 | 缓存全量失效：任一管理端保存 bump 全局版本，全部 Campaign 冷读 KV | `[A]` src/lib/live-config-cache.ts:395-399 注释自证「管理写路径已改用 bump 全局版本」 | 后端 | 单测：改 A 不影响 B 缓存命中；点击路径缓存热时 D1 读 0 次 | ⬜ |
| 7 | Bot 多信号判定只在影子期：只写证据不改判定 | `[M]` src/routes/click.ts:543-544 注释「#304 阶段1 影子期…只观察不改 isBot」 | 后端 | 带开关的强制模式 + 真实回放误杀率报告 | ⬜ |
| 8 | Lighthouse 自动化不可用（React 无法挂载），性能基线不可复测 | `[M]` Issue #440（bug,p0）；Phase0 报告 Performance 56 仅为单次匿名移动导航 | QA+前端 | 已登录桌面/移动 Lighthouse 各项 ≥90 可重复取证（同一固定任务） | ⬜ Issue #440 |
| 9 | e2e 基线红：15 文件套件 215/8 failed；object editor / grouped report filter / Offer options 根因未确认 | `[M]` docs/i18n-migration-tracking.md 2026-11-23 记录（goal-round4 基线 0/6 vs 候选 1/6） | QA | 全量 e2e exit 0；修不了的逐个开 Issue 定根因 | ⬜ |
| 10 | 满额备选 Offer / cost_pull 无运行时：满额流量直接浪费、成本不回写 | `[A]` grep cost_pull 仅 entities.ts:629（schema）与 admin.test.ts；click 路径无引用 | 后端 | e2e 证明满额切备选 Offer；或明确标「未实现」并开 Issue 决策 | ⬜ |

**在册但不进前十**（安全加固按用户偏好放后；对标差异不挡上线）：admin 无 CSP（branding.ts 有、admin 无）；Issue #437 `/settings/main` 偶发 Failed to fetch；Issue #436 域名管理字段对标差异；Issue #438 出站 Tracking Link URL+宏构建器缺失；i18n 迁移 233 文件（完成 0.4%）；Keitaro 262 项手工清单（docs/keitaro-core-business-manual-checklist.md）。

**本轮（PR + 合并后部署）处置 #1、#2；#3–#10 按序迭代，每项独立验证与验收。**
