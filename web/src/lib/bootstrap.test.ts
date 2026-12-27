import { afterEach, describe, expect, it, vi } from "vitest";
import { hydrateEdgeBootstrap, resetBootstrapWarmup, warmAdminBootstrap } from "./bootstrap";
import { loadRuntimeDisplay, onRuntimeDisplaySeeded, type RuntimeDisplay } from "./runtime-display";
import { queryClient } from "./query";

afterEach(() => {
  resetBootstrapWarmup();
  queryClient.clear();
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

  it("hydrateEdgeBootstrap 后再执行 warmAdminBootstrap 时，通知已订阅的展示配置监听者", async () => {
    vi.stubGlobal("window", {
      __DSH_INITIAL__: { currency: "USD", timezone: "Asia/Shanghai" },
    });
    vi.stubGlobal("localStorage", { getItem: () => "tok-2" });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, currency: "EUR", timezone: "Asia/Shanghai", customMetrics: [] }),
    });
    vi.stubGlobal("fetch", fetchMock);

    expect(hydrateEdgeBootstrap()).toBe(true);
    const updates: RuntimeDisplay[] = [];
    const unsubscribe = onRuntimeDisplaySeeded((value) => updates.push(value));
    try {
      await warmAdminBootstrap();
      expect(updates.at(-1)).toEqual({ currency: "EUR", timezone: "Asia/Shanghai", moneyDecimals: undefined });
    } finally {
      unsubscribe();
    }
  });
});

describe("hydrateEdgeBootstrap (#881 Phase 3 edge inline)", () => {
  it("优先读 window.__DSH_INITIAL__，预热展示配置与品牌缓存，不再依赖 __TC_BOOTSTRAP__", () => {
    vi.stubGlobal("window", {
      __DSH_INITIAL__: {
        currency: "CNY",
        timezone: "Asia/Shanghai",
        moneyDecimals: 2,
        branding: { logo: { url: "/api/branding/logo", mime: "image/png" }, favicon: null },
      },
    });
    expect(hydrateEdgeBootstrap()).toBe(true);
    return loadRuntimeDisplay().then((display) => {
      expect(display).toEqual({ currency: "CNY", timezone: "Asia/Shanghai", moneyDecimals: 2 });
      expect(queryClient.getQueryData(["branding"])).toEqual({
        logo: { url: "/api/branding/logo", mime: "image/png" },
        favicon: null,
      });
    });
  });

  it("无 window.__DSH_INITIAL__ 时回退旧 __TC_BOOTSTRAP__ 元素（时区/币种）", () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", {
      getElementById: () => ({ textContent: '{"currency":"USD","timezone":"UTC"}' }),
    });
    expect(hydrateEdgeBootstrap()).toBe(true);
    return loadRuntimeDisplay().then((display) => {
      expect(display).toEqual({ currency: "USD", timezone: "UTC" });
    });
  });
});
