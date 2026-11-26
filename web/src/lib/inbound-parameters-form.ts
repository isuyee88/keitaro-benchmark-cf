import { INBOUND_PARAMETER_KEYS, parseInboundAliases } from "../../../shared/inbound-parameters";

export function readInboundAliasText(value: string): ReturnType<typeof parseInboundAliases> {
  if (!value.trim()) return parseInboundAliases({});
  try {
    return parseInboundAliases(JSON.parse(value));
  } catch {
    return { ok: false, reason: "invalid_inbound_aliases" };
  }
}

export function inboundAliasesFormError(value: string): string {
  return readInboundAliasText(value).ok
    ? ""
    : "Invalid inbound parameter mappings. Use known fields and safe query parameter names.";
}

/** Fill empty Sub ID slots with t1..t10; existing non-empty mappings are never overwritten. */
export function applySubIdPreset(
  source: string,
): { ok: true; value: string; added: number } | { ok: false; reason: "invalid_inbound_aliases" } {
  const parsed = readInboundAliasText(source);
  if (!parsed.ok) return parsed;
  const aliases: Record<string, readonly string[]> = { ...parsed.aliases };
  let added = 0;
  for (let i = 1; i <= 10; i += 1) {
    const key = `sub_id_${i}`;
    if (!aliases[key] || aliases[key].length === 0) {
      aliases[key] = [`t${i}`];
      added += 1;
    }
  }
  const ordered = Object.fromEntries(
    INBOUND_PARAMETER_KEYS.filter((key) => aliases[key]?.length).map((key) => [key, aliases[key]]),
  );
  return { ok: true, value: JSON.stringify(ordered), added };
}
