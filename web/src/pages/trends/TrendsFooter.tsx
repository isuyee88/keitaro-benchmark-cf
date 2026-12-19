/**
 * @module web/src/pages/trends/TrendsFooter
 * Pagination, CSV export status notice, and sampling disclosure footer for the Trends report.
 */
import { useTranslation } from "react-i18next";
import MantinePager from "../../components/MantinePager";
import type { Bucket, Dim } from "../../lib/report";
import type { TrendRow } from "./constants";
import { exportTrendsCsv, type ShownTrendMetric, type TrendLabels } from "./trendsHelpers";

/** Props for {@link TrendsFooter}. */
export interface TrendsFooterProps {
  /** Current page size. */
  pageSize: number;
  /** Callback when page size changes. */
  onPageSize: (n: number) => void;
  /** Zero-based clamped page index. */
  safePage: number;
  /** Raw zero-based page index for prev/next deltas. */
  page: number;
  /** Callback to update zero-based page index. */
  onChangePage: (next: number) => void;
  /** Report rows. */
  data: TrendRow[];
  /** Whether a fetch is currently in flight. */
  isFetching: boolean;
  /** Active query error, if any. */
  error: unknown;
  /** Export status notice text. */
  exportNote: string | null;
  /** Callback to set export status notice. */
  onExportNote: (note: string | null) => void;
  /** Active grouping dimension, if any. */
  groupDim: Dim | null;
  /** Active segment key. */
  segmentKey: string;
  /** Active time bucket. */
  bucket: Bucket;
  /** Dimension value labels map. */
  labels: TrendLabels;
  /** Visible metric columns. */
  shown: ShownTrendMetric[];
  /** Full grid column order. */
  gridOrder: string[];
  /** Visible column keys. */
  visibleKeys: string[];
}

/**
 * Renders export status notice, MantinePager with CSV export, and sampling disclosure.
 */
export function TrendsFooter(props: TrendsFooterProps) {
  const { t } = useTranslation();
  const {
    pageSize,
    onPageSize,
    safePage,
    page,
    onChangePage,
    data,
    isFetching,
    error,
    exportNote,
    onExportNote,
    groupDim,
    segmentKey,
    bucket,
    labels,
    shown,
    gridOrder,
    visibleKeys,
  } = props;

  return (
    <>
      {exportNote && (
        <p role="status" data-testid="export-note" className="mt-3 text-sm">
          {exportNote}
        </p>
      )}
      <MantinePager
        pageSize={pageSize}
        onPageSize={onPageSize}
        from={data.length === 0 ? 0 : safePage * pageSize + 1}
        to={Math.min(data.length, (safePage + 1) * pageSize)}
        total={data.length}
        hasPrev={safePage > 0}
        hasNext={(safePage + 1) * pageSize < data.length}
        onPrev={() => onChangePage(page - 1)}
        onNext={() => onChangePage(page + 1)}
        page={safePage + 1}
        onPage={(next) => changePageHelper(onChangePage, next)}
        onExport={() =>
          exportTrendsCsv({
            groupDim,
            segmentKey,
            bucket,
            labels,
            shown,
            gridOrder,
            visibleKeys,
            data,
            onNotice: onExportNote,
          })
        }
        exportDisabled={data.length === 0 || isFetching || Boolean(error)}
      />
      <p className="mt-3 text-xs text-[var(--tc-muted)]" data-testid="sampling-disclosure">
        {t("report.sampling.notice")}
      </p>
    </>
  );
}

function changePageHelper(onChangePage: (next: number) => void, next: number) {
  onChangePage(next - 1);
}
