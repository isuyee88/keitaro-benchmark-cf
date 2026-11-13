import { describe, expect, it } from "vitest";
import {
  COUNTRIES,
  COUNTRY_CODES,
  countryCode,
  countryLabel,
  countryProfileInsertion,
  normalizeCountryValues,
} from "../../../shared/countries";

describe("shared country names and canonical values", () => {
  it("lists all 249 ISO countries plus the existing XK territory, excluding region-only flag codes", () => {
    expect(COUNTRY_CODES).toHaveLength(250);
    expect(new Set(COUNTRY_CODES).size).toBe(250);
    expect(COUNTRY_CODES).toContain("IQ");
    expect(COUNTRY_CODES).toContain("XK");
    for (const code of ["EU", "UN", "CP", "IC", "ZZ", "UK"]) expect(COUNTRY_CODES).not.toContain(code);
    expect(COUNTRIES.every((country) => country.name.length > 0 && countryCode(country.name) === country.code)).toBe(
      true,
    );
  });

  it("uses exact unambiguous English names or known codes with case and whitespace normalization", () => {
    for (const [value, code] of [
      ["Germany", "DE"],
      ["de", "DE"],
      [" United States ", "US"],
      ["canada", "CA"],
      ["Japan", "JP"],
    ]) {
      expect(countryCode(value)).toBe(code);
    }
    for (const value of ["ZZ", "Atlantis", "United", "<img src=x>", "", " EU "]) expect(countryCode(value)).toBeNull();
    expect(countryLabel("us")).toBe("United States");
    expect(countryLabel("ZZ")).toBe("ZZ (Unknown country)");
  });

  it("deduplicates equivalent names and codes while preserving unknown values and the source array", () => {
    const original = Object.freeze([" us ", "United States", "Germany", "DE", "Atlantis", "ZZ", "Atlantis"]);
    expect(normalizeCountryValues(original)).toEqual(["US", "DE", "Atlantis", "ZZ"]);
    expect(original).toEqual([" us ", "United States", "Germany", "DE", "Atlantis", "ZZ", "Atlantis"]);
    expect(normalizeCountryValues([])).toEqual([]);
  });

  it("inserts only complete recognized profiles and retains existing condition order", () => {
    expect(countryProfileInsertion(["FR", "DE"], ["United States", "de", "Canada"])).toEqual({
      ok: true,
      values: ["FR", "DE", "US", "CA"],
    });
    expect(countryProfileInsertion(["FR"], [])).toEqual({ ok: true, values: ["FR"] });
    expect(countryProfileInsertion(["FR"], ["United States", "Atlantis"])).toEqual({
      ok: false,
      error: expect.stringContaining("Unknown country"),
    });
  });

  it("checks the merged unique limit before insertion instead of silently truncating a large Geo group", () => {
    const fifty = COUNTRY_CODES.slice(0, 50);
    expect(countryProfileInsertion(fifty, [fifty[0]])).toEqual({ ok: true, values: fifty });
    expect(countryProfileInsertion([], fifty)).toEqual({ ok: true, values: fifty });
    expect(countryProfileInsertion(fifty, [COUNTRY_CODES[50]])).toEqual({
      ok: false,
      error: expect.stringContaining("50 country values"),
    });
  });
});
