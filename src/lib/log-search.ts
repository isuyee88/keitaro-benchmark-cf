/** Dedicated maintenance search; saved report filter semantics stay unchanged. */
export function parseLogSearch(values: string[] | undefined): string | undefined {
  if (values && values.length > 1) throw new Error("bad q, one value required");
  const value = values?.[0]?.trim();
  if (value && value.length > 64) throw new Error("bad q, max 64 characters");
  return value || undefined;
}
