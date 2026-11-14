import { describe, expect, it } from "vitest";
import { flowTypeForm } from "./flow-type-form";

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
