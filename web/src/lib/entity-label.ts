/** Display-only label: `Name (ID)` when a name exists, `#ID` otherwise, `—` for no id. */
export function entityLabel(name: string | null | undefined, id: string | null | undefined): string {
  const value = typeof id === "string" ? id.trim() : "";
  if (!value || value === "—") return "—";
  return typeof name === "string" && name.trim() !== "" ? `${name} (${value})` : `#${value}`;
}
