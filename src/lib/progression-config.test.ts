/// <reference types="vite/client" />
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { PROGRESSION_DATASETS } from "../../shared/progression-contract";
import configText from "../../wrangler.jsonc?raw";
import generated from "../../worker-configuration.d.ts?raw";

describe("progression dataset physical isolation", () => {
  it("declares separate production/Preview datasets and preserves existing entry/SQL bindings", () => {
    const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", configText);
    expect(parsed.error).toBeUndefined();
    const config = parsed.config;
    expect(config.analytics_engine_datasets).toEqual([
      { binding: "CLICK_AE", dataset: "keitaro_click_events" },
      { binding: "PROGRESSION_AE", dataset: PROGRESSION_DATASETS.production },
      { binding: "CACHE_AE", dataset: "keitaro_cache_events" },
      { binding: "RUM_AE", dataset: "keitaro_rum_events" },
    ]);
    expect(config.previews.analytics_engine_datasets).toEqual([
      { binding: "CLICK_AE", dataset: "keitaro_click_events_preview" },
      { binding: "PROGRESSION_AE", dataset: PROGRESSION_DATASETS.preview },
      { binding: "CACHE_AE", dataset: "keitaro_cache_events_preview" },
      { binding: "RUM_AE", dataset: "keitaro_rum_events_preview" },
    ]);
    expect(PROGRESSION_DATASETS.preview).not.toBe(PROGRESSION_DATASETS.production);
    expect(config.analytics).toEqual({ binding: "ANALYTICS_SQL" });
    expect(config.previews.analytics).toEqual({ binding: "ANALYTICS_SQL" });
    expect(config.previews.vars.ENVIRONMENT).toBe("preview");
    expect(config.vars?.ENVIRONMENT).toBeUndefined();
    expect(generated).toContain("PROGRESSION_AE: AnalyticsEngineDataset");
    expect(generated).toContain("CF_VERSION_METADATA: WorkerVersionMetadata");
  });
});
