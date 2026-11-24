import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FRESH_READ_WINDOW_MS, isFreshReadWindow, markAdminWrite, resetFreshReadForTest } from "./admin-fresh-read";

beforeEach(() => {
  vi.useFakeTimers();
  resetFreshReadForTest();
});
afterEach(() => vi.useRealTimers());

describe("admin fresh read window", () => {
  it("写后 15s 内为新鲜窗口，之后过期", () => {
    expect(isFreshReadWindow()).toBe(false);
    markAdminWrite();
    expect(isFreshReadWindow()).toBe(true);
    vi.advanceTimersByTime(FRESH_READ_WINDOW_MS - 1);
    expect(isFreshReadWindow()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isFreshReadWindow()).toBe(false);
  });
});
