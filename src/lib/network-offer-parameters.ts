import { underscoreCt3Token } from "./ct3";

export interface NetworkOfferParameter {
  name: string;
  value: string;
}

const RESERVED = new Set(["subid", "token", "__proto__", "constructor", "prototype"]);
const SIGNED_TOKEN_TEMPLATE = /^\{(?:subid|click_id)(?::_)?\}$/i;

/** Revalidate old/directly written rows before they reach click URLs. */
export function parseNetworkOfferParameters(raw: unknown): NetworkOfferParameter[] {
  let rows = raw;
  if (typeof raw === "string") {
    if (raw.length > 20_000) return [];
    try {
      rows = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(rows) || rows.length > 50) return [];
  return rows.flatMap((row: unknown) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return [];
    const { name, value } = row as Partial<NetworkOfferParameter>;
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 100 ||
      RESERVED.has(name.trim().toLowerCase()) ||
      typeof value !== "string" ||
      value.length > 2048 ||
      (name.trim().toLowerCase() === "click_id" && !SIGNED_TOKEN_TEMPLATE.test(value))
    )
      return [];
    return [{ name: name.trim(), value }];
  });
}

/** Macro values remain raw here; the URL builder encodes each query value exactly once. */
export function networkOfferOutboundParams(
  raw: unknown,
  clickToken: string,
  macros: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const values = { ...macros, subid: clickToken, click_id: clickToken };
  return Object.fromEntries(
    parseNetworkOfferParameters(raw).flatMap(({ name, value }) => {
      const expanded = value.replace(/\{([a-z][a-z0-9_]*)(:_)?\}/gi, (token, key: string, modifier?: string) => {
        const canonical = key.toLowerCase();
        if (modifier) {
          return canonical === "subid" || canonical === "click_id" ? underscoreCt3Token(clickToken) : token;
        }
        return Object.hasOwn(values, canonical) ? (values[canonical as keyof typeof values] ?? "") : token;
      });
      // A partial signed token is unusable. Keep valid rows intact rather than truncating expanded values.
      return expanded.length <= 2048 ? [[name, expanded]] : [];
    }),
  );
}
