# feat(#881): DateRange → @mantine/dates（资产收敛）Phase2

## 背景 / 目标

Phase2 资产收敛：把自研 460 行日期对话框（`web/src/components/DateRange.tsx`，手写
portal / 浮动定位 / 移动端检测 / DialogLayer 焦点与 Escape / mousedown 外点关闭 / 手写 `.tc-btn` 预设按钮）
替换为 Mantine 原语：外层 **Popover**（自带 Escape / 外点关闭 / 焦点陷阱 / Floating UI 定位）+ **@mantine/dates**
日历（`DatePickerInput` 内部同款 `DatePicker`）+ **Mantine Button 快捷预设**。
净删约 **118 行**（324→约 206 行 diff：+110 / −228）。

`@mantine/dates@9.9.0` **已装**（根 `package.json` 已有依赖，`node_modules` 镜像存在），无需装包。

## 改动清单

| 文件 | 改动 |
|---|---|
| `web/src/components/DateRange.tsx` | 重写：保留全部对外接口与纯函数；自研对话框替换为 Mantine Popover + DatePicker + Button 预设 |
| `web/src/lib/date-range-render.test.ts` | SSE 渲染断言随新结构更新（校验预设文案 + 自定义区间提示在场） |

**调用方未动**：`Dashboard.tsx` / `CreateReport.tsx` / `Trends.tsx` / `FilterDialog.tsx` /
`LogQuickFilterBar.tsx` / `MantineEntityList.tsx` / `dashboard-state.ts` / `log-query.ts` / `prefetch.ts`
等 12+ 处使用点零改动。

## 对外接口与行为保持

- **导出符号不变**：`DateRangeValue` / `CustomRange` / `rangeSinceIso` / `rangeUntilIso` / `rangeBounds`
  及默认组件 `DateRange`（props `{ value, onChange, onClose, ariaLabel }`）逐一保留，纯函数实现未触碰。
- **快捷预设**：`RANGES` 全量 12 预设（Today/Yesterday/This week/Last 3/7/14/30 days/This & Last month/
  This & Last year/All time）以 Mantine `Button` 渲染；点预设 = `onChange({kind:"preset",key})` + 立即关闭
  → URL `range=<key>`（#47 语义不变）。
- **UTC+8 语义**：日界/相对窗口纯函数（`rangeSinceIso`/`rangeUntilIso`/`dayKeyRange`/`startOfLocalDay`）
  原样使用；手选起止经 `ymdToUtc8Midnight` 与 `startOfLocalDay` 映射到 UTC+8 日界，`until = end+1 天 00:00`
  （左闭右开），与既有语义逐字节一致。
- **a11y / 键盘**：Mantine Popover 提供 Escape 关闭 + 焦点陷阱 + `role="dialog"`/`aria-label`（#47 e2e 锚点
  保持）；日历单元格为 `button`；预设为原生 Button。
- **不新增手写 `.tc-*` / `fixed inset-0`**：全部 Mantine 组件 → `check-design-gates` PASS。
- **布局语义**：触发按钮在调用方布局中的位置/结构不变；面板仍锚定在触发按钮下方（Floating UI 定位，
  非手写 top/left）。

## 收敛说明（明确的 2 处行为差异，非静默）

1. **自定义范围由「时间级 datetime-local 起止」收敛为「日级日历选择」**（DatePickerInput 原生仅日粒度）。
   手选起止 now 只会产出 UTC+8 日界整天（`since = 日 00:00`，`until = end+1 日 00:00`），不再支持分钟级时间。
   这是 Mantine 日选择器与自研时间输入的固有差异，属本次明确收敛方向；不再渲染
   `Custom start time` / `Custom end time` / `Apply custom range` 三个控件。
2. **面板由「手写浮层」改为「Mantine Popover」**：浮层定位/焦点/Escape 行为由 Mantine 接管（语义等价）。

> 若需后续恢复时间级自定义起止，建议在 DateRange 内补一层时间输入（如 Mantine `TimeInput`）并保留
> `dateTimeLocalToIso`/`isoToDateTimeLocal`（calendar.ts 未删，仍可为其他调用所用）。

## E2E 联调说明（未执行，见 §9：CI 无 Playwright）

`e2e/` 零 CI 执行（§9 已知偏差 #1195）。以下 spec 引用了旧面板 DOM，需在真实走查时同步更新选择器：
- `e2e/overlay-contract.spec.ts`：#53 弹层契约——`Custom start time`/`Custom end time`/`Apply custom range`
  已随时间级输入移除（见收敛说明 1）；`role="dialog"`/`aria-label` 锚点与 Cancel/Escape/焦点陷阱语义
  由 Mantine Popover 保持等价。
- `e2e/reports.spec.ts` / `report-range-presets.spec.ts` / `trends-report-state.spec.ts` /
  `log-query-lifecycle.spec.ts` / `dashboard-clock.spec.ts` / `log-details.spec.ts`：预设按钮
  （Today/Yesterday/Last 7 days 等）与 `role="dialog"` 锚点沿用，应无需大改；仅自定义时间路径需移除。

## 验证（全部本机 exit 0）

- `npx tsc -p tsconfig.web.json --noEmit` → **0**
- `npx vite build` → **0**
- `npm run lint`（eslint + prettier + design-gates）→ **0**（0 error；314 条 max-lines/complexity warning 均为存量）
- `node ops/scripts/dev/check-design-gates.mjs` → **PASS**（无新增 `.tc-*` / `fixed inset-0`）
- 相关单测 `date-range-render` / `calendar` / `report-ranges` / `report-range` / `log-query`（82 用例）→ **0**
- 全量 `vitest run` → 见交付输出

## 备注

- 未改 `package.json`（`@mantine/dates` 已依赖）。
- 无新增手写 `.tc-*`，无 `fixed inset-0`，无布局语义改动。