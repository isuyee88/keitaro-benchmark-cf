import { describe, expect, it } from "vitest";

import {
  reconcileSelectedRecordId,
  resolveDataViewStateKind,
  shouldResetPageOnFilterChange,
} from "../../components/ui-blocks/interactionSync";

describe("Issue #1641 Steps 3-5 interaction sync helpers", () => {
  it("prefers loading, then error, then empty, then ready", () => {
    expect(resolveDataViewStateKind({ isLoading: true, error: new Error("boom"), itemCount: 0 })).toBe("loading");
    expect(resolveDataViewStateKind({ isLoading: false, error: new Error("502"), itemCount: 0 })).toBe("error");
    expect(resolveDataViewStateKind({ isLoading: false, error: new Error("502"), itemCount: 5 })).toBe("error");
    expect(resolveDataViewStateKind({ isLoading: false, error: null, itemCount: 0 })).toBe("empty");
    expect(resolveDataViewStateKind({ isLoading: false, error: null, itemCount: 5 })).toBe("ready");
  });

  it("resets pagination only when the filter signature changes", () => {
    expect(shouldResetPageOnFilterChange("range=7d&q=", "range=30d&q=")).toBe(true);
    expect(shouldResetPageOnFilterChange("range=7d&q=", "range=7d&q=")).toBe(false);
    expect(shouldResetPageOnFilterChange("", "search=x")).toBe(true);
  });

  it("clears the selected drawer record once it leaves the filtered result set", () => {
    const rows = [{ id: "row-1" }, { id: "row-2" }];
    expect(reconcileSelectedRecordId("row-2", rows)).toBe("row-2");
    expect(reconcileSelectedRecordId(2, [{ id: 2 }])).toBe(2);
    expect(reconcileSelectedRecordId("row-9", rows)).toBeNull();
    expect(reconcileSelectedRecordId(null, rows)).toBeNull();
    expect(reconcileSelectedRecordId(undefined, rows)).toBeNull();
  });
});
