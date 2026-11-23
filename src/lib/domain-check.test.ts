// domain-check.test.ts —— #436 健康探测纯逻辑单测：真实请求经注入依赖，断言以观察事实为准。
import { describe, it, expect, vi, afterEach } from "vitest";

import { checkDomain, probeDomain, resolveDnsOverHttps, type ResolveDns } from "./domain-check";

const reachableDns: ResolveDns = async () => ["192.0.2.1"];

describe("probeDomain DNS-only observation", () => {
  it.each(["qa325-a.example.invalid", "x.INVALID", "dev.localhost", "localhost."])(
    "fails reserved hostname %s without any DNS query",
    async (hostname) => {
      const resolveDns = vi.fn(reachableDns);
      const resolveNameservers = vi.fn(async () => ["ns.example"]);
      const out = await probeDomain(hostname, { resolveDns, resolveNameservers }, 0);
      expect(out).toMatchObject({ check_status: "fail", error_status: "DNS", dns_provider: null });
      expect(out.error_note).toContain("RFC 6761");
      expect(resolveDns).not.toHaveBeenCalled();
      expect(resolveNameservers).not.toHaveBeenCalled();
    },
  );

  it("does not treat names that only contain a reserved label as reserved", async () => {
    const out = await probeDomain("invalid.example.com", { resolveDns: reachableDns }, 0);
    expect(out.check_status).toBe("unverified");
  });

  it("leaves HTTP and TLS unverified when DNS answers exist", async () => {
    const out = await probeDomain(
      "example.test",
      { resolveDns: reachableDns, resolveNameservers: async () => ["ns.example.test"] },
      10_000,
    );
    expect(out.check_status).toBe("unverified");
    expect(out.error_note).toContain("HTTP/TLS probes are disabled");
    expect(out.is_ssl).toBeNull();
    expect(out.ssl_redirect).toBeNull();
    expect(out.cloudflare_proxy).toBeNull();
    expect(out.dns_nameservers).toBe("ns.example.test");
    expect(out.next_check_at).toBe("1970-01-01T00:07:00.000Z");
  });

  it("DNS 无 A/AAAA 记录 + 不可达 → fail + error_status=DNS + 处置文案", async () => {
    const out = await probeDomain("none.example", { resolveDns: async () => [] }, 0);
    expect(out.check_status).toBe("fail");
    expect(out.error_note).toContain("no A/AAAA records");
    expect(out.error_note).toContain("HTTP/TLS probes are disabled");
    expect(out.error_status).toBe("DNS");
    expect(out.error_solution).toContain("registrar");
    expect(out.is_ssl).toBeNull();
  });

  it("DNS query failure includes a DNS-only disclosure", async () => {
    const out = await probeDomain("x.example", { resolveDns: async () => Promise.reject(new Error("nxdomain")) }, 0);
    expect(out.check_status).toBe("fail");
    expect(out.error_status).toBe("DNS");
    expect(out.error_note).toContain("nxdomain");
    expect(out.error_note).toContain("HTTP/TLS probes are disabled");
  });

  it("DNS nameservers can indicate a provider without asserting HTTP proxy status", async () => {
    const out = await probeDomain(
      "cf.example",
      { resolveDns: reachableDns, resolveNameservers: async () => ["alice.ns.cloudflare.com"] },
      0,
    );
    expect(out.check_status).toBe("unverified");
    expect(out.dns_provider).toBe("Cloudflare");
    expect(out.dns_nameservers).toBe("alice.ns.cloudflare.com");
    expect(out.cloudflare_proxy).toBeNull();
  });

  it("next_check_at uses the scheduled UTC minute after DNS checks", async () => {
    const resolved = await probeDomain("now.example", { resolveDns: reachableDns }, 100_000);
    const failed = await probeDomain("none.example", { resolveDns: async () => [] }, 100_000);
    for (const result of [resolved, failed]) expect(result.next_check_at).toBe("1970-01-01T00:07:00.000Z");
  });
});

describe("真实依赖解析层（resolveDnsOverHttps / resolveDnsOverHttps）", () => {
  afterEach(() => vi.restoreAllMocks());

  it("DNS-over-HTTPS 解析 A + AAAA，命中 IP 合并返回；类型过滤正确", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any) => {
      const url = String(input);
      const type = typeFromUrl(url);
      return new Response(
        JSON.stringify({
          Answer: [{ type: 1, data: "192.0.2.10" }, ...(type === "AAAA" ? [{ type: 28, data: "2001:db8::1" }] : [])],
        }),
        { status: 200 },
      );
    });
    const ips = await resolveDnsOverHttps("mixed.example");
    expect(ips).toContain("192.0.2.10");
    expect(ips).toContain("2001:db8::1");
  });

  it("records exact-owner NS evidence without making network requests to the domain", async () => {
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input));
      calls.push(url.origin + url.pathname);
      const type = url.searchParams.get("type");
      const Answer =
        type === "NS"
          ? [{ name: "cf.example.", type: 2, data: "ALICE.NS.CLOUDFLARE.COM." }]
          : [{ type: type === "A" ? 1 : 28, data: type === "A" ? "192.0.2.10" : "2001:db8::1" }];
      return Response.json({ Status: 0, Answer });
    });
    expect(await checkDomain("cf.example", Date.parse("2026-01-01T10:07:00Z"))).toMatchObject({
      check_status: "unverified",
      registrar: null,
      dns_provider: "Cloudflare",
      dns_nameservers: "alice.ns.cloudflare.com",
      is_ssl: null,
      ssl_redirect: null,
      cloudflare_proxy: null,
      next_check_at: "2026-01-01T11:07:00.000Z",
    });
    // #436：DNS 三问（A/AAAA/NS）+ RDAP 注册商一问；RDAP 打的是 rdap.org，不是被检域名。
    expect(calls.filter((url) => url.startsWith("https://cloudflare-dns.com/"))).toHaveLength(3);
    expect(
      calls.filter((url) => url.startsWith("https://rdap.org/") || url.startsWith("https://rdap.verisign.com/")),
    ).toHaveLength(1);
    expect(calls).toHaveLength(4);
    expect(
      calls.every(
        (url) =>
          url === "https://cloudflare-dns.com/dns-query" ||
          url.startsWith("https://rdap.org/") ||
          url.startsWith("https://rdap.verisign.com/"),
      ),
    ).toBe(true);
  });

  it("DNS 应答非 200 → 抛错（不误当无记录）", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("upstream down", { status: 502 } as ResponseInit));
    await expect(resolveDnsOverHttps("down.example")).rejects.toThrow(/HTTP 502/);
  });
});

function typeFromUrl(url: string): "A" | "AAAA" {
  return /type=AAAA/.test(url) ? "AAAA" : "A";
}

describe("#436 registrar via RDAP", () => {
  it("extracts the registrar name from the RDAP vcard", async () => {
    const { lookupRegistrar } = await import("./domain-check");
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          entities: [
            { roles: ["registrant"], vcardArray: ["vcard", [["fn", {}, "text", "Private"]]] },
            { roles: ["registrar"], vcardArray: ["vcard", [["fn", {}, "text", "GoDaddy.com, LLC"]]] },
          ],
        }),
        { status: 200, headers: { "content-type": "application/rdap+json" } },
      )) as typeof fetch;
    try {
      await expect(lookupRegistrar("example.com")).resolves.toBe("GoDaddy.com, LLC");
    } finally {
      globalThis.fetch = original;
    }
  });

  it("returns null on failure rather than inventing a value", async () => {
    const { lookupRegistrar } = await import("./domain-check");
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response("nope", { status: 503 })) as typeof fetch;
    try {
      await expect(lookupRegistrar("example.com")).resolves.toBeNull();
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("#436 registrable domain for RDAP", () => {
  it("strips subdomains but keeps second-level TLDs", async () => {
    const { registrableDomain } = await import("./domain-check");
    expect(registrableDomain("top.isuyee.com")).toBe("isuyee.com");
    expect(registrableDomain("isuyee.com")).toBe("isuyee.com");
    expect(registrableDomain("a.b.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("example.com.")).toBe("example.com");
  });
});
