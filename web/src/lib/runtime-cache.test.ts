import { afterEach, expect, it, vi } from "vitest";
import { fetchCustomMetrics } from "./custom-metrics";

afterEach(() => vi.unstubAllGlobals());

it("bypasses previously cached HTTP metric definitions when refreshing", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, items: [] }) });
  vi.stubGlobal("fetch", fetchMock);
  await fetchCustomMetrics();
  expect(fetchMock).toHaveBeenCalledWith("/api/runtime/custom-metrics", { cache: "no-store", signal: undefined });
});

it("sends the admin Bearer for private metric formulas and keeps caller cancellation", async () => {
  vi.stubGlobal("localStorage", { getItem: () => "test-metric-session" });
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, items: [] }) });
  vi.stubGlobal("fetch", fetchMock);
  const controller = new AbortController();
  await fetchCustomMetrics(controller.signal);
  expect(fetchMock).toHaveBeenCalledWith("/api/runtime/custom-metrics", {
    cache: "no-store",
    signal: controller.signal,
    headers: { authorization: "Bearer test-metric-session" },
  });
});
