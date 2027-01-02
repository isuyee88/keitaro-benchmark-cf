import { useId } from "react";
import { buildSparklineGeometry } from "../lib/sparkline";

export interface KpiSparklineProps {
  values: readonly number[];
  color: string;
  testId?: string;
}

/**
 * Zero-dependency decorative SVG sparkline for Dashboard KPI tiles (#1956 PR-4).
 * Automatically hides when fewer than 2 finite data points exist.
 */
export function KpiSparkline({ values, color, testId }: KpiSparklineProps) {
  const gradId = useId();
  const geo = buildSparklineGeometry(values, 88, 18, 2);
  if (!geo) return null;

  return (
    <svg
      data-testid={testId}
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 88 18"
      className="mt-1 h-[18px] w-[88px] max-w-full overflow-visible"
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.24" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={geo.areaPath} fill={`url(#${gradId})`} />
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={geo.polyline}
      />
      <circle cx={geo.lastX} cy={geo.lastY} r="2" fill={color} />
    </svg>
  );
}
