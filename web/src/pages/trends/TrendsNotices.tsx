/**
 * @module web/src/pages/trends/TrendsNotices
 * Status banners for Trends: conversion availability, mixed currencies, and retention coverage truncation.
 */
import { useTranslation } from "react-i18next";
import { CONVERSION_METRICS_NOTICE } from "../../../../shared/report-capabilities";

/**
 * Props for {@link TrendsNotices}.
 */
export interface TrendsNoticesProps {
  conversionsAvailable: boolean;
  currencies?: string[];
  coverageTruncated?: boolean;
  coverageRetentionDays?: number;
}

/**
 * Renders non-blocking status notices above the Trends chart.
 */
export function TrendsNotices({
  conversionsAvailable,
  currencies,
  coverageTruncated,
  coverageRetentionDays,
}: TrendsNoticesProps) {
  const { t } = useTranslation();

  return (
    <>
      {!conversionsAvailable && (
        <p role="status" className="mt-4 text-sm text-[var(--tc-muted)]">
          {CONVERSION_METRICS_NOTICE}
        </p>
      )}
      {(currencies?.length ?? 0) > 1 && (
        <p role="status" data-testid="trends-currency-mixed" className="mt-2 text-xs text-[var(--tc-muted)]">
          {t("trends.currencyMixed", {
            currencies: currencies!.join(" / "),
            defaultValue: `Mixed currencies: ${currencies!.join(" / ")} (not converted; amounts are added in their original currencies)`,
          })}
        </p>
      )}
      {coverageTruncated && (
        <p role="status" data-testid="retention-truncated" className="mt-2 text-xs text-[var(--tc-muted)]">
          {t("report.retention.truncated", { retentionDays: coverageRetentionDays ?? 90 })}
        </p>
      )}
    </>
  );
}
