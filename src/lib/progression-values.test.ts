import { describe, expect, it } from "vitest";
import { aeNumeric, aeRecord } from "./progression-values";

describe("aeRecord", () => {
  it("accepts plain objects and rejects null/arrays/primitives", () => {
    expect(aeRecord({})).toBe(true);
    expect(aeRecord({ data: [] })).toBe(true);
    expect(aeRecord(null)).toBe(false);
    expect(aeRecord([])).toBe(false);
    expect(aeRecord(0)).toBe(false);
    expect(aeRecord("x")).toBe(false);
    expect(aeRecord(undefined)).toBe(false);
  });
});

describe("aeNumeric", () => {
  it("parses number literals unchanged within safe range", () => {
    expect(aeNumeric(0)).toBe(0);
    expect(aeNumeric(42)).toBe(42);
    expect(aeNumeric(1.5)).toBe(1.5);
    expect(aeNumeric(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("parses decimal/exponent string literals only", () => {
    expect(aeNumeric("0")).toBe(0);
    expect(aeNumeric("7")).toBe(7);
    expect(aeNumeric("12.5")).toBe(12.5);
    expect(aeNumeric("1e3")).toBe(1000);
    expect(aeNumeric("0.25")).toBe(0.25);
  });

  it("rejects malformed/negative/out-of-range values as null", () => {
    expect(aeNumeric("")).toBe(null);
    expect(aeNumeric("abc")).toBe(null);
    expect(aeNumeric("-1")).toBe(null);
    expect(aeNumeric("1.2.3")).toBe(null);
    expect(aeNumeric("01")).toBe(null);
    expect(aeNumeric("0x10")).toBe(null);
    expect(aeNumeric(NaN)).toBe(null);
    expect(aeNumeric(Infinity)).toBe(null);
    expect(aeNumeric(Number.MAX_SAFE_INTEGER + 1)).toBe(null);
    expect(aeNumeric(null)).toBe(null);
    expect(aeNumeric(undefined)).toBe(null);
  });
});
