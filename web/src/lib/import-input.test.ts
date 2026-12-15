import { describe, expect, it } from "vitest";

import { normalizeCurrency, normalizeUnique, parseMoney } from "../../../shared/conversion-input";
import { validateImportRow } from "../../../shared/import-conversions";

describe("shared conversion input contract", () => {
  it("normalizes money and rejects non-numeric values", () => {
    for (const input of [undefined, null, "", " ", 0]) expect(parseMoney(input)).toBe(0);
    // #346：负值合法（rejected 扣回对冲，Keitaro 口径）；NaN/Infinity/超界仍拒绝。
    for (const input of [false, {}, [], Infinity, NaN, "bad"]) expect(parseMoney(input)).toBeNull();
    for (const input of [-1, "-1", -0.01]) expect(parseMoney(input)).toBe(Number(input));
    expect(parseMoney("1.25")).toBe(1.25);
    expect(parseMoney(2)).toBe(2);
    expect(parseMoney("-1000000000001")).toBeNull();
  });

  it("normalizes currency and rejects invalid currency", () => {
    for (const input of [undefined, null, ""]) expect(normalizeCurrency(input)).toBe("USD");
    expect(normalizeCurrency(" eur ")).toBe("EUR");
    for (const input of ["EURO", {}, 123]) expect(normalizeCurrency(input)).toBeNull();
  });

  it("normalizes every supported unique flag without coercing arbitrary values", () => {
    for (const input of [true, 1, "true", "1", "yes", "y", " YES "]) expect(normalizeUnique(input)).toBe(true);
    for (const input of [undefined, null, "", " ", false, 0, "false", "0", "no", "n"])
      expect(normalizeUnique(input)).toBe(false);
    for (const input of [2, -1, {}, [], "perhaps"]) expect(normalizeUnique(input)).toBeNull();
  });

  it("rejects malformed rows and validates payout and relationship types", () => {
    for (const input of [null, undefined, [], "row", 1])
      expect(validateImportRow(input, 7)).toMatchObject({ error: { row: 7, message: "row must be an object" } });
    expect(validateImportRow({ conversionId: 123, clickId: 456, revenue: 10 }, 1)).toMatchObject({
      rec: { conversionId: "123", clickId: "456", revenue: 10 },
    });
    expect(validateImportRow({ clickId: "k", revenue: 10 }, 1)).toMatchObject({
      rec: { conversionId: "auto:k:sale", clickId: "k", revenue: 10 },
    });
    expect(validateImportRow({ clickId: "k" }, 1)).toMatchObject({
      error: { field: "revenue", message: "revenue is required" },
    });
    expect(validateImportRow({ conversionId: "c", clickId: "k", payout: "bad", revenue: 0 }, 2)).toMatchObject({
      error: { row: 2, field: "payout" },
    });
    // #346：负 payout 合法（rejected 扣回对冲），不再报错。
    expect(validateImportRow({ conversionId: "c2", clickId: "k2", payout: -1, revenue: 0 }, 2)).toMatchObject({
      rec: { conversionId: "c2", clickId: "k2", payout: -1 },
    });
    expect(validateImportRow({ conversionId: "c", clickId: "k", status: {}, revenue: 0 }, 3)).toMatchObject({
      error: { row: 3, field: "status" },
    });
  });
});
