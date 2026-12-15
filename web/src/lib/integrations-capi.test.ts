import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "./api";
import {
  dispatchCapiPlatform,
  emptyCapiDraft,
  fetchCapiStatus,
  normalizeCapiStatus,
  sameCapiPlatformView,
  saveCapiPlatform,
  testCapiPlatform,
} from "./integrations-capi";

vi.mock("./api", () => ({ apiFetch: vi.fn() }));

const apiMock = apiFetch as unknown as {
  mockResolvedValue: (value: unknown) => void;
  mock: { calls: Array<[string, Record<string, unknown> | undefined]> };
};

const facebook = { enabled: true, sourceId: "pixel-1", eventName: "Purchase", testEventCode: "" };
const tiktok = { enabled: false, sourceId: "", eventName: "Purchase", testEventCode: "" };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("integrations CAPI contract", () => {
  it("draft comparison only tracks user-editable fields", () => {
    const base = { enabled: false, sourceId: "pixel-1", eventName: "Purchase", testEventCode: "" };
    expect(sameCapiPlatformView(base, { ...base })).toBe(true);
    expect(sameCapiPlatformView(base, { ...base, cursor: "c1", cursorId: "id1" })).toBe(true);
    expect(sameCapiPlatformView(base, { ...base, enabled: true })).toBe(false);
    expect(sameCapiPlatformView(base, { ...base, sourceId: "pixel-2" })).toBe(false);
    expect(sameCapiPlatformView(base, { ...base, eventName: "Lead" })).toBe(false);
    expect(sameCapiPlatformView(base, { ...base, testEventCode: "TEST123" })).toBe(false);
  });

  it("uses the reference defaults for every platform draft", () => {
    expect(emptyCapiDraft()).toEqual({
      facebook: { enabled: false, sourceId: "", eventName: "Purchase", testEventCode: "" },
      tiktok: { enabled: false, sourceId: "", eventName: "Purchase", testEventCode: "" },
      google: { enabled: false, sourceId: "", eventName: "purchase", testEventCode: "" },
    });
  });

  it("normalizes missing google config, tokens and logs without changing present values", () => {
    const result = normalizeCapiStatus({
      config: { facebook, tiktok },
      tokens: { facebook: true },
      logs: undefined,
    });
    expect(result.config.google).toEqual({
      enabled: false,
      sourceId: "",
      eventName: "purchase",
      testEventCode: "",
    });
    expect(result.config.facebook).toEqual(facebook);
    expect(result.tokens).toEqual({ facebook: true, tiktok: false, google: false });
    expect(result.logs).toEqual([]);
  });

  it("preserves cached google token, logs and other platform config when a save response omits them", () => {
    const previous = normalizeCapiStatus({
      config: { facebook, tiktok },
      tokens: { facebook: true, google: true },
      logs: [
        {
          id: 1,
          created_at: "2026-12-14T00:00:00.000Z",
          status: 200,
          error: null,
          latency_ms: 12,
          metadata: null,
        },
      ],
    });
    const merged = normalizeCapiStatus(
      {
        config: { facebook: { ...facebook, sourceId: "pixel-2" }, tiktok: { ...tiktok, enabled: true } },
        tokens: { facebook: true, tiktok: false },
      },
      previous,
      "facebook",
    );
    expect(merged.config.facebook.sourceId).toBe("pixel-2");
    expect(merged.config.tiktok).toEqual(previous.config.tiktok);
    expect(merged.tokens.google).toBe(true);
    expect(merged.logs).toEqual(previous.logs);
  });

  it("fetches and normalizes the status endpoint", async () => {
    const signal = new AbortController().signal;
    apiMock.mockResolvedValue({ config: { facebook, tiktok }, tokens: { facebook: true }, logs: [] });
    const result = await fetchCapiStatus(signal);
    expect(apiMock.mock.calls[0][0]).toBe("/api/admin/integrations/capi");
    expect(apiMock.mock.calls[0][1]).toEqual({ signal });
    expect(result.config.facebook.enabled).toBe(true);
  });

  it("saves only the whitelisted fields and never submits a token", async () => {
    apiMock.mockResolvedValue({ config: { facebook, tiktok }, tokens: { facebook: true }, logs: [] });
    const draftWithSecret = { ...facebook, testEventCode: "code-1", token: "secret-token" };
    await saveCapiPlatform("facebook", draftWithSecret);
    const [path, options] = apiMock.mock.calls[0];
    expect(path).toBe("/api/admin/integrations/capi");
    expect(options?.method).toBe("PUT");
    expect(options?.headers).toEqual({ "content-type": "application/json" });
    const body = JSON.parse(String(options?.body)) as Record<string, unknown>;
    expect(body).toEqual({
      platform: "facebook",
      enabled: true,
      sourceId: "pixel-1",
      eventName: "Purchase",
      testEventCode: "code-1",
    });
    expect(body).not.toHaveProperty("token");
    expect(JSON.stringify(body)).not.toContain("secret-token");
  });

  it("posts test and dispatch payloads to their dedicated endpoints", async () => {
    apiMock.mockResolvedValue({ ok: true, status: 200, eventId: "event-1" });
    await testCapiPlatform("facebook");
    expect(apiMock.mock.calls[0][0]).toBe("/api/admin/integrations/capi/test");
    expect(apiMock.mock.calls[0][1]?.method).toBe("POST");
    expect(JSON.parse(String(apiMock.mock.calls[0][1]?.body))).toEqual({ platform: "facebook" });

    apiMock.mockResolvedValue({ ok: true, summaries: [] });
    await dispatchCapiPlatform("tiktok");
    expect(apiMock.mock.calls[1][0]).toBe("/api/admin/integrations/capi/dispatch");
    expect(apiMock.mock.calls[1][1]?.method).toBe("POST");
    expect(JSON.parse(String(apiMock.mock.calls[1][1]?.body))).toEqual({ platform: "tiktok" });
  });
});
