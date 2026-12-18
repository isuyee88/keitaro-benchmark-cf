/**
 * @module web/src/lib/entity-favorites
 * Local-storage backed favorites for Landings, Offers, and Flow Filter presets
 * enabling one-click batch attach in Flow editors (#1685).
 */

export type FavoriteEntityKind = "landings" | "offers";

export interface FavoriteEntityItem {
  id: string;
  label: string;
}

export interface FavoriteFilterPreset {
  id: string;
  name: string;
  json: string;
}

const ENTITY_KEY_PREFIX = "tc.favorites.entity.";
const FILTER_PRESETS_KEY = "tc.favorites.flow_filters.v1";

function safeStorage(): Storage | null {
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

export function getEntityFavorites(kind: FavoriteEntityKind): FavoriteEntityItem[] {
  const store = safeStorage();
  if (!store) return [];
  try {
    const raw = store.getItem(ENTITY_KEY_PREFIX + kind);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is FavoriteEntityItem => Boolean(x && typeof x.id === "string" && x.id.trim()))
      .map((x) => ({
        id: x.id.trim(),
        label: typeof x.label === "string" && x.label.trim() ? x.label.trim() : "#" + x.id.trim(),
      }));
  } catch {
    return [];
  }
}

function writeEntityFavorites(kind: FavoriteEntityKind, items: FavoriteEntityItem[]): FavoriteEntityItem[] {
  const deduped: FavoriteEntityItem[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const id = item.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    deduped.push({ id, label: item.label.trim() || "#" + id });
  }
  const store = safeStorage();
  try {
    store?.setItem(ENTITY_KEY_PREFIX + kind, JSON.stringify(deduped));
  } catch {
    // Ignore quota/private-mode storage errors.
  }
  return deduped;
}

export function toggleEntityFavorite(kind: FavoriteEntityKind, item: FavoriteEntityItem): FavoriteEntityItem[] {
  const current = getEntityFavorites(kind);
  const id = item.id.trim();
  if (!id) return current;
  const exists = current.some((x) => x.id === id);
  const next = exists ? current.filter((x) => x.id !== id) : [...current, item];
  return writeEntityFavorites(kind, next);
}

export function addEntityFavorites(kind: FavoriteEntityKind, items: FavoriteEntityItem[]): FavoriteEntityItem[] {
  return writeEntityFavorites(kind, [...getEntityFavorites(kind), ...items]);
}

export function isEntityFavorite(kind: FavoriteEntityKind, id: string): boolean {
  return getEntityFavorites(kind).some((x) => x.id === id.trim());
}

export function getFilterFavorites(): FavoriteFilterPreset[] {
  const store = safeStorage();
  if (!store) return [];
  try {
    const raw = store.getItem(FILTER_PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is FavoriteFilterPreset =>
      Boolean(x && typeof x.id === "string" && typeof x.name === "string" && typeof x.json === "string"),
    );
  } catch {
    return [];
  }
}

export function saveFilterFavorite(name: string, json: string): FavoriteFilterPreset[] {
  const trimmedName = name.trim();
  const trimmedJson = json.trim();
  if (!trimmedName || !trimmedJson) return getFilterFavorites();
  const current = getFilterFavorites();
  const id = "fp_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6);
  const next = [{ id, name: trimmedName, json: trimmedJson }, ...current].slice(0, 30);
  const store = safeStorage();
  try {
    store?.setItem(FILTER_PRESETS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors.
  }
  return next;
}

export function removeFilterFavorite(id: string): FavoriteFilterPreset[] {
  const next = getFilterFavorites().filter((x) => x.id !== id);
  const store = safeStorage();
  try {
    store?.setItem(FILTER_PRESETS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors.
  }
  return next;
}
