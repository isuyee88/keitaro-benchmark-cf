import { afterEach, describe, expect, it, vi } from "vitest";
import { createPrefetchHandlers, resetPrefetchChunksForTest, shouldPrefetchData } from "./prefetch";

afterEach(() => {
  resetPrefetchChunksForTest();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("prefetch engine (#899 Phase 4)", () => {
  it("respects Save-Data and 2g slow networks", () => {
    vi.stubGlobal("localStorage", { getItem: () => "tok" });
    vi.stubGlobal("navigator", { connection: { saveData: true } });
    expect(shouldPrefetchData()).toBe(false);

    vi.stubGlobal("navigator", { connection: { saveData: false, effectiveType: "2g" } });
    expect(shouldPrefetchData()).toBe(false);

    vi.stubGlobal("navigator", { connection: { saveData: false, effectiveType: "4g" } });
    expect(shouldPrefetchData()).toBe(true);
  });

  it("debounces hover data prefetch by 80ms while firing chunk preload at 0ms and mobile pointerdown immediately", () => {
    vi.useFakeTimers();
    const onChunk = vi.fn();
    const onData = vi.fn();
    const handlers = createPrefetchHandlers(onData, onChunk);

    handlers.onMouseEnter();
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onData).not.toHaveBeenCalled();

    handlers.onMouseLeave();
    vi.advanceTimersByTime(100);
    expect(onData).not.toHaveBeenCalled();

    handlers.onMouseEnter();
    vi.advanceTimersByTime(80);
    expect(onData).toHaveBeenCalledTimes(1);

    handlers.onPointerDown();
    expect(onChunk).toHaveBeenCalledTimes(3);
    expect(onData).toHaveBeenCalledTimes(2);
  });
});
