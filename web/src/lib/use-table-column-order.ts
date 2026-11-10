import { useState } from "react";
import {
  completeColumnOrder,
  loadGridOrder,
  migrateColumnOrder,
  reorderVisibleSlots,
  saveGridOrder,
} from "./column-order";

/** Visibility changes never discard a column's position in the full order. */
export function useTableColumnOrder(
  name: string,
  available: readonly string[],
  legacyVisible: readonly string[],
  leading: readonly string[] = [],
) {
  const [saved, setSaved] = useState(() => {
    const fullOrder = loadGridOrder(name, 2);
    return fullOrder.length ? fullOrder : migrateColumnOrder(available, loadGridOrder(name), legacyVisible, leading);
  });
  const order = completeColumnOrder(available, [...leading.filter((key) => !saved.includes(key)), ...saved]);
  const update = (next: string[]) => {
    setSaved(next);
    saveGridOrder(name, next, 2);
  };
  return {
    order,
    // Persist the migrated full order before a visibility change updates the legacy selection key.
    preserve: () => saveGridOrder(name, order, 2),
    reorder: (keys: string[]) => update(reorderVisibleSlots(order, keys)),
    reset: (defaults: readonly string[]) => update(completeColumnOrder(available, defaults)),
  };
}
