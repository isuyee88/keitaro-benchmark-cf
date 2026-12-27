import { describe, expect, it } from "vitest";
import { buildLandingGateTogglePatch, readLandingGateForm } from "./landing-hmac-gate-form";

describe("web/src/lib/landing-hmac-gate-form", () => {
  it("keeps gate_enabled and gate_mode synchronized when toggling on and off", () => {
    expect(buildLandingGateTogglePatch(true)).toEqual({
      gate_enabled: 1,
      gate_mode: "hmac_cookie",
    });
    expect(buildLandingGateTogglePatch(false)).toEqual({
      gate_enabled: 0,
      gate_mode: "off",
    });
  });

  it("reads normalized gate state and clamps defaults safely", () => {
    expect(readLandingGateForm({})).toEqual({
      enabled: false,
      blockAction: "403",
      fallbackUrl: "",
      safeHtml: "",
      ttlSeconds: 900,
    });

    expect(
      readLandingGateForm({
        gate_enabled: 1,
        gate_mode: "hmac_cookie",
        gate_block_action: "redirect",
        gate_fallback_url: "https://safe.example.com",
        gate_ttl_seconds: 1800,
      }),
    ).toEqual({
      enabled: true,
      blockAction: "redirect",
      fallbackUrl: "https://safe.example.com",
      safeHtml: "",
      ttlSeconds: 1800,
    });

    // If gate_mode is explicitly "off", enabled stays false even if gate_enabled=1
    expect(readLandingGateForm({ gate_enabled: 1, gate_mode: "off" }).enabled).toBe(false);
  });
});
