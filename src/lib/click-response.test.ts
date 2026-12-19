import { describe, expect, it, vi } from "vitest";
import {
  createOfferResponse,
  createOfferResponseAsync,
  isPublicHttpUrl,
  normalizeRedirectType,
} from "./click-response";

describe("Offer redirect response", () => {
  it.each(["301", "302", "meta", "js"])("normalizes supported %s without changing its value", (value) => {
    expect(normalizeRedirectType(value)).toBe(value);
  });

  it.each([undefined, null, "", "307", 301, {}, "META"])("defaults legacy or invalid %j to 302", (value) => {
    expect(normalizeRedirectType(value)).toBe("302");
  });

  it.each(["301", "302"] as const)("returns HTTP %s with the complete final destination", async (type) => {
    const target = "https://offer.example/path?subid=signed.token&extra=1#section";
    const response = createOfferResponse(target, type);
    expect(response.status).toBe(Number(type));
    expect(response.headers.get("location")).toBe(target);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("");
  });

  it("keeps legacy configuration on HTTP 302", () => {
    expect(createOfferResponse("https://offer.example/", undefined).status).toBe(302);
    expect(createOfferResponse("https://offer.example/", "unknown").status).toBe(302);
  });

  it("accepts configured HTTP targets for all supported redirect modes", () => {
    for (const type of ["301", "302", "meta", "js"]) {
      expect(createOfferResponse("http://offer.example/?subid=token", type).status).toBe(
        type === "301" ? 301 : type === "302" ? 302 : 200,
      );
    }
  });

  it.each(["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "/relative", "https://"])(
    "rejects invalid or non-HTTP(S) snapshot target %s before navigation",
    async (target) => {
      for (const type of ["301", "302", "meta", "js"]) {
        const response = createOfferResponse(target, type);
        expect(response.status).toBe(404);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.headers.get("location")).toBeNull();
        expect(await response.text()).toBe("");
      }
    },
  );

  it("encodes meta refresh and its fallback link as HTML attributes", async () => {
    const target = "https://offer.example/?a=\"&b='&c=</script><script>alert(1)</script>#fragment";
    const response = createOfferResponse(target, "meta");
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("content-type")).toMatch(/^text\/html; charset=utf-8$/i);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(html).toContain(
      '<meta http-equiv="refresh" content="0;url=https://offer.example/?a=&quot;&amp;b=&#39;&amp;c=&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;#fragment">',
    );
    expect(html).toContain(
      '<a href="https://offer.example/?a=&quot;&amp;b=&#39;&amp;c=&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;#fragment">',
    );
    expect(html).not.toContain("<script>");
  });

  it("encodes JavaScript separately from HTML without permitting a script terminator", async () => {
    const target = "https://offer.example/?a=\"&b='&c=</script><script>alert(1)</script>&d=\u2028\u2029#fragment";
    const response = createOfferResponse(target, "js");
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("content-type")).toMatch(/^text\/html; charset=utf-8$/i);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(html.match(/<script>/g)).toHaveLength(1);
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    const script = html.match(/<script>(.*?)<\/script>/s)?.[1];
    expect(script).toContain("window.location.replace(");
    expect(script).not.toContain("&quot;");
    expect(script).not.toContain("</script>");
    expect(script).not.toContain("\u2028");
    expect(script).not.toContain("\u2029");
    const argument = script?.slice("window.location.replace(".length, -2);
    expect(JSON.parse(argument!)).toBe(target);
    expect(html).toContain("&lt;/script&gt;");
  });

  // #348：redirect 类型补 REMOTE / FormSubmit / CURL（A1 差异表 #12）。
  // 口径出处：docs.keitaro.io/en/campaigns-and-streams/redirects.html
  describe("#348 redirect types", () => {
    it.each(["remote", "formsubmit", "curl"])("normalizes supported %s without changing its value", (value) => {
      expect(normalizeRedirectType(value)).toBe(value);
    });

    it("renders FormSubmit as an auto-submitting POST form with escaped query fields", async () => {
      const target = 'https://offer.example/land?a="&b=</script>';
      const response = createOfferResponse(target, "formsubmit");
      const html = await response.text();
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("content-type")).toMatch(/^text\/html; charset=utf-8$/i);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(html).toContain('<form method="POST" action="https://offer.example/land">');
      expect(html).toContain('<input type="hidden" name="a" value="&quot;">');
      expect(html).toContain('<input type="hidden" name="b" value="&lt;/script&gt;">');
      expect(html).toContain("document.forms[0].submit()");
      expect(html).not.toContain('value="</script>');
    });

    it("keeps the sync creator on HTTP 302 for REMOTE/CURL (legacy callers; the click main chain uses the async path)", () => {
      // 点击主链已切换到 createOfferResponseAsync（#108）；同步 creator 仅保留给旧调用点/快照兼容，
      // 对 remote/curl 仍保守回落 302 直跳。
      for (const type of ["remote", "curl"]) {
        const response = createOfferResponse("https://offer.example/land", type);
        expect(response.status).toBe(302);
        expect(response.headers.get("location")).toBe("https://offer.example/land");
      }
    });

    it("REMOTE fetches the URL, treats the body as the next URL and issues HTTP 302", async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response("https://final.example/lander\n", { status: 200 }));
      const response = await createOfferResponseAsync("https://rotator.example/pick", "remote", fetchMock);
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith("https://rotator.example/pick", expect.anything());
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("https://final.example/lander");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).toBe("");
    });

    it.each([
      new Response("not a url at all", { status: 200 }),
      new Response("javascript:alert(1)", { status: 200 }),
      new Response("", { status: 404 }),
    ])("REMOTE falls back to a direct 302 when resolution fails (%s status)", async (upstream) => {
      const fetchMock = vi.fn().mockResolvedValue(upstream);
      const response = await createOfferResponseAsync("https://rotator.example/pick", "remote", fetchMock);
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("https://rotator.example/pick");
    });

    it("REMOTE falls back to a direct 302 on a network failure", async () => {
      const fetchMock = vi.fn().mockRejectedValue(new Error("boom"));
      const response = await createOfferResponseAsync("https://rotator.example/pick", "remote", fetchMock);
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("https://rotator.example/pick");
    });

    it("CURL loads the external page and serves its content without a redirect", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(
          new Response("<html>landing</html>", { status: 200, headers: { "Content-Type": "text/html" } }),
        );
      const response = await createOfferResponseAsync("https://offer.example/page", "curl", fetchMock);
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("content-type")).toBe("text/html");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await response.text()).toBe("<html>landing</html>");
    });

    it.each([new Response("nope", { status: 404 }), new Response("nope", { status: 503 })])(
      "CURL returns 404 without proxying an upstream failure (%s status)",
      async (upstream) => {
        const response = await createOfferResponseAsync(
          "https://offer.example/page",
          "curl",
          vi.fn().mockResolvedValue(upstream),
        );
        expect(response.status).toBe(404);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.text()).toBe("");
      },
    );

    it("#1187 F7：REMOTE 上游响应体超过 4KiB 时回落直跳 302，且抓取带超时 signal", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(new Response(`https://final.example/${"a".repeat(5000)}`, { status: 200 }));
      const response = await createOfferResponseAsync("https://rotator.example/pick", "remote", fetchMock);
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("https://rotator.example/pick");
      const init = fetchMock.mock.calls[0][1] as { redirect?: string; signal?: AbortSignal };
      expect(init.redirect).toBe("manual");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.signal?.aborted).toBe(false);
    });

    it("#1187 F7：CURL 上游响应体超过 512KiB（流式/声明长度）时返回 404，不代理大包", async () => {
      const oversized = `<html>${"a".repeat(512 * 1024 + 16)}`;
      const streamed = await createOfferResponseAsync(
        "https://offer.example/page",
        "curl",
        vi.fn().mockResolvedValue(new Response(oversized, { status: 200 })),
      );
      expect(streamed.status).toBe(404);

      const declaredTooLarge = {
        ok: true,
        headers: {
          get: (name: string) => (name.toLowerCase() === "content-length" ? String(512 * 1024 + 1) : null),
        },
        body: null,
        text: async () => "ok",
      } as unknown as Response;
      const byDeclaredLength = await createOfferResponseAsync(
        "https://offer.example/page",
        "curl",
        vi.fn().mockResolvedValue(declaredTooLarge),
      );
      expect(byDeclaredLength.status).toBe(404);
    });

    it("rejects invalid or non-HTTP(S) targets before any server-side fetch", async () => {
      for (const type of ["remote", "curl"] as const) {
        const fetchMock = vi.fn();
        const response = await createOfferResponseAsync("javascript:alert(1)", type, fetchMock);
        expect(response.status).toBe(404);
        expect(fetchMock).not.toHaveBeenCalled();
      }
    });

    it.each([
      "http://127.0.0.1/x",
      "http://[::1]/x",
      "http://localhost/x",
      "http://10.0.0.8/x",
      "http://172.16.5.5/x",
      "http://192.168.1.10/x",
      "http://169.254.169.254/latest/meta-data",
      "http://[fd00::8]/x",
      "http://[fe80::1]/x",
    ])("#108 rejects private/loopback server-fetch target %s (SSRF guard)", async (target) => {
      for (const type of ["remote", "curl"] as const) {
        const fetchMock = vi.fn();
        const response = await createOfferResponseAsync(target, type, fetchMock);
        expect(response.status).toBe(404);
        expect(fetchMock).not.toHaveBeenCalled();
      }
    });

    it("#108 treats IPv4-mapped private literals as private", () => {
      expect(isPublicHttpUrl("http://[::ffff:192.168.1.1]/x")).toBe(false);
      expect(isPublicHttpUrl("https://8.8.8.8/x")).toBe(true);
      expect(isPublicHttpUrl("http://example.com/x")).toBe(true);
    });

    it("#108 falls back to the direct 302 when a REMOTE next hop resolves to a private target", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(new Response("http://169.254.169.254/latest/meta-data", { status: 200 }));
      const response = await createOfferResponseAsync("https://rotator.example/pick", "remote", fetchMock);
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("https://rotator.example/pick");
    });
  });
});
