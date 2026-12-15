// DateRange.tsx —— #881 资产收敛：自研 460 行对话框（portal/定位/移动端/焦点管理/mousedown 外点关闭
// 全部手写）替换为 Mantine 原语：外层 Popover（自带 Escape/外点关闭/焦点陷阱）+ @mantine/dates
// DatePicker（DatePickerInput 内部同款日历）+ Mantine Button 快捷预设。
// 对外接口与行为保持不变：rangeSinceIso/rangeUntilIso/rangeBounds 纯函数、DateRangeValue、
// 快捷预设（Today/Yesterday/This week/Last 3/7/14/30 days/This & Last month/Year/All time）、
// UTC+8 日界语义（左闭右开）、调用方一律不动。
// 交互：点预设 = onChange({kind:"preset",key}) + 立即 onClose（range=<key>，#47 语义保持）；
// 手选起止 = onChange({kind:"custom",range:{sinceIso,untilIso}})（until = end+1 天 00:00，左闭右开）。
// a11y/键盘：Mantine Popover 提供 Esc 关闭 + 焦点陷阱；日历单元格为 button；preset 用原生 Button。
// 不新增手写 .tc-* 类与 `fixed inset-0`（design-gates 拦截），改用 Mantine 组件。
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Button, Group, Popover, Stack, Text } from "@mantine/core";
import { DatePicker } from "@mantine/dates";
import { useMediaQuery } from "@mantine/hooks";

import { RANGES, dayKeyRange, startOfLocalDay, type RangeKey } from "../lib/report";
import { TZ_OFFSET_MS } from "../lib/calendar";
import { useEscapeLayer } from "../lib/dialog-layer";

export interface CustomRange {
  sinceIso: string;
  untilIso: string;
}

/** 范围值：预设 key 或自定义起止。 */
export type DateRangeValue = { kind: "preset"; key: RangeKey } | { kind: "custom"; range: CustomRange };

export function rangeSinceIso(value: DateRangeValue, now = Date.now()): string {
  if (value.kind === "custom") return value.range.sinceIso;
  const r = RANGES.find((x) => x.key === value.key)!;
  if ("hours" in r) return sinceFromHoursBucketed(r.hours, now);
  return dayKeyRange(r.dayKey, now).sinceIso;
}

export function rangeUntilIso(value: DateRangeValue, now = Date.now()): string | undefined {
  if (value.kind === "custom") return value.range.untilIso;
  const r = RANGES.find((x) => x.key === value.key)!;
  if ("hours" in r) {
    const SINCE_BUCKET_MS = 5 * 60_000;
    return new Date(Math.floor(now / SINCE_BUCKET_MS) * SINCE_BUCKET_MS).toISOString();
  }
  return dayKeyRange(r.dayKey, now).untilIso; // 日界预设 = 今天 00:00 上界（左闭右开）
}

/** Resolve both bounds against one instant, including calls across midnight. */
export function rangeBounds(value: DateRangeValue, now = Date.now()): { since: string; until: string | undefined } {
  return { since: rangeSinceIso(value, now), until: rangeUntilIso(value, now) };
}

function sinceFromHoursBucketed(hours: number, now = Date.now()): string {
  const SINCE_BUCKET_MS = 5 * 60_000;
  const start = now - hours * 3600_000;
  return new Date(Math.floor(start / SINCE_BUCKET_MS) * SINCE_BUCKET_MS).toISOString();
}

/** UTC+8 轴「该日 00:00」对应的 UTC 时刻。 */
function ymdToUtc8Midnight(ymd: string): number {
  return Date.parse(`${ymd}T00:00:00+08:00`);
}

export default function DateRange({
  value,
  onChange,
  onClose,
  ariaLabel = "时间范围",
}: {
  value: DateRangeValue;
  onChange: (v: DateRangeValue) => void;
  onClose: () => void;
  ariaLabel?: string;
}) {
  const [now] = useState(() => Date.now());
  const todayYmd = new Date(startOfLocalDay(now) + TZ_OFFSET_MS).toISOString().slice(0, 10);
  const [pick, setPick] = useState<[string | null, string | null]>([null, null]);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [targetStyle, setTargetStyle] = useState<CSSProperties | null>(null);
  const isNarrow = useMediaQuery("(max-width: 48em)");

  // 注册到弹层栈最顶层：在 FilterDialog 等弹窗内按 Esc 时仅关闭日期面板，不误关外层筛选弹窗。
  useEscapeLayer(onClose, true);

  const triggerSelector = `button[aria-expanded][aria-label^="${ariaLabel}"]`;

  // 把 Popover 的定位锚（一个不可见、贴合触发按钮的可点击区块）固定到触发按钮的视口矩形，
  // 让 Mantine 自带浮动定位（Floating UI / auto-flip / 碰撞处理）在触发按钮下方展开面板——
  // 不再手写 top/left/宽度计算。
  useLayoutEffect(() => {
    const measure = () => {
      const parent = anchorRef.current?.parentElement;
      const trigger =
        parent?.querySelector<HTMLElement>(triggerSelector) ??
        document.querySelector<HTMLElement>(`${triggerSelector}[aria-expanded="true"]`) ??
        parent ??
        null;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setTargetStyle({
          position: "fixed",
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
        });
      }
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [triggerSelector]);

  // pick 完成后 [start, end] 归一为 [since, until)，until = end+1 天（左闭右开：含 end 全天）。
  const applyPick = (start: string, end: string) => {
    const [a, b] = [ymdToUtc8Midnight(start), ymdToUtc8Midnight(end) + 86_400_000].sort((x, y) => x - y);
    onChange({
      kind: "custom",
      range: {
        sinceIso: new Date(a).toISOString(),
        untilIso: new Date(b).toISOString(),
      },
    });
    setPick([null, null]);
    onClose();
  };

  return (
    <Popover
      opened
      onChange={onClose}
      onClose={onClose}
      width={isNarrow ? "auto" : 680}
      position="bottom-end"
      withinPortal={typeof document !== "undefined"}
      zIndex={400}
      middlewares={{ flip: true, shift: { padding: 8 } }}
      trapFocus
      shadow="lg"
    >
      <Popover.Target>
        {/* 贴合触发按钮尺寸的不可见定位锚；aria-hidden 不进无障碍树（触发按钮才是 a11y 锚点 #47）。 */}
        <span ref={anchorRef} aria-hidden tabIndex={-1} style={targetStyle ?? { display: "none" }} />
      </Popover.Target>
      {/* role="dialog" + aria-label：保持 #47 e2e 锚点（getByRole("dialog", { name: ariaLabel })）。 */}
      <Popover.Dropdown
        role="dialog"
        aria-label={ariaLabel}
        style={{ maxWidth: "calc(100vw - 16px)", maxHeight: "calc(100dvh - 16px)", overflowY: "auto" }}
      >
        <Stack gap="xs" p="xs">
          {/* 快捷预设（today/yesterday/7d/30d 及其余历史预设）：立即应用 + 关闭，接口与 #47 语义不变。 */}
          <Group gap={6} wrap="wrap">
            {RANGES.map((r) => (
              <Button
                key={r.key}
                size="xs"
                variant={value?.kind === "preset" && value.key === r.key ? "filled" : "default"}
                onClick={() => {
                  onChange({ kind: "preset", key: r.key });
                  onClose();
                }}
              >
                {r.label}
              </Button>
            ))}
          </Group>
          {/* 自定义起止（UTC+8 日界）：窄屏自动降级单月历，避免 375/390px 横向溢出。 */}
          <DatePicker
            type="range"
            allowSingleDateInRange
            numberOfColumns={isNarrow ? 1 : 2}
            maxDate={todayYmd}
            value={pick}
            onChange={([start, end]) => {
              if (!start) {
                setPick([null, null]);
                return;
              }
              if (!end) {
                setPick([start, null]);
                return;
              }
              applyPick(start, end);
            }}
            getDayAriaLabel={(d) => d}
            previousLabel="上一月"
            nextLabel="下一月"
            aria-label={ariaLabel}
          />
          <Group justify="space-between">
            <Text size="xs" c="dimmed">
              {pick[0] ? (pick[1] == null ? "Select end date" : "Range selected") : "Pick dates for a custom range"}
            </Text>
            <Button size="xs" variant="default" onClick={onClose}>
              Cancel
            </Button>
          </Group>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
