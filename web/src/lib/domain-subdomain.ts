/**
 * @module web/src/lib/domain-subdomain
 * Helpers for Cloudflare-style subdomain prefix normalization, validation, and root domain options (#1651 PR-4).
 */

const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function normalizeSubdomainPrefix(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/g, "");
}

export function buildSubdomainHostname(
  rawPrefix: string,
  rawRoot: string,
): { ok: true; hostname: string } | { ok: false; reason: "empty" | "invalid" } {
  const prefix = normalizeSubdomainPrefix(rawPrefix);
  const root = normalizeSubdomainPrefix(rawRoot);
  if (!prefix || !root) return { ok: false, reason: "empty" };

  const labels = prefix.split(".");
  if (labels.some((label) => !DNS_LABEL_RE.test(label))) {
    return { ok: false, reason: "invalid" };
  }

  const hostname = `${prefix}.${root}`;
  if (hostname.length > 253) return { ok: false, reason: "invalid" };
  return { ok: true, hostname };
}

export function extractRootDomainOptions(
  zones: Array<{ name: string }>,
  workerDomains: Array<{ zoneName?: string }>,
): string[] {
  const set = new Set<string>();
  for (const z of zones) {
    const name = normalizeSubdomainPrefix(z.name);
    if (name) set.add(name);
  }
  for (const w of workerDomains) {
    const name = normalizeSubdomainPrefix(w.zoneName ?? "");
    if (name) set.add(name);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}
