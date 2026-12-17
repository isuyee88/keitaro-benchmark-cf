import { describe, expect, it } from "vitest";
import { compareSortValues, isMissingSortValue, parseSortableNumber } from "./sort-compare";

describe("parseSortableNumber", () => {
  it("parses finite numbers and formatted numeric strings", () => {
    expect(parseSortableNumber(0)).toBe(0);
    expect(parseSortableNumber(-42.5)).toBe(-42.5);
    expect(parseSortableNumber("1,234")).toBe(1234);
    expect(parseSortableNumber("-$12.50")).toBe(-12.5);
    expect(parseSortableNumber("$-12.50")).toBe(-12.5);
    expect(parseSortableNumber("12.3%")).toBe(12.3);
    expect(parseSortableNumber("€99.95")).toBe(99.95);
  });

  it("returns null for non-finite numbers, placeholders, and non-numeric strings", () => {
    expect(parseSortableNumber(Number.NaN)).toBeNull();
    expect(parseSortableNumber(Number.POSITIVE_INFINITY)).toBeNull();
    expect(parseSortableNumber(null)).toBeNull();
    expect(parseSortableNumber(undefined)).toBeNull();
    expect(parseSortableNumber("")).toBeNull();
    expect(parseSortableNumber("-")).toBeNull();
    expect(parseSortableNumber("—")).toBeNull();
    expect(parseSortableNumber("Campaign A")).toBeNull();
    expect(parseSortableNumber("2026-12-17")).toBeNull();
  });
});

describe("isMissingSortValue", () => {
  it("treats nullish, empty, dash, and non-finite numbers as missing", () => {
    expect(isMissingSortValue(null)).toBe(true);
    expect(isMissingSortValue(undefined)).toBe(true);
    expect(isMissingSortValue("")).toBe(true);
    expect(isMissingSortValue("—")).toBe(true);
    expect(isMissingSortValue(Number.NaN)).toBe(true);
    expect(isMissingSortValue(0)).toBe(false);
    expect(isMissingSortValue("0")).toBe(false);
  });
});

describe("compareSortValues", () => {
  it("sorts numbers and formatted numeric strings numerically", () => {
    const input = ["$100.00", "$20.50", "-$5.00", "$0.00", "1,200"];
    const asc = [...input].sort((a, b) => compareSortValues(a, b, "asc"));
    const desc = [...input].sort((a, b) => compareSortValues(a, b, "desc"));
    expect(asc).toEqual(["-$5.00", "$0.00", "$20.50", "$100.00", "1,200"]);
    expect(desc).toEqual(["1,200", "$100.00", "$20.50", "$0.00", "-$5.00"]);
  });

  it("keeps missing and non-finite values last in both asc and desc", () => {
    const input: Array<number | string | null | undefined> = [null, 10, Number.NaN, -3, "—", undefined, 0];
    const asc = [...input].sort((a, b) => compareSortValues(a, b, "asc"));
    const desc = [...input].sort((a, b) => compareSortValues(a, b, "desc"));
    expect(asc.slice(0, 3)).toEqual([-3, 0, 10]);
    expect(desc.slice(0, 3)).toEqual([10, 0, -3]);
    expect(asc.slice(3)).toEqual([null, Number.NaN, "—", undefined]);
    expect(desc.slice(3)).toEqual([null, Number.NaN, "—", undefined]);
  });
});
