import { describe, expect, it } from "vitest";
import { createOfferResponse, normalizeRedirectType } from "./click-response";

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
});
