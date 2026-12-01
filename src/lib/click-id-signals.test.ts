// click-id-signals.test.ts —— 稳定段信号规范化。
import { describe, expect, it } from "vitest";
import { stableNetworkSignals } from "./click-id-signals";

describe("stableNetworkSignals", () => {
  it("is deterministic and field-order stable for the same cf payload", () => {
    const cf = { asn: 16509, country: "US", timezone: "America/New_York", tlsVersion: "TLSv1.3" } as Record<
      string,
      unknown
    >;
    expect(stableNetworkSignals(cf)).toBe(stableNetworkSignals({ ...cf, asn: 16509 }));
  });

  it("distinguishes network environments that differ in stable fields", () => {
    const base = { asn: 16509, country: "US", timezone: "America/New_York", tlsVersion: "TLSv1.3" } as Record<
      string,
      unknown
    >;
    expect(stableNetworkSignals(base)).not.toBe(stableNetworkSignals({ ...base, asn: 7922 }));
    expect(stableNetworkSignals(base)).not.toBe(stableNetworkSignals({ ...base, country: "DE" }));
    expect(stableNetworkSignals(base)).not.toBe(stableNetworkSignals({ ...base, tlsVersion: "TLSv1.2" }));
  });

  it("normalizes missing fields to empty values without changing shape", () => {
    expect(stableNetworkSignals(undefined)).toContain("asn=");
    expect(stableNetworkSignals({})).toBe(stableNetworkSignals(undefined));
    const withMissing = stableNetworkSignals({ asn: 1 } as Record<string, unknown>);
    const without = stableNetworkSignals({ asn: 1, country: undefined, timezone: null } as unknown as Record<
      string,
      unknown
    >);
    expect(withMissing).toBe(without);
  });
});
