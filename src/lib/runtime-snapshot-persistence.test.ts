import { describe, expect, it, vi } from "vitest";
import { syncOfferConfig } from "./offer-config";
import { syncCampaignConfig, tombstoneCampaignConfig } from "./campaign-config";
import { syncSourceConfig } from "./source-config";
import { syncLandingConfig } from "./landing-config";
import { defaultRuntimeSettings, putRuntimeSettings } from "./runtime-settings";

describe("published runtime snapshots", () => {
  it("keeps all runtime configuration without expiration", async () => {
    const put = vi.fn().mockResolvedValue(undefined);
    const kv = { get: vi.fn().mockResolvedValue(null), put } as never;
    await syncOfferConfig(kv, { id: "1", url: "https://example.com" });
    await syncCampaignConfig(kv, { id: "1" });
    await syncSourceConfig(kv, { id: "1" });
    await syncLandingConfig(kv, { id: "1", html: "<p>landing</p>" });
    await putRuntimeSettings({ DOMAIN_CONFIG_CACHE: kv } as never, defaultRuntimeSettings());
    await tombstoneCampaignConfig(kv, "deleted");
    expect(put).toHaveBeenCalledTimes(6);
    for (const call of put.mock.calls) {
      expect(call[2]?.expirationTtl).toBeUndefined();
      expect(call[2]?.expiration).toBeUndefined();
    }
  });
});
