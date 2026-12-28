/**
 * @module shared/legal-paths
 * Single source of truth for public standalone legal/compliance page paths
 * shared across host-policy, landing footer validation, and Worker routers.
 */

export type LegalPageKind = "privacy" | "terms" | "disclaimer" | "contact";

export const LEGAL_PATH_TO_KIND: Readonly<Record<string, LegalPageKind>> = {
  "/privacy": "privacy",
  "/privacy-policy": "privacy",
  "/terms": "terms",
  "/terms-of-use": "terms",
  "/terms-of-service": "terms",
  "/tc": "terms",
  "/disclaimer": "disclaimer",
  "/disclosure": "disclaimer",
  "/affiliate-disclosure": "disclaimer",
  "/contact": "contact",
  "/about": "contact",
};

export const LEGAL_PAGE_PATHS: readonly string[] = Object.keys(LEGAL_PATH_TO_KIND);

function normalizePathname(raw: string): string {
  const trimmed = raw.trim().toLowerCase().split("?")[0]?.split("#")[0] ?? "";
  return trimmed.length > 1 && trimmed.endsWith("/") ? trimmed.slice(0, -1) : trimmed;
}

export function resolveLegalPageKind(pathname: string): LegalPageKind | null {
  return LEGAL_PATH_TO_KIND[normalizePathname(pathname)] ?? null;
}

export function isLegalPagePath(pathname: string): boolean {
  return resolveLegalPageKind(pathname) !== null;
}

export function isReservedLegalAlias(alias: string | null | undefined): boolean {
  if (!alias) return false;
  const trimmed = alias.trim().replace(/^\/+/, "");
  return trimmed.length > 0 && isLegalPagePath(`/${trimmed}`);
}
