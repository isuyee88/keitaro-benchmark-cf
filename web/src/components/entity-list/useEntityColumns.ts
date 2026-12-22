/**
 * @module web/src/components/entity-list/useEntityColumns
 * Column order, visibility, width persistence, drag-reorder, and resize hook for MantineEntityList.
 */
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { reorderVisibleSlots } from "../../lib/column-order";
import { DialogDepth, useEscapeLayer } from "../../lib/dialog-layer";
import type { EntityName } from "../../lib/entities";
import { defaultVisibleEntityKeys, entityColumnStorageKey, loadEntityColumnState } from "../../lib/entity-columns";
import { ENTITY_UI, type ListColumn } from "../../lib/entity-ui";
import {
  nextStateAfterMove,
  nextVisibleAfterToggle,
  saveMantineColumnState,
  type MantineColumnState,
} from "../../lib/mantine-column-state";
import { L } from "../../lib/ui-label";
import { useColumnReorder } from "../../lib/use-column-reorder";

import { BASE_WIDTH_BY_KEY } from "./types";

function promoteNameColumn(order: string[], hasCustomOrder: boolean): string[] {
  if (hasCustomOrder) return order;
  const next = [...order];
  const nameIdx = next.indexOf("name");
  if (nameIdx > 0) {
    next.splice(nameIdx, 1);
    next.unshift("name");
  }
  return next;
}

function attachColumnPointerResize(
  key: string,
  startX: number,
  startWidth: number,
  setWidths: React.Dispatch<React.SetStateAction<Record<string, number>>>,
  onCleanup: () => void,
): () => void {
  let latest = Math.round(startWidth);
  const body = typeof document !== "undefined" ? document.body : null;
  const prevUserSelect = body ? body.style.userSelect : null;
  const prevCursor = body ? body.style.cursor : null;
  if (body) {
    body.style.userSelect = "none";
    body.style.cursor = "col-resize";
  }
  const stop = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("blur", onCancel);
    if (body) {
      if (prevUserSelect !== null) body.style.userSelect = prevUserSelect;
      if (prevCursor !== null) body.style.cursor = prevCursor;
    }
    onCleanup();
  };
  const onMove = (moveEvent: PointerEvent) => {
    latest = Math.round(Math.min(600, Math.max(60, startWidth + moveEvent.clientX - startX)));
    setWidths((current) => ({ ...current, [key]: latest }));
  };
  const onUp = () => {
    stop();
    setWidths((current) => ({ ...current, [key]: latest }));
  };
  const onCancel = () => stop();
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("blur", onCancel);
  return stop;
}

function useColumnResize(
  widths: Record<string, number>,
  setWidths: React.Dispatch<React.SetStateAction<Record<string, number>>>,
  narrow: boolean,
) {
  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      cleanupRef.current?.();
    },
    [],
  );

  const columnWidth = useCallback(
    (key: string) => {
      if (widths[key] != null) return widths[key];
      if (key === "name") return narrow ? 260 : 320;
      return BASE_WIDTH_BY_KEY[key] ?? 110;
    },
    [widths, narrow],
  );

  const startResize = (key: string, event: React.PointerEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const th = event.currentTarget.closest("th") as HTMLElement | null;
    if (!th) return;
    cleanupRef.current?.();
    const startWidth = widths[key] ?? (Math.round(th.getBoundingClientRect().width) || columnWidth(key));
    cleanupRef.current = attachColumnPointerResize(key, event.clientX, startWidth, setWidths, () => {
      cleanupRef.current = null;
    });
  };

  const resizeByKey = (key: string, event: React.KeyboardEvent<HTMLElement>) => {
    const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (direction === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const next = Math.round(Math.min(600, Math.max(60, columnWidth(key) + direction * 16)));
    setWidths((current) => ({ ...current, [key]: next }));
  };

  const resetColumnWidth = useCallback(
    (key: string) => {
      setWidths((current) => {
        if (!(key in current)) return current;
        const next = { ...current };
        delete next[key];
        return next;
      });
    },
    [setWidths],
  );

  return { columnWidth, startResize, resizeByKey, resetColumnWidth };
}

function useColumnsPanelControl() {
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [columnsSearch, setColumnsSearch] = useState("");
  const [columnsDragging, setColumnsDragging] = useState(false);
  const dialogDepth = useContext(DialogDepth);

  const closeColumnsPanel = useCallback(() => {
    setColumnsOpen(false);
    setColumnsDragging(false);
  }, []);

  useEscapeLayer(closeColumnsPanel, columnsOpen && !columnsDragging);

  useEffect(() => {
    if (!columnsDragging) return;
    const stop = () => setColumnsDragging(false);
    window.addEventListener("pointerup", stop, true);
    window.addEventListener("pointercancel", stop, true);
    return () => {
      window.removeEventListener("pointerup", stop, true);
      window.removeEventListener("pointercancel", stop, true);
    };
  }, [columnsDragging]);

  const onColumnsPanelPointerDownCapture = (event: React.PointerEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest("input,select,textarea,[role='separator']")) return;
    if (target.closest("[data-column-key]")) setColumnsDragging(true);
  };

  return {
    columnsOpen,
    setColumnsOpen,
    columnsSearch,
    setColumnsSearch,
    setColumnsDragging,
    dialogDepth,
    onColumnsPanelPointerDownCapture,
  };
}

/**
 * Manages entity table column visibility, ordering, widths, drag-reordering, and column picker panel state.
 */
export function useEntityColumns(name: EntityName, narrow: boolean) {
  const ui = ENTITY_UI[name];
  const [init] = useState(() => {
    const loaded = loadEntityColumnState(name);
    const order = promoteNameColumn(loaded.order, Boolean(localStorage.getItem(entityColumnStorageKey(name))));
    return { order, visible: order.filter((k) => loaded.visible.includes(k)), widths: loaded.widths };
  });
  const [columnOrder, setColumnOrder] = useState<string[]>(init.order);
  const [visibleKeys, setVisibleKeys] = useState<string[]>(init.visible);
  const [widths, setWidths] = useState<Record<string, number>>(init.widths);

  const panel = useColumnsPanelControl();
  const resize = useColumnResize(widths, setWidths, narrow);

  useEffect(() => {
    saveMantineColumnState(localStorage, entityColumnStorageKey(name), {
      order: columnOrder,
      visible: visibleKeys,
      widths,
    });
  }, [name, columnOrder, visibleKeys, widths]);

  const moveColumn = useCallback(
    (fromKey: string, toKey: string) => {
      const current: MantineColumnState = { order: columnOrder, visible: visibleKeys, widths };
      const next = nextStateAfterMove(current, fromKey, toKey);
      if (next === current) return;
      setVisibleKeys(next.visible);
      setColumnOrder(next.order);
    },
    [columnOrder, visibleKeys, widths],
  );

  const applyVisibleOrder = (nextVisible: string[]) => {
    setVisibleKeys(nextVisible);
    setColumnOrder((current) => reorderVisibleSlots(current, nextVisible));
  };
  const reorder = useColumnReorder(visibleKeys, applyVisibleOrder);
  const pickerReorder = useColumnReorder(visibleKeys, applyVisibleOrder);

  const filteredPickerColumns = useMemo(() => {
    const byKey = new Map(ui.columns.map((column) => [column.key, column]));
    const ordered = columnOrder.map((key) => byKey.get(key)).filter((c): c is ListColumn => Boolean(c));
    const term = panel.columnsSearch.trim().toLowerCase();
    return term
      ? ordered.filter(
          (column) => L(column.label).toLowerCase().includes(term) || column.key.toLowerCase().includes(term),
        )
      : ordered;
  }, [columnOrder, ui.columns, panel.columnsSearch]);

  const columnByKey = new Map(ui.columns.map((column) => [column.key, column]));
  const visibleColumns = visibleKeys.map((key) => columnByKey.get(key)).filter((c): c is ListColumn => Boolean(c));

  return {
    widths,
    visibleKeys,
    visibleColumns,
    metricColumns: visibleColumns.filter((column) => column.metric),
    ...panel,
    ...resize,
    toggleColumn: (key: string, checked: boolean) =>
      setVisibleKeys((current) => nextVisibleAfterToggle(columnOrder, current, key, checked)),
    resetColumns: () => {
      setColumnOrder(
        promoteNameColumn(
          ui.columns.map((column) => column.key),
          false,
        ),
      );
      setVisibleKeys(defaultVisibleEntityKeys(name));
      setWidths({});
    },
    moveColumn,
    reorder,
    pickerReorder,
    filteredPickerColumns,
    allFilteredPickerSelected:
      filteredPickerColumns.length > 0 && filteredPickerColumns.every((column) => visibleKeys.includes(column.key)),
    selectAllPickerColumns: (checked: boolean) => {
      let next = visibleKeys;
      for (const column of filteredPickerColumns) next = nextVisibleAfterToggle(columnOrder, next, column.key, checked);
      setVisibleKeys(next);
    },
  };
}
