/** Default is a fallback; its stored matching and rotation settings stay dormant. */
export function flowTypeForm(value: unknown, requestedTab = "Main") {
  const isDefault = (typeof value === "number" || typeof value === "string") && Number(value) === 1;
  return {
    isDefault,
    showFilters: !isDefault,
    showPosition: !isDefault,
    showWeight: !isDefault,
    effectiveTab: isDefault && requestedTab === "Filters" ? "Main" : requestedTab,
  };
}

/** Match fieldValue's empty/default and Number conversion without accepting other input types. */
export function flowRoutingFormError(form: { position?: unknown; weight?: unknown }): string {
  for (const [key, label] of [
    ["position", "Position"],
    ["weight", "Weight"],
  ] as const) {
    const value = form[key];
    if (value === undefined || value === "") continue;
    const numeric = typeof value === "number" || typeof value === "string" ? Number(value) : Number.NaN;
    if (!Number.isInteger(numeric) || numeric < 0 || numeric > 10000)
      return `${label} must be an integer between 0 and 10000.`;
  }
  return "";
}
