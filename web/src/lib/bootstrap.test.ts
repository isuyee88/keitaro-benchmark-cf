import { afterEach, describe, expect, it, vi } from "vitest";
import { resetBootstrapWarmup, warmAdminBootstrap } from "./bootstrap";
import { loadRuntimeDisplay } from "./runtime-display";

afterEach(() => {
  resetBootstrapWarmup();
  vi.unstubAllGlobals();
});

describe("warmAdminBootstrap (#881 Phase 3)", () => {
  it("从 /api/admin/bootstrap 预热 currency/timezone，后续 loadRuntimeDisplay 不再重复请求", async () => {
    vi.stubGlobal("localStorage", { getItem: () => "tok-1" });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, currency: "EUR", timezone: "UTC", customMetrics: [] }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await warmAdminBootstrap();
    const display = await loadRuntimeDisplay();
    expect(display).toEqual({ currency: "EUR", timezone: "UTC" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/admin/bootstrap", {
      cache: "no-store",
      headers: { authorization: "Bearer tok-1" },
    });
  });
});
