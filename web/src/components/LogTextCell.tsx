/**
 * @module web/src/components/LogTextCell
 * Issue #1641 Steps 3/5: bounded log-table text cell. Long values truncate inside the table and
 * expose the full value on hover (`title`); the detail drawer remains the full-value view.
 */

/** Values longer than this expose their full text through `title`; short labels stay clean. */
export const LOG_TEXT_CELL_TITLE_MIN_LENGTH = 24;

/** Shared cell class: 280px cap + single-line ellipsis, matching the ClickLog long-text contract. */
export const LOG_TEXT_CELL_CLASS = "block max-w-[280px] truncate";

/** Props for {@link LogTextCell}. */
export interface LogTextCellProps {
  /** Raw full value (also used as the hover title when long). */
  text: string;
  /** Display-layer localized text; defaults to `text`. */
  display?: string;
}

/** Renders a single-line, hover-expandable log cell. */
export default function LogTextCell({ text, display }: LogTextCellProps) {
  // Never surface raw/redacted values through the hover tooltip when a display value is supplied.
  const titleText = display ?? text;
  return (
    <span
      className={LOG_TEXT_CELL_CLASS}
      title={titleText.length > LOG_TEXT_CELL_TITLE_MIN_LENGTH ? titleText : undefined}
    >
      {display ?? text}
    </span>
  );
}
