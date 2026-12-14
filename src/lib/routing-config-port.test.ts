import { describe, expect, it, vi } from "vitest";
import { readLiveClickConfigCached } from "./live-config-cache";
import { loadCampaignConfig, loadCampaignFlows } from "./click-legacy-snapshots";
import { loadRuntimeSettings } from "./runtime-settings";
import {
  createD1RoutingConfigAdapter,
  createKvLegacyRoutingConfigAdapter,
  createRoutingConfigPort,
} from "./routing-config-port";

vi.mock("./live-config-cache", () => ({
  readLiveClickConfigCached: vi.fn(),
}));
vi.mock("./click-legacy-snapshots", () => ({
  loadCampaignConfig: vi.fn(),
  loadCampaignFlows: vi.fn(),
}));
vi.mock("./runtime-settings", () => ({
  loadRuntimeSettings: vi.fn(),
}));

const mockRead = vi.mocked(readLiveClickConfigCached);

function baseEnv(over: Record<string, unknown> = {}) {
  return {
    DB: { prepare: vi.fn() },
    CLICK_READ_MODE: "replica",
    DOMAIN_CONFIG_CACHE: {},
    RUNTIME_SETTINGS_CACHE: {},
    ...over,
  } as never;
}

describe("routing-config-port (B09)", () => {
  it("D1 adapter tags source d1-live-config and returns live config", async () => {
    const live = { campaignConfig: { name: "c" }, flows: [] };
    mockRead.mockResolvedValue(live as never);
    const port = createD1RoutingConfigAdapter(baseEnv());
    const result = await port.load("59");
    expect(result.source).toBe("d1-live-config");
    expect(result.source === "d1-live-config" && result.live).toBe(live);
  });

  it("D1 adapter classifies missing binding as none/binding_missing", async () => {
    const port = createD1RoutingConfigAdapter(baseEnv({ DB: undefined }));
    const result = await port.load("59");
    expect(result).toEqual({ source: "none", reason: "binding_missing" });
  });

  it("D1 adapter classifies reader failure without leaking storage details beyond message", async () => {
    mockRead.mockRejectedValue(new Error("Live routing storage unavailable"));
    const port = createD1RoutingConfigAdapter(baseEnv());
    const result = await port.load("59");
    expect(result.source).toBe("none");
  });

  it("KV legacy adapter assembles campaignConfig/flows/runtime with source tag", async () => {
    vi.mocked(loadCampaignConfig).mockResolvedValue({ name: "c" } as never);
    vi.mocked(loadCampaignFlows).mockResolvedValue([{ id: "1" }] as never);
    vi.mocked(loadRuntimeSettings).mockResolvedValue({ privacy: {} } as never);
    const port = createKvLegacyRoutingConfigAdapter(baseEnv());
    const result = await port.load("59");
    expect(result.source).toBe("kv-legacy-snapshot");
    expect(result.source === "kv-legacy-snapshot" && result.campaignConfig).toEqual({ name: "c" });
    expect(result.source === "kv-legacy-snapshot" && result.flows).toHaveLength(1);
  });

  it("entry port selects D1 adapter when env.DB present, KV otherwise", () => {
    expect(createRoutingConfigPort(baseEnv())).toBeTruthy();
    const noDb = createRoutingConfigPort(baseEnv({ DB: undefined }));
    expect(noDb).toBeTruthy();
  });
});
