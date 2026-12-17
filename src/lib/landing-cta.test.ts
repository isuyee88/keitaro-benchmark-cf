import { afterAll, beforeAll, describe, expect, it } from "vitest";
// Keep Node runtime package types out of the Worker's ambient binding types.
const miniflarePackage: string = "miniflare";
const esbuildPackage: string = "esbuild";
const { Miniflare } = await import(miniflarePackage);
const { build } = await import(esbuildPackage);
// @ts-ignore Worker typecheck excludes Node types; vitest runs this in Node.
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
                  contents: `${code}\nexport default {async fetch(req){const url=new URL(req.url);const offer=JSON.parse(url.searchParams.get('offer')||'null');const macros=JSON.parse(url.searchParams.get('macros')||'null');const options=macros?{macros}:{};const response=rewriteLandingCta(await req.text(), url.searchParams.has('legacy')?null:'https://tracker.example/cta/capability',offer,options);if(!url.searchParams.has('inspect'))return response;const html=await response.text();const elements=[];await new HTMLRewriter().on('*',{element(e){elements.push({tag:e.tagName,attributes:Object.fromEntries(e.attributes)});}}).transform(new Response(html)).text();return Response.json({html,elements});}}`,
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

  it.each(["{offer_name}", "{offer_value:payload}"])(
    "does not let a template's bare less-than sign combine with %s into markup",
    async (macro) => {
      const offer = { offerName: "img src=x onerror=alert(1)", offerValues: { payload: "img src=x onerror=alert(1)" } };
      const response = await runtime.dispatchFetch(
        `https://local.test/?inspect&offer=${encodeURIComponent(JSON.stringify(offer))}`,
        { method: "POST", body: `<p><${macro}></p>` },
      );
      const result = (await response.json()) as {
        html: string;
        elements: { tag: string; attributes: Record<string, string> }[];
      };
      expect(result.elements.map(({ tag }) => tag)).toEqual(["p"]);
      expect(result.elements.some(({ attributes }) => Object.hasOwn(attributes, "onerror"))).toBe(false);
      expect(result.html).toContain("&lt;img src=x onerror=alert(1)>");
    },
  );

  it("leaves foreign scripts literal and handles self-closing SVG scripts without a parser exception", async () => {
    const html = "<svg><script/>{offer_name}</svg><p>{offer_name}</p>";
    const output = await render(html, { offerName: "Actual", offerValues: {} });
    expect(output).toBe("<svg><script/>{offer_name}</svg><p>Actual</p>");
  });

  it.each(["svg", "math"])("handles self-closing %s roots before ordinary HTML", async (tag) => {
    const html = `<${tag}/><p>{offer_name}</p>`;
    expect(await render(html, { offerName: "Actual" })).toBe(`<${tag}/><p>Actual</p>`);
  });

  it("does not expand HTML integration subtrees inside foreign content, then resumes after the root closes", async () => {
    const html =
      '<svg><foreignObject><p title="{offer_name}">{offer_name}</p></foreignObject></svg><p>{offer_name}</p>';
    expect(await render(html, { offerName: "Actual" })).toBe(
      '<svg><foreignObject><p title="{offer_name}">{offer_name}</p></foreignObject></svg><p>Actual</p>',
    );
  });

  it.each([
    { stage: "Before Click", offer: { offerName: "Actual", offerValues: {} } },
    { stage: "After Click", offer: null },
  ])(
    "rewrites exact CTA links inside foreignObject at $stage while leaving its Offer macros literal",
    async ({ offer }) => {
      const html =
        '<svg><foreignObject><a href="{offer}" aria-label="{offer_name}">Continue {offer_name}</a></foreignObject></svg>';
      const output = await render(html, offer);
      expect(output).toContain('href="https://tracker.example/cta/capability"');
      expect(output).toContain('aria-label="{offer_name}">Continue {offer_name}</a>');
    },
  );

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
    const offer = { offerName: value, offerValues: { payload: value } };
    const inspected = await runtime.dispatchFetch(
      `https://local.test/?inspect&offer=${encodeURIComponent(JSON.stringify(offer))}`,
      {
        method: "POST",
        body: '<p>Existing &amp; entity: {offer_value:payload}</p><img title="{offer_name}" alt="{offer_value:payload}" aria-label="{offer_name}">',
      },
    );
    const { html: output, elements } = (await inspected.json()) as {
      html: string;
      elements: { tag: string; attributes: Record<string, string> }[];
    };
    expect(output).toContain("Existing &amp; entity: &quot;&gt;&lt;img src=x onerror=alert(1)&gt;&amp;&#39;");
    // Parse the rendered response again: the payload must create neither an element nor an event attribute.
    expect(elements.filter(({ tag }) => tag === "img")).toHaveLength(1);
    expect(elements.find(({ tag }) => tag === "img")?.attributes).toEqual({
      title: expect.any(String),
      alt: expect.any(String),
      "aria-label": expect.any(String),
    });
    expect(elements.some(({ attributes }) => Object.hasOwn(attributes, "onerror"))).toBe(false);
    expect(output).toContain('title="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;&amp;&#39;"');
    expect(output).toContain('alt="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;&amp;&#39;"');
  });

  it("retains existing entities while expanding inert attributes", async () => {
    const output = await render(
      '<p title="Existing &amp; {offer_name}">{offer_value:empty}|{offer_value:constructor}|{offer_value:toString}</p>',
      { offerName: "A & B", offerValues: { empty: "", constructor: "own key" } },
    );
    expect(output).toContain('title="Existing &amp; A &amp; B"');
    expect(output).toContain(">|own key|{offer_value:toString}</p>");
  });

  it("does not expand raw-text contexts or re-expand macro-shaped inserted values", async () => {
    const html =
      "<textarea>{offer_name}</textarea><title>{offer_name}</title><noscript><p>{offer_name}</p></noscript><p>{offer_name}|{offer_value:brand}</p>";
    const output = await render(html, { offerName: "{offer_value:brand}", offerValues: { brand: "A" } });
    expect(output).toBe(
      "<textarea>{offer_name}</textarea><title>{offer_name}</title><noscript><p>{offer_name}</p></noscript><p>{offer_value:brand}|A</p>",
    );
  });

  it("renders legacy paired Landing text without replacing its historical Offer URL macro", async () => {
    const offer = { offerName: "Actual", offerValues: { brand: "Current" } };
    const response = await runtime.dispatchFetch(
      `https://local.test/?legacy&offer=${encodeURIComponent(JSON.stringify(offer))}`,
      { method: "POST", body: '<p>{offer_name}/{offer_value:brand}</p><a href="{offer}">CTA</a>' },
    );
    expect(await response.text()).toBe('<p>Actual/Current</p><a href="{offer}">CTA</a>');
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

  it("expands high-frequency click/context macros and {random} in safe text/inert attributes only", async () => {
    const macros = {
      clickId: "clk.123",
      campaignId: "11",
      flowId: "22",
      landingId: "33",
      offerId: "44",
      source: 'src<"x">',
      keyword: "buy & save",
      country: "US",
      device: "mobile",
      sub_id_1: "s1",
      sub_id_10: "s10_<tag>",
    };
    const html = [
      '<p title="{source}" aria-label="{keyword}">',
      "{click_id}|{campaign_id}|{flow_id}|{landing_id}|{offer_id}|{source}|{keyword}|{country}|{device}|{sub_id_1}|{sub_id_10}|{random}",
      "</p>",
      '<script>const cid = "{click_id}"; const rnd = "{random}";</script>',
      "<style>.c{content:'{keyword}'}</style>",
      "<textarea>{sub_id_1}</textarea>",
      '<a href="https://example.com/?c={click_id}" onclick="{source}">{click_id}</a>',
    ].join("");
    const url = `https://local.test/?macros=${encodeURIComponent(JSON.stringify(macros))}`;
    const output = await (await runtime.dispatchFetch(url, { method: "POST", body: html })).text();
    expect(output).toContain('title="src&lt;&quot;x&quot;&gt;"');
    expect(output).toContain('aria-label="buy &amp; save"');
    expect(output).toContain(
      "clk.123|11|22|33|44|src&lt;&quot;x&quot;&gt;|buy &amp; save|US|mobile|s1|s10_&lt;tag&gt;|",
    );
    // {random} renders as 8 alphanumeric characters
    const pMatch = output.match(/\|s10_&lt;tag&gt;\|([A-Za-z0-9]{8})<\/p>/);
    expect(pMatch).not.toBeNull();
    // Blocked elements & URL/event attributes remain untouched
    expect(output).toContain('<script>const cid = "{click_id}"; const rnd = "{random}";</script>');
    expect(output).toContain("<style>.c{content:'{keyword}'}</style>");
    expect(output).toContain("<textarea>{sub_id_1}</textarea>");
    expect(output).toContain('href="https://example.com/?c={click_id}" onclick="{source}">clk.123</a>');
  });

  it("blocks XSS payloads in context macros across text and inert attributes", async () => {
    const xss = '"><img src=x onerror=alert(1)>';
    const macros = { keyword: xss, sub_id_2: xss };
    const url = `https://local.test/?inspect&macros=${encodeURIComponent(JSON.stringify(macros))}`;
    const inspected = await runtime.dispatchFetch(url, {
      method: "POST",
      body: '<p title="{keyword}">{sub_id_2}</p><p><{keyword}></p>',
    });
    const { html, elements } = (await inspected.json()) as {
      html: string;
      elements: { tag: string; attributes: Record<string, string> }[];
    };
    expect(elements.map((e) => e.tag)).toEqual(["p", "p"]);
    expect(elements.some((e) => Object.hasOwn(e.attributes, "onerror"))).toBe(false);
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});
