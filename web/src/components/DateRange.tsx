// DateRange.tsx —— #53 统一日期区间组件。
// 8 预设（Today/Yesterday/Last 3·7·14·30 days/This month/Last month）+ 手选起止（日历两月并排）。
// 选择预设 = onChange(key)（range=<key> 写 URL，#47 语义保持）；手选起止 = onChange(null, {since, until})。
// 键盘可达：预设按钮原生 focus、日历单元格为 <button>、Esc 关闭（Modal 契约同源）。
// 明暗主题：tc-btn/tc-select/--tc-* var，与 ObjectList/Filters 同源。
import { useEffect, useMemo, useRef, useState } from "react";

import { Icon } from "./icons";
import { RANGES, dayKeyRange, startOfLocalDay, type RangeKey } from "../lib/report";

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
  if ("hours" in r) return undefined; // 相对窗口无上界（与旧行为一致）
  return dayKeyRange(r.dayKey, now).untilIso; // 日界预设 = 今天 00:00 上界（左闭右开）
}

function sinceFromHoursBucketed(hours: number, now = Date.now()): string {
  const SINCE_BUCKET_MS = 5 * 60_000;
  const start = now - hours * 3600_000;
  return new Date(Math.floor(start / SINCE_BUCKET_MS) * SINCE_BUCKET_MS).toISOString();
}

// 日历单元格：day 序数（UTC+8 轴），禁选未来/上界之后。
interface DayCell {
  dayMs: number; // UTC+8 轴 day 起点（本地 00:00）
  label: number; // 1..31
  muted: boolean; // 非当月
}

/** 生成 [monthAnchor, monthAnchor+1月) 的 6x7 网格（周一起），muted 标注当月外天。 */
function monthGrid(monthAnchor: number): DayCell[] {
  const localAnchor = monthAnchor + TZ_OFFSET_MS;
  const firstDow = new Date(localAnchor).getUTCDay(); // 0=Sunday
  const gridStart = monthAnchor - ((firstDow + 6) % 7) * 86400_000; // 周一起
  const cells: DayCell[] = [];
  for (let i = 0; i < 42; i++) {
    const dayMs = gridStart + i * 86400_000;
    cells.push({
      dayMs,
      label: new Date(dayMs + TZ_OFFSET_MS).getUTCDate(),
      muted:
        i < (firstDow + 6) % 7 || new Date(dayMs + TZ_OFFSET_MS).getUTCMonth() !== new Date(localAnchor).getUTCMonth(),
    });
  }
  return cells;
}

const TZ_OFFSET_MS = 8 * 3600_000; // 报表口径 UTC+8（src/lib/time.ts REPORT_TZ_OFFSET_MS 镜像）

/** UTC+8 轴年月 → anchor（本地 1 日 00:00 的 UTC 时刻）。 */
function monthAnchorUtc(year: number, month: number): number {
  return Date.UTC(year, month, 1) - TZ_OFFSET_MS;
}

/** UTC+8 轴 day 起点（本地 00:00）的 day 序数。 */
function dayOrdinal(dayMs: number): number {
  return Math.floor((dayMs + TZ_OFFSET_MS) / 86400_000);
}

const MONTH_LABELS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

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
  const todayOrdinal = dayOrdinal(startOfLocalDay());
  const todayAnchor = startOfLocalDay();
  const [cursor, setCursor] = useState(() => {
    // 初始月份 = 当前值的起点月（custom 用 since；preset 日界用起点；否则今天）。
    const base = value?.kind === "custom" ? Date.parse(value.range.sinceIso) : todayAnchor;
    const d = new Date(base + TZ_OFFSET_MS);
    return monthAnchorUtc(d.getUTCFullYear(), d.getUTCMonth());
  });
  // 手选状态：null = 未开始；[start] = 已选起点等终点；[start, end] = 完成。
  const [pick, setPick] = useState<[number, number | null] | null>(null);
  const grid = useMemo(() => monthGrid(cursor), [cursor]);
  const grid2 = useMemo(() => monthGrid(nextMonth(cursor)), [cursor]);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // 点弹层外关闭（与 Modal 遮罩关闭同义，但 DateRange 是内联弹层）。
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (dialogRef.current && !dialogRef.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [onClose]);

  const monthLabel = (anchor: number) => {
    const d = new Date(anchor + TZ_OFFSET_MS);
    return `${MONTH_LABELS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  };

  // 起点月回退不可早于今天前 24 个月（报表窗合理上限，防无限翻页）。
  const canGoPrev =
    cursor >
    monthAnchorUtc(
      new Date(todayAnchor + TZ_OFFSET_MS).getUTCFullYear(),
      new Date(todayAnchor + TZ_OFFSET_MS).getUTCMonth() - 24,
    );
  const goPrev = () => {
    const d = new Date(cursor + TZ_OFFSET_MS);
    setCursor(monthAnchorUtc(d.getUTCFullYear(), d.getUTCMonth() - 1));
  };
  const goNext = () => {
    const d = new Date(cursor + TZ_OFFSET_MS);
    setCursor(monthAnchorUtc(d.getUTCFullYear(), d.getUTCMonth() + 1));
  };

  // pick 完成后 [start, end] 归一 [since, until)。
  const applyPick = (start: number, end: number | null) => {
    if (end == null) {
      setPick([start, null]);
      return;
    }
    const [sinceMs, untilMs] = start <= end ? [start, end] : [end, start];
    onChange({
      kind: "custom",
      range: {
        sinceIso: new Date(sinceMs).toISOString(),
        // until = end+1day（左闭右开：含 end 全天）；不设未来上界——end+1day ≤ 今天时等于日界预设的 until 语义。
        untilIso: new Date(untilMs + 86400_000).toISOString(),
      },
    });
    setPick(null);
    onClose();
  };

  const dayState = (dayMs: number): "selected" | "in-range" | "today" | "future" | "normal" => {
    const ord = dayOrdinal(dayMs);
    if (ord > todayOrdinal) return "future";
    if (pick) {
      const [s, e] = pick;
      const sOrd = dayOrdinal(s);
      const eOrd = e == null ? null : dayOrdinal(e);
      if (ord === sOrd || (eOrd != null && ord === eOrd)) return "selected";
      if (eOrd != null && ord > Math.min(sOrd, eOrd) && ord < Math.max(sOrd, eOrd)) return "in-range";
    }
    if (ord === todayOrdinal) return "today";
    return "normal";
  };

  const cls = "tc-btn h-[32px] px-3 text-sm";

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="false"
      aria-label={ariaLabel}
      className="absolute right-0 top-10 z-40 w-[680px] rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-4 shadow-lg"
    >
      <div className="mb-3 flex flex-wrap gap-2">
        {RANGES.map((r) => (
          <button
            key={r.key}
            type="button"
            className={`${cls} ${value?.kind === "preset" && value.key === r.key ? "bg-[var(--tc-active)]" : ""}`}
            onClick={() => {
              onChange({ kind: "preset", key: r.key });
              onClose();
            }}
          >
            {r.label}
          </button>
        ))}
      </div>

      <div className="flex items-start gap-4">
        <div className="flex-1">
          <div className="mb-2 flex items-center justify-between">
            <button
              type="button"
              aria-label="上一月"
              className="tc-btn tc-icon-btn h-[28px]"
              disabled={!canGoPrev}
              onClick={goPrev}
            >
              <Icon name="chevron" width={14} height={14} className="rotate-180" />
            </button>
            <span className="text-sm font-medium text-[var(--tc-text)]">{monthLabel(cursor)}</span>
            {/* 双月并排：左月箭头占位对齐 */}
            <span className="w-[28px]" />
          </div>
          <CalendarGrid cells={grid} dayState={dayState} onPick={(d) => applyPickCursor(d, grid)} />
        </div>
        <div className="flex-1">
          <div className="mb-2 flex items-center justify-between">
            <span className="w-[28px]" />
            <span className="text-sm font-medium text-[var(--tc-text)]">{monthLabel(grid2[0].dayMs)}</span>
            <button type="button" aria-label="下一月" className="tc-btn tc-icon-btn h-[28px]" onClick={goNext}>
              <Icon name="chevron" width={14} height={14} />
            </button>
          </div>
          <CalendarGrid cells={grid2} dayState={dayState} onPick={(d) => applyPickCursor(d, grid2)} />
        </div>
      </div>

      <div className="mt-3 flex items-center justify-between border-t border-[var(--tc-border-divider)] pt-3">
        <span className="text-xs text-[var(--tc-muted)]">
          {pick ? (pick[1] == null ? "Select end date" : "Range selected") : "Pick dates for a custom range"}
        </span>
        <div className="flex gap-2">
          <button type="button" className={cls} onClick={onClose}>
            Cancel
          </button>
          {pick && (
            <button type="button" className={`${cls} bg-[var(--tc-active)]`} onClick={() => setPick(null)}>
              Reset
            </button>
          )}
        </div>
      </div>
    </div>
  );

  /** 跨月选择：第二月选终点也归一 [start, end]（起点可能在第一月）。 */
  function applyPickCursor(dayMs: number, cells: DayCell[]) {
    void cells;
    applyPickFull(dayMs);
  }

  function applyPickFull(dayMs: number) {
    if (!pick) {
      setPick([dayMs, null]);
      return;
    }
    applyPick(pick[0], dayMs);
  }
}

function CalendarGrid({
  cells,
  dayState,
  onPick,
}: {
  cells: DayCell[];
  dayState: (dayMs: number) => "selected" | "in-range" | "today" | "future" | "normal";
  onPick: (dayMs: number) => void;
}) {
  const DOW = ["M", "T", "W", "T", "F", "S", "S"];
  return (
    <div className="grid grid-cols-7 gap-y-1 text-center">
      {DOW.map((d, i) => (
        <span key={`${d}${i}`} className="text-xs text-[var(--tc-muted)]">
          {d}
        </span>
      ))}
      {cells.map((c) => {
        const st = dayState(c.dayMs);
        const disabled = st === "future" || c.muted;
        return (
          <button
            key={c.dayMs}
            type="button"
            aria-label={`${new Date(c.dayMs + TZ_OFFSET_MS).toISOString().slice(0, 10)}`}
            disabled={disabled}
            onClick={() => onPick(c.dayMs)}
            className={[
              "mx-auto grid h-[32px] w-[32px] place-items-center rounded-full text-sm",
              st === "selected"
                ? "bg-[var(--tc-accent,#0070f3)] text-white"
                : st === "in-range"
                  ? "bg-[var(--tc-active)] text-[var(--tc-text)]"
                  : st === "today"
                    ? "border border-[var(--tc-border)] text-[var(--tc-text)]"
                    : c.muted
                      ? "text-[var(--tc-text-muted)] opacity-50"
                      : "text-[var(--tc-text)] hover:bg-[var(--tc-active)]",
            ].join(" ")}
          >
            {c.label}
          </button>
        );
      })}
    </div>
  );
}

function nextMonth(anchor: number): number {
  const d = new Date(anchor + TZ_OFFSET_MS);
  return monthAnchorUtc(d.getUTCFullYear(), d.getUTCMonth() + 1);
}
