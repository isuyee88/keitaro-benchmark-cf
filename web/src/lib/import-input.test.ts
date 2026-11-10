import { describe, expect, it } from "vitest";

import { normalizeCurrency, normalizeUnique, parseMoney } from "../../../shared/conversion-input";
import { validateImportRow } from "../../../shared/import-conversions";

describe("shared conversion input contract", () => {
  it("normalizes money and rejects non-numeric values", () => {
    for (const input of [undefined, null, "", " ", 0]) expect(parseMoney(input)).toBe(0);
    for (const input of [false, {}, [], Infinity, NaN, -1, "bad"]) expect(parseMoney(input)).toBeNull();
    expect(parseMoney("1.25")).toBe(1.25);
    expect(parseMoney(2)).toBe(2);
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
    expect(validateImportRow({ conversionId: 123, clickId: 456 }, 1)).toMatchObject({
      rec: { conversionId: "123", clickId: "456" },
    });
    expect(validateImportRow({ conversionId: "c", clickId: "k", payout: -1 }, 2)).toMatchObject({
      error: { row: 2, field: "payout" },
    });
    expect(validateImportRow({ conversionId: "c", clickId: "k", status: {} }, 3)).toMatchObject({
      error: { row: 3, field: "status" },
    });
  });
});
