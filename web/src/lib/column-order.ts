/** Select in the user's order, dropping obsolete keys without reordering valid preferences. */
export function orderedColumns<C extends { key: string }>(catalog: readonly C[], keys: readonly string[]): C[] {
  const byKey = new Map(catalog.map((column) => [column.key, column]));
  return [...new Set(keys)].flatMap((key) => {
    const column = byKey.get(key);
    return column ? [column] : [];
  });
}

/** Move to the target's position; inputs remain immutable. */
export function moveColumn<K extends string>(keys: readonly K[], from: K, to: K): K[] {
  const destination = keys.indexOf(to);
  if (from === to || destination < 0 || !keys.includes(from)) return [...keys];
  const remaining = keys.filter((key) => key !== from);
  return [...remaining.slice(0, destination), from, ...remaining.slice(destination)];
}

export const gridOrderStorageKey = (name: string, version: 1 | 2 = 1) => `reportgrid.${name}.order.v${version}`;

export function loadGridOrder(name?: string, version: 1 | 2 = 1): string[] {
  if (!name) return [];
  try {
    const value: unknown = JSON.parse(localStorage.getItem(gridOrderStorageKey(name, version)) ?? "[]");
    return Array.isArray(value) ? [...new Set(value.filter((key): key is string => typeof key === "string"))] : [];
  } catch {
    return [];
  }
}

export function saveGridOrder(name: string | undefined, keys: readonly string[], version: 1 | 2 = 1): void {
  if (!name) return;
  try {
    localStorage.setItem(gridOrderStorageKey(name, version), JSON.stringify(keys));
  } catch {
    /* Current view remains usable. */
  }
}

/** Preserve structural-column positions while selector-controlled metrics follow their chosen order. */
export function resolveGridOrder(
  available: readonly string[],
  saved: readonly string[],
  selected: readonly string[] = [],
): string[] {
  const initial = [...new Set([...saved, ...available])].filter((key) => available.includes(key));
  const selection = [...new Set(selected)].filter((key) => available.includes(key));
  let index = 0;
  return initial.map((key) => (selection.includes(key) ? selection[index++]! : key));
}

export function reorderVisibleSlots(allOrder: readonly string[], visibleOrder: readonly string[]): string[] {
  let index = 0;
  const visible = new Set(visibleOrder);
  const result = allOrder.map((key) => (visible.has(key) ? visibleOrder[index++]! : key));
  return [...result, ...visibleOrder.slice(index)];
}

/** Keep hidden/dynamic keys while migrating the previous selected-column order. */
export function completeColumnOrder(
  available: readonly string[],
  saved: readonly string[],
  legacyVisible: readonly string[] = [],
): string[] {
  return [...new Set([...saved, ...legacyVisible, ...available])];
}

/** v1 stored only displayed grid columns; the selector's saved metric order was authoritative. */
export function migrateColumnOrder(
  available: readonly string[],
  legacyGrid: readonly string[],
  legacyVisible: readonly string[],
  leading: readonly string[],
): string[] {
  const all = completeColumnOrder(available, legacyGrid, legacyVisible);
  return legacyGrid.length
    ? resolveGridOrder(
        all,
        legacyGrid,
        legacyVisible.filter((key) => !leading.includes(key)),
      )
    : all;
}
