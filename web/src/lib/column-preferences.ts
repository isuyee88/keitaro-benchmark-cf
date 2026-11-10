export interface ColumnPreferenceOptions {
  storageKey: string;
  defaultColumns: readonly string[];
  availableColumns: readonly string[];
  /** Keep dynamic keys until their asynchronously loaded catalog becomes available. */
  allowAdditionalKey?: (key: string) => boolean;
}

function validatedColumns(options: ColumnPreferenceOptions, value: unknown): string[] {
  if (!Array.isArray(value)) return [...options.defaultColumns];
  const keys = [
    ...new Set(
      value.filter(
        (key): key is string =>
          typeof key === "string" &&
          (options.availableColumns.includes(key) || options.allowAdditionalKey?.(key) === true),
      ),
    ),
  ];
  // Empty is a deliberate selection. An entirely obsolete or malformed list is not.
  return value.length === 0 || keys.length > 0 ? keys : [...options.defaultColumns];
}

export function loadColumnPreferences(options: ColumnPreferenceOptions): string[] {
  try {
    const raw = localStorage.getItem(options.storageKey);
    return raw == null ? [...options.defaultColumns] : validatedColumns(options, JSON.parse(raw));
  } catch {
    return [...options.defaultColumns];
  }
}

/** Return the validated selection even if browser storage cannot persist it. */
export function saveColumnPreferences(options: ColumnPreferenceOptions, columns: readonly string[]): string[] {
  const valid = validatedColumns(options, columns);
  try {
    localStorage.setItem(options.storageKey, JSON.stringify(valid));
  } catch {
    // Storage denial or quota must not prevent changing the current table.
  }
  return valid;
}
