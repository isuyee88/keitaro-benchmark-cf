// Pagination.tsx —— 对象线统一分页控件（#539：页码/首末页/总页数/跳页/键盘/窄屏换行）。
// URL 与内部 page 保持 0-based（page=0 首屏、URL 省略）；本控件接收/回调 1-based 页码。
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./icons";
import { L } from "../lib/ui-label";
import { pageItems, parseJumpPage, type PageItem } from "../lib/pagination";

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
  page,
  pageCount,
  onPage,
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
  /** 1-based 当前页（0-based URL page + 1）；省略时（游标分页）不渲染页码/跳页。 */
  page?: number;
  /** 1-based 总页数（受服务器 offset 预算截断）。 */
  pageCount?: number;
  /** 1-based 目标页。 */
  onPage?: (page: number) => void;
}) {
  // #474：订阅语言变更，Export 等文案随切换更新。
  useTranslation();
  const rangeText = total != null ? (total === 0 ? "" : `${from} - ${to} of ${total}`) : to > 0 ? `${from}–${to}` : "";
  const pages =
    pageCount != null
      ? Math.max(0, Math.floor(pageCount))
      : total != null
        ? Math.max(0, Math.ceil(total / pageSize))
        : 0;
  const current = Math.min(Math.max(1, Math.floor(page ?? 1)), Math.max(1, pages));
  const numbered = onPage != null && pages > 0;
  const items: PageItem[] = numbered ? pageItems(current, pages) : [];
  const [jumpValue, setJumpValue] = useState("");

  // 跳页输入：Enter 跳到解析后的页；Home/End 直接去首页/末页。
  const jump = (raw: string) => {
    if (!onPage) return;
    const next = parseJumpPage(raw, pages);
    if (next == null) return;
    onPage(next);
    setJumpValue("");
  };
  const onJumpKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!onPage) return;
    if (e.key === "Enter") {
      e.preventDefault();
      jump(e.currentTarget.value);
    } else if (e.key === "Home") {
      e.preventDefault();
      onPage(1);
      setJumpValue("");
    } else if (e.key === "End") {
      e.preventDefault();
      onPage(pages);
      setJumpValue("");
    }
  };

  return (
    <div className="mt-3 flex min-h-[36.8px] flex-wrap items-center gap-y-2" data-testid="pagination">
      <div className="flex flex-wrap items-center gap-1">
        {numbered && (
          <button
            type="button"
            aria-label={L("First page")}
            data-testid="page-first"
            className="tc-btn tc-icon-btn"
            disabled={current <= 1}
            onClick={() => onPage?.(1)}
          >
            «
          </button>
        )}
        <button
          type="button"
          aria-label={L("上一页")}
          className="tc-btn tc-icon-btn"
          disabled={!hasPrev}
          onClick={onPrev}
        >
          <Icon name="chevron" width={14} height={14} className="rotate-180" />
        </button>
        {numbered &&
          items.map((item) =>
            typeof item === "number" ? (
              <button
                key={item}
                type="button"
                data-testid={`page-${item}`}
                aria-label={`${L("Page")} ${item}`}
                aria-current={item === current ? "page" : undefined}
                className={`tc-btn h-[30px] w-[30px] p-0 ${item === current ? "tc-btn-primary font-medium" : ""}`}
                onClick={() => onPage?.(item)}
              >
                {item}
              </button>
            ) : (
              <span key={item} className="px-0.5 text-xs text-[var(--tc-muted)]" aria-hidden>
                …
              </span>
            ),
          )}
        <button
          type="button"
          aria-label={L("下一页")}
          className="tc-btn tc-icon-btn"
          disabled={!hasNext}
          onClick={onNext}
        >
          <Icon name="chevron" width={14} height={14} />
        </button>
        {numbered && (
          <button
            type="button"
            aria-label={L("Last page")}
            data-testid="page-last"
            className="tc-btn tc-icon-btn"
            disabled={current >= pages}
            onClick={() => onPage?.(pages)}
          >
            »
          </button>
        )}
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
        {numbered && (
          <span
            className="ml-1 text-xs text-[var(--tc-muted)]"
            data-testid="page-total"
            aria-label={`${L("Page")} ${current} ${L("of")} ${pages}`}
          >
            {current} / {pages}
          </span>
        )}
        {numbered && pages > 1 && (
          <span className="ml-1 inline-flex items-center gap-1" data-testid="page-jump">
            <span className="text-xs text-[var(--tc-muted)]">{L("Go to page")}</span>
            <input
              type="number"
              min={1}
              max={pages}
              inputMode="numeric"
              aria-label={L("跳页")}
              data-testid="page-jump-input"
              className="tc-input h-[30px] w-[64px] px-2 text-sm"
              value={jumpValue}
              onChange={(e) => setJumpValue(e.target.value)}
              onKeyDown={onJumpKeyDown}
            />
            <button
              type="button"
              data-testid="page-jump-go"
              aria-label={L("Go")}
              className="tc-btn h-[30px] px-2 text-sm"
              onClick={() => jump(jumpValue)}
            >
              {L("Go")}
            </button>
          </span>
        )}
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
