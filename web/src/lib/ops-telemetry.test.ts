import { describe, expect, it } from "vitest";
import { readOpsSamples, recordOpsTaskSample } from "./ops-telemetry";

describe("ops-telemetry (#1036)", () => {
  it("records task samples locally and evaluates budget thresholds", () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    };
    const fast = recordOpsTaskSample({ task: "pause_from_report", clicks: 2, scrollPx: 0, durationMs: 3200 }, storage);
    expect(fast.withinBudget).toBe(true);
    const slow = recordOpsTaskSample(
      { task: "pause_from_report", clicks: 6, scrollPx: 900, durationMs: 25_000 },
      storage,
    );
    expect(slow.withinBudget).toBe(false);
    expect(readOpsSamples(storage)).toHaveLength(2);
  });
});
