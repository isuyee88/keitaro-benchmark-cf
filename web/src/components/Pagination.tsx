import { Icon } from "./icons";
import { L } from "../lib/ui-label";
import { useTranslation } from "react-i18next";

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
  exportLabel = "Export",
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
  exportLabel?: string;
}) {
  // #474：订阅语言变更，Export 等文案随切换更新。
  useTranslation();
  const rangeText = total != null ? (total === 0 ? "" : `${from} - ${to} of ${total}`) : to > 0 ? `${from}–${to}` : "";
  return (
    <div className="mt-3 flex min-h-[36.8px] flex-wrap items-center gap-y-2" data-testid="pagination">
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label={L("上一页")}
          className="tc-btn tc-icon-btn"
          disabled={!hasPrev}
          onClick={onPrev}
        >
          <Icon name="chevron" width={14} height={14} className="rotate-180" />
        </button>
        <button
          type="button"
          aria-label={L("下一页")}
          className="tc-btn tc-icon-btn"
          disabled={!hasNext}
          onClick={onNext}
        >
          <Icon name="chevron" width={14} height={14} />
        </button>
        <select
          aria-label={L("每页条数")}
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
        {L(exportLabel)}
      </button>
    </div>
  );
}
