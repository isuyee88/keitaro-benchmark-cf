import { describe, expect, it } from "vitest";
import { flowRoutingFormError, flowTypeForm } from "./flow-type-form";

describe("Default Flow form capabilities", () => {
  it.each([1, "1"])(
    "hides dormant rules for Default type %s and returns an unavailable Filters tab to Main",
    (type) => {
      expect(flowTypeForm(type, "Filters")).toEqual({
        isDefault: true,
        showFilters: false,
        showPosition: false,
        showWeight: false,
        effectiveTab: "Main",
      });
    },
  );

  it.each([0, "0", 2, "2", undefined, null, "", 3, "unknown"])(
    "keeps executable-rule controls available for non-Default type %s",
    (type) => {
      expect(flowTypeForm(type, "Filters")).toEqual({
        isDefault: false,
        showFilters: true,
        showPosition: true,
        showWeight: true,
        effectiveTab: "Filters",
      });
    },
  );

  it.each(["Main", "Schema", "Monitoring", "Notes"])("preserves reachable %s tabs for Default", (tab) => {
    expect(flowTypeForm(1, tab).effectiveTab).toBe(tab);
  });

  it("uses Main when no tab has been requested", () => {
    expect(flowTypeForm(1).effectiveTab).toBe("Main");
    expect(flowTypeForm(0).effectiveTab).toBe("Main");
  });
});

describe("Flow routing fields retain storage bounds even when dormant", () => {
  it.each([undefined, "", 0, "0", 10000, "10000"])("accepts boundary/default field value %s", (value) => {
    expect(flowRoutingFormError({ position: value, weight: value })).toBe("");
  });

  it.each([-1, "-1", 10001, "10001", 1.5, "1.5", "broken", Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects invalid Position %s with a named error",
    (position) => {
      expect(flowRoutingFormError({ position, weight: 100 })).toMatch(/Position.*integer.*0.*10000/i);
    },
  );

  it.each([-1, 10001, 1.5, "broken"])("rejects invalid Weight %s with a named error", (weight) => {
    expect(flowRoutingFormError({ position: 0, weight })).toMatch(/Weight.*integer.*0.*10000/i);
  });
});
