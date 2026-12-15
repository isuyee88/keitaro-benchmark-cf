# 管理端前端全面评审（2026-12-15）

> **评审基线**：`origin/main` @ `1602dc269020f7fd260f8f7fb57db0b16778d223`（PR #1534 `ui: unify compact single-row Keitaro-style toolbars` 已合并）
> **评审日期**：2026-12-15（Asia/Shanghai）
> **范围**：管理端 `web/src` 全路由/页面/组件；桌面 `1440×900`、`1280×800`，移动 `390×844`、`375×812`（补充 320 重排与 200% 缩放）；`light` / `soft` / `dark` / `dark-hc` 四主题 × 3 accent；浮层/弹窗/下拉/抽屉的打开与收起、焦点、Portal、滚动与层级；交互状态、表单、错误恢复、URL 状态、i18n。
> **方法**：`gstack-design-review` + `impeccable-critique` 双技能框架；只读代码核查 + 静态门禁 + 浏览器实测（本地构建 SPA + route-mock，Playwright core/peripheral 选测）；开源评审方法论与行业规范调研。评审过程中未修改项目源码，仅在本目录归档报告。
> **报告归档（本地工作区）**：
> - `docs/reviews/2026-12-15-frontend-review/findings-dashboard-reports.md`
> - `findings-logs.md`
> - `findings-entity-lists.md`
> - `findings-editor-modals.md`
> - `findings-shell-settings.md`
> - `findings-cross-cutting.md`
> - `open-source-review-methods.md`
> - `industry-standards.md`

---

## 一、执行摘要

本轮评审共梳理 **14 个原子改进 issue**（见下），未发现需要立即阻断生产的 P0 级功能不可用问题；但存在若干 **P1 级数据正确性/状态丢失/移动不可用/无障碍与门禁失效问题**，以及大量 P2/P3 状态完整性、i18n、视觉一致性与打磨项。

### 主要结论

1. **报表与日志存在确定的数据正确性缺陷**：Trends 导出的 Profit/ROI 列为 `[object Object]`；CreateReport 自定义日期按 UTC 截断导致 UTC+8 显示错一天、批量选择不随查询变化清空、已保存报表丢失时间分组；ReportGrid 排序只作用于当前页；日志 Search 不写入 URL、不清分页游标/快照，搜索会带旧游标查询；日志/服务端导出忽略搜索 `q`。
2. **`DateRange` 组件有一次明显功能回退**：当前固定 `width={680}`、`withinPortal={false}`、双列日历，移动端溢出/被 Modal 裁剪；同时丢失了旧版自定义精确时间（`datetime-local`）能力，违反仓库「清理不得丢失功能」的硬约束（`AGENTS.md §7.1`）。
3. **移动端触控热区与响应式问题范围比 #1535 描述更大**：实体列表的 ActionIcon 18/22/28px、Checkbox 16/20px、Pagination 26px、日志控件 30px/32px 等，低于 WCAG 2.2 2.5.8 AA 的 24px 最小目标或项目 36/44px 目标；但需纠正 #1535 的泛化说法——`.tc-btn h-[30px]` 被未分层 `.tc-*` 样式覆盖，浏览器实测计算高度为 **36.8px**、字号 14px，而不是 30px。
4. **测试与门禁未真正兜底**：`e2e-report.yml` 只运行 `core`（180 tests / 25 files），a11y/contrast/mobile/keyboard/design-system/i18n 等审计资产全部在 `peripheral`（881 tests / 87 files）且不执行；`mobile.spec.ts` 至少 2 个核心用例仍 `test.skip`；`check-design-gates` / `check-ux-gates` 依赖可解析的 base，在 CI 浅克隆下解析失败会直接跳过，PR #1533 若 base 可解析将被门禁阻断。
5. **主题与无障碍仍有确定缺口**：默认蓝色焦点环 light/soft 仅 2.21/1.88:1，CSS 与 `theme.ts` 双源不一致；`--tc-danger-accent` / Mantine filled 等组合低于 4.5:1；`MantineLogTable` 的 `aria-sort` 通过不受支持的 `customAttributes` 设置，运行时不会输出，且缺 `scope="col"`；移动端侧栏打开后无焦点陷阱/Esc/滚动锁；设置页未保存修改无离开拦截。
6. **本轮实测证据**（本地构建 SPA，route-mock，非生产）：
   - 选测 `a11y` / `a11y-contrast` / `design-system-audit` / `mobile` / `keyboard` 共 54 项：**49 passed / 3 failed / 2 skipped**。
   - 失败：`/maintenance/logs` axe color-contrast（serious，命中 `.tc-btn-danger`）；Spotlight placeholder 测试因输入背景计算为 `rgba(0,0,0,0)` 失败（测试口径待修/待确认）；平板搜索 `[role="search"]` 断言找不到元素（断言与当前实现漂移）。
   - `ClickLog` 工具栏 `[data-testid="filters"]` / `[data-testid="clicks-search"]` / `.tc-select` 在 `1280×800` 实测 `getBoundingClientRect().height = 36.8px`（源码虽写 `h-[30px]`）。
   - main 的 `e2e-report` run `49526227309` 4 个 shard 仍为 failure（非阻塞参考），已下载 artifact 初步核对到登录/标题/时区/编辑器断言类失败，需专项治理。

### 旧 issue 核实与纠偏

| 旧结论 | 本轮核实 | 处理 |
|---|---|---|
| #1535「工具栏全端写死 30px」 | 部分成立：日志/导出/快捷筛选源码写 30px，但被未分层 `.tc-*` 覆盖为实测 36.8px；Mantine `size="xs"`/ActionIcon/Pagination/Checkbox 实际更小（18–30px） | 触控问题保留在新 issue 中，修正证据 |
| #1535「`window.confirm` 仍存在」 | **不成立**：源码运行时无 `confirm()` 调用，Assign/Replace/Report/Delete/Group 删除均走 `ConfirmDialog`（仅剩注释） | 不再作为问题 |
| #1535「`EntityModal` 缺 Esc」 | **不成立**：Esc 由 `EntityEditor` 的 `useDialogLayer` 捕获并做 dirty 离开保护；`closeOnEscape={false}` 是配合页面层 | 不再作为问题 |
| #1535「`ReportGrid`/`MantineLogTable` 缺 `aria-sort`」 | 部分成立：`ReportGrid` 已有 `scope="col"` + `aria-sort`；`MantineLogTable` 的 `customAttributes` 不被库消费，DOM 仍缺 | 归入无障碍 issue |
| #1535「e2e 111 用例在 CI 空转」 | 部分成立：`e2e-report` 已存在并以 4 shard 异步非阻塞运行 `core`（180 tests）；真正未执行的是 `peripheral` 审计资产（881 tests） | 归入门禁/审计 issue，不改变用户已定的 e2e 非阻塞政策 |
| #1526「Modal 无滚动/焦点锁」 | **已修**：`Modal` 已有独立滚动区、`trapFocus`/`returnFocus`、dialog-layer、`lockScroll`（depth 1） | 保留为已达标项 |
| #1526「Settings 未保存无拦截 / Main 焦点环 / Bot textarea」 | 仍存在（`SettingsShell.tsx`、`MainSettings.tsx:72-82`、`BotSettings.tsx:49-55` 等） | 归入对应 issue |
| #1195「CI 无 Playwright job / e2e 全空转」 | 已过时：2026-12-15 已迁移为独立异步 `e2e-report.yml`，非阻塞 | 以当前状态为准 |
| #1195「全仓 TSX 零 `aria-sort` / skip link 硬编码」 | 部分过时：`ReportGrid` 已加；skip link 已 i18n | 只保留仍成立项 |

---

## 二、子 Issue 索引（按建议实施顺序）

> 以下 issue 已建立并带 `p1` / `area/*` / `source:review` 等标签；P0 定义保持仓库口径「阻断 100% 对齐/生产正确性」，本轮未把纯移动体验问题标为 P0（触控目标低于 WCAG 2.2 AA 24px 的项仍按 P1 跟踪）。
>
> 1. [#1537](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1537) 报表页数据与查询状态正确性（Trends / CreateReport / ReportGrid）
> 2. [#1538](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1538) 日志页搜索/导出/筛选/时间语义（ClickLog / ConversionLog）
> 3. [#1539](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1539) 实体列表 URL 状态与批量操作正确性（MantineEntityList / CampaignLists）
> 4. [#1540](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1540) 实体编辑器表单、路由状态与错误恢复（EntityEditor）
> 5. [#1541](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1541) 移动端触控热区与响应式布局（全站）
> 6. [#1542](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1542) 无障碍与键盘/表格/表单语义
> 7. [#1543](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1543) 主题与对比度 Token 收敛
> 8. [#1544](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1544) DateRange 日期范围组件回归修复
> 9. [#1545](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1545) 浮层/弹层/Portal/焦点栈/层级收敛
> 10. [#1546](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1546) 数据丢失与破坏性操作防护
> 11. [#1547](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1547) 设置与维护页面状态/校验/反馈
> 12. [#1548](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1548) 壳层/登录/用户/集成页面流程与状态
> 13. [#1549](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1549) i18n 与日期/时区格式化统一
> 14. [#1550](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1550) 前端质量门禁与 Playwright 审计资产生效

---

## 三、建议收敛顺序

1. **先让门禁可见**：修 CI fetch-depth/base → 设计/UX 静态门禁真实执行；`e2e-report` 增加非阻塞 `audit` 子集；修 `mobile.spec.ts` skip 与过期断言。
2. **修数据正确性 P1**：Trends CSV、CreateReport 日期/批量选择/保存分组、ReportGrid 排序、日志 Search/导出、实体 URL 状态、CampaignLists 行身份。
3. **修可测的对比度与焦点**：focus ring/danger/success token 单源与实测；移除 `outline-none` 输入焦点问题。
4. **修 DateRange / 浮层 / 触控**：恢复自定义精确时间与移动可用布局；统一 Portal/Esc 栈/z-index；移动端 44px 热区。
5. **修数据安全与状态完整性**：Settings/Editor 离开拦截、Create Flow 草稿保护、ApiKeysModal 密钥丢失、连接器/Cloudflare 破坏性确认。
6. **内容与体验治理**：i18n 抽取与日期/时区统一；P2/P3 空态/错误重试/视觉打磨。

## 四、评审方法与行业规范参考

- 开源方法论调研（gstack design-review/qa/review、impeccable critique/audit/operate/layout/polish/harden/adapt、Vercel Web Interface Guidelines、Anthropic frontend-design、Playwright/axe/Storybook/Chromatic/Lighthouse、The A11y Project/WebAIM/NN/g/IBM Equal Access/GitHub Primer/Shopify Polaris）见本地报告 `open-source-review-methods.md`。
- 行业规范（WCAG 2.2 AA/AAA、WAI-ARIA APG、Apple HIG、Material 3、IBM Carbon、Shopify Polaris、GitHub Primer、NN/g、Web Vitals 等）见本地报告 `industry-standards.md`。
- 本文件与各 finding 报告为本地归档；若需要长期引用，可后续将 `docs/reviews/2026-12-15-frontend-review/` 作为 docs-only PR 入库。
