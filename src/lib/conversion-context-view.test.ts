import { describe, expect, it } from "vitest";
import {
  CONTEXT_AVAILABILITY_LABEL,
  PRIVACY_DISABLED_REASON,
  buildConversionContextView,
  contextAvailability,
  type ConversionContextAvailability,
} from "./conversion-context-view";
import type { ConversionContextState } from "../../shared/click-context";

const AVAILABLE: ConversionContextState[] = ["captured"];
const NOT_COLLECTED: ConversionContextState[] = ["pending", "not_linked"];
const UNAVAILABLE: ConversionContextState[] = ["expired", "unavailable", "legacy_unknown"];
const ALL: ConversionContextState[] = [...AVAILABLE, ...NOT_COLLECTED, ...UNAVAILABLE];

describe("conversion context availability (read-model three states)", () => {
  it("classifies the six stored states into available / not_collected / unavailable while collecting", () => {
    for (const state of AVAILABLE) expect(contextAvailability(state)).toBe("available");
    for (const state of NOT_COLLECTED) expect(contextAvailability(state)).toBe("not_collected");
    for (const state of UNAVAILABLE) expect(contextAvailability(state)).toBe("unavailable");
  });

  it("still shows an existing captured snapshot as available when collection is disabled", () => {
    expect(contextAvailability("captured", false)).toBe("available");
    expect(buildConversionContextView("captured", false).reason).toBeNull();
  });

  it("treats every missing snapshot as not_collected with a privacy reason when collection is disabled", () => {
    for (const state of [...NOT_COLLECTED, ...UNAVAILABLE]) {
      expect(contextAvailability(state, false)).toBe("not_collected");
      const view = buildConversionContextView(state, false);
      expect(view.reason).toBe(PRIVACY_DISABLED_REASON);
      expect(view.availability).toBe("not_collected");
    }
  });

  it("reports the three-state labels and covers every converter state", () => {
    const labels: ConversionContextAvailability[] = ["available", "not_collected", "unavailable"];
    for (const label of labels) expect(CONTEXT_AVAILABILITY_LABEL[label].length).toBeGreaterThan(0);
    for (const state of ALL) expect(buildConversionContextView(state).availability).toBeDefined();
  });
});
