import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import { fetchTieredLiveConfigSnapshot } from "./livecfg-serve-fetch";
import {
  buildLiveConfigTieredUrl,
  liveConfigR2ObjectKey,
  liveConfigServeToken,
  publishLiveConfigTieredSnapshot,
  resolveLiveConfigTieredOrigin,
} from "./livecfg-serve-token";

describe("livecfg-serve-token & R2 tiered snapshot", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects empty, off, and same-hostname origins to prevent same-zone Worker 522 loops", () => {
    expect(resolveLiveConfigTieredOrigin({ TRACKER_ORIGIN: "https://p.isuyee.com" } as Env)).toBeNull();
    expect(
      resolveLiveConfigTieredOrigin({
        TRACKER_ORIGIN: "https://p.isuyee.com",
        LIVECFG_TIERED_ORIGIN: "off",
      } as Env),
    ).toBeNull();
    expect(
      resolveLiveConfigTieredOrigin({
        TRACKER_ORIGIN: "https://p.isuyee.com",
        LIVECFG_TIERED_ORIGIN: "https://p.isuyee.com",
      } as Env),
    ).toBeNull();
    expect(
      resolveLiveConfigTieredOrigin({
        TRACKER_ORIGIN: "https://p.isuyee.com",
        LIVECFG_TIERED_ORIGIN: "https://cfg.isuyee.com/",
      } as Env),
    ).toBe("https://cfg.isuyee.com");
  });

  it("publishes signed JSON snapshot to R2 and fetches it via external tiered origin", async () => {
    const put = vi.fn(async () => null);
    const env = {
      CLICK_TOKEN_SECRET: "test-secret",
      TRACKER_ORIGIN: "https://p.isuyee.com",
      LIVECFG_TIERED_ORIGIN: "https://cfg.isuyee.com",
      LANDING_MEDIA: { put },
    } as unknown as Env;
    const token = await liveConfigServeToken("test-secret", "59");
    const snap = {
      version: "v1",
      token: "ep1",
      config: {
        campaign: {
          id: "59",
          name: "Test",
          status: "active",
          default_offer_id: null,
          default_source_id: null,
          cost_model: null,
          cost_value: null,
          cost_currency: null,
          domain_id: null,
          traffic_loss_pct: 0,
          uniqueness_method: "ip_ua",
          uniqueness_hours: 24,
          bind_visitors: "none",
          parameters_json: null,
          bot_action: "skip",
          bot_redirect_url: null,
          bot_offer_id: null,
          bot_landing_id: null,
          bot_status_code: 404,
          bot_html: null,
        },
        flows: [],
      },
    };

    expect(await publishLiveConfigTieredSnapshot(env, "59", snap)).toBe(true);
    expect(put).toHaveBeenCalledWith(
      liveConfigR2ObjectKey("59", token),
      JSON.stringify(snap),
      expect.objectContaining({
        httpMetadata: expect.objectContaining({
          contentType: "application/json; charset=utf-8",
        }),
      }),
    );

    const fetchMock = vi.fn(async () => new Response(JSON.stringify(snap), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const loaded = await fetchTieredLiveConfigSnapshot(env, "59");
    expect(loaded?.version).toBe("v1");
    expect(loaded?.token).toBe("ep1");
    expect(fetchMock).toHaveBeenCalledWith(
      buildLiveConfigTieredUrl("https://cfg.isuyee.com", "59", token),
      expect.objectContaining({ method: "GET" }),
    );
  });
});
