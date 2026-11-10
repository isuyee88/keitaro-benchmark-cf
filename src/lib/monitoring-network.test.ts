import { afterEach, describe, expect, it, vi } from "vitest";
import { extractMonitoringUrl, monitoringRequest, safeMonitoringUrl } from "./monitoring-network";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Monitoring outbound boundaries", () => {
  it.each([
    "http://localhost/",
    "https://a.local/",
    "http://2130706433/",
    "https://[::1]/",
    "https://[::ffff:127.0.0.1]/",
    "http://169.254.169.254/",
    "https://10.0.0.1/",
    "https://user:secret@example.com/",
    "https://example.com:8443/",
    "ftp://example.com/",
    "https://{host}/",
    "https://example.com/{token}",
    "https://intranet/",
    "https://example.com/a b",
  ])("rejects non-public, templated or credentialed URL %s", (url) => {
    expect(safeMonitoringUrl(url)).toBe(false);
  });

  it("permits concrete HTTP probes and requires HTTPS for replacement destinations", () => {
    expect(safeMonitoringUrl("http://target.example/path?key=value")).toBe(true);
    expect(safeMonitoringUrl("http://target.example/path", true)).toBe(false);
    expect(safeMonitoringUrl("https://target.example/path", true)).toBe(true);
  });

  it("preserves byte-accurate UTF-8 decoding across stream chunk boundaries", async () => {
    const bytes = new TextEncoder().encode("healthy 内容");
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, 9));
        controller.enqueue(bytes.slice(9));
        controller.close();
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream)));
    expect(await monitoringRequest("https://target.example/", { readBody: true })).toEqual({
      status: 200,
      body: "healthy 内容",
    });
  });

  it("enforces bytes rather than JS string length when reading chunked bodies", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("中".repeat(22_000)));
      },
      cancel,
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream)));
    await expect(monitoringRequest("https://target.example/", { readBody: true })).rejects.toMatchObject({
      code: "body-limit",
    });
    expect(cancel).toHaveBeenCalled();
  });

  it("cancels bodies rejected by content length without buffering them", async () => {
    const cancel = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(new Response(new ReadableStream({ cancel }), { headers: { "content-length": "70000" } })),
    );
    await expect(monitoringRequest("https://target.example/", { readBody: true })).rejects.toMatchObject({
      code: "body-limit",
    });
    expect(cancel).toHaveBeenCalled();
  });

  it("uses one deadline for a stalled response body and cancels the reader", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new ReadableStream({ cancel }))));
    const result = expect(monitoringRequest("https://target.example/", { readBody: true })).rejects.toMatchObject({
      code: "fetch-error",
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await result;
    expect(cancel).toHaveBeenCalled();
  });

  it("bounds a fetch that never resolves even if its implementation ignores the signal", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => new Promise(() => {})),
    );
    const result = expect(monitoringRequest("https://target.example/")).rejects.toMatchObject({ code: "fetch-error" });
    await vi.advanceTimersByTimeAsync(5_000);
    await result;
  });

  it("cancels status-only bodies and never sends ambient credentials to webhooks", async () => {
    const cancel = vi.fn();
    const fetcher = vi.fn().mockResolvedValue(new Response(new ReadableStream({ cancel })));
    vi.stubGlobal("fetch", fetcher);
    await monitoringRequest("https://hook.example/", { method: "POST", body: '{"event":"safe"}', eventId: "event-id" });
    expect(fetcher).toHaveBeenCalledWith(
      "https://hook.example/",
      expect.objectContaining({
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/json", "idempotency-key": "event-id" },
      }),
    );
    expect(cancel).toHaveBeenCalled();
  });

  it("sanitizes arbitrary external exception messages", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("token=secret header=private")));
    await expect(monitoringRequest("https://target.example/")).rejects.toThrow(/^fetch-error$/);
  });
});

describe("Monitoring rotator extraction", () => {
  it("normalizes one safe URL and decodes only harmless ampersands in HTML links", () => {
    expect(extractMonitoringUrl(" example.com ")).toBe("https://example.com/");
    expect(extractMonitoringUrl('<a href="https://example.com/?x=1&amp;y=2">Go</a>')).toBe(
      "https://example.com/?x=1&y=2",
    );
  });
  it.each([
    "",
    "javascript:alert(1)",
    "https://user:password@example.com/",
    "https://example.com/{macro}",
    '<!-- <a href="https://example.com/">Comment</a> -->',
    "<script>\"<a href='https://example.com/'>Script</a>\"",
    '<textarea><a href="https://example.com/">Text</a></textarea>',
    '<a href="/relative">Ambiguous base</a>',
  ])("does not infer executable or unsafe destination from %s", (body) => {
    expect(extractMonitoringUrl(body)).toBeNull();
  });
});
