export interface NetworkOfferParameter {
  name: string;
  value: string;
}

const RESERVED = new Set(["subid", "click_id", "token", "__proto__", "constructor", "prototype"]);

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
      value.length > 2048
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
    parseNetworkOfferParameters(raw).map(({ name, value }) => [
      name,
      value
        .replace(/\{([a-z][a-z0-9_]*)\}/gi, (token, key: string) =>
          Object.hasOwn(values, key.toLowerCase()) ? (values[key.toLowerCase() as keyof typeof values] ?? "") : token,
        )
        .slice(0, 2048),
    ]),
  );
}
