import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiFetch } from "./api";
import { clearToken, getToken } from "./auth";
import { sessionExpirySeconds, setTokenAndExpiry } from "./session-expiry";

const NOW = 1_800_000_000;
const TWO_MINUTES = 120_000;
const TTL = 43_200;
const REFRESH = "/api/admin/auth/refresh";
const refreshSuccess = () => Response.json({ ok: true, token: "renewed", token_type: "Bearer", expires_in: TTL });
const refreshRefused = () =>
  Response.json({ ok: false, error: "token refresh not available for legacy session" }, { status: 401 });

const assign = vi.fn();
let page: EventTarget & { visibilityState: string };

async function install() {
  const { installSessionRenewer } = await import("./session-renewer");
  installSessionRenewer();
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(NOW * 1000);
  assign.mockClear();
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
  page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("document", page);
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), { location: { pathname: "/campaigns", search: "", assign } }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Admin session renewal", () => {
  it("keeps a fresh legacy login after the first two-minute check", async () => {
    const fetch = vi.fn(async () => refreshRefused());
    vi.stubGlobal("fetch", fetch);
    await install();
    setTokenAndExpiry("legacy", NOW + TTL);

    await vi.advanceTimersByTimeAsync(TWO_MINUTES);

    expect(getToken()).toBe("legacy");
    expect(assign).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("#703: a fresh renewable login is not touched by the first two-minute check", async () => {
    const fetch = vi.fn(async () => refreshSuccess());
    vi.stubGlobal("fetch", fetch);
    setTokenAndExpiry("fresh-renewable", NOW + TTL);
    await install();

    await vi.advanceTimersByTimeAsync(TWO_MINUTES);

    expect(fetch).not.toHaveBeenCalled();
    expect(getToken()).toBe("fresh-renewable");
    expect(assign).not.toHaveBeenCalled();
  });

  it("renews once when the visible tab reaches the renewal window", async () => {
    const fetch = vi.fn(async () => refreshSuccess());
    vi.stubGlobal("fetch", fetch);
    setTokenAndExpiry("current", NOW + 1801);
    await install();
    expect(fetch).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    page.dispatchEvent(new Event("visibilitychange"));
    expect(fetch).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(REFRESH, expect.objectContaining({ method: "POST" }));
    expect(getToken()).toBe("renewed");
    expect(sessionExpirySeconds()).toBe(NOW + 1 + TTL);
  });

  it("keeps the session on refresh refusal but still logs out on a business 401", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => refreshRefused()),
    );
    setTokenAndExpiry("legacy", NOW + 1200);
    await install();
    await vi.advanceTimersByTimeAsync(0);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(getToken()).toBe("legacy");
    expect(sessionExpirySeconds()).toBe(NOW + 1200);
    expect(assign).not.toHaveBeenCalled();

    await expect(apiFetch("/api/admin/auth/me")).rejects.toMatchObject({ status: 401 });
    expect(getToken()).toBeNull();
    expect(sessionExpirySeconds()).toBeUndefined();
    expect(assign).toHaveBeenCalledOnce();
  });

  it.each([null, "new-login"])("ignores a late success after switching session to %s", async (replacement) => {
    let resolve!: (response: Response) => void;
    const fetch = vi.fn(() => new Promise<Response>((settle) => (resolve = settle)));
    vi.stubGlobal("fetch", fetch);
    setTokenAndExpiry("original", NOW + 1200);
    await install();
    expect(fetch).toHaveBeenCalledOnce();

    if (replacement) setTokenAndExpiry(replacement, NOW + TTL);
    else clearToken();
    resolve(refreshSuccess());
    await vi.advanceTimersByTimeAsync(0);

    expect(getToken()).toBe(replacement);
    expect(assign).not.toHaveBeenCalled();
    // #703: the stale response must not clobber the current session's expiry (it would rise to NOW+1+TTL if written back).
    expect(sessionExpirySeconds()).toBe(replacement ? NOW + TTL : NOW + 1200);
  });

  it("retries a network failure on the next check while the token remains valid", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(refreshSuccess()),
    );
    setTokenAndExpiry("current", NOW + 1200);
    await install();
    await vi.advanceTimersByTimeAsync(0);
    expect(getToken()).toBe("current");

    await vi.advanceTimersByTimeAsync(TWO_MINUTES);
    expect(getToken()).toBe("renewed");
  });

  it("keeps the current session when refresh returns malformed success data", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ok: true, expires_in: TTL })),
    );
    setTokenAndExpiry("current", NOW + 1200);
    await install();
    await vi.advanceTimersByTimeAsync(0);

    expect(fetch).toHaveBeenCalledOnce();
    expect(getToken()).toBe("current");
    expect(sessionExpirySeconds()).toBe(NOW + 1200);
  });

  it("does not try to renew an already expired token", async () => {
    const fetch = vi.fn(async () => refreshSuccess());
    vi.stubGlobal("fetch", fetch);
    setTokenAndExpiry("expired", NOW);
    await install();
    await vi.advanceTimersByTimeAsync(TWO_MINUTES);

    expect(fetch).not.toHaveBeenCalled();
  });
});
