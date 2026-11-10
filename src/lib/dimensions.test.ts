// dimensions.test.ts —— 边缘维度提取纯函数（M5）。
import { describe, it, expect } from "vitest";

import {
  extractDimensions,
  isLikelyBot,
  parseBrowser,
  parseCountry,
  parseDevice,
  parseOs,
  parseSearchEngine,
  parseKeyword,
  parseSourceId,
  parseSubId,
} from "./dimensions";

describe("dimensions", () => {
  it("bot 判定与设备类型", () => {
    expect(isLikelyBot("Googlebot/2.1")).toBe(true);
    expect(parseDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)")).toBe("mobile");
    expect(parseDevice("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)")).toBe("tablet");
    expect(parseDevice("Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Mobile Safari/537.36")).toBe(
      "mobile",
    );
    expect(parseDevice("Mozilla/5.0 (Linux; Android 13; SM-X700)")).toBe("tablet");
    expect(parseDevice("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("desktop");
    expect(parseDevice("")).toBe("other");
  });

  it("os / browser 解析（顺序敏感）", () => {
    expect(parseOs("Mozilla/5.0 (Macintosh; Intel Mac OS X 13_5)")).toBe("macos");
    expect(parseOs("Mozilla/5.0 (X11; Linux x86_64)")).toBe("linux");
    expect(parseBrowser("Mozilla/5.0 Chrome/120 Safari/537.36 Edg/120")).toBe("edge");
    expect(parseBrowser("Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 EdgiOS/120 Mobile Safari/605.1.15")).toBe("edge");
    expect(parseBrowser("Mozilla/5.0 Chrome/120 Mobile Safari/537.36 EdgA/120")).toBe("edge");
    expect(parseBrowser("Mozilla/5.0 Chrome/120 Safari/537.36")).toBe("chrome");
    expect(parseBrowser("Mozilla/5.0 Version/17 Safari/605.1.15")).toBe("safari");
    expect(parseBrowser("Mozilla/5.0 Firefox/121.0")).toBe("firefox");
  });

  it("country 只接受 ISO alpha-2", () => {
    expect(parseCountry("us")).toBe("US");
    expect(parseCountry("USA")).toBe("");
    expect(parseCountry(undefined)).toBe("");
  });

  it("subId 兼容多个参数名、去控制字符、限长", () => {
    expect(parseSubId(new URL("https://p.example/c/t?sub_id=aff-1"))).toBe("aff-1");
    expect(parseSubId(new URL("https://p.example/c/t?subid=aff-2"))).toBe("aff-2");
    expect(parseSubId(new URL("https://p.example/c/t?s1=aff-3"))).toBe("aff-3");
    expect(parseSubId(new URL("https://p.example/c/t?sub_id=%00ab"))).toBe("ab");
    expect(parseSubId(new URL("https://p.example/c/t?sub_id=" + "x".repeat(200)))).toHaveLength(128);
    expect(parseSubId(new URL("https://p.example/c/t"))).toBe("");
  });

  it("sourceId 优先 source_id，其次 source / utm_source，限长 128", () => {
    expect(parseSourceId(new URL("https://p.example/c/t?source_id=src-1&source=src-2"))).toBe("src-1");
    expect(parseSourceId(new URL("https://p.example/c/t?source=fb"))).toBe("fb");
    expect(parseSourceId(new URL("https://p.example/c/t?utm_source=google"))).toBe("google");
    expect(parseSourceId(new URL("https://p.example/c/t?source_id=%00ab"))).toBe("ab");
    expect(parseSourceId(new URL("https://p.example/c/t?source_id=" + "x".repeat(200)))).toHaveLength(128);
    expect(parseSourceId(new URL("https://p.example/c/t"))).toBe("");
  });

  it("search engine uses explicit se first, then recognized referrer hosts", () => {
    expect(parseSearchEngine(new URL("https://p.example/c/t?se=Google"), "")).toBe("Google");
    expect(parseSearchEngine(new URL("https://p.example/c/t"), "https://www.google.co.uk/search?q=shoes")).toBe(
      "Google",
    );
    expect(
      parseSearchEngine(new URL("https://p.example/c/t?se_referrer=https%3A%2F%2Fduckduckgo.com%2F%3Fq%3Dtest"), ""),
    ).toBe("DuckDuckGo");
    expect(parseSearchEngine(new URL("https://p.example/c/t"), "https://publisher.example/article")).toBe("");
  });

  it("keyword accepts configured URL aliases and recognized search referrers", () => {
    expect(parseKeyword(new URL("https://p.example/c/t?utm_term=running+shoes"), "")).toBe("running shoes");
    expect(parseKeyword(new URL("https://p.example/c/t"), "https://www.google.com/search?q=running%20shoes")).toBe(
      "running shoes",
    );
    expect(parseKeyword(new URL("https://p.example/c/t"), "https://publisher.example/?q=private-data")).toBe("");
    expect(parseKeyword(new URL("https://p.example/c/t?keyword=explicit"), "https://www.google.com/?q=ignored")).toBe(
      "explicit",
    );
    expect(parseKeyword(new URL("https://p.example/c/t"), "not a URL")).toBe("");
  });

  it("extractDimensions 汇总 + referrer 截断", () => {
    const d = extractDimensions(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17 Mobile/15E148 Safari/604.1",
      "jp",
      new URL("https://p.example/c/t?sub_id=s-9&source_id=fb-1"),
      "https://ref.example/" + "a".repeat(600),
    );
    expect(d).toMatchObject({
      country: "JP",
      device: "mobile",
      os: "ios",
      browser: "safari",
      subId: "s-9",
      sourceId: "fb-1",
    });
    expect(d.referrer).toHaveLength(512);
  });
});

it.each(["google.evil.example", "yahoo.attacker.com", "yandex.evil.ru", "notgoogle.com"])(
  "rejects forged search engine suffix %s",
  (host) => {
    expect(parseSearchEngine(new URL("https://tracker.example/"), `https://${host}/?q=fraud`)).toBe("");
  },
);
