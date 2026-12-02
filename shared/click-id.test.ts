// shared/click-id.test.ts —— #676 新旧 clickId 格式判定器单测。
import { describe, expect, it } from "vitest";
import { isNetworkClickId, isUuidClickId, isValidClickId } from "./click-id";
import { generateNetworkClickId } from "../src/lib/click-id-network";

describe("click-id format predicates", () => {
  it("recognizes legacy UUID v4/v7 as valid click ids", () => {
    expect(isUuidClickId("550e8400-e29b-41d4-a716-446655440000")).toBe(true);
    expect(isUuidClickId("550E8400-E29B-41D4-A716-446655440000")).toBe(true); // 大小写不敏感
    expect(isValidClickId("550e8400-e29b-41d4-a716-446655440000")).toBe(true);
  });

  it("recognizes generated network-format ids as valid", () => {
    const id = generateNetworkClickId({ ip: "1.2.3.4", asn: 1, colo: "HKG" }, "42", Date.now());
    expect(isNetworkClickId(id)).toBe(true);
    expect(isValidClickId(id)).toBe(true);
    expect(isUuidClickId(id)).toBe(false);
  });

  it("rejects malformed or unrelated strings for both formats", () => {
    for (const bad of ["", "not-a-click-id", "12345", "a.b.c", "x".repeat(40)]) {
      expect(isUuidClickId(bad)).toBe(false);
      expect(isNetworkClickId(bad)).toBe(false);
      expect(isValidClickId(bad)).toBe(false);
    }
  });

  it("the two formats never overlap for generated ids", () => {
    const uuid = "550e8400-e29b-41d4-a716-446655440000";
    const network = generateNetworkClickId({ ip: "5.6.7.8", asn: 2, colo: "LAX" }, "1", Date.now());
    expect(isNetworkClickId(uuid)).toBe(false);
    expect(isUuidClickId(network)).toBe(false);
  });
});
