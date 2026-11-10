import { parseInboundAliases } from "../../../shared/inbound-parameters";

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
