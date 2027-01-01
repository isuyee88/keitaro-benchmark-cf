// src/lib/traffic-channel.test.ts —— SSOT 流量渠道分类器与 W3C traceparent 解析单元测试。
import { describe, it, expect } from "vitest";

import {
  FP_HASH_RE,
  TRAFFIC_CHANNELS,
  W3C_TRACEPARENT_RE,
  classifyTrafficChannel,
  parseTraceParent,
} from "./traffic-channel";

describe("traffic-channel SSOT constants & W3C traceparent parser", () => {
  it("exports all 8 traffic channels and expected regex patterns", () => {
    expect(TRAFFIC_CHANNELS).toEqual([
      "paid_search",
      "paid_social",
      "paid_push_native",
      "email",
      "organic_search",
      "organic_social",
      "referral",
      "direct",
    ]);
    expect(FP_HASH_RE.test(`h1:${"a".repeat(32)}`)).toBe(true);
    expect(FP_HASH_RE.test(`h1:${"A".repeat(32)}`)).toBe(false);
    expect(FP_HASH_RE.test("raw-canvas-fingerprint")).toBe(false);
    expect(W3C_TRACEPARENT_RE.test(`00-${"a".repeat(32)}-${"b".repeat(16)}-01`)).toBe(true);
  });

  it("parses valid W3C traceparent (case-insensitive normalized) and rejects invalid/all-zero IDs", () => {
    const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const spanId = "00f067aa0ba902b7";
    const parsed = parseTraceParent(` 00-${traceId.toUpperCase()}-${spanId.toUpperCase()}-01 `);
    expect(parsed).toEqual({
      traceparent: `00-${traceId}-${spanId}-01`,
      traceId,
      spanId,
    });

    // Reject missing, malformed, wrong version, all-zero traceId or all-zero spanId
    expect(parseTraceParent(undefined)).toBeNull();
    expect(parseTraceParent(null)).toBeNull();
    expect(parseTraceParent("")).toBeNull();
    expect(parseTraceParent("not-a-traceparent")).toBeNull();
    expect(parseTraceParent(`01-${traceId}-${spanId}-01`)).toBeNull();
    expect(parseTraceParent(`00-${"0".repeat(32)}-${spanId}-01`)).toBeNull();
    expect(parseTraceParent(`00-${traceId}-${"0".repeat(16)}-01`)).toBeNull();
    expect(parseTraceParent(`00-${traceId.slice(0, 31)}-${spanId}-01`)).toBeNull();
  });
});

describe("classifyTrafficChannel 8-tier priority table", () => {
  it("Tier 1: paid_search via paid search click tokens or utm_medium (overrides organic referrer)", () => {
    expect(
      classifyTrafficChannel({
        gclid: "Cj0KCQiA-123",
        referrer: "https://www.google.com/search?q=best+vpn",
      }),
    ).toEqual({ channel: "paid_search", searchEngine: null, defaultSourceId: "paid_search" });

    expect(classifyTrafficChannel({ gbraid: "0AAAAAD-gbraid" }).channel).toBe("paid_search");
    expect(classifyTrafficChannel({ wbraid: "Cj4KCQiA-wbraid" }).channel).toBe("paid_search");
    expect(classifyTrafficChannel({ msclkid: "ms-click-999" }).channel).toBe("paid_search");

    for (const utmMedium of ["cpc", "PPC", "paidsearch", "paid-search", "paid_search", "sem"]) {
      expect(classifyTrafficChannel({ utmMedium }), utmMedium).toEqual({
        channel: "paid_search",
        searchEngine: null,
        defaultSourceId: "paid_search",
      });
    }
  });

  it("Tier 2: paid_social via social ad tokens or utm_medium (overrides organic social referrer)", () => {
    expect(
      classifyTrafficChannel({
        fbclid: "IwAR0abc123",
        referrer: "https://www.facebook.com/post/1",
      }),
    ).toEqual({ channel: "paid_social", searchEngine: null, defaultSourceId: "paid_social" });

    expect(classifyTrafficChannel({ ttclid: "E.C.P.tiktok" }).channel).toBe("paid_social");
    expect(classifyTrafficChannel({ liFatId: "li-fat-123" }).channel).toBe("paid_social");
    expect(
      classifyTrafficChannel({
        rdtCid: "41234567890abcdef",
        referrer: "https://www.reddit.com/r/RobotVacuums/comments/xyz",
      }),
    ).toEqual({ channel: "paid_social", searchEngine: null, defaultSourceId: "paid_social" });

    for (const utmMedium of ["paid_social", "paidsocial", "paid-social", "social_ads"]) {
      expect(classifyTrafficChannel({ utmMedium }), utmMedium).toEqual({
        channel: "paid_social",
        searchEngine: null,
        defaultSourceId: "paid_social",
      });
    }
  });

  it("Tier 3: paid_push_native via utm_medium", () => {
    for (const utmMedium of ["push", "native", "pop", "display", "cpm", "banner", "paid"]) {
      expect(classifyTrafficChannel({ utmMedium }), utmMedium).toEqual({
        channel: "paid_push_native",
        searchEngine: null,
        defaultSourceId: "paid_push_native",
      });
    }
  });

  it("Tier 4: email via utm_medium", () => {
    for (const utmMedium of ["email", "Newsletter"]) {
      expect(classifyTrafficChannel({ utmMedium }), utmMedium).toEqual({
        channel: "email",
        searchEngine: null,
        defaultSourceId: "emdash_email",
      });
    }
  });

  it("Tier 5: organic_search across Google, Bing, Yahoo, DuckDuckGo, Baidu, Yandex, Sogou, Brave, Ecosia, Perplexity, ChatGPT", () => {
    const cases: Array<[string, string]> = [
      ["https://google.com/search?q=affiliate+tracker", "google"],
      ["https://www.google.com/search?q=affiliate+tracker", "google"],
      ["https://www.google.co.uk/search?q=vpn", "google"],
      ["https://www.google.co.jp/search?q=vpn", "google"],
      ["https://m.google.com/search?q=vpn", "google"],
      ["https://www.bing.com/search?q=vpn", "bing"],
      ["https://www.yahoo.com/", "yahoo"],
      ["https://search.yahoo.com/search?p=vpn", "yahoo"],
      ["https://duckduckgo.com/?q=vpn", "duckduckgo"],
      ["https://www.baidu.com/s?wd=vpn", "baidu"],
      ["https://yandex.ru/search/?text=vpn", "yandex"],
      ["https://www.yandex.ru/search/?text=vpn", "yandex"],
      ["https://www.sogou.com/web?query=vpn", "sogou"],
      ["https://search.brave.com/search?q=vpn", "brave"],
      ["https://www.ecosia.org/search?q=vpn", "ecosia"],
      ["https://www.perplexity.ai/search/best-vpn", "perplexity"],
      ["https://chatgpt.com/?utm_source=chatgpt.com", "chatgpt"],
      ["https://chat.openai.com/c/123", "chatgpt"],
    ];

    for (const [referrer, expectedEngine] of cases) {
      expect(classifyTrafficChannel({ referrer }), referrer).toEqual({
        channel: "organic_search",
        searchEngine: expectedEngine,
        defaultSourceId: "emdash_organic_search",
      });
    }
  });

  it("classifies non-search subdomains on Google/Yahoo/Yandex as referral, not organic_search", () => {
    const nonSearchReferrers = [
      "https://mail.google.com/mail/u/0/#inbox",
      "https://docs.google.com/document/d/abc",
      "https://drive.google.com/file/d/abc/view",
      "https://calendar.google.com/calendar/u/0/r",
      "https://meet.google.com/abc-defg-hij",
      "https://ads.google.com/aw/overview",
      "https://analytics.google.com/analytics/web/",
      "https://sites.google.com/view/demo",
      "https://translate.google.com/",
      "https://play.google.com/store/apps",
      "https://maps.google.com/",
      "https://mail.yahoo.com/d/folders/1",
      "https://finance.yahoo.com/quote/AAPL",
      "https://sports.yahoo.com/nba/",
      "https://mail.yandex.ru/",
      "https://disk.yandex.ru/d/abc",
      "https://cloud.yandex.ru/",
    ];

    for (const referrer of nonSearchReferrers) {
      expect(classifyTrafficChannel({ referrer }), referrer).toEqual({
        channel: "referral",
        searchEngine: null,
        defaultSourceId: "emdash_referral",
      });
    }
  });

  it("rejects non-http(s) referrer protocols (ftp, javascript, custom schemes) as direct", () => {
    const rejectedReferrers = [
      "ftp://google.com/search?q=vpn",
      "javascript:alert(1)",
      "customapp://www.google.com/open",
      "data:text/html,<h1>hi</h1>",
      "file:///C:/Users/demo/index.html",
    ];

    for (const referrer of rejectedReferrers) {
      expect(classifyTrafficChannel({ referrer }), referrer).toEqual({
        channel: "direct",
        searchEngine: null,
        defaultSourceId: "emdash_direct",
      });
    }
  });

  it("Tier 6: organic_social across Reddit, X/Twitter, Facebook, Instagram, TikTok, YouTube, LinkedIn, Pinterest, Quora, Zhihu, Xiaohongshu, Bilibili", () => {
    const referrers = [
      "https://www.reddit.com/r/vpn/comments/123",
      "https://x.com/user/status/1",
      "https://t.co/shortlink",
      "https://twitter.com/user",
      "https://m.facebook.com/story",
      "https://l.instagram.com/?u=https://example.com",
      "https://www.tiktok.com/@creator",
      "https://youtu.be/dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=123",
      "https://www.linkedin.com/feed/",
      "https://www.pinterest.com/pin/123/",
      "https://www.quora.com/What-is-the-best-VPN",
      "https://www.zhihu.com/question/123",
      "https://www.xiaohongshu.com/explore/123",
      "https://www.bilibili.com/video/BV123",
    ];
    for (const referrer of referrers) {
      expect(classifyTrafficChannel({ referrer }), referrer).toEqual({
        channel: "organic_social",
        searchEngine: null,
        defaultSourceId: "emdash_organic_social",
      });
    }
  });

  it("Tier 7 & 8: external referrer -> referral; same-host or missing referrer -> direct", () => {
    expect(
      classifyTrafficChannel({
        referrer: "https://techblog.example.org/review",
        siteHost: "em.isuyee.com",
      }),
    ).toEqual({
      channel: "referral",
      searchEngine: null,
      defaultSourceId: "emdash_referral",
    });

    expect(
      classifyTrafficChannel({
        referrer: "https://em.isuyee.com/guides/best-vpn",
        siteHost: "em.isuyee.com",
      }),
    ).toEqual({
      channel: "direct",
      searchEngine: null,
      defaultSourceId: "emdash_direct",
    });

    expect(
      classifyTrafficChannel({
        referrer: "https://www.em.isuyee.com/guides/best-vpn",
        siteHost: "em.isuyee.com",
      }),
    ).toEqual({
      channel: "direct",
      searchEngine: null,
      defaultSourceId: "emdash_direct",
    });

    expect(classifyTrafficChannel({})).toEqual({
      channel: "direct",
      searchEngine: null,
      defaultSourceId: "emdash_direct",
    });
  });

  it("honors explicitChannel when provided while keeping paid tokens highest priority", () => {
    expect(classifyTrafficChannel({ explicitChannel: "organic_search", referrer: "https://www.google.com/" })).toEqual({
      channel: "organic_search",
      searchEngine: "google",
      defaultSourceId: "emdash_organic_search",
    });
    expect(classifyTrafficChannel({ explicitChannel: "referral" })).toEqual({
      channel: "referral",
      searchEngine: null,
      defaultSourceId: "emdash_referral",
    });
    expect(classifyTrafficChannel({ explicitChannel: "direct", gclid: "paid-override" })).toEqual({
      channel: "paid_search",
      searchEngine: null,
      defaultSourceId: "paid_search",
    });
  });
});
