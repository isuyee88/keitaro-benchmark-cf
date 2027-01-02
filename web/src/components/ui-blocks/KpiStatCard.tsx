/**
 * @module web/src/components/ui-blocks/KpiStatCard
 * Issue #1641 Step 2: reusable Mantine 9 Stats card for Dashboard KPIs, Web Vitals and trend
 * summaries. Handles null/NaN fallbacks, delta polarity, status badges, hints and a sparkline slot.
 */
import type { ReactNode } from "react";
import { Badge, Group, Progress, Stack, Text } from "@mantine/core";
import { buildMonotonePath } from "../../lib/chart-model";
import { evaluateKpiDelta, formatKpiStatValue, type MetricTrendPolarity } from "./kpiStat";

/** Semantic tone for delta text, value text and status badges. */
export type KpiTone = "positive" | "negative" | "warning" | "neutral";

const TONE_TEXT_CLASS: Record<KpiTone, string> = {
  positive: "text-[var(--tc-pos)]",
  negative: "text-[var(--tc-neg)]",
  warning: "text-[var(--tc-warning-text)]",
  neutral: "text-[var(--tc-muted)]",
};

const TONE_BADGE_COLOR: Record<KpiTone, string> = {
  positive: "green",
  negative: "red",
  warning: "yellow",
  neutral: "gray",
};

/** Optional status badge rendered next to the label (e.g. CWV grade). */
export interface KpiStatBadge {
  label: string;
  tone?: KpiTone;
}

/** Props for {@link KpiStatCard}. */
export interface KpiStatCardProps {
  label: string;
  value: number | string | null | undefined;
  unit?: string;
  decimals?: number;
  fallback?: string;
  /** Preformatted delta text (e.g. "▲ 25%"); takes precedence over `deltaPercent`. */
  deltaText?: string | null;
  deltaPercent?: number | null;
  polarity?: MetricTrendPolarity;
  /** Explicit tone override for preformatted deltas; defaults to neutral. */
  deltaTone?: KpiTone;
  /** Optional tone for the main value (e.g. CWV grade colour). */
  valueTone?: KpiTone;
  /** Optional text-colour class override for the value (e.g. `rumGradeClass(grade)`). */
  valueClassName?: string;
  badge?: KpiStatBadge | null;
  hint?: string;
  title?: string;
  /** Keeps the Dashboard series colour bar at the top edge of the tile. */
  accentColor?: string;
  /** Optional inline trend sparkline values rendered below the metric value. */
  sparklineData?: readonly number[];
  testId?: string;
  valueTestId?: string;
  deltaTestId?: string;
  className?: string;
  /** `compact` preserves the existing Dashboard KPI tile geometry; `default` is a card. */
  size?: "compact" | "default";
  progress?: { value: number; label?: string } | null;
  /** Optional sparkline or other small visual slot. */
  children?: ReactNode;
}

function outcomeTone(isPositiveOutcome: boolean | null): KpiTone {
  if (isPositiveOutcome === true) return "positive";
  if (isPositiveOutcome === false) return "negative";
  return "neutral";
}

function progressToneColor(tone: KpiTone, polarity: MetricTrendPolarity): string {
  if (tone === "positive") return "var(--tc-pos)";
  if (tone === "negative") return "var(--tc-neg)";
  if (tone === "warning") return "var(--tc-warning-text)";
  if (polarity === "lower-better") return "var(--tc-accent)";
  return "var(--tc-primary)";
}

function KpiSparkline({ data, color }: { data?: readonly number[]; color?: string }) {
  if (!data || data.length < 2) return null;
  const finite = data.filter((v) => Number.isFinite(v));
  if (finite.length < 2) return null;
  const min = Math.min(...finite);
  const max = Math.max(...finite);
  const span = max - min;
  const width = 96;
  const height = 18;
  const pad = 2;
  const coords = finite.map((val, idx) => ({
    x: pad + (idx / (finite.length - 1)) * (width - pad * 2),
    y: span === 0 ? height / 2 : height - pad - ((val - min) / span) * (height - pad * 2),
  }));
  const d = buildMonotonePath(coords);
  const stroke = color ?? "var(--tc-primary)";
  return (
    <svg
      aria-hidden="true"
      data-testid="kpi-sparkline"
      viewBox={`0 0 ${width} ${height}`}
      className="mt-1 h-[18px] w-[96px] overflow-visible opacity-85"
    >
      <path d={d} fill="none" stroke={stroke} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const COMPACT_ROOT_CLASS =
  "relative flex min-h-[56px] min-w-[136px] flex-1 flex-col items-center justify-center overflow-hidden rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] px-2.5 py-1.5 text-[var(--tc-text)]";
const CARD_ROOT_CLASS =
  "relative flex min-h-[96px] min-w-0 flex-1 flex-col justify-between overflow-hidden rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-3 text-[var(--tc-text)]";

function CompactBody({
  label,
  formattedValue,
  shownDelta,
  tone,
  valueTone,
  valueTestId,
  deltaTestId,
  sparklineData,
  sparklineColor,
}: {
  label: string;
  formattedValue: string;
  shownDelta: string | null;
  tone: KpiTone;
  valueTone?: KpiTone;
  valueTestId?: string;
  deltaTestId?: string;
  sparklineData?: readonly number[];
  sparklineColor?: string;
}) {
  const valueClass = valueTone ? TONE_TEXT_CLASS[valueTone] : "text-[var(--tc-text)]";
  return (
    <>
      <span className="text-center text-[13px] leading-[18px] text-[var(--tc-muted)]">{label}</span>
      <span
        data-testid={valueTestId}
        className={`mt-0.5 text-center text-[18px] font-semibold leading-[20px] tabular-nums ${valueClass}`}
      >
        {formattedValue}
      </span>
      {shownDelta ? (
        <span
          data-testid={deltaTestId}
          className={`mt-0.5 text-center text-xs leading-4 tabular-nums ${TONE_TEXT_CLASS[tone]}`}
        >
          {shownDelta}
        </span>
      ) : null}
      <KpiSparkline data={sparklineData} color={sparklineColor} />
    </>
  );
}

function CardHeader({ label, badge }: { label: string; badge?: KpiStatBadge | null }) {
  return (
    <Group justify="space-between" align="flex-start" gap="xs" wrap="wrap" className="min-w-0">
      <Text component="span" size="sm" className="min-w-0 text-[var(--tc-muted)] [overflow-wrap:anywhere]">
        {label}
      </Text>
      {badge ? (
        <Badge
          size="xs"
          radius="sm"
          variant="light"
          color={TONE_BADGE_COLOR[badge.tone ?? "neutral"]}
          className="shrink-0"
        >
          {badge.label}
        </Badge>
      ) : null}
    </Group>
  );
}

function CardValue({
  formattedValue,
  shownDelta,
  tone,
  valueTone,
  valueClassName,
  valueTestId,
  deltaTestId,
}: {
  formattedValue: string;
  shownDelta: string | null;
  tone: KpiTone;
  valueTone?: KpiTone;
  valueClassName?: string;
  valueTestId?: string;
  deltaTestId?: string;
}) {
  const valueClass = valueClassName ?? (valueTone ? TONE_TEXT_CLASS[valueTone] : "text-[var(--tc-text)]");
  return (
    <Group align="baseline" gap="xs" wrap="wrap" className="min-w-0">
      <Text
        component="span"
        data-testid={valueTestId}
        fw={600}
        className={`min-w-0 text-[22px] leading-[28px] tabular-nums [overflow-wrap:anywhere] ${valueClass}`}
      >
        {formattedValue}
      </Text>
      {shownDelta ? (
        <Text component="span" size="xs" data-testid={deltaTestId} className={`tabular-nums ${TONE_TEXT_CLASS[tone]}`}>
          {shownDelta}
        </Text>
      ) : null}
    </Group>
  );
}

function CardBody({
  label,
  formattedValue,
  shownDelta,
  tone,
  polarity,
  valueTone,
  valueClassName,
  badge,
  hint,
  progress,
  valueTestId,
  deltaTestId,
  sparklineData,
  sparklineColor,
  children,
}: {
  label: string;
  formattedValue: string;
  shownDelta: string | null;
  tone: KpiTone;
  polarity: MetricTrendPolarity;
  valueTone?: KpiTone;
  valueClassName?: string;
  badge?: KpiStatBadge | null;
  hint?: string;
  progress?: { value: number; label?: string } | null;
  valueTestId?: string;
  deltaTestId?: string;
  sparklineData?: readonly number[];
  sparklineColor?: string;
  children?: ReactNode;
}) {
  const clampedProgress = progress ? Math.max(0, Math.min(100, progress.value)) : null;
  return (
    <Stack gap="xs" className="min-w-0">
      <CardHeader label={label} badge={badge} />
      <CardValue
        formattedValue={formattedValue}
        shownDelta={shownDelta}
        tone={tone}
        valueTone={valueTone}
        valueClassName={valueClassName}
        valueTestId={valueTestId}
        deltaTestId={deltaTestId}
      />
      <KpiSparkline data={sparklineData} color={sparklineColor} />
      {clampedProgress !== null && progress ? (
        <div className="space-y-1">
          {progress.label ? (
            <Group justify="space-between" gap="xs">
              <Text component="span" size="xs" className="text-[var(--tc-muted)]">
                {progress.label}
              </Text>
              <Text component="span" size="xs" className="tabular-nums text-[var(--tc-muted)]">
                {Math.round(clampedProgress)}%
              </Text>
            </Group>
          ) : null}
          <Progress
            value={clampedProgress}
            size="xs"
            aria-label={progress.label ?? label}
            styles={{ section: { backgroundColor: progressToneColor(valueTone ?? tone, polarity) } }}
          />
        </div>
      ) : null}
      {hint ? (
        <Text component="span" size="xs" className="min-w-0 text-[var(--tc-muted)] [overflow-wrap:anywhere]">
          {hint}
        </Text>
      ) : null}
      {children}
    </Stack>
  );
}

/**
 * Renders one KPI/Stats tile. `compact` keeps an `<article>` root so Dashboard e2e contracts
 * (`dashboard-kpis > article` count, geometry and testids) remain intact.
 */
export function KpiStatCard({
  label,
  value,
  unit,
  decimals,
  fallback = "—",
  deltaText,
  deltaPercent,
  polarity = "higher-better",
  deltaTone,
  valueTone,
  valueClassName,
  badge,
  hint,
  title,
  accentColor,
  sparklineData,
  testId,
  valueTestId,
  deltaTestId,
  className,
  size = "default",
  progress,
  children,
}: KpiStatCardProps) {
  const compact = size === "compact";
  const formattedValue = formatKpiStatValue(value, { unit, decimals, fallback });
  const evaluated = deltaText === undefined ? evaluateKpiDelta(deltaPercent, polarity) : null;
  const shownDelta = deltaText ?? evaluated?.deltaText ?? null;
  const tone = deltaTone ?? (evaluated ? outcomeTone(evaluated.isPositiveOutcome) : "neutral");
  const rootClass = `${compact ? COMPACT_ROOT_CLASS : CARD_ROOT_CLASS} ${className ?? ""}`.trim();
  const sparklineColor =
    valueTone === "positive"
      ? "var(--tc-pos)"
      : valueTone === "negative"
        ? "var(--tc-neg)"
        : accentColor;

  return (
    <article data-testid={testId} data-polarity={polarity} data-outcome={tone} title={title} className={rootClass}>
      {accentColor ? (
        <span
          aria-hidden="true"
          className="absolute inset-x-0 top-0 h-[3px]"
          style={{ backgroundColor: accentColor }}
        />
      ) : null}
      {compact ? (
        <CompactBody
          label={label}
          formattedValue={formattedValue}
          shownDelta={shownDelta}
          tone={tone}
          valueTone={valueTone}
          valueTestId={valueTestId}
          deltaTestId={deltaTestId}
          sparklineData={sparklineData}
          sparklineColor={sparklineColor}
        />
      ) : (
        <CardBody
          label={label}
          formattedValue={formattedValue}
          shownDelta={shownDelta}
          tone={tone}
          polarity={polarity}
          valueTone={valueTone}
          valueClassName={valueClassName}
          badge={badge}
          hint={hint}
          progress={progress}
          valueTestId={valueTestId}
          deltaTestId={deltaTestId}
          sparklineData={sparklineData}
          sparklineColor={sparklineColor}
        >
          {children}
        </CardBody>
      )}
    </article>
  );
}
