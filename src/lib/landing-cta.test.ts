import { afterAll, beforeAll, describe, expect, it } from "vitest";
// Keep Node runtime package types out of the Worker's ambient binding types.
const miniflarePackage: string = "miniflare";
const esbuildPackage: string = "esbuild";
const { Miniflare } = await import(miniflarePackage);
const { build } = await import(esbuildPackage);
// @ts-expect-error Node-only runtime test fixture.
const { readFileSync } = await import("node:fs");

describe("Landing CTA rewriting in actual workerd HTMLRewriter", () => {
  let runtime: {
    ready: Promise<URL>;
    dispose(): Promise<void>;
    dispatchFetch(url: string, init: RequestInit): Promise<Response>;
  };
  beforeAll(async () => {
    const { outputFiles } = await build({
      stdin: { contents: readFileSync("src/lib/landing-cta.ts", "utf8"), resolveDir: "src/lib", loader: "ts" },
      bundle: true,
      write: false,
      format: "esm",
      platform: "neutral",
    });
    const code = outputFiles[0].text;
    runtime = new Miniflare({
      workers: [
        {
          config: {
            name: "landing-cta-test",
            compatibilityDate: "2026-11-10",
            manifest: {
              mainModule: "index.js",
              modules: {
                "index.js": {
                  type: "esm",
                  contents: `${code}\nexport default {async fetch(req){const offer=JSON.parse(new URL(req.url).searchParams.get('offer')||'null');return rewriteLandingCta(await req.text(), 'https://tracker.example/cta/capability',offer);}}`,
                },
              },
            },
          },
        },
      ],
    });
    await runtime.ready;
  }, 20000);
  afterAll(async () => {
    await runtime?.dispose();
  });
  it("rewrites exact anchor href attributes, retaining text/scripts/comments/other anchors", async () => {
    const html =
      '<!doctype html><h1>{offer}</h1><!-- <a href="{offer}">fake</a> --><script>let s = \'<a href="{offer}">\';</script><a class="cta" HREF="{offer}">Go</a><a href="https://other.example/?q={offer}">Other</a>';
    const response = await runtime.dispatchFetch("https://local.test/", { method: "POST", body: html });
    const output = await response.text();
    expect(output).toContain('<a class="cta" HREF="https://tracker.example/cta/capability">Go</a>');
    expect(output).toContain("<h1>{offer}</h1>");
    expect(output).toContain('<!-- <a href="{offer}">fake</a> -->');
    expect(output).toContain("let s = '<a href=\"{offer}\">';");
    expect(output).toContain('href="https://other.example/?q={offer}"');
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });

  async function render(html: string, offer: unknown = null) {
    const url = `https://local.test/?offer=${encodeURIComponent(JSON.stringify(offer))}`;
    return (await runtime.dispatchFetch(url, { method: "POST", body: html })).text();
  }

  it("renders only the selected Offer's name and case-sensitive Values in ordinary text", async () => {
    const html =
      '<h1>{offer_name}</h1><p>{offer_value:Brand}|{offer_value:brand}|{offer_value:missing}|{OFFER_NAME}</p><a href="{offer}">Go</a>';
    const output = await render(html, { offerName: "Selected", offerValues: { Brand: "Alpha", brand: "Beta" } });
    expect(output).toContain("<h1>Selected</h1>");
    expect(output).toContain("<p>Alpha|Beta|{offer_value:missing}|Selected</p>");
    expect(output).toContain('href="https://tracker.example/cta/capability"');
  });

  it("escapes inserted text and inert attribute values without interpreting new markup", async () => {
    const value = "\"><img src=x onerror=alert(1)>&'";
    const output = await render(
      '<p>Existing &amp; entity: {offer_value:payload}</p><img title="{offer_name}" alt="{offer_value:payload}" aria-label="{offer_name}">',
      { offerName: value, offerValues: { payload: value } },
    );
    expect(output).toContain("Existing &amp; entity: &quot;&gt;&lt;img src=x onerror=alert(1)&gt;&amp;&#39;");
    expect(output).not.toContain("<img src=x onerror=alert(1)>");
    expect(output).toContain('title="&quot;><img src=x onerror=alert(1)>&amp;\'"');
    expect(output).toContain('alt="&quot;><img src=x onerror=alert(1)>&amp;\'"');
  });

  it("leaves executable, URL, style and comment contexts as literal macros", async () => {
    const html =
      '<script>const x="{offer_name}";</script><style>.a{content:"{offer_name}"}</style><!-- {offer_name} --><a href="{offer_value:url}" onclick="{offer_name}" style="color:{offer_name}">{offer_name}</a>';
    const output = await render(html, {
      offerName: "javascript:alert(1)",
      offerValues: { url: "javascript:alert(2)" },
    });
    expect(output).toContain('<script>const x="{offer_name}";</script>');
    expect(output).toContain('<style>.a{content:"{offer_name}"}</style>');
    expect(output).toContain("<!-- {offer_name} -->");
    expect(output).toContain('href="{offer_value:url}" onclick="{offer_name}" style="color:{offer_name}"');
    expect(output).toContain(">javascript:alert(1)</a>");
  });

  it("preserves Offer macros when After Click has not selected an Offer", async () => {
    const html = '<p title="{offer_name}">{offer_name} {offer_value:brand}</p><a href="{offer}">Go</a>';
    const output = await render(html);
    expect(output).toContain('<p title="{offer_name}">{offer_name} {offer_value:brand}</p>');
    expect(output).toContain('href="https://tracker.example/cta/capability"');
  });

  it("renders a macro even when workerd splits its text node into chunks", async () => {
    const prefix = "prefix ".repeat(4095);
    const suffix = " suffix".repeat(4095);
    const output = await render(`<p>${prefix}{offer_value:brand}${suffix}</p>`, {
      offerName: "Offer",
      offerValues: { brand: "Actual" },
    });
    expect(output).toBe(`<p>${prefix}Actual${suffix}</p>`);
  });
});
