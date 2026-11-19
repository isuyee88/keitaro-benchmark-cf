// domain-check.test.ts —— #436 健康探测纯逻辑单测：真实请求经注入依赖，断言以观察事实为准。
import { describe, it, expect, vi, afterEach } from "vitest";

import { probeDomain, probeHttpDefault, resolveDnsOverHttps, type ProbeHttp, type ResolveDns } from "./domain-check";

const okHttp: ProbeHttp = async () => ({ status: 200, redirectedToHttps: false, cloudflareProxied: false });
const reachableDns: ResolveDns = async () => ["192.0.2.1"];

function allFailHttp(reason = "fixture unreachable"): ProbeHttp {
  return async () => {
    throw new Error(reason);
  };
}

describe("probeDomain (网络可达 + #436 元数据推导)", () => {
  it("HTTPS 可达 → ok + is_ssl=1 + 非 CF 代理，且不再回退 http", async () => {
    const http = vi.fn(okHttp);
    const out = await probeDomain("a.example", { resolveDns: reachableDns, probeHttp: http }, 10_000);
    expect(out.check_status).toBe("ok");
    expect(out.error_note).toBeNull();
    expect(out.is_ssl).toBe(1);
    expect(out.cloudflare_proxy).toBe(0);
    expect(out.dns_provider).toBeNull();
    expect(out.error_status).toBeNull();
    expect(out.error_solution).toBeNull();
    expect(http).toHaveBeenCalledTimes(1);
    expect(http).toHaveBeenCalledWith("https://a.example/favicon.ico");
    expect(out.next_check_at).toMatch(/Z$/);
  });

  it("HTTPS 失败、HTTP 可达 → ok + is_ssl=0（站点可达但无 TLS）", async () => {
    const http: ProbeHttp = async (url) => {
      if (url.startsWith("https://")) throw new Error("tls handshake failed");
      return { status: 200, redirectedToHttps: false, cloudflareProxied: false };
    };
    const out = await probeDomain("h.example", { resolveDns: reachableDns, probeHttp: http }, 0);
    expect(out.check_status).toBe("ok");
    expect(out.is_ssl).toBe(0);
  });

  it("DNS 无 A/AAAA 记录 + 不可达 → fail + error_status=DNS + 处置文案", async () => {
    const out = await probeDomain("none.example", { resolveDns: async () => [], probeHttp: allFailHttp() }, 0);
    expect(out.check_status).toBe("fail");
    expect(out.error_note).toContain("no A/AAAA records");
    expect(out.error_status).toBe("DNS");
    expect(out.error_solution).toContain("registrar");
    expect(out.is_ssl).toBeNull();
  });

  it("DNS 查询异常 + 不可达 → fail + error_status=DNS（引用解析报错原文）", async () => {
    const out = await probeDomain(
      "x.example",
      { resolveDns: async () => Promise.reject(new Error("nxdomain")), probeHttp: allFailHttp() },
      0,
    );
    expect(out.check_status).toBe("fail");
    expect(out.error_status).toBe("DNS");
    expect(out.error_note).toBe("nxdomain");
  });

  it("DNS 可达但 HTTP(S) 全部失败 → fail + error_status=HTTP", async () => {
    const out = await probeDomain("slow.example", { resolveDns: reachableDns, probeHttp: allFailHttp() }, 0);
    expect(out.check_status).toBe("fail");
    expect(out.error_status).toBe("HTTP");
    expect(out.error_solution).toContain("origin");
  });

  it("观察到 http→https 跳转 → ssl_redirect=1（支付宝判断；未观察置 NULL）", async () => {
    const http: ProbeHttp = async (url) => {
      if (url.startsWith("https://")) throw new Error("no tls on https attempt");
      return { status: 301, redirectedToHttps: true, cloudflareProxied: false };
    };
    const out = await probeDomain("r.example", { resolveDns: reachableDns, probeHttp: http }, 0);
    expect(out.ssl_redirect).toBe(1);
  });

  it("CF 代理特征（server=cloudflare）→ cloudflare_proxy=1 且 dns_provider=Cloudflare", async () => {
    const http: ProbeHttp = async () => ({ status: 200, redirectedToHttps: false, cloudflareProxied: true });
    const out = await probeDomain("cf.example", { resolveDns: reachableDns, probeHttp: http }, 0);
    expect(out.check_status).toBe("ok");
    expect(out.cloudflare_proxy).toBe(1);
    expect(out.dns_provider).toBe("Cloudflare");
  });

  it("next_check_at 总在探测后给出（成功与失败都填充）", async () => {
    const ok = await probeDomain("now.example", { resolveDns: reachableDns, probeHttp: okHttp }, 100_000);
    const fail = await probeDomain("f.example", { resolveDns: async () => [], probeHttp: allFailHttp() }, 100_000);
    for (const o of [ok, fail]) {
      expect(o.next_check_at).toBeTypeOf("string");
      expect(o.next_check_at).toMatch(/Z$/);
    }
  });
});

describe("真实依赖解析层（resolveDnsOverHttps / probeHttpDefault）", () => {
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

  it("DNS 应答非 200 → 抛错（不误当无记录）", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("upstream down", { status: 502 } as ResponseInit));
    await expect(resolveDnsOverHttps("down.example")).rejects.toThrow(/HTTP 502/);
  });

  it("probeHttpDefault 识别 CF 特征头与 https 跳转", async () => {
    const serverCalls: Array<() => Response> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return serverCalls.shift()!();
    });
    serverCalls.push(
      () => new Response("ok", { status: 200, headers: { server: "cloudflare", "cf-ray": "abc-DFW" } }),
      () => new Response("", { status: 302, headers: { location: "https://goal.example/p" } }),
    );
    const proxied = await probeHttpDefault("https://cf.example/favicon.ico");
    expect(proxied.cloudflareProxied).toBe(true);
    const redirect = await probeHttpDefault("http://old.example/favicon.ico");
    expect(redirect.redirectedToHttps).toBe(true);
  });
});

function typeFromUrl(url: string): "A" | "AAAA" {
  return /type=AAAA/.test(url) ? "AAAA" : "A";
}
