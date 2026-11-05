import { Icon } from "./icons";

export default function Pagination({
  pageSize,
  pageSizeOptions = [25, 100],
  onPageSize,
  from,
  to,
  total,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onExport,
  exportDisabled,
}: {
  pageSize: number;
  pageSizeOptions?: number[];
  onPageSize: (n: number) => void;
  from: number;
  to: number;
  /** 参考格式 "x - y of z" 需要总数；游标分页未知总数时省略。 */
  total?: number;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onExport: () => void;
  exportDisabled?: boolean;
}) {
  const rangeText =
    total != null
      ? total === 0
        ? ""
        : `${from} - ${to} of ${total}`
      : to > 0
        ? `${from}–${to}`
        : "";
  return (
    <div className="mt-3 flex h-[36.8px] items-center" data-testid="pagination">
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label="上一页"
          className="tc-btn tc-icon-btn"
          disabled={!hasPrev}
          onClick={onPrev}
        >
          <Icon name="chevron" width={14} height={14} className="rotate-180" />
        </button>
        <button
          type="button"
          aria-label="下一页"
          className="tc-btn tc-icon-btn"
          disabled={!hasNext}
          onClick={onNext}
        >
          <Icon name="chevron" width={14} height={14} />
        </button>
        <select
          aria-label="每页条数"
          className="tc-select w-[100px]"
          value={pageSize}
          onChange={(e) => onPageSize(Number(e.target.value))}
        >
          {pageSizeOptions.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <span className="ml-2 text-xs text-[var(--tc-muted)]" data-testid="page-range">
          {rangeText}
        </span>
      </div>
      <button
        type="button"
        onClick={onExport}
        disabled={exportDisabled}
        className="tc-btn ml-auto gap-2"
        data-testid="export"
      >
        Export
        <span aria-hidden="true" className="text-[10px] text-[var(--tc-muted)]">
          ▾
        </span>
      </button>
    </div>
  );
}
