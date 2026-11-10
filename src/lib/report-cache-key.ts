import { clickAeDataset } from "./ae-dataset";
export async function stableJsonHash(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
/** Bounded ASCII keys include environment and dataset even when KV is shared. */
export async function reportCacheKey(scope: string, environment: string | undefined, values: unknown): Promise<string> {
  return `stats:v6:${scope}:${await stableJsonHash([environment ?? "production", clickAeDataset(environment), values])}`;
}
