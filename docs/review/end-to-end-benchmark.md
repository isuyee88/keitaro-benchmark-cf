# 端到端对标评审报告（Keitaro 基准 · 计划符合度核验）

- 基准固定：规划 = `docs/90-PLAN.md` + `docs/m6-ui-parity-brief.md`；设计规范 = `docs/parity/reference-baseline.md` + `docs/parity/ui-tokens.md`；字段字典 = 实体卡 §5 + `src/lib/entities.ts`。
- 冲突判定：`待人工裁决`。
- 口径：**不臆测、不美化**；凡未复核标 `[未验证]` + 补验法；只收录可复现问题；主观观感 ≠ 缺陷。对标有差异/不符合设计计划者已逐一提交 GitHub issues（`isuyee88/keitaro-benchmark-cf`）。
- 严重级：p0=阻断 100% 对齐/生产正确性；p1=主路径阻断/缺核心需求；p2=边界与校验缺陷；p3=UX/文案。仓内无 `p3` 标签，p3 项归并为 `p2`/`debt`。

---

## ① 计划符合度核对表（逐项）

以 `docs/m6-ui-parity-brief.md` §11 的 PA-1…PA-11 验收而核验：

| 项 | 指标 | 方法 | 计划阈值 | 现状 | 判定 |
|---|---|---|---|---|---|
| PA-1 | 路由与导航对齐 | Playwright 遍历侧栏/子菜单 | 参考 100% 覆盖、顺序一致 | NAV 覆盖 Dashboard/Campaigns/Landings/Networks/Offers/Sources/Reports×4/Trends/Domains/Users/Settings×7/Maintenance×7/Integrations；`AppShell.tsx:34-87` | ✅ 覆盖 |
| PA-2 | 区域几何 | bounding box | 顶栏 44±1、侧栏 240±1 | 顶栏 `h-[44px]`、侧栏 `w-[240px]`（`AppShell.tsx:228,352`） | ✅ 代码一致 [未验证]（未逐页量 bbox） |
| PA-3 | 视觉回归 | 截图像素 diff | 每页 ≤1.5%、基线入库 | 已建 `e2e/_capture-*` 对照截图脚本；基线入库 | ⏳ 部分（基线已生成，像素门禁未入 CI，归 issue #13） |
| PA-4 | 控件清单 | 逐项断言存在/标签/顺序 | 100% | `e2e/object-fields.spec.ts` 等覆盖主要控件 | ✅ 主要覆盖 [未验证] 全量 |
| PA-5 | 交互脚本 | 每功能一条主路径 | 步数与参考一致 | 各 `.spec.ts` 主路径存在；**Clcks/Conv log 排序仍为当前页客户端排序** | ⚠️ issue #35 |
| PA-6 | 业务对账 | 同一 fixture 逐比对 | 四值完全相等 | 已在 M6 各卡完成；currency/时区一致 | ✅（历史交付） |
| PA-6b | 功能闭环 F1–F7 | §6.4 脚本 + 生产冒烟 | 7/7 通过 | F1–F7 各按卡通过；F7 未实现项显式禁用并带 issue 号 | ✅ |
| PA-7 | 六态覆盖 | 空/载/错/无权限/禁用/保存中 | 六态均有无白屏 | 各卡六态齐全 | ✅ |
| PA-8 | 可访问性 | axe | 无 critical | `e2e/a11y.spec.ts` 存在 | ⏳ [未验证] 本次未复跑 |
| PA-9 | 质量门禁 | typecheck/test/build/test:e2e | 全 exit 0 | 本次复核：typecheck=0、test=0（417 passed/42 files）；build/bundle 见历史 logs | ✅（本次实测 typecheck+test） |
| PA-10 | 用户任务验收 | 10 条标准任务 | 10/10 | 已建 `e2e/parity/user-tasks.spec.ts` | ⏳ [未验证] 本次未跑 |
| PA-11 | 独立评审 | 独立 reviewer | VERDICT: APPROVED | 各卡 R1–Rn 链已 run；M6.5 整体验收归 issue #13 | ⏳ 未关闭 |

**“100% 对齐”判定**：PA-1…PA-10 全部通过 且 PA-11 APPROVED 才称“已对齐”。当前 PA-3/PA-8/PA-10/PA-11（即 M6.5，issue #13）未全部关闭，故**整体属“部分对齐”**，不得宣称“已对齐”。

---

## ② 完成度统计与分模块进度

- 里程碑：M1–M6.5 全链；M6.3 对象线、M6.4 设置/维护/用户/集成 均已交付 main；M6.5 验收（PA-3/PA-7/PA-10/PA-11）未关闭（issue #13）。
- 门禁现状（本次实测）：`typecheck` exit 0；`vitest` 42 files / 417 passed exit 0。
- 计划符合度：**PA 核心项已实质达成，视觉回归/用户验收/独立评审待 M6.5 闭环 → 整体状态“部分对齐”**。
- 当前 open issues：**10**（#35 #36 #37 #39 #40 #41 #42 #43 #44 #45）。11→10（#38 撤案）。

---

## ③ P0–P3 问题表（复现/期望/实际/证据）

| # | 模块-页面 | 控件/点 | 类型 | 复现 | 期望 | 实际 | 证据 | 建议 | 关联 |
|---|---|---|---|---|---|---|---|---|---|
| 35 | Reports-Clicks log | 排序 | p1 | 点列头排序后翻页 | F7 要求排序跨页正确 | `sortedRows=[...rows].sort()`(ClickLog.tsx:69-80) 仅当前页；`toggleSort` 不在 queryKey，翻页重置 | ClickLog.tsx:69-80,82-84 | 服务端/URL 状态驱动排序，归入查询 | F7 |
| 36 | Reports-Create report | 分页/total | p1 | >500 行按 source 分组 | total=真实总数、可分页到末行 | `report.ts:228` GROUP BY … LIMIT 500 硬截断；`CreateReport.tsx:388-392` total=rows.length、hasNext=(page+1)*pageSize<rows.length | report.ts:228；CreateReport.tsx:388-392 | 服务端分页+total 计数，或明确“仅前 500”语义并如实标注 | #14 |
| 37 | Reports-Create report | Filters 按钮 | p2 | 设过滤、不分组 | Filters 只提交过滤或作为独立动作 | `Filters` onClick=create（CreateReport.tsx:320-328），create() 在 dims==0 时静默 return（:160）工具被启用但无操作 | CreateReport.tsx:159-163,320-328 | Filters 与 Create 解耦，或 dims==0 时禁用 Filters | |
| 39 | Objects-Sources/Domains | state/status 过滤 | p2 | 点状态下拉 | 可筛选 | `entity-ui.ts` sources/domains 的 `state` 无 `enabled:true/options/filters`，被 ObjectList.tsx:694-724 禁用；服务端 `admin.ts:117-123` 已解析 `?state=` | entity-ui.ts:148,193-196；admin.ts:117-123 | 补齐 enabled + options 接线服务端过滤 | |
| 40 | Auth-Login | 整页 | p1 | 打开登录页 | 参考 §3.8 白底、绿整宽 Sign in、recover 链接 | 中文 UI“管理员登录”、`bg-slate-900` 深色按钮、白底、无 recover（Login.tsx:41-78） | reference-baseline.md:138-143；Login.tsx | 对齐参考视觉与文案 | |
| 41 | Reports-Conversion log | 默认值 | p2 | 打开页面 | 与 Clicks log 及卡片一致的默认 range/pageSize | ConversionLog.tsx:31,38 range=“7d” pageSize=50，:169 [25,50,100]；ClickLog.tsx:33,41 range=“24h”/pageSize=25 | ConversionLog.tsx / ClickLog.tsx | 统一默认值 | |
| 42 | Settings-Conversion types | 文案 | p2 | 读编辑器说明 | 文案与服务端一致 | 页内文案“归一仍固定 approved/rejected”与 `postback.ts:101`、`settings.ts:130-142` 已接线冲突 | ConversionTypes.tsx:170；postback.ts:101；settings.ts:130-142 | 更新文案 | F7 |
| 43 | Settings-Main | 币种 | debt | 提交非白名单 3 字母币种 | 服务端校验/能回写 | `currency` regex `^[A-Z]{3}$`([未验证] 触发)无白名单；前端 `CURRENCIES` 硬编码 9 种(main.tsx:8,62-66) | settings.ts:41-44；MainSettings.tsx:8,62-66 | 统一币种白名单 | |
| 44 | Objects-列表 | 标题 | debt | 打开对象列表 | 卡“列表无 h1” | 渲染 `<h1 className="sr-only">{title}</h1>`（ObjectList.tsx:669） | ObjectList.tsx:669 | 移除 sr-only h1 或改 aria 描述 | |
| 45 | Objects-列表 | 分页区间 | debt | 持久 page>0 且数据收缩 | 不出现 x>y | 区间可渲染 `26-24 of 24` | ObjectList.tsx:145-151,365-366 未钳制 from/to | 对 from/to 做 min(total) 钳制 | |
| (撤)38 | Objects-Networks | 统计列 | — | — | 显示 — | **经复核 false positive**：networks 列无 `metric:`，走 default → `—`，并非 0 | entity-ui.ts:171-182；ObjectList.tsx:427 | 已撤案关闭 | |

### 确认为非缺陷（排除项）
- **Networks 统计列**：同 #38，代码复核显示 `—`，与卡一致。
- KPI 颜色、分页算术（在服务端契约条件下）、货币/时区格式、RANGES 清单 —— 均核对一致。

---

## ④ 可直接提交的 Issue 清单

以下已全部提交至 `isuyee88/keitaro-benchmark-cf`：

| Issue | 标题 | 标签 |
|---|---|---|
| #35 | Click log 排序仅当前页客户端排序，翻页失效 | p1, area/reports |
| #36 | Create report 分组被 LIMIT 500 截断，total 误报 | p1, area/reports |
| #37 | Create report Filters 按钮与 Create 同 handler，静默无操作 | p2, area/reports |
| #39 | Sources/Domains state 过滤禁用但服务端已支持 | p2, area/objects |
| #40 | Login 页与参考 §3.8 不符 | p1, area/parity |
| #41 | Conversion log 默认 range/分页与 Clicks log 不一致 | p2, area/reports |
| #42 | Conversion types 文案声称固定归一，与实际接线矛盾 | p2, area/settings |
| #43 | 币种白名单 UI/服务端 mismatch | debt, area/settings |
| #44 | 对象列表 sr-only h1 与卡“列表无 h1”不符 | debt, area/objects |
| #45 | 列表分页区间 x>y | debt, area/objects |
| ~~#38~~ | Networks 统计列显示 0（**false positive，已撤案**） | p2 → 关闭 |

---

## ⑤ P0/P1 阻断总结

- **P0：无。** 未复现任何生产正确性/鉴权/资金差错级缺陷。
- **P1（3 项，均不阻断本轮“部分对齐”结论，但主路径体验有损）：**
  - #36 Create report 分组被 LIMIT 500 截断且 total 误报 —— 数据完整性受影响（最重）。
  - #35 Click log 排序翻页失效 —— 与参考/F7 主路径不符。
  - #40 Login 页视觉/文案与参考 §3.8 不符。
- **M6.5 整体验收（PA-3/PA-8/PA-10/PA-11）未关闭（issue #13）**：这是“100% 对齐”判定的硬门槛，属计划开口，非本轮新增缺陷。

---

## ⑥ 回归验证清单（供修复后扼行）

1. `npm run typecheck` → exit 0
2. `npm test` → 全绿（当前 417/42）
3. `npm run build` + `npm run check:bundle` → exit 0
4. `npx playwright test` → 主 spec 全绿；重点补：
   - #35：Click log 翻页后排序保持 ✅
   - #36：>500 行分组 total 正确、可翻到末行
   - #39：Sources/Domains 状态下拉可筛
   - #40：Login 视觉对齐参考
   - #41：Conversion log 默认值与 Clicks log 一致
5. 生产冒烟：`ops/scripts/dev/smoke-click-flow.mjs` + `prod-review.spec.ts`（工作区已含，未提交）

---

*附：本次会话工作区有 6 个未提交文件（`M ops/runbook/deploy.md`、`?? docs/cloudflare-integration-plan.md`、`?? e2e/prod-review.spec.ts`、`?? ops/scripts/dev/mk-prod-storage.mjs`、`?? ops/scripts/dev/smoke-click-flow.mjs`、`?? prod-review.config.ts`）。git push 需用户确认，本报告不以任何更动断言“已对齐”。*