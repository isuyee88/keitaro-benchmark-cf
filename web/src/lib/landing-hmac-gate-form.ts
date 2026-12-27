/**
 * @module web/src/lib/landing-hmac-gate-form
 * Pure state helpers for the Landing HMAC Gate toggle & configuration panel.
 * Keeps `gate_enabled` (0|1) and `gate_mode` ("off"|"hmac_cookie") strictly synchronized.
 */

export type LandingGateBlockAction = "403" | "safe_html" | "redirect";

export interface LandingGateFormView {
  enabled: boolean;
  blockAction: LandingGateBlockAction;
  fallbackUrl: string;
  safeHtml: string;
  ttlSeconds: number;
}

const DEFAULT_TTL = 900;

/**
 * Reads normalized HMAC gate UI state from the generic entity editor form record.
 */
export function readLandingGateForm(form: Record<string, unknown>): LandingGateFormView {
  const enabledFlag = Number(form.gate_enabled ?? 0) === 1 || form.gate_enabled === true;
  const mode = String(form.gate_mode ?? "off");
  const enabled = enabledFlag && mode !== "off";

  const rawAction = String(form.gate_block_action ?? "403");
  const blockAction: LandingGateBlockAction = rawAction === "safe_html" || rawAction === "redirect" ? rawAction : "403";

  const rawTtl = Number(form.gate_ttl_seconds);
  const ttlSeconds = Number.isFinite(rawTtl) && rawTtl >= 60 ? Math.min(86_400, Math.floor(rawTtl)) : DEFAULT_TTL;

  return {
    enabled,
    blockAction,
    fallbackUrl: String(form.gate_fallback_url ?? ""),
    safeHtml: String(form.gate_safe_html ?? ""),
    ttlSeconds,
  };
}

/**
 * Produces the atomic form patch when flipping the HMAC Gate master switch ON or OFF.
 */
export function buildLandingGateTogglePatch(nextEnabled: boolean): Record<string, string | number> {
  return {
    gate_enabled: nextEnabled ? 1 : 0,
    gate_mode: nextEnabled ? "hmac_cookie" : "off",
  };
}
