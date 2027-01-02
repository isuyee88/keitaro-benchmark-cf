import { describe, expect, it } from "vitest";
import { isServicePath } from "./host-policy";
import {
  injectLandingTelemetryHtml,
  injectLandingTelemetryResponse,
  resolveTelemetrySiteId,
} from "./landing-telemetry-hook";
import { verifyTelemetryClickId } from "./placement-telemetry";

describe("landing-telemetry-hook", () => {
  it("resolves siteId in priority order: subId1 -> subId2 -> source -> unknown", () => {
    expect(resolveTelemetrySiteId({ subId1: "sub-123", subId2: "kw-1", source: "198" })).toBe("sub-123");
    expect(resolveTelemetrySiteId({ subId1: "", subId2: "dom-42", source: "198" })).toBe("dom-42");
    expect(resolveTelemetrySiteId({ subId1: null, subId2: "  ", source: "198" })).toBe("198");
    expect(resolveTelemetrySiteId({})).toBe("unknown");
  });

  it("exposes /t/e as a service path on custom tracking domains", () => {
    expect(isServicePath("/t/e")).toBe(true);
  });

  it("injects signed script before the LAST </body> without interpreting $-patterns in siteId", async () => {
    const secret = "test-telemetry-secret-key";
    const nowMs = 1_798_500_000_000;
    const trickySiteId = "$`$&$$'$$$SUBID";
    const html =
      '<!doctype html><html><body><script>var x="</body>";</script><a data-lp-cta="primary" href="https://offer.test">Buy</a></body></html>';

    const out = await injectLandingTelemetryHtml(html, {
      secret,
      clickId: "c".repeat(130),
      campaignId: "84",
      sourceId: "198",
      siteIdFields: { subId1: trickySiteId },
      nowMs,
    });

    expect(out).toContain('data-tc-telemetry="1"');
    expect(out).toContain('a[data-lp-cta]:not([data-lp-cta="unconfigured"]),a[data-offer-link]');
    // 必须注入在最后一个 </body> 之前，不能被前文 JS 字符串里的 "</body>" 截断。
    expect(out.indexOf('data-tc-telemetry="1"')).toBeGreaterThan(out.indexOf('var x="</body>"'));
    expect(out.indexOf('data-tc-telemetry="1"')).toBeLessThan(out.lastIndexOf("</body>"));

    const match = out.match(/var C=(\{.*?\});/);
    expect(match).not.toBeNull();
    const cfg = JSON.parse(match![1]!) as {
      endpoint: string;
      clickId: string;
      campaignId: string;
      siteId: string;
      sourceId: string;
      sig: string;
      exp: number;
    };
    expect(cfg.endpoint).toBe("/t/e");
    expect(cfg.clickId.length).toBeLessThanOrEqual(120);
    expect(cfg.siteId).toBe(trickySiteId);
    expect(cfg.sourceId).toBe("198");
    expect(cfg.exp).toBe(nowMs + 3_600_000);

    const valid = await verifyTelemetryClickId(
      secret,
      cfg.clickId,
      cfg.campaignId,
      cfg.siteId,
      cfg.sig,
      cfg.exp,
      nowMs + 1000,
    );
    expect(valid).toBe(true);
  });

  it("is a no-op when secret is missing or script is already injected", async () => {
    const html = "<html><body>Hello</body></html>";
    const unchanged = await injectLandingTelemetryHtml(html, {
      secret: "",
      clickId: "clk-1",
      campaignId: "84",
    });
    expect(unchanged).toBe(html);

    const once = await injectLandingTelemetryHtml(html, {
      secret: "sec",
      clickId: "clk-1",
      campaignId: "84",
    });
    const twice = await injectLandingTelemetryHtml(once, {
      secret: "sec",
      clickId: "clk-1",
      campaignId: "84",
    });
    expect(twice).toBe(once);
  });

  it("only transforms text/html responses in injectLandingTelemetryResponse", async () => {
    const redirect = new Response(null, { status: 302, headers: { Location: "https://example.com" } });
    const outRedirect = await injectLandingTelemetryResponse(redirect, {
      secret: "sec",
      clickId: "clk-1",
      campaignId: "84",
    });
    expect(outRedirect.status).toBe(302);

    const htmlRes = new Response("<html><body>Hi</body></html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
    const outHtml = await injectLandingTelemetryResponse(htmlRes, {
      secret: "sec",
      clickId: "clk-1",
      campaignId: "84",
      siteIdFields: { subId1: "dom-88" },
    });
    const text = await outHtml.text();
    expect(text).toContain('data-tc-telemetry="1"');
    expect(text).toContain("visualViewport");
    expect(text).toContain("p.zoomed=zoomed");
    expect(text).toContain("p.zoomCount=zoomCnt");
    expect(text).toContain("e.isTrusted===true");
    expect(text).toContain('a[href^="tel:"]');
    expect(text).toContain("p.hasHumanInput=human");
    expect(text).toContain("p.microEngaged=human&&dMs>=15000&&maxPct>=40");
  });
});
