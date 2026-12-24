import { afterEach, describe, expect, it, vi } from "vitest";

import { isFreshReadWindow, resetFreshReadForTest } from "./admin-fresh-read";
import { ApiError, apiFetch } from "./api";
import { getToken, setToken } from "./auth";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetFreshReadForTest();
});

describe("API validation errors", () => {
  it("keeps deep bookmark fragments out of the login HTTP query after a 401", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ok: false }, { status: 401 })));
    const assign = vi.fn();
    const hash = "#cursors=" + "x".repeat(70_000);
    vi.stubGlobal("window", { location: { pathname: "/reports/clicks", search: "?page=999", hash, assign } });
    await expect(apiFetch("/api/admin/clicks")).rejects.toMatchObject({ status: 401 });
    expect(assign).toHaveBeenCalledWith("/login?next=%2Freports%2Fclicks%3Fpage%3D999" + hash);
  });
  it("retains the API deadline with a caller signal without aborting that caller", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockImplementation(
      (_path: string, options: RequestInit) =>
        new Promise((_resolve, reject) => {
          options.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
            once: true,
          });
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const caller = new AbortController();
    const expected = expect(
      apiFetch("/api/report/progression", { signal: caller.signal, timeoutMs: 25 }),
    ).rejects.toMatchObject({
      status: 0,
      code: "timeout",
    });
    await vi.advanceTimersByTimeAsync(25);
    await expected;
    expect(caller.signal.aborted).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("handles an invalid JSON error safely and leaves login401 handling to its form", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not-json", { status: 401 })));
    const assign = vi.fn();
    vi.stubGlobal("window", { location: { pathname: "/login", search: "", assign } });
    await expect(apiFetch("/api/admin/auth/login")).rejects.toMatchObject({ status: 401, message: "HTTP 401" });
    expect(assign).not.toHaveBeenCalled();
  });
  it("forwards caller cancellation so a replaced Flow query stops without a timeout error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        (_path: string, options: RequestInit) =>
          new Promise((_resolve, reject) => {
            options.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
              once: true,
            });
          }),
      ),
    );
    const controller = new AbortController();
    const pending = apiFetch("/api/report/progression", { signal: controller.signal, timeoutMs: 25 });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
  it("includes field paths and messages from the server validation envelope", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json(
          {
            ok: false,
            error: "validation failed",
            issues: [
              { path: "cookies_ttl", message: "Must be at least 1" },
              { path: "rows.0.weight", message: "Must be positive" },
            ],
          },
          { status: 400 },
        ),
      ),
    );

    await expect(apiFetch("/api/admin/campaigns")).rejects.toMatchObject({
      status: 400,
      message: "validation failed: cookies_ttl: Must be at least 1; rows.0.weight: Must be positive",
    });
  });

  it("ignores malformed issue entries and preserves ordinary API errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { ok: false, error: "not found", code: "missing", issues: [null, { path: {}, message: [] }] },
            { status: 404 },
          ),
        ),
    );

    await expect(apiFetch("/api/admin/campaigns/missing")).rejects.toMatchObject({
      status: 404,
      code: "missing",
      message: "not found",
    });
  });

  it("exposes typed field issues while keeping the composed message contract (#621)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json(
          {
            ok: false,
            error: "validation failed",
            issues: [
              { path: "name", message: "Name is required" },
              { path: "url", message: "URL must be https" },
              { path: "rows.0.weight", message: "Must be positive" },
            ],
          },
          { status: 400 },
        ),
      ),
    );

    const err = (await apiFetch("/api/admin/offers").catch((e: unknown) => e)) as ApiError;
    expect(err).toMatchObject({
      status: 400,
      message: "validation failed: name: Name is required; url: URL must be https; rows.0.weight: Must be positive",
    });
    expect(err.fieldIssues).toEqual([
      { path: "name", message: "Name is required" },
      { path: "url", message: "URL must be https" },
      { path: "rows.0.weight", message: "Must be positive" },
    ]);
  });

  it("returns empty field issues when no server envelope is present (#621)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ ok: false, status: 400, error: "validation failed" }, { status: 400 })),
    );
    const err = (await apiFetch("/api/admin/offers").catch((e: unknown) => e)) as ApiError;
    expect(err.fieldIssues).toEqual([]);
    expect(err.message).toBe("validation failed");
  });
});

describe("apiFetch cancellation and timeout", () => {
  it("keeps timeout active until the response body is read", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        return {
          ok: true,
          status: 200,
          text: () =>
            new Promise<string>((_resolve, reject) => {
              init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
                once: true,
              });
            }),
        } as Response;
      }),
    );

    const pending = apiFetch("/slow-body", { timeoutMs: 25 });
    const rejected = expect(pending).rejects.toMatchObject({ code: "timeout" });
    await vi.advanceTimersByTimeAsync(25);
    await rejected;
  });

  it("propagates caller cancellation and supports HeadersInit forms", async () => {
    const caller = new AbortController();
    let request: RequestInit | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        request = init;
        return new Response(JSON.stringify({ ok: true }));
      }),
    );
    await apiFetch("/headers", {
      signal: caller.signal,
      headers: new Headers([["x-test", "yes"]]),
    });
    expect(new Headers(request?.headers).get("x-test")).toBe("yes");

    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
              once: true,
            });
          }),
      ),
    );
    const pending = apiFetch("/cancel", { signal: caller.signal });
    caller.abort();
    await expect(pending).rejects.toBeInstanceOf(DOMException);
    expect((await pending.catch((error) => error)) as unknown).not.toBeInstanceOf(ApiError);
  });
});

describe("admin 写后新鲜窗口", () => {
  it("成功的 admin 写打开 fresh 窗口；失败的写与 GET 不打开", async () => {
    resetFreshReadForTest();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 })));
    await apiFetch("/api/admin/offers/1", { method: "PUT", body: "{}" });
    expect(isFreshReadWindow()).toBe(true);

    resetFreshReadForTest();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: false, error: "boom" }), { status: 500 })),
    );
    await expect(apiFetch("/api/admin/offers/1", { method: "PUT", body: "{}" })).rejects.toBeInstanceOf(ApiError);
    expect(isFreshReadWindow()).toBe(false);

    resetFreshReadForTest();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, rows: [] }), { status: 200 })),
    );
    await apiFetch("/api/admin/offers?limit=1");
    expect(isFreshReadWindow()).toBe(false);
  });
});

describe("#619 损坏 2xx 伪成功拒绝", () => {
  it.each([
    ["200 HTML", "<html>not json</html>"],
    ["坏 JSON", "not-json"],
    ["空正文", ""],
    ["字面 null", "null"],
    ["JSON 标量", "42"],
  ])("%s → 结构化协议错误，无 fresh 误标", async (_label, body) => {
    resetFreshReadForTest();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status: 200 })));
    const err = (await apiFetch("/api/admin/offers/1", { method: "PUT", body: "{}" }).catch(
      (e: unknown) => e,
    )) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 200, code: "invalid_response" });
    expect(isFreshReadWindow()).toBe(false);
  });

  it("管理 JSON 面的数组 2xx 响应 → 协议错误且无 fresh（无真实裸数组端点）", async () => {
    resetFreshReadForTest();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify([{ row: 1 }]), { status: 200 })));
    const err = (await apiFetch("/api/admin/offers", { method: "PUT", body: "{}" }).catch(
      (e: unknown) => e,
    )) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 200, code: "invalid_response" });
    expect(isFreshReadWindow()).toBe(false);
  });

  it("合法对象信封保持成功与 fresh 语义（回归）", async () => {
    resetFreshReadForTest();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 })));
    await apiFetch("/api/admin/offers/1", { method: "PUT", body: "{}" });
    expect(isFreshReadWindow()).toBe(true);
  });

  it("损坏 2xx 只抛协议错误，不触发 401 会话清理/跳转", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html></html>", { status: 200 })));
    const assign = vi.fn();
    vi.stubGlobal("window", { location: { pathname: "/reports/trends", search: "", assign } });
    await expect(apiFetch("/api/report/over?bucket=day")).rejects.toMatchObject({ code: "invalid_response" });
    expect(assign).not.toHaveBeenCalled();
  });
});

describe("#619/#614 401 会话守卫（旧请求 401 不清当前会话）", () => {
  function memoryStorage(store: Map<string, string>) {
    return {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, String(value)),
      removeItem: (key: string) => void store.delete(key),
    };
  }

  it("同一文档下旧 token 的 401 不清掉已更换的新会话、不触发跳转", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", memoryStorage(store));
    setToken("old-token");
    const assign = vi.fn();
    vi.stubGlobal("window", { location: { pathname: "/reports/offers", search: "", assign } });
    let resolveFetch!: (res: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (resolveFetch = resolve))),
    );
    const pending = apiFetch("/api/admin/auth/me");
    // 旧请求在途时会话已更换为 reader 的新 token
    setToken("new-reader-token");
    resolveFetch(new Response(JSON.stringify({ ok: false, error: "unauthorized" }), { status: 401 }));
    await expect(pending).rejects.toMatchObject({ status: 401 });
    expect(getToken()).toBe("new-reader-token");
    expect(assign).not.toHaveBeenCalled();
  });

  it("当前会话真实 401 仍清 token 并回登录页（既有行为）", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", memoryStorage(store));
    setToken("current-token");
    const assign = vi.fn();
    vi.stubGlobal("window", { location: { pathname: "/reports/trends", search: "", assign } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: false }), { status: 401 })));
    await expect(apiFetch("/api/admin/offers")).rejects.toMatchObject({ status: 401 });
    expect(store.has("admin.token")).toBe(false);
    expect(assign).toHaveBeenCalled();
  });

  it("显式 Authorization 头且会话未更换时 401 行为保持（不回归）", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", memoryStorage(store));
    setToken("current-token");
    const assign = vi.fn();
    vi.stubGlobal("window", { location: { pathname: "/reports/clicks", search: "", assign } });
    let headers: Headers | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        headers = new Headers(init?.headers);
        return new Response(JSON.stringify({ ok: false }), { status: 401 });
      }),
    );
    await expect(
      apiFetch("/api/admin/clicks", { headers: { authorization: "Bearer explicit-token" } }),
    ).rejects.toMatchObject({ status: 401 });
    expect(headers?.get("authorization")).toBe("Bearer explicit-token");
    expect(assign).toHaveBeenCalled();
  });

  it("login 自身 401 不触发会话清理/跳转（既有契约）", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", memoryStorage(store));
    setToken("old-token");
    const assign = vi.fn();
    vi.stubGlobal("window", { location: { pathname: "/login", search: "", assign } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not-json", { status: 401 })));
    await expect(apiFetch("/api/admin/auth/login")).rejects.toMatchObject({ status: 401 });
    expect(store.get("admin.token")).toBe("old-token");
    expect(assign).not.toHaveBeenCalled();
  });

  it("在管理端与报表请求间自动往返透传 x-d1-bookmark (#665 P2)", async () => {
    resetFreshReadForTest();
    const sent: (string | null)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        sent.push(new Headers(init?.headers).get("x-d1-bookmark"));
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "x-d1-bookmark": sent.length === 1 ? "bm-write-10" : "bm-read-11" },
        });
      }),
    );

    await apiFetch("/api/admin/offers", { method: "POST", body: "{}" });
    await apiFetch("/api/admin/offers?limit=25");
    await apiFetch("/api/report?group=campaign");
    await apiFetch("/api/stats");
    await apiFetch("/api/attribution?since_iso=2026-12-01T00:00:00Z");
    expect(sent).toEqual([null, "bm-write-10", "bm-read-11", "bm-read-11", "bm-read-11"]);
  });
});
