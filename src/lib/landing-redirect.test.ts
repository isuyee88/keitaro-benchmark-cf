import { describe, expect, it } from "vitest";
import { buildLandingRedirectUrl, createLandingRedirectResponse, isLandingRedirectTemplate } from "./click-response";

const audience = "https://tracker.example";
const token = `cte2.${"A".repeat(16)}.${"B".repeat(160)}`;
const target = `https://landing.example/path?keep=one%20two&_cta=${token}#cta`;
const types = ["302", "meta", "js", "double_meta", "without_referrer"] as const;

describe("external Landing destination construction", () => {
  it("preserves query values and fragment while adding exactly one opaque continuation", () => {
    const url = new URL(buildLandingRedirectUrl("https://landing.example/path?keep=one%20two#cta", token, audience));
    expect(url.origin).toBe("https://landing.example");
    expect(url.searchParams.get("keep")).toBe("one two");
    expect(url.searchParams.getAll("_cta")).toEqual([token]);
    expect(url.hash).toBe("#cta");
  });

  it("expands signed macro values once without treating values as query or URL syntax", () => {
    const keyword = "中文 & _cta=forged / ? # % <script>";
    const url = new URL(
      buildLandingRedirectUrl(
        "https://landing.example/{keyword}?q={keyword}&cost={cost}&missing={sub_id_2}#cta",
        token,
        audience,
        {
          keyword,
          cost: "0.0000000001",
        },
      ),
    );
    expect(decodeURIComponent(url.pathname.slice(1))).toBe(keyword);
    expect(url.searchParams.get("q")).toBe(keyword);
    expect(url.searchParams.get("cost")).toBe("0.0000000001");
    expect(url.searchParams.get("missing")).toBe("");
    expect(url.searchParams.getAll("_cta")).toEqual([token]);
    expect(url.hash).toBe("#cta");
  });

  it.each([
    "https://landing.example/?_cta=old",
    "https://landing.example/?%5fcta=old",
    "https://landing.example/?_CTA=old",
    "https://landing.example/?_cta=old&_cta=other",
    "https://user:pass@landing.example/",
    "http://landing.example/",
    "javascript:alert(1)",
    "data:text/html,hello",
    "/relative",
    " https://landing.example/",
    "https://landing.example/\n",
    "https://landing.example/\tpath",
    "https://landing.example/\\path",
    "https://tracker.example/path",
    "https://tracker.example./path",
    "https://{keyword}.example/",
    "{keyword}://landing.example/",
    "https://landing.example/?{keyword}=value",
    "https://landing.example/?q={unknown}",
  ])("rejects unsafe or ambiguous configured template %s", (template) => {
    expect(isLandingRedirectTemplate(template, audience)).toBe(false);
    expect(() => buildLandingRedirectUrl(template, token, audience)).toThrow(/Invalid Landing redirect/);
  });

  it.each(["http://localhost:8891/", "http://127.0.0.1:8891/", "http://[::1]:8891/"])(
    "permits an explicit loopback fixture %s",
    (template) => {
      expect(isLandingRedirectTemplate(template, "http://127.0.0.1:8890")).toBe(true);
      expect(new URL(buildLandingRedirectUrl(template, token, "http://127.0.0.1:8890")).searchParams.get("_cta")).toBe(
        token,
      );
    },
  );

  it.each(["https://tracker.example/path", "https://user:pass@tracker.example", "ftp://tracker.example", "not-url"])(
    "rejects a noncanonical or unsupported Tracker audience %s",
    (invalidAudience) => {
      expect(isLandingRedirectTemplate("https://landing.example/", invalidAudience)).toBe(false);
    },
  );

  it("reserves all 8192 capability characters in the serialized URL before accepting configuration", () => {
    const template = `https://landing.example/?value=${"é".repeat(1400)}`;
    expect(new TextEncoder().encode(template).length).toBeLessThan(8192);
    expect(isLandingRedirectTemplate(template, audience)).toBe(false);
  });

  it("accepts the complete destination limit and rejects macro expansion over it without truncating", () => {
    const template = `https://landing.example/?q=${"{keyword}".repeat(32)}`;
    expect(isLandingRedirectTemplate(template, audience)).toBe(true);
    expect(() => buildLandingRedirectUrl(template, token, audience, { keyword: "中".repeat(512) })).toThrow(
      /too long/i,
    );
    const base = buildLandingRedirectUrl("https://landing.example/?q={keyword}", token, audience, { keyword: "" });
    const room = 16384 - new TextEncoder().encode(base).length;
    const repeated = Math.floor(room / 512);
    const boundary = `https://landing.example/?q=${"{keyword}".repeat(repeated)}${"x".repeat(room % 512)}`;
    const result = buildLandingRedirectUrl(boundary, token, audience, { keyword: "x".repeat(512) });
    expect(new TextEncoder().encode(result).length).toBe(16384);
    expect(() => buildLandingRedirectUrl(`${boundary}x`, token, audience, { keyword: "x".repeat(512) })).toThrow(
      /too long/i,
    );
  });

  it.each(["cta1.body.signature", "cta2.body.signature", "cte2.bad.body", `${token}.extra`, token + "x".repeat(8192)])(
    "rejects invalid external transport shape before construction",
    (invalid) =>
      expect(() => buildLandingRedirectUrl("https://landing.example/", invalid, audience)).toThrow(
        /Invalid Landing redirect/,
      ),
  );

  it("rejects invalid macro input without interpreting it or truncating it", () => {
    expect(() =>
      buildLandingRedirectUrl("https://landing.example/?q={keyword}", token, audience, { keyword: "x".repeat(513) }),
    ).toThrow(/Invalid Landing redirect/);
    expect(() =>
      buildLandingRedirectUrl("https://landing.example/?q={keyword}", token, audience, { keyword: "\ud800" }),
    ).toThrow(/Invalid Landing redirect/);
    expect(() =>
      buildLandingRedirectUrl("https://landing.example/", token, audience, { destination: "https://evil.example" }),
    ).toThrow(/Invalid Landing redirect/);
  });
});

describe("Landing browser redirect responses", () => {
  it.each(types)("sets no-store and no-referrer for %s delivery", async (type) => {
    const response = createLandingRedirectResponse(target, type, audience, token);
    expect(response.status).toBe(type === "302" ? 302 : 200);
    expect(response.headers.get("cache-control")).toMatch(/no-store/);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    if (type === "302") {
      expect(response.headers.get("location")).toBe(target);
      expect(await response.text()).toBe("");
    } else {
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(await response.text()).toContain('rel="noreferrer noopener"');
    }
  });

  it("uses exactly two meta pages for double-meta with a fixed same-origin intermediate route", async () => {
    const first = await createLandingRedirectResponse(target, "double_meta", audience, token).text();
    expect(first).toContain(`content="0;url=${audience}/lp-redirect/${token}"`);
    expect(first).not.toContain("landing.example");
    const second = await createLandingRedirectResponse(target, "double_meta", audience, token, "bridge").text();
    expect(second).toContain('content="0;url=https://landing.example/');
    expect(second).not.toContain("/lp-redirect/");
    expect(first + second).not.toContain("data:");
  });

  it("puts the no-referrer meta before navigation in the without-referrer document", async () => {
    const html = await createLandingRedirectResponse(target, "without_referrer", audience, token).text();
    expect(html.indexOf('<meta name="referrer" content="no-referrer">')).toBeGreaterThan(0);
    expect(html.indexOf('<meta name="referrer"')).toBeLessThan(html.indexOf('<meta http-equiv="refresh"'));
  });

  it("escapes script and HTML contexts without changing the actual target", async () => {
    const value = `https://landing.example/?q=</script><script>alert(1)</script>&quote="'&_cta=${token}`;
    const html = await createLandingRedirectResponse(value, "js", audience, token).text();
    expect(html.match(/<script>/g)).toHaveLength(1);
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    const literal = html.match(/window\.location\.replace\((.*?)\);/s)?.[1];
    expect(JSON.parse(literal!)).toBe(value);
    expect(html).toContain("&lt;/script&gt;");
  });

  it.each(["unknown", "301", "META"])("does not silently default unsupported subtype %s", (type) => {
    expect(() => createLandingRedirectResponse(target, type as "302", audience, token)).toThrow(
      /Invalid Landing redirect/,
    );
  });

  it("rejects direct delivery without its exact continuation, loops and invalid bridge phases", () => {
    expect(() => createLandingRedirectResponse("https://landing.example/", "302", audience, token)).toThrow(
      /Invalid Landing redirect/,
    );
    expect(() =>
      createLandingRedirectResponse(`${target.split("#")[0]}&_cta=other#cta`, "302", audience, token),
    ).toThrow(/Invalid Landing redirect/);
    expect(() => createLandingRedirectResponse(`${audience}/?_cta=${token}`, "302", audience, token)).toThrow(
      /Invalid Landing redirect/,
    );
    expect(() => createLandingRedirectResponse(target, "302", audience, token, "bridge")).toThrow(
      /Invalid Landing redirect/,
    );
  });
});
