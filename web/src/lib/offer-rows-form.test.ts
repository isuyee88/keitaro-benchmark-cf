import { describe, expect, it } from "vitest";

import { offerRowIssues, parseOfferRows, serializeOfferRows } from "./offer-rows-form";

describe("offer rows form parse", () => {
  it("returns empty rows for blank input", () => {
    for (const raw of ["", "   "]) {
      expect(parseOfferRows(raw)).toEqual({ ok: true, rows: [] });
    }
  });

  it("parses array-of-{name,value} and preserves extra keys as extras", () => {
    const result = parseOfferRows(
      JSON.stringify([
        { name: "payout", value: "3.5" },
        { name: "tid", value: "x", flag: true },
      ]),
    );
    expect(result).toEqual({
      ok: true,
      rows: [
        { name: "payout", value: "3.5" },
        { name: "tid", value: "x", extras: { flag: true } },
      ],
    });
  });

  it("reads legacy {name:value} object form", () => {
    expect(parseOfferRows(JSON.stringify({ a: "1", b: 2 }))).toEqual({
      ok: true,
      rows: [
        { name: "a", value: "1" },
        { name: "b", value: "2" },
      ],
    });
  });

  it("coerces non-string values in the legacy object form to strings", () => {
    expect(parseOfferRows(JSON.stringify({ a: null, b: 0 }))).toEqual({
      ok: true,
      rows: [
        { name: "a", value: "" },
        { name: "b", value: "0" },
      ],
    });
  });

  it("falls back to repair for invalid JSON", () => {
    expect(parseOfferRows("{not json")).toEqual({ ok: false, raw: "{not json" });
  });

  it("falls back to repair when an array entry is not an object", () => {
    const raw = JSON.stringify([1, { name: "a", value: "b" }]);
    expect(parseOfferRows(raw)).toEqual({ ok: false, raw });
  });

  it("falls back to repair for scalar JSON", () => {
    expect(parseOfferRows("42")).toEqual({ ok: false, raw: "42" });
  });
});

describe("offer rows form serialize", () => {
  it("returns empty string when no named rows remain", () => {
    expect(
      serializeOfferRows([
        { name: "", value: "x" },
        { name: "   ", value: "y" },
      ]),
    ).toBe("");
  });

  it("trims names, keeps empty values and preserves extras", () => {
    expect(serializeOfferRows([{ name: " cap ", value: "", extras: { flag: true } }])).toBe(
      JSON.stringify([{ name: "cap", value: "", flag: true }]),
    );
  });

  it("drops unnamed rows but keeps named ones", () => {
    expect(
      serializeOfferRows([
        { name: "", value: "drop" },
        { name: "keep", value: "" },
      ]),
    ).toBe(JSON.stringify([{ name: "keep", value: "" }]));
  });

  it("round-trips parse -> serialize for array rows including extras", () => {
    const rows = [
      { name: "payout", value: "3.5" },
      { name: " tid ", value: "x", extras: { flag: true } },
    ];
    expect(parseOfferRows(serializeOfferRows(rows))).toEqual({
      ok: true,
      rows: [
        { name: "payout", value: "3.5" },
        { name: "tid", value: "x", extras: { flag: true } },
      ],
    });
  });
});

describe("offer rows issues", () => {
  it("flags duplicate names at the later row", () => {
    expect(
      offerRowIssues([
        { name: "cap", value: "a" },
        { name: "cap", value: "b" },
      ]),
    ).toEqual([{ row: 2, message: 'Duplicate name "cap" (first seen at row 1)' }]);
  });

  it("ignores unnamed rows for duplicate detection", () => {
    expect(
      offerRowIssues([
        { name: "", value: "x" },
        { name: "", value: "y" },
      ]),
    ).toEqual([]);
  });

  it("flags overlong names on their row", () => {
    expect(offerRowIssues([{ name: "x".repeat(101), value: "ok" }])).toEqual([
      { row: 1, message: expect.stringMatching(/Name exceeds 100/) },
    ]);
  });

  it("flags overlong values on their row", () => {
    expect(offerRowIssues([{ name: "ok", value: "x".repeat(2049) }])).toEqual([
      { row: 1, message: expect.stringMatching(/Value exceeds 2048/) },
    ]);
  });

  it("flags more than max rows at row 51", () => {
    const rows = Array.from({ length: 51 }, (_, i) => ({ name: `k${i}`, value: "v" }));
    expect(offerRowIssues(rows)).toEqual([{ row: 51, message: expect.stringMatching(/No more than 50/) }]);
  });
});
