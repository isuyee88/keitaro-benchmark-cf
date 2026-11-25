import { describe, expect, it } from "vitest";
import { decodeOutboundSubIdToUuid, encodeUuidToOutboundSubId } from "./crockford-base32";

describe("Crockford Base32 outbound subid", () => {
  it("encodes the approved vector to 26 characters", () => {
    expect(encodeUuidToOutboundSubId("019a3f2c-7d1e-7abc-8def-0123456789ab")).toBe("01K8ZJRZ8YFAY8VVR14D2PF2DB");
  });

  it("round-trips 1000 random UUIDs and always returns 26 chars", () => {
    for (let i = 0; i < 1000; i += 1) {
      const uuid = crypto.randomUUID();
      const encoded = encodeUuidToOutboundSubId(uuid);
      expect(encoded).toHaveLength(26);
      expect(encoded.length).toBeLessThanOrEqual(32);
      expect(decodeOutboundSubIdToUuid(encoded)).toBe(uuid);
    }
  });

  it("decodes case-folded and ambiguous Crockford input", () => {
    const encoded = "01K8ZJRZ8YFAY8VVR14D2PF2DB";
    expect(decodeOutboundSubIdToUuid(encoded.toLowerCase())).toBe("019a3f2c-7d1e-7abc-8def-0123456789ab");
    expect(decodeOutboundSubIdToUuid(encoded.replace(/0/g, "O").replace(/1/g, "I"))).toBe(
      "019a3f2c-7d1e-7abc-8def-0123456789ab",
    );
  });

  it("rejects wrong length, U, separators, and first char above 7", () => {
    for (const value of ["0".repeat(25), "0".repeat(27), "U".repeat(26), "0".repeat(25) + "-", "8" + "0".repeat(25)]) {
      expect(decodeOutboundSubIdToUuid(value)).toBeNull();
    }
  });

  it("rejects non-UUID click ids instead of silently encoding them", () => {
    expect(() => encodeUuidToOutboundSubId("click-123")).toThrow();
  });
});
