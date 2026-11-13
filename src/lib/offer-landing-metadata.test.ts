import { describe, expect, it } from "vitest";
import { normalizeOfferLandingMetadata, offerLandingMetadata } from "./offer-landing-metadata";

describe("bounded Landing Offer metadata", () => {
  it("retains exact case and safely treats prototype-shaped names as own Values", () => {
    const values_json = JSON.stringify([
      { name: "Brand", value: "first" },
      { name: "Brand", value: "last" },
      { name: "brand", value: "lower" },
      { name: "__proto__", value: "safe" },
      { name: "constructor", value: "own" },
      { name: " spaced ", value: "exact" },
    ]);
    const source = Object.freeze({ name: "Selected", values_json });
    const projected = offerLandingMetadata(source);
    expect(projected.offerName).toBe("Selected");
    expect(projected.offerValues).toEqual(
      JSON.parse('{"Brand":"last","brand":"lower","__proto__":"safe","constructor":"own"," spaced ":"exact"}'),
    );
    expect({}.toString).toBe(Object.prototype.toString);
    expect(source.values_json).toBe(values_json);
  });

  it.each([
    null,
    1,
    {},
    "",
    "invalid JSON",
    "x".repeat(20_001),
    Array.from({ length: 51 }, () => ({ name: "a", value: "b" })),
  ])("discards malformed or oversized stored Values case %#", (values_json) => {
    expect(offerLandingMetadata({ name: 1, values_json })).toEqual({ offerName: "", offerValues: {} });
  });

  it("skips invalid rows and bounds names and values without truncating them", () => {
    const values_json = JSON.stringify([
      null,
      [],
      1,
      {},
      { name: "", value: "v" },
      { name: "   ", value: "v" },
      { name: 1, value: "v" },
      { name: "x".repeat(101), value: "v" },
      { name: "ok", value: 1 },
      { name: "ok", value: "x".repeat(2049) },
      { name: "ok", value: "valid" },
    ]);
    expect(offerLandingMetadata({ name: "x".repeat(201), values_json })).toEqual({
      offerName: "",
      offerValues: { ok: "valid" },
    });
  });

  it("revalidates old/malformed KV fields before use", () => {
    expect(normalizeOfferLandingMetadata({})).toEqual({ offerName: "", offerValues: {} });
    expect(normalizeOfferLandingMetadata({ offerName: "x".repeat(201), offerValues: [] } as never)).toEqual({
      offerName: "",
      offerValues: {},
    });
    expect(
      normalizeOfferLandingMetadata({ offerName: "Current", offerValues: { safe: "ok", bad: 1 } } as never),
    ).toEqual({ offerName: "Current", offerValues: { safe: "ok" } });
  });
});
