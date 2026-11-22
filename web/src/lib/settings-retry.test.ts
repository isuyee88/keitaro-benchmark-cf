// settings-retry.test.ts —— Issue #437: retry decision, backoff, error text.
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mergeStoredSettings, SETTINGS_KEYS } from "../../../src/lib/settings";
import { fetchSettings } from "./settings";
import * as api from "./api";
import { ApiError } from "./api";
import {
  MAX_RETRIES,
  RETRY_BASE_DELAY_MS,
  RETRY_MAX_DELAY_MS,
  formatSettingsError,
  parseSettingsResponse,
  shouldRetrySettings,
  isRetryableError,
  retryDelayMs,
} from "./settings-retry";

afterEach(() => vi.restoreAllMocks());

describe("fetchSettings", () => {
  it("validates the API response before returning it", async () => {
    const malformed = { ok: true, keys: [], settings: {}, postback: {} };
    vi.spyOn(api, "apiFetch").mockResolvedValue(malformed);
    await expect(fetchSettings()).rejects.toThrow("postback.path");
    expect(api.apiFetch).toHaveBeenCalledWith("/api/admin/settings");
  });
});

describe("parseSettingsResponse", () => {
  const bundle = {
    ok: true,
    keys: SETTINGS_KEYS,
    settings: mergeStoredSettings([]),
    postback: { path: "/api/postback", key: "", method: "POST" },
  };

  it("accepts the Settings GET contract", () => {
    expect(parseSettingsResponse(bundle)).toBe(bundle);
  });

  it("reports a malformed conversion item without automatic retries and recovers on manual retry", async () => {
    const client = new QueryClient();
    const malformed = {
      ...bundle,
      settings: { ...bundle.settings, conversion_types: { items: [{ id: "sale", values: [], nextStatuses: [] }] } },
    };
    let calls = 0;
    const load = () =>
      client.fetchQuery({
        queryKey: ["settings"],
        retry: shouldRetrySettings,
        retryDelay: 0,
        queryFn: async () => parseSettingsResponse(++calls === 1 ? malformed : bundle),
      });
    try {
      await expect(load()).rejects.toThrow("settings.conversion_types.items.0.name");
      expect(formatSettingsError(client.getQueryState(["settings"])?.error)).toContain("items.0.name");
      expect(calls).toBe(1);
      await expect(load()).resolves.toBe(bundle);
      expect(calls).toBe(2);
    } finally {
      client.clear();
    }
  });

  it.each([
    [
      "settings.postback.aliases.subid",
      { ...bundle, settings: { ...bundle.settings, postback: { aliases: { status: [] } } } },
    ],
    ["settings.geo_profiles.items", { ...bundle, settings: { ...bundle.settings, geo_profiles: {} } }],
    [
      "settings.templates.sources.0.slots.0.enabled",
      {
        ...bundle,
        settings: {
          ...bundle.settings,
          templates: {
            sources: [
              {
                id: "s",
                name: "source",
                transMode: null,
                tokenString: null,
                slots: [{ key: "cost", parameter: "cost", placeholder: "{cost}", label: "Cost", role: null }],
                basedOn: [],
              },
            ],
            networks: [],
          },
        },
      },
    ],
  ])("rejects malformed shared settings data at %s", (path, malformed) => {
    expect(() => parseSettingsResponse(malformed)).toThrow(path);
  });

  it("rejects missing data and reports its path", () => {
    expect(() => parseSettingsResponse({ ...bundle, settings: { ...bundle.settings, main: null } })).toThrow(
      "settings.main",
    );
  });
});

describe("isRetryableError", () => {
  it("retries raw network failures and timeouts (status 0)", () => {
    expect(isRetryableError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isRetryableError(new ApiError("请求超时（15000ms）", 0, "timeout"))).toBe(true);
  });

  it("retries server-side 5xx transient errors", () => {
    expect(isRetryableError(new ApiError("HTTP 502", 502))).toBe(true);
    expect(isRetryableError(new ApiError("HTTP 503", 503))).toBe(true);
  });

  it("does not retry stable 4xx contract errors", () => {
    expect(isRetryableError(new ApiError("HTTP 400", 400))).toBe(false);
    expect(isRetryableError(new ApiError("HTTP 401", 401))).toBe(false);
    expect(isRetryableError(new ApiError("not found", 404))).toBe(false);
  });

  it("retries arbitrary unknown throws defensively", () => {
    expect(isRetryableError("string error")).toBe(true);
    expect(isRetryableError(undefined)).toBe(true);
    expect(isRetryableError(new Error("boom"))).toBe(true);
  });
});

describe("Settings query retries", () => {
  function makeClient() {
    return new QueryClient({ defaultOptions: { queries: { retry: shouldRetrySettings, retryDelay: 0 } } });
  }

  it("recovers after the first transient failure", async () => {
    const client = makeClient();
    let calls = 0;
    const result = await client.fetchQuery({
      queryKey: ["settings-test"],
      queryFn: async () => {
        calls++;
        if (calls === 1) throw new ApiError("HTTP 503", 503);
        return "loaded";
      },
    });
    expect(result).toBe("loaded");
    expect(calls).toBe(2);
    client.clear();
  });

  it("keeps the last error after automatic retries and succeeds on manual retry", async () => {
    const client = makeClient();
    let calls = 0;
    await expect(
      client.fetchQuery({
        queryKey: ["settings-test"],
        queryFn: async () => {
          calls++;
          throw new ApiError("HTTP 503", 503);
        },
      }),
    ).rejects.toMatchObject({ status: 503 });
    expect(calls).toBe(MAX_RETRIES + 1);
    const retry = await client.fetchQuery({
      queryKey: ["settings-test"],
      queryFn: async () => {
        calls++;
        return "recovered";
      },
      retry: false,
    });
    expect(retry).toBe("recovered");
    expect(calls).toBe(MAX_RETRIES + 2);
    client.clear();
  });
});

describe("retryDelayMs (exponential backoff)", () => {
  it("grows exponentially from the base and is capped", () => {
    expect(retryDelayMs(0)).toBe(RETRY_BASE_DELAY_MS);
    expect(retryDelayMs(1)).toBe(RETRY_BASE_DELAY_MS * 2);
    expect(retryDelayMs(2)).toBe(RETRY_BASE_DELAY_MS * 4);
    // Beyond the cap rounds to the max.
    const capped = retryDelayMs(20);
    expect(capped).toBe(RETRY_MAX_DELAY_MS);
    expect(capped).toBeLessThanOrEqual(RETRY_MAX_DELAY_MS);
  });

  it("never returns a delay beyond the cap for any retry within MAX_RETRIES", () => {
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      expect(retryDelayMs(attempt)).toBeLessThanOrEqual(RETRY_MAX_DELAY_MS);
    }
  });
});

describe("formatSettingsError", () => {
  it("explains a timeout instead of leaking raw fetch text", () => {
    expect(formatSettingsError(new ApiError("请求超时（15000ms）", 0, "timeout"))).toContain("超时");
  });

  it("explains server 5xx failures with the status", () => {
    expect(formatSettingsError(new ApiError("HTTP 502", 502))).toContain("502");
  });

  it("keeps the server contract message for stable 4xx errors", () => {
    expect(formatSettingsError(new ApiError("validation failed", 400))).toBe("设置加载失败：validation failed");
  });

  it("gives a friendly offline message for raw network failures", () => {
    expect(formatSettingsError(new TypeError("Failed to fetch"))).toContain("无法连接服务器");
  });
});
