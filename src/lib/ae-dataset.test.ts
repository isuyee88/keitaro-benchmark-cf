import { describe, expect, it } from "vitest";
import { CLICK_AE_DATASETS, clickAeDataset, clickAeTable } from "./ae-dataset";

describe("click AE dataset selection", () => {
  it("keeps production as the compatibility default", () => {
    expect(clickAeDataset(undefined)).toBe(CLICK_AE_DATASETS.production);
    expect(clickAeDataset("production")).toBe(CLICK_AE_DATASETS.production);
    expect(clickAeTable()).toBe('events.analyticsEngine."keitaro_click_events"');
  });

  it("selects the isolated preview dataset only for preview deployments", () => {
    expect(clickAeDataset("preview")).toBe(CLICK_AE_DATASETS.preview);
    expect(clickAeDataset("dev-remote")).toBe(CLICK_AE_DATASETS.production);
    expect(clickAeTable(CLICK_AE_DATASETS.preview)).toBe('events.analyticsEngine."keitaro_click_events_preview"');
  });

  it("does not allow arbitrary dataset names into SQL", () => {
    expect(() => clickAeTable('untrusted" WHERE 1=1 --' as never)).toThrow(/dataset/i);
  });
});
