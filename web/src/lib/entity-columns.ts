import type { EntityName } from "./entities";
import { defaultVisibleColumns, ENTITY_UI } from "./entity-ui";
import { loadMantineColumnState, type ColumnStorage, type MantineColumnState } from "./mantine-column-state";

/** 列状态持久化键；列表页与预取共用，保证预取能读取同一份列可见性。 */
export const entityColumnStorageKey = (name: EntityName) => `entity.columns.${name}.v1`;

export function defaultVisibleEntityKeys(name: EntityName): string[] {
  const keys = defaultVisibleColumns(name);
  const nameIdx = keys.indexOf("name");
  if (nameIdx > 0) {
    keys.splice(nameIdx, 1);
    keys.unshift("name");
  }
  return keys;
}

function resolveStorage(storage?: ColumnStorage): ColumnStorage | undefined {
  if (storage) return storage;
  if (typeof localStorage === "undefined") return undefined;
  try {
    return localStorage;
  } catch {
    return undefined;
  }
}

export function loadEntityColumnState(name: EntityName, storage?: ColumnStorage): MantineColumnState {
  const resolved = resolveStorage(storage);
  if (!resolved) {
    return {
      order: ENTITY_UI[name].columns.map((column) => column.key),
      visible: defaultVisibleEntityKeys(name),
      widths: {},
    };
  }
  return loadMantineColumnState(
    resolved,
    entityColumnStorageKey(name),
    ENTITY_UI[name].columns.map((column) => column.key),
    defaultVisibleEntityKeys(name),
  );
}

export function entityColumnVisible(name: EntityName, key: string, storage?: ColumnStorage): boolean {
  return loadEntityColumnState(name, storage).visible.includes(key);
}
