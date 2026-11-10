import { describe, it, expect, vi, afterEach } from "vitest";
import { fetchSummary } from "./stats";

vi.mock("./auth", () => ({ getToken: () => null, clearToken: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

describe("fetchSummary", () => {
  it("sends the exclusive upper bound and selected campaign in the request", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, clicks: 2 })));
    vi.stubGlobal("fetch", fetchMock);
    await fetchSummary("2026-11-01T00:00:00.000Z", { untilIso: "2026-11-02T00:00:00.000Z", campaignId: "42" });
    const url = new URL(fetchMock.mock.calls[0][0], "https://example.com");
    expect(url.pathname).toBe("/api/stats/summary");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      since_iso: "2026-11-01T00:00:00.000Z",
      until_iso: "2026-11-02T00:00:00.000Z",
      campaign_id: "42",
    });
  });

  it("keeps the existing unbounded, all-campaign request when options are absent", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    vi.stubGlobal("fetch", fetchMock);
    await fetchSummary("2026-11-01T00:00:00.000Z");
    expect(Object.fromEntries(new URL(fetchMock.mock.calls[0][0], "https://example.com").searchParams)).toEqual({
      since_iso: "2026-11-01T00:00:00.000Z",
    });
  });
});
