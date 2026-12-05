// DateRange.tsx —— #53 统一日期时间区间组件。
// 9 预设 + UTC+8 自定义日期和时间；窄屏日历纵向排列，桌面双月并排。
// 选择预设 = onChange(key)（range=<key> 写 URL，#47 语义保持）；手选起止 = onChange(null, {since, until})。
// 键盘可达：预设按钮原生 focus、日历单元格为 <button>、Esc 关闭（Modal 契约同源）。
// 明暗主题：tc-btn/tc-select/--tc-* var，与 ObjectList/Filters 同源。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DatePicker } from "@mantine/dates";
import { useDialogLayer } from "../lib/dialog-layer";

import { RANGES, dayKeyRange, startOfLocalDay, type RangeKey } from "../lib/report";
import { TZ_OFFSET_MS, dateTimeLocalToIso, isoToDateTimeLocal } from "../lib/calendar";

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
  const todayAnchor = startOfLocalDay(now);
  const todayYmd = new Date(todayAnchor + TZ_OFFSET_MS).toISOString().slice(0, 10);
  const [cursorYmd, setCursorYmd] = useState(() => {
    const base = value?.kind === "custom" ? Date.parse(value.range.sinceIso) : todayAnchor;
    return `${new Date(base + TZ_OFFSET_MS).toISOString().slice(0, 7)}-01`;
  });
  const [pick, setPick] = useState<[string | null, string | null]>([null, null]);
  const initialSince = value.kind === "custom" ? value.range.sinceIso : rangeSinceIso(value, now);
  const initialUntil =
    value.kind === "custom" ? value.range.untilIso : (rangeUntilIso(value, now) ?? new Date(now).toISOString());
  const [customSince, setCustomSince] = useState(() => isoToDateTimeLocal(initialSince));
  const [customUntil, setCustomUntil] = useState(() => isoToDateTimeLocal(initialUntil));
  const [customError, setCustomError] = useState("");
  const [isMobile, setIsMobile] = useState(() => window.matchMedia("(max-width: 48em)").matches);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const { zIndex } = useDialogLayer(dialogRef, onClose);
  const [desktopPos, setDesktopPos] = useState<{ top: number; left: number; width: number } | null>(null);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 48em)");
    const update = () => setIsMobile(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const triggerSelector = `button[aria-expanded][aria-label^="${ariaLabel}"]`;

  const updateDesktopPos = useCallback(() => {
    if (isMobile) return;
    const anchorParent = anchorRef.current?.parentElement;
    const triggerEl =
      anchorParent?.querySelector<HTMLElement>(triggerSelector) ??
      document.querySelector<HTMLElement>(`${triggerSelector}[aria-expanded="true"]`) ??
      anchorParent;
    if (!triggerEl) return;
    const rect = triggerEl.getBoundingClientRect();
    const width = Math.min(680, window.innerWidth - 24);
    const preferredLeft = rect.right - width;
    const left = Math.max(12, Math.min(preferredLeft, window.innerWidth - width - 12));
    const maxHeight = Math.min(640, window.innerHeight - 24);
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const top =
      spaceBelow >= 340 || spaceBelow >= rect.top - 12
        ? Math.max(12, Math.min(rect.bottom + 6, window.innerHeight - maxHeight - 12))
        : Math.max(12, rect.top - maxHeight - 6);
    setDesktopPos({ top, left, width });
  }, [isMobile, triggerSelector]);

  useLayoutEffect(() => {
    if (isMobile) return;
    updateDesktopPos();
    window.addEventListener("resize", updateDesktopPos);
    window.addEventListener("scroll", updateDesktopPos, true);
    return () => {
      window.removeEventListener("resize", updateDesktopPos);
      window.removeEventListener("scroll", updateDesktopPos, true);
    };
  }, [isMobile, updateDesktopPos]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest?.(triggerSelector)) return; // 触发按钮自身：交给 click toggle
      if (dialogRef.current && !dialogRef.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [onClose, triggerSelector]);

  // pick 完成后 [start, end] 归一 [since, until)。
  const applyPick = (start: number, end: number) => {
    const [sinceMs, untilMs] = start <= end ? [start, end] : [end, start];
    onChange({
      kind: "custom",
      range: {
        sinceIso: new Date(sinceMs).toISOString(),
        // until = end+1day（左闭右开：含 end 全天）；不设未来上界——end+1day ≤ 今天时等于日界预设的 until 语义。
        untilIso: new Date(untilMs + 86400_000).toISOString(),
      },
    });
    setPick([null, null]);
    onClose();
  };

  const applyCustom = () => {
    const sinceIso = dateTimeLocalToIso(customSince);
    const untilIso = dateTimeLocalToIso(customUntil);
    if (!sinceIso || !untilIso || Date.parse(sinceIso) >= Date.parse(untilIso)) {
      setCustomError("Enter a valid start and end time; the end must be later.");
      return;
    }
    if (Date.parse(untilIso) > Date.now()) {
      setCustomError("The end time cannot be in the future.");
      return;
    }
    onChange({ kind: "custom", range: { sinceIso, untilIso } });
    onClose();
  };

  const cls = "tc-btn min-h-[44px] sm:min-h-[32px] sm:h-[32px] px-3 text-sm";

  const dialogContent = (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      tabIndex={-1}
      style={
        isMobile
          ? { zIndex }
          : {
              zIndex,
              position: "fixed",
              top: desktopPos?.top ?? 64,
              left: desktopPos?.left ?? 12,
              width: desktopPos?.width ?? "min(680px, calc(100vw - 24px))",
            }
      }
      aria-label={ariaLabel}
      className={
        isMobile
          ? "flex max-h-[calc(100dvh-1rem)] w-full flex-col overflow-hidden rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] shadow-xl"
          : "flex max-h-[calc(100dvh-24px)] flex-col overflow-hidden rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] shadow-lg"
      }
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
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

        <div className="flex justify-center overflow-x-auto py-1">
          <DatePicker
            type="range"
            allowSingleDateInRange
            numberOfColumns={isMobile ? 1 : 2}
            date={cursorYmd}
            onDateChange={setCursorYmd}
            maxDate={todayYmd}
            getDayAriaLabel={(d) => d}
            previousLabel="上一月"
            nextLabel="下一月"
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
              applyPick(ymdToUtc8Midnight(start), ymdToUtc8Midnight(end));
            }}
          />
        </div>

        <div className="mt-3 grid grid-cols-1 items-end gap-3 border-t border-[var(--tc-border-divider)] pt-3 sm:grid-cols-[1fr_1fr_auto]">
          <label className="space-y-1 text-xs text-[var(--tc-muted)]">
            <span className="block">Start (UTC+8)</span>
            <input
              aria-label="Custom start time"
              className="tc-input min-h-[44px] w-full sm:h-[32px] sm:min-h-0"
              type="datetime-local"
              value={customSince}
              max={isoToDateTimeLocal(new Date().toISOString())}
              onChange={(event) => {
                setCustomSince(event.target.value);
                setCustomError("");
              }}
            />
          </label>
          <label className="space-y-1 text-xs text-[var(--tc-muted)]">
            <span className="block">End (UTC+8)</span>
            <input
              aria-label="Custom end time"
              className="tc-input min-h-[44px] w-full sm:h-[32px] sm:min-h-0"
              type="datetime-local"
              value={customUntil}
              max={isoToDateTimeLocal(new Date().toISOString())}
              onChange={(event) => {
                setCustomUntil(event.target.value);
                setCustomError("");
              }}
            />
          </label>
          <button
            type="button"
            className="tc-btn min-h-[44px] bg-[var(--tc-active)] sm:h-[32px] sm:min-h-0"
            onClick={applyCustom}
          >
            Apply custom range
          </button>
          {customError && (
            <p className="text-xs text-[var(--tc-neg)] sm:col-span-3" role="alert">
              {customError}
            </p>
          )}
        </div>
      </div>

      <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--tc-border-divider)] bg-[var(--tc-surface)] px-4 py-3">
        <span className="text-xs text-[var(--tc-text-muted)]">
          {pick[0] ? (pick[1] == null ? "Select end date" : "Range selected") : "Pick dates for a custom range"}
        </span>
        <div className="flex gap-2">
          <button type="button" className={cls} onClick={onClose}>
            Cancel
          </button>
          {pick[0] && (
            <button type="button" className={`${cls} bg-[var(--tc-active)]`} onClick={() => setPick([null, null])}>
              Reset
            </button>
          )}
        </div>
      </footer>
    </div>
  );

  const portalBody = isMobile ? (
    <div
      style={{ zIndex }}
      className="fixed inset-0 flex items-center justify-center bg-black/40 p-2"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {dialogContent}
    </div>
  ) : (
    dialogContent
  );

  return (
    <div>
      <span ref={anchorRef} className="hidden" aria-hidden="true" />
      {typeof document !== "undefined" ? createPortal(portalBody, document.body) : portalBody}
    </div>
  );
}
