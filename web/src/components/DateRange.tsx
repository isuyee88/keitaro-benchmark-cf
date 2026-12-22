// DateRange.tsx —— 统一日期范围浮层（#1544 回归修复）。
// 能力面（不得再删，AGENTS §7.1）：
//   1. 快捷预设（RANGES：Today/Yesterday/…/All time，写 range=<key>，#47 语义）；
//   2. 按天区间选择（@mantine/dates DatePicker，UTC+8 日界，until = end+1 天 00:00）；
//   3. 精确时间范围（UTC+8 datetime-local 起止 + 非空 / start < end / 不允许未来校验，
//      错误 role="alert"；until 沿用左闭右开语义，直接写回 sinceIso/untilIso）。
//
// 布局/浮层（#1544 F-DASH-01）：
//   - Popover withinPortal：在 FilterDialog 的 Modal 滚动 body 内不被裁剪；
//   - 宽度 min(680px, calc(100vw - 24px))，<sm 单列日历，dropdown maxHeight + overflowY auto；
//   - 不再用隐藏 fixed 锚点 + `button[aria-label^=…]` 字符串选择器定位：触发按钮由调用方渲染，
//     本组件用紧邻锚点（或显式传入 triggerRef）取得真实按钮，交给 Floating UI 自动 flip/shift。
//
// 焦点/关闭契约：
//   - Popover trapFocus；任何关闭路径（预设 / 日选 / 精确时间 / Esc / 外点 / Cancel / 触发器点按）
//     都把焦点归还真触发按钮；外点关闭由本组件处理，触发器自身点击不当作外点（#119 双向 toggle）。
//   - 触发按钮补齐 aria-haspopup / aria-controls（缺失时补 aria-label）；关闭时还原，不影响调用方状态。
//   - Esc 由 useEscapeLayer 作为浮层栈顶独占；同时给焦点元素标记 Mantine 的
//     data-mantine-stop-propagation（Mantine ModalBase 的 window capture Esc 监听早于栈注册，
//     只有该标记能让它跳过，避免日期浮层按 Esc 误关外层 Filters/Modal）。
//
// 不新增手写 .tc-* 类与 `fixed inset-0`（design-gates 拦截），改用 Mantine 组件与既有令牌。
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Button, Group, Popover, SimpleGrid, Stack, Text, TextInput } from "@mantine/core";
import { DatePicker } from "@mantine/dates";
import "dayjs/locale/zh-cn";
import { useTranslation } from "react-i18next";

import { DialogDepth, popupZIndex, useEscapeLayer } from "../lib/dialog-layer";
import { dateTimeLocalToIso, isoToDateTimeLocal, TZ_OFFSET_MS } from "../lib/calendar";
import { RANGES, dayKeyRange, rangeLabel, startOfLocalDay, type RangeKey } from "../lib/report";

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

/** 精确时间输入的校验结果（纯函数，便于单测）。until 为左闭右开上界，直接作为 sinceIso/untilIso 写回。 */
export type CustomRangeValidation = { range: CustomRange; error: null } | { range: null; error: string };

/** Optional localized validation messages (component passes t(); defaults keep the English contract). */
export interface CustomRangeMessages {
  required?: string;
  invalid?: string;
  future?: string;
}

/**
 * 校验 UTC+8 datetime-local 起止：非空、格式合法、start < end、不允许未来（until > now）。
 * 错误文案与 #53 历史实现保持一致（e2e/UI 回归基线）。
 */
export function validateCustomRangeInputs(
  startLocal: string,
  endLocal: string,
  now = Date.now(),
  messages: CustomRangeMessages = {},
): CustomRangeValidation {
  if (!startLocal || !endLocal) {
    return { range: null, error: messages.required ?? "Enter both a start and end time." };
  }
  const sinceIso = dateTimeLocalToIso(startLocal);
  const untilIso = dateTimeLocalToIso(endLocal);
  if (!sinceIso || !untilIso || Date.parse(sinceIso) >= Date.parse(untilIso)) {
    return { range: null, error: messages.invalid ?? "Enter a valid start and end time; the end must be later." };
  }
  if (Date.parse(untilIso) > now) {
    return { range: null, error: messages.future ?? "The end time cannot be in the future." };
  }
  return { range: { sinceIso, untilIso }, error: null };
}

/** 找浮层的真实触发按钮：显式 triggerRef 优先；否则用紧随其后的兄弟按钮（所有调用方均为 button + 浮层同一 relative 容器）。 */
function resolveTrigger(anchor: HTMLElement | null, triggerRef?: RefObject<HTMLElement | null>): HTMLElement | null {
  if (triggerRef?.current) return triggerRef.current;
  if (!anchor) return null;
  const previous = anchor.previousElementSibling;
  if (
    previous instanceof HTMLElement &&
    (previous.tagName === "BUTTON" || previous.getAttribute("role") === "button")
  ) {
    return previous;
  }
  // 兜底：同一 relative 容器里带 aria-expanded 的按钮（不含 aria-label/文案匹配，避免 i18n 与动态文案脆弱）。
  return (
    anchor.parentElement?.querySelector<HTMLElement>('button[aria-expanded], [role="button"][aria-expanded]') ?? null
  );
}

export default function DateRange({
  value,
  onChange,
  onClose,
  ariaLabel,
  triggerRef,
}: {
  value: DateRangeValue;
  onChange: (v: DateRangeValue) => void;
  onClose: () => void;
  ariaLabel?: string;
  /** 可选的真实触发按钮引用；缺省时按结构兄弟节点解析（调用方无需改接口）。 */
  triggerRef?: RefObject<HTMLElement | null>;
}) {
  const { t, i18n } = useTranslation();
  const calendarLocale = (i18n.resolvedLanguage || i18n.language || "en").toLowerCase().startsWith("zh")
    ? "zh-cn"
    : "en";
  const resolvedAriaLabel = ariaLabel ?? t("common.dateRange", { defaultValue: "Date range" });
  const depth = useContext(DialogDepth);
  // 页面级用 --z-popover；位于 Modal 内时用 --z-modal-popover 叠加所在深度，始终高于该 Modal。
  const zIndex = popupZIndex(depth);
  const rawId = useId();
  const baseId = `date-range-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const dropdownId = `${baseId}-dropdown`;

  const [now] = useState(() => Date.now());
  const todayYmd = new Date(startOfLocalDay(now) + TZ_OFFSET_MS).toISOString().slice(0, 10);
  const [pick, setPick] = useState<[string | null, string | null]>(() => {
    if (value.kind !== "custom") return [null, null];
    const sinceMs = Date.parse(value.range.sinceIso);
    const untilMs = Date.parse(value.range.untilIso);
    if (!Number.isFinite(sinceMs) || !Number.isFinite(untilMs)) return [null, null];
    const startYmd = new Date(sinceMs + TZ_OFFSET_MS).toISOString().slice(0, 10);
    const endYmd = new Date(Math.max(sinceMs, untilMs - 1) + TZ_OFFSET_MS).toISOString().slice(0, 10);
    return [startYmd, endYmd];
  });
  // 日历显示月份：默认当月；已是 custom 时落在区间起点所在月（重开可继续调整）。
  const [cursorYmd, setCursorYmd] = useState(() => {
    const base = value.kind === "custom" ? Date.parse(value.range.sinceIso) : startOfLocalDay(now);
    const anchor = Number.isFinite(base) ? base : now;
    return `${new Date(anchor + TZ_OFFSET_MS).toISOString().slice(0, 7)}-01`;
  });
  const initialSinceIso = value.kind === "custom" ? value.range.sinceIso : rangeSinceIso(value, now);
  const rawInitialUntilIso =
    value.kind === "custom" ? value.range.untilIso : (rangeUntilIso(value, now) ?? new Date(now).toISOString());
  const parsedInitialUntil = Date.parse(rawInitialUntilIso);
  const initialUntilIso =
    Number.isFinite(parsedInitialUntil) && parsedInitialUntil > now ? new Date(now).toISOString() : rawInitialUntilIso;
  const [customSince, setCustomSince] = useState(() => isoToDateTimeLocal(initialSinceIso));
  const [customUntil, setCustomUntil] = useState(() => {
    const parsed = Date.parse(initialUntilIso);
    const clampedIso = Number.isFinite(parsed) ? new Date(Math.min(parsed, now)).toISOString() : initialUntilIso;
    return isoToDateTimeLocal(clampedIso);
  });
  const [customError, setCustomError] = useState("");
  const maxDateTimeLocal = isoToDateTimeLocal(new Date().toISOString());

  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 48em)").matches
      : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(max-width: 48em)");
    const update = () => setIsNarrow(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const anchorRef = useRef<HTMLSpanElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const triggerElRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Esc 与浮层栈协调：本层若为栈顶则独占关闭（不惊动外层 Filters/Modal）。
  useEscapeLayer(onClose);

  // 触发契约：定位锚点/显式 triggerRef → 真实按钮；补齐 aria 关系；卸载时还原并归还焦点。
  useLayoutEffect(() => {
    const trigger = resolveTrigger(anchorRef.current, triggerRef);
    triggerElRef.current = trigger;
    if (!trigger) return;
    const saved = {
      hasPopup: trigger.hasAttribute("aria-haspopup"),
      popup: trigger.getAttribute("aria-haspopup"),
      label: trigger.getAttribute("aria-label"),
      controls: trigger.getAttribute("aria-controls"),
      stopPropagation: trigger.getAttribute("data-mantine-stop-propagation"),
    };
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-controls", dropdownId);
    if (saved.label == null) trigger.setAttribute("aria-label", resolvedAriaLabel);
    // Mantine ModalBase 的 window capture Esc 监听注册早于本层：标记后它才会跳过（见文件头注释）。
    trigger.setAttribute("data-mantine-stop-propagation", "true");
    return () => {
      if (trigger.isConnected) {
        if (saved.hasPopup && saved.popup != null) trigger.setAttribute("aria-haspopup", saved.popup);
        else trigger.removeAttribute("aria-haspopup");
        if (saved.label == null) trigger.removeAttribute("aria-label");
        if (saved.controls != null) trigger.setAttribute("aria-controls", saved.controls);
        else trigger.removeAttribute("aria-controls");
        if (saved.stopPropagation == null) trigger.removeAttribute("data-mantine-stop-propagation");
        else trigger.setAttribute("data-mantine-stop-propagation", saved.stopPropagation);
        // 所有关闭路径（预设/自定义、Esc、外点、Cancel、触发器点按）焦点都回触发按钮。
        // 放到宏任务里：外点 mousedown 的默认动作会在事件结束后把焦点移到 body，
        // 同步 focus 会被随后的默认动作覆盖（e2e overlay-contract 外点/焦点契约）。
        window.setTimeout(() => {
          if (trigger.isConnected) trigger.focus({ preventScroll: true });
        }, 0);
      }
    };
    // dropdownId/resolvedAriaLabel 在挂载期内稳定；不把 onClose 放进依赖，避免父级重渲染导致的提前清理/抢焦点。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedAriaLabel, dropdownId]);

  // 外点关闭：排除真实触发按钮与下拉本身（否则 mousedown 先关、click 再开，触发按钮永远关不掉，#119）。
  useEffect(() => {
    const handler = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (dropdownRef.current?.contains(target)) return;
      if (triggerElRef.current?.contains(target)) return;
      onCloseRef.current();
    };
    document.addEventListener("mousedown", handler, true);
    document.addEventListener("touchstart", handler, true);
    return () => {
      document.removeEventListener("mousedown", handler, true);
      document.removeEventListener("touchstart", handler, true);
    };
  }, []);

  // Mantine ModalBase 的 Esc 监听检查 event.target 的 data-mantine-stop-propagation；
  // 焦点在浮动下拉内（含键盘/输入框/日期单元格）时给当前焦点元素打标记，让外层 Modal 跳过。
  useEffect(() => {
    const mark = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof Element && dropdownRef.current?.contains(target)) {
        target.setAttribute("data-mantine-stop-propagation", "true");
      }
    };
    document.addEventListener("focusin", mark);
    return () => document.removeEventListener("focusin", mark);
  }, []);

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

  const applyCustom = () => {
    const result = validateCustomRangeInputs(customSince, customUntil, Date.now(), {
      required: t("dateRange.errorRequired", { defaultValue: "Enter both a start and end time." }),
      invalid: t("dateRange.errorOrder", {
        defaultValue: "Enter a valid start and end time; the end must be later.",
      }),
      future: t("dateRange.errorFuture", { defaultValue: "The end time cannot be in the future." }),
    });
    if (!result.range) {
      setCustomError(result.error);
      return;
    }
    setCustomError("");
    onChange({ kind: "custom", range: result.range });
    onClose();
  };

  return (
    <Popover
      opened
      onChange={onClose}
      onClose={onClose}
      id={baseId}
      width="min(680px, calc(100vw - 24px))"
      position="bottom-end"
      withinPortal
      trapFocus
      returnFocus
      closeOnClickOutside={false}
      closeOnEscape={false}
      middlewares={{ flip: true, shift: { padding: 8 }, size: { padding: 8 } }}
      shadow="lg"
      zIndex={zIndex}
      withRoles={false}
    >
      <Popover.Target>
        {/* 贴合触发按钮/所在 relative 容器的不可见定位锚；aria-hidden 不进无障碍树（真实触发按钮才是 a11y 锚点）。 */}
        <span
          ref={anchorRef}
          aria-hidden
          tabIndex={-1}
          style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", pointerEvents: "none" }}
        />
      </Popover.Target>
      {/* role="dialog" + aria-label：保持 e2e 锚点（getByRole("dialog", { name: ariaLabel })）。 */}
      <Popover.Dropdown
        ref={dropdownRef}
        role="dialog"
        aria-label={resolvedAriaLabel}
        data-mantine-stop-propagation="true"
        style={{ maxHeight: "calc(100dvh - 24px)", overflowY: "auto", overscrollBehavior: "contain" }}
      >
        <Stack gap="xs" p="xs">
          {/* 快捷预设（立即应用 + 关闭，接口与 #47 语义不变）。 */}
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
                {rangeLabel(r.key, r.label)}
              </Button>
            ))}
          </Group>
          {/* 按天区间（UTC+8 日界）：Mantine 键盘可达日历；<sm 单列避免窄屏溢出。 */}
          <DatePicker
            type="range"
            locale={calendarLocale}
            allowSingleDateInRange
            size={isNarrow ? "md" : "sm"}
            styles={
              isNarrow
                ? {
                    day: { minWidth: 44, minHeight: 44, width: 44, height: 44 },
                    calendarHeaderControl: { minWidth: 44, minHeight: 44 },
                    calendarHeaderLevel: { minHeight: 44 },
                    monthsListControl: { minHeight: 44 },
                    yearsListControl: { minHeight: 44 },
                  }
                : undefined
            }
            numberOfColumns={isNarrow ? 1 : 2}
            date={cursorYmd}
            onDateChange={setCursorYmd}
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
            previousLabel={t("dateRange.previousMonth", { defaultValue: "Previous month" })}
            nextLabel={t("dateRange.nextMonth", { defaultValue: "Next month" })}
            aria-label={resolvedAriaLabel}
          />
          {/* 精确时间范围（#1544 恢复）：UTC+8 datetime-local，非空/先后/未来校验，错误 role="alert"。 */}
          <Stack gap={4}>
            <Text size="xs" style={{ color: "var(--tc-text)" }}>
              {t("common.customRangeHint", { defaultValue: "Custom range (UTC+8, end exclusive)" })}
            </Text>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
              <TextInput
                size="sm"
                type="datetime-local"
                label={t("common.startTimeUtc8", { defaultValue: "Start (UTC+8)" })}
                aria-label={t("common.customStartTime", { defaultValue: "Custom start time" })}
                value={customSince}
                max={maxDateTimeLocal}
                onChange={(event) => {
                  setCustomSince(event.currentTarget.value);
                  setCustomError("");
                }}
              />
              <TextInput
                size="sm"
                type="datetime-local"
                label={t("common.endTimeUtc8", { defaultValue: "End (UTC+8)" })}
                aria-label={t("common.customEndTime", { defaultValue: "Custom end time" })}
                value={customUntil}
                max={maxDateTimeLocal}
                onChange={(event) => {
                  setCustomUntil(event.currentTarget.value);
                  setCustomError("");
                }}
              />
            </SimpleGrid>
            {customError ? (
              <Text size="xs" role="alert" style={{ color: "var(--tc-neg)" }}>
                {customError}
              </Text>
            ) : null}
          </Stack>
          {/* Cancel 必须是弹层内最后一个可聚焦元素：Modal/浮层 Tab 循环从末尾回到首个预设（overlay-contract）。 */}
          <Group justify="space-between" align="center" wrap="wrap" gap="xs">
            <Text size="xs" style={{ color: "var(--tc-text-muted)" }}>
              {pick[0]
                ? pick[1] == null
                  ? t("dateRange.selectEnd", { defaultValue: "Select end date" })
                  : t("dateRange.rangeSelected", { defaultValue: "Range selected" })
                : t("dateRange.pickDates", { defaultValue: "Pick dates for a custom range" })}
            </Text>
            <Group gap="xs">
              <Button size="sm" variant="action-primary" onClick={applyCustom}>
                {t("common.applyCustomRange", { defaultValue: "Apply custom range" })}
              </Button>
              <Button size="sm" variant="default" onClick={onClose}>
                {t("common.cancel", { defaultValue: "Cancel" })}
              </Button>
            </Group>
          </Group>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
