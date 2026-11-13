import { useState, type MouseEvent } from "react";

/** A detail belongs to one response and query scope; it cannot survive a stale/unauthorized response. */
export function useLogDetails<Row>(rows: Row[], scope: string, blocked: boolean) {
  const [selection, setSelection] = useState<{ row: Row; scope: string } | null>(null);
  const selected =
    selection && !blocked && selection.scope === scope && rows.includes(selection.row) ? selection.row : null;
  if (selection && selected === null) setSelection(null);
  const open = (row: Row) => {
    if (!blocked) setSelection({ row, scope });
  };
  return {
    selected,
    open,
    close: () => setSelection(null),
    onRowClick: (event: MouseEvent<HTMLTableRowElement>, row: Row) => {
      if (
        window.getSelection()?.isCollapsed === false ||
        (event.target instanceof Element && event.target.closest("button,a,input,select,textarea"))
      )
        return;
      event.currentTarget.querySelector<HTMLButtonElement>("[data-log-detail]")?.focus();
      open(row);
    },
  };
}
