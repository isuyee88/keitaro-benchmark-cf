import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../../types";

const mockAuth = vi.fn();
const mockLoadRuntime = vi.fn();
const mockParseInput = vi.fn();
const mockResolveAttribution = vi.fn();
const mockSettle = vi.fn();
const mockPersist = vi.fn();
const mockResponders = {
  recordInboundLog: vi.fn().mockResolvedValue(undefined),
  rejectWith200: vi.fn(),
};

vi.mock("./auth", () => ({
  authenticatePostbackRequest: (...args: unknown[]) => mockAuth(...args),
}));
vi.mock("../../lib/runtime-settings", () => ({
  loadRuntimeSettings: (...args: unknown[]) => mockLoadRuntime(...args),
}));
vi.mock("./input", () => ({
  parsePostbackInput: (...args: unknown[]) => mockParseInput(...args),
}));
vi.mock("./attribution", () => ({
  resolvePostbackClickAttribution: (...args: unknown[]) => mockResolveAttribution(...args),
}));
vi.mock("./settlement", () => ({
  settlePostbackConversion: (...args: unknown[]) => mockSettle(...args),
}));
vi.mock("./write-and-effects", () => ({
  persistPostbackAndScheduleEffects: (...args: unknown[]) => mockPersist(...args),
}));
vi.mock("./responses", () => ({
  createPostbackResponders: () => mockResponders,
}));

import { handlePostback } from "./handler";

function createApp() {
  const app = new Hono<{ Bindings: Env }>();
  app.get("/api/postback", handlePostback);
  return app;
}

describe("handlePostback queue fast-path (#1780 Slice 2.3f)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth.mockResolvedValue({ ok: true, authNetworkId: "net-1", authEntity: undefined });
    mockLoadRuntime.mockResolvedValue({});
    mockParseInput.mockResolvedValue({
      ok: true,
      data: {
        body: { clickId: "clk-123", conversionId: "tid-9", status: "approved" },
        normalizedStatus: { status: "approved", statusRaw: "approved", recognized: true },
        payout: 12.5,
        revenue: 12.5,
        currency: "USD",
      },
    });
    mockResolveAttribution.mockResolvedValue({
      ok: true,
      clickPayload: { clickId: "clk-123", campaignId: "cmp-1" },
    });
    mockSettle.mockResolvedValue({ ok: true, settled: {} });
    mockPersist.mockResolvedValue(new Response(JSON.stringify({ ok: true, sync: true }), { status: 200 }));
  });

  it("enqueues and returns HTTP 200 immediately when POSTBACK_INGEST_MODE=queue and binding exists", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const app = createApp();
    const res = await app.request("/api/postback?subid=clk-123&tid=tid-9&status=approved", { method: "GET" }, {
      POSTBACK_INGEST_MODE: "queue",
      POSTBACK_INGEST_DELAY_SEC: "12",
      POSTBACK_QUEUE: { send },
    } as unknown as Env);

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.queued).toBe(true);
    expect(body.delaySeconds).toBe(12);
    expect(send).toHaveBeenCalledTimes(1);
    expect(mockResolveAttribution).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
    expect(mockPersist).not.toHaveBeenCalled();
  });

  it("falls back to sync path when queue send fails", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const send = vi.fn().mockRejectedValue(new Error("queue down"));
    const app = createApp();
    const res = await app.request("/api/postback?subid=clk-123&tid=tid-9", { method: "GET" }, {
      POSTBACK_INGEST_MODE: "queue",
      POSTBACK_QUEUE: { send },
    } as unknown as Env);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, sync: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(mockResolveAttribution).toHaveBeenCalledTimes(1);
    expect(mockPersist).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it("uses sync path untouched when POSTBACK_INGEST_MODE is not queue", async () => {
    const send = vi.fn();
    const app = createApp();
    const res = await app.request("/api/postback?subid=clk-123&tid=tid-9", { method: "GET" }, {
      POSTBACK_INGEST_MODE: "sync",
      POSTBACK_QUEUE: { send },
    } as unknown as Env);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, sync: true });
    expect(send).not.toHaveBeenCalled();
    expect(mockResolveAttribution).toHaveBeenCalledTimes(1);
  });
});
