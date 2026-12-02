import React, { type ReactNode } from "react";

export interface MetricCellProps {
  /** Numeric value used to derive the pos/neg tone. */
  value?: number | null;
  children?: ReactNode;
  className?: string;
}

/**
 * Standard renderer for a metric column (#676): applies the repo-wide `tc-pos`/`tc-neg` tone
 * (positive/negative) to its children. Mirrors the old ad-hoc logic in MantineEntityList so text,
 * CSV and cell rendering agree on tone.
 */
export default function MetricCell({ value, children, className }: MetricCellProps) {
  const tone = value == null || value === 0 ? "" : value > 0 ? "tc-pos" : "tc-neg";
  const cls = [tone, className].filter(Boolean).join(" ") || undefined;
  return <span className={cls}>{children}</span>;
}
