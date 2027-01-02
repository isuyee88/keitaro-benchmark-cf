import { describe, expect, it } from "vitest";
import {
  STICKY_BINDING_COOKIE_NAME,
  signStickyBindingCookie,
  verifyStickyBindingCookie,
  zeroDoHotPathEnabled,
} from "./sticky-binding-cookie";

describe("#1947 Phase 2: sticky-binding-cookie & ZERO_DO_HOT_PATH switch", () => {
  const secret = "test-click-token-secret-32-bytes";
  const nowSec = 1_800_000_000;

  it("parses ZERO_DO_HOT_PATH flag safely (default off)", () => {
    expect(zeroDoHotPathEnabled(undefined)).toBe(false);
    expect(zeroDoHotPathEnabled({ ZERO_DO_HOT_PATH: "off" })).toBe(false);
    expect(zeroDoHotPathEnabled({ ZERO_DO_HOT_PATH: "on" })).toBe(true);
    expect(zeroDoHotPathEnabled({ ZERO_DO_HOT_PATH: "true" })).toBe(true);
    expect(zeroDoHotPathEnabled({ ZERO_DO_HOT_PATH: "1" })).toBe(true);
  });

  it("signs and verifies HMAC-SHA256 sticky cookie with optional cross-subdomain Domain", async () => {
    const setCookie = await signStickyBindingCookie(
      { c: "camp-59", f: "flow-7", o: "offer-12", l: "lp-3" },
      secret,
      { secure: true, domain: ".brand.com", ttlSeconds: 3600 },
      nowSec,
    );
    expect(setCookie).toContain(`${STICKY_BINDING_COOKIE_NAME}=`);
    expect(setCookie).toContain("HttpOnly; Secure; SameSite=Lax; Domain=.brand.com");

    const cookiePair = setCookie!.split(";")[0];
    const verified = await verifyStickyBindingCookie(`ct=abc; ${cookiePair}`, secret, nowSec + 100);
    expect(verified).toEqual({
      c: "camp-59",
      f: "flow-7",
      o: "offer-12",
      l: "lp-3",
      exp: nowSec + 3600,
    });
  });

  it("rejects tampered signatures, wrong secrets, and expired bindings", async () => {
    const setCookie = await signStickyBindingCookie({ c: "camp-59", f: "flow-7" }, secret, { ttlSeconds: 300 }, nowSec);
    const cookiePair = setCookie!.split(";")[0];
    // Wrong secret
    expect(await verifyStickyBindingCookie(cookiePair, "wrong-secret", nowSec + 10)).toBeNull();
    // Tampered token
    expect(await verifyStickyBindingCookie(`${cookiePair}x`, secret, nowSec + 10)).toBeNull();
    // Expired
    expect(await verifyStickyBindingCookie(cookiePair, secret, nowSec + 301)).toBeNull();
  });
});
