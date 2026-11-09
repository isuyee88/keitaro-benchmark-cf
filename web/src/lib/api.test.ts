import { afterEach, describe, expect, it, vi } from "vitest";

import { apiFetch } from "./api";

afterEach(() => vi.unstubAllGlobals());

describe("API validation errors", () => {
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
});
