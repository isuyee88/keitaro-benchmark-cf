import { describe, expect, it } from "vitest";

import { resolveDataViewStateKind } from "./view-state";

describe("Issue #1641 data view state classification", () => {
  it("prefers loading, then error, then empty, then ready", () => {
    expect(resolveDataViewStateKind({ isLoading: true, error: new Error("boom"), itemCount: 0 })).toBe("loading");
    expect(resolveDataViewStateKind({ isLoading: false, error: new Error("502"), itemCount: 0 })).toBe("error");
    expect(resolveDataViewStateKind({ isLoading: false, error: new Error("502"), itemCount: 5 })).toBe("error");
    expect(resolveDataViewStateKind({ isLoading: false, error: null, itemCount: 0 })).toBe("empty");
    expect(resolveDataViewStateKind({ isLoading: false, error: null, itemCount: 5 })).toBe("ready");
  });
});
