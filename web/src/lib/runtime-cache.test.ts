import { afterEach, expect, it, vi } from "vitest";
import { fetchCustomMetrics } from "./custom-metrics";

afterEach(() => vi.unstubAllGlobals());

it("bypasses previously cached HTTP metric definitions when refreshing", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, items: [] }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  await fetchCustomMetrics();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("/api/runtime/custom-metrics");
  expect(init.cache).toBe("no-store");
  expect(init.signal).toBeInstanceOf(AbortSignal);
});

it("sends the admin Bearer for private metric formulas and keeps caller cancellation", async () => {
  vi.stubGlobal("localStorage", { getItem: () => "test-metric-session" });
  let capturedSignal: AbortSignal | undefined;
  const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
    capturedSignal = init?.signal ?? undefined;
    return Promise.resolve(new Response(JSON.stringify({ ok: true, items: [] }), { status: 200 }));
  });
  vi.stubGlobal("fetch", fetchMock);
  const controller = new AbortController();
  await fetchCustomMetrics(controller.signal);
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("/api/runtime/custom-metrics");
  expect(init.cache).toBe("no-store");
  expect(new Headers(init.headers).get("authorization")).toBe("Bearer test-metric-session");
  expect(capturedSignal?.aborted).toBe(false);

  const abortedController = new AbortController();
  abortedController.abort("cancelled");
  await fetchCustomMetrics(abortedController.signal);
  expect(capturedSignal?.aborted).toBe(true);
});
