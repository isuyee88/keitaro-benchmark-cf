import { describe, expect, it } from "vitest";

import {
  canonicalPostbackPayload,
  computePostbackHmacHex,
  isIpAllowedByCidrs,
  parseAllowedCidrs,
  verifyPostbackHmac,
} from "./postback-security";

describe("postback-security (#1188 F11)", () => {
  it("parseAllowedCidrs splits comma/newline/whitespace and deduplicates", () => {
    expect(parseAllowedCidrs(undefined)).toEqual([]);
    expect(parseAllowedCidrs("  203.0.113.0/24, 198.51.100.7\n203.0.113.0/24; 2001:db8::/32 ")).toEqual([
      "203.0.113.0/24",
      "198.51.100.7",
      "2001:db8::/32",
    ]);
  });

  it("isIpAllowedByCidrs allows all when allowlist is empty", () => {
    expect(isIpAllowedByCidrs("203.0.113.5", [])).toBe(true);
    expect(isIpAllowedByCidrs("invalid", [])).toBe(true);
  });

  it("isIpAllowedByCidrs matches IPv4 exact, IPv4 CIDR, IPv6 CIDR, and IPv4-mapped IPv6", () => {
    const cidrs = ["203.0.113.0/24", "198.51.100.7", "2001:db8::/32"];
    expect(isIpAllowedByCidrs("203.0.113.42", cidrs)).toBe(true);
    expect(isIpAllowedByCidrs("::ffff:203.0.113.42", cidrs)).toBe(true);
    expect(isIpAllowedByCidrs("198.51.100.7", cidrs)).toBe(true);
    expect(isIpAllowedByCidrs("2001:db8::1", cidrs)).toBe(true);
    expect(isIpAllowedByCidrs("203.0.114.1", cidrs)).toBe(false);
    expect(isIpAllowedByCidrs("198.51.100.8", cidrs)).toBe(false);
    expect(isIpAllowedByCidrs("not-an-ip", cidrs)).toBe(false);
  });

  it("isIpAllowedByCidrs ignores malformed CIDR entries safely", () => {
    expect(isIpAllowedByCidrs("203.0.113.1", ["bad-cidr/99", "203.0.113.0/24"])).toBe(true);
    expect(isIpAllowedByCidrs("203.0.114.1", ["bad-cidr/99"])).toBe(false);
  });

  it("canonicalPostbackPayload sorts query params deterministically and strips sig/signature", () => {
    const a = new URL("https://p.isuyee.com/postback?status=sale&subid=abc&payout=12.5&sig=deadbeef");
    const b = new URL("https://p.isuyee.com/postback?payout=12.5&signature=cafe&subid=abc&status=sale");
    expect(canonicalPostbackPayload(a)).toBe("payout=12.5&status=sale&subid=abc");
    expect(canonicalPostbackPayload(b)).toBe("payout=12.5&status=sale&subid=abc");
  });

  it("verifyPostbackHmac accepts valid raw hex and sha256= prefix, rejects missing/tampered", async () => {
    const secret = "pb-hmac-secret-test-0123456789";
    const url = new URL("https://p.isuyee.com/postback?subid=clk1&status=sale&payout=9.99");
    const sig = await computePostbackHmacHex(secret, canonicalPostbackPayload(url));

    expect(await verifyPostbackHmac(secret, url, sig)).toBe(true);
    expect(await verifyPostbackHmac(secret, url, `sha256=${sig}`)).toBe(true);
    expect(await verifyPostbackHmac(secret, url, `SHA256=${sig.toUpperCase()}`)).toBe(true);
    expect(await verifyPostbackHmac(secret, url, null)).toBe(false);
    expect(await verifyPostbackHmac(secret, url, "not-hex")).toBe(false);
    const tampered = new URL("https://p.isuyee.com/postback?subid=clk1&status=sale&payout=999.00");
    expect(await verifyPostbackHmac(secret, tampered, sig)).toBe(false);
  });
});
