/**
 * @module web/src/components/LogTextCell
 * Issue #1641 Steps 3/5: bounded log-table text cell. Long values truncate inside the table and
 * expose the full value on hover (`title`); the detail drawer remains the full-value view.
 */

import { useEffect, useRef, useState } from "react";
import { ActionIcon } from "@mantine/core";

/** Values longer than this expose their full text through `title`; short labels stay clean. */
export const LOG_TEXT_CELL_TITLE_MIN_LENGTH = 24;

/** Shared cell class: 280px cap + single-line ellipsis, matching the ClickLog long-text contract. */
export const LOG_TEXT_CELL_CLASS = "block max-w-[280px] truncate";

/** Column keys that represent copy-worthy identifiers (click/conversion/external/sub IDs). */
const COPYABLE_LOG_KEYS = new Set([
  "clickId",
  "conversionId",
  "subId",
  "externalId",
  "tid",
  "sub_id",
  "click_id",
  "external_id",
]);

/** Returns true when a log column key should expose a one-click copy action. */
export function isCopyableLogColumn(columnKey: string): boolean {
  return COPYABLE_LOG_KEYS.has(columnKey);
}

/** Props for {@link LogTextCell}. */
export interface LogTextCellProps {
  /** Raw full value (also used as the hover title when long). */
  text: string;
  /** Display-layer localized text; defaults to `text`. */
  display?: string;
  /** When true, exposes a subtle hover/focus copy button that copies raw `text`. */
  copyable?: boolean;
}

/** Renders a single-line, hover-expandable log cell with optional one-click copy for IDs. */
export default function LogTextCell({ text, display, copyable = false }: LogTextCellProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  // Never surface raw/redacted values through the hover tooltip when a display value is supplied.
  const titleText = display ?? text;
  const canCopy = copyable && Boolean(text) && text !== "—";
  if (!canCopy) {
    return (
      <span
        className={LOG_TEXT_CELL_CLASS}
        title={titleText.length > LOG_TEXT_CELL_TITLE_MIN_LENGTH ? titleText : undefined}
      >
        {titleText}
      </span>
    );
  }

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <span className="group inline-flex max-w-[280px] items-center gap-1">
      <span
        className="min-w-0 truncate font-mono"
        title={titleText.length > LOG_TEXT_CELL_TITLE_MIN_LENGTH ? titleText : undefined}
      >
        {titleText}
      </span>
      <ActionIcon
        type="button"
        variant="subtle"
        size="xs"
        aria-label={copied ? "Copied" : `Copy ${titleText}`}
        data-testid="log-cell-copy"
        className="shrink-0 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
        onClick={handleCopy}
      >
        {copied ? (
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            className="h-3 w-3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
          >
            <path d="M3 8.5 6.5 12 13 4.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : (
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            className="h-3 w-3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.25" />
            <path d="M10.5 5.5V3.75A1.25 1.25 0 0 0 9.25 2.5H3.75A1.25 1.25 0 0 0 2.5 3.75v5.5A1.25 1.25 0 0 0 3.75 10.5H5.5" />
          </svg>
        )}
      </ActionIcon>
    </span>
  );
}
