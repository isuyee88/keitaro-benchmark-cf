import { moveColumn, reorderVisibleSlots } from "./column-order";

export interface MantineColumnState {
  order: string[];
  visible: string[];
  widths: Record<string, number>;
}

export interface ColumnStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const validKeys = (values: readonly unknown[], known: Set<string>): string[] =>
  values.filter((key): key is string => typeof key === "string" && known.has(key));

/** Read both the current `{visible, order, widths}` payload and the legacy visible-only array. */
export function loadMantineColumnState(
  storage: ColumnStorage,
  key: string,
  allKeys: readonly string[],
  defaults: readonly string[],
): MantineColumnState {
  const known = new Set(allKeys);
  const fallbackVisible = defaults.filter((entry) => known.has(entry));
  const fallback: MantineColumnState = { order: [...allKeys], visible: fallbackVisible, widths: {} };
  try {
    const raw = storage.getItem(key);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);

    if (Array.isArray(parsed)) {
      const visible = validKeys(parsed, known);
      if (!visible.length) return fallback;
      return { order: [...visible, ...allKeys.filter((entry) => !visible.includes(entry))], visible, widths: {} };
    }
    if (!parsed || typeof parsed !== "object") return fallback;

    const record = parsed as Record<string, unknown>;
    const savedOrder = Array.isArray(record.order) ? validKeys(record.order, known) : [];
    const order = [...new Set([...savedOrder, ...allKeys])];
    // An explicit empty array is meaningful ("all columns hidden"), unlike a missing field.
    const visible = Array.isArray(record.visible) ? validKeys(record.visible, known) : fallbackVisible;
    const widths: Record<string, number> = {};
    if (record.widths && typeof record.widths === "object") {
      for (const [entry, value] of Object.entries(record.widths)) {
        if (known.has(entry) && typeof value === "number" && Number.isFinite(value)) {
          widths[entry] = Math.round(value);
        }
      }
    }
    return { order, visible, widths };
  } catch {
    return fallback;
  }
}

export function saveMantineColumnState(storage: ColumnStorage, key: string, state: MantineColumnState): void {
  try {
    storage.setItem(key, JSON.stringify(state));
  } catch {
    /* Storage may be unavailable; the current view stays usable. */
  }
}

export function nextVisibleAfterToggle(
  order: readonly string[],
  visible: readonly string[],
  key: string,
  checked: boolean,
): string[] {
  if (!checked) return visible.filter((entry) => entry !== key);
  if (visible.includes(key)) return [...visible];
  const fullIndex = order.indexOf(key);
  if (fullIndex < 0) return [...visible, key];
  const nextVisible = order.slice(fullIndex + 1).find((entry) => visible.includes(entry));
  if (!nextVisible) return [...visible, key];
  const position = visible.indexOf(nextVisible);
  return [...visible.slice(0, position), key, ...visible.slice(position)];
}

export function nextStateAfterMove(state: MantineColumnState, from: string, to: string): MantineColumnState {
  if (from === to || !state.visible.includes(from) || !state.visible.includes(to)) return state;
  const visible = moveColumn(state.visible, from, to);
  return { ...state, order: reorderVisibleSlots(state.order, visible), visible };
}
