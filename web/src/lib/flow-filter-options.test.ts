import { describe, expect, it } from "vitest";
import { closedFilterOptionsFor, normalizeFilterValues } from "./flow-filter-options";
import {
  BROWSER_TYPES,
  COUNTRY_CODES,
  DEVICE_TYPES,
  IP_CLASS_OPTIONS,
  OS_TYPES,
} from "../../../shared/option-registry";

describe("flow-filter-options (#980)", () => {
  it("normalizes full-width commas (NFKC) and round-trips filter values cleanly", () => {
    expect(normalizeFilterValues("US， DE, @empty")).toEqual(["US", "DE", "@empty"]);
    expect(normalizeFilterValues("  mobile ,  desktop  ")).toEqual(["mobile", "desktop"]);
  });

  it("derives closed filter options from shared/option-registry while keeping unknown legacy values removable", () => {
    const countryOpts = closedFilterOptionsFor("country", ["US", "LEGACY_CODE"])!;
    expect(countryOpts.some((o) => o.value === "US")).toBe(true);
    expect(countryOpts.some((o) => o.value === "@empty")).toBe(true);
    expect(countryOpts.some((o) => o.value === "LEGACY_CODE" && o.label.includes("custom"))).toBe(true);
    expect(COUNTRY_CODES.every((code) => countryOpts.some((o) => o.value === code))).toBe(true);

    expect(closedFilterOptionsFor("device", [])?.map((o) => o.value)).toEqual([...DEVICE_TYPES]);
    expect(closedFilterOptionsFor("os", [])?.map((o) => o.value)).toEqual([...OS_TYPES]);
    expect(closedFilterOptionsFor("browser", [])?.map((o) => o.value)).toEqual([...BROWSER_TYPES]);
    expect(closedFilterOptionsFor("ip_class", [])?.map((o) => o.value)).toEqual([...IP_CLASS_OPTIONS]);
    expect(closedFilterOptionsFor("keyword", [])).toBeNull();
  });
});
