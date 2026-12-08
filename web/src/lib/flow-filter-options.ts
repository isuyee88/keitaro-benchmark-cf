import {
  BROWSER_TYPES,
  COUNTRY_OPTIONS,
  DEVICE_TYPES,
  IP_CLASS_OPTIONS,
  OS_TYPES,
} from "../../../shared/option-registry";

const CLOSED_OPTIONS_BY_TYPE: Record<string, readonly { value: string; label: string }[]> = {
  country: [
    ...COUNTRY_OPTIONS.map((c) => ({ value: c.code, label: `${c.name} (${c.code})` })),
    { value: "@empty", label: "@empty (missing)" },
  ],
  device: DEVICE_TYPES.map((v) => ({ value: v, label: v })),
  os: OS_TYPES.map((v) => ({ value: v, label: v })),
  browser: BROWSER_TYPES.map((v) => ({ value: v, label: v })),
  ip_class: IP_CLASS_OPTIONS.map((v) => ({ value: v, label: v })),
};

/** #980：从 shared/option-registry 派生封闭值域下拉项；历史/未知值保持可见且可显式移除。 */
export function closedFilterOptionsFor(
  type: string,
  currentValues: readonly string[],
): { value: string; label: string }[] | null {
  const base = CLOSED_OPTIONS_BY_TYPE[type];
  if (!base) return null;
  const seen = new Set(base.map((item) => item.value));
  const extra = currentValues.filter((v) => v && !seen.has(v)).map((v) => ({ value: v, label: `${v} (custom)` }));
  return [...base, ...extra];
}

/** NFKC 归一化 + 全角逗号兼容，防止输入法全角逗号导致整条规则失效。 */
export function normalizeFilterValues(raw: string): string[] {
  return raw
    .normalize("NFKC")
    .replaceAll("，", ",")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}
