import { describe, expect, it } from "vitest";
import {
  classifyEdgeProxyTier,
  evaluateEdgeFraudObservation,
  extractEdgeSignals,
  verifyFastlyEdgeAuth,
} from "./edge-signals";

function makeRequest(url: string, headers: Record<string, string>, cf?: Record<string, unknown>): Request {
  const req = new Request(url, { headers });
  if (cf) Object.defineProperty(req, "cf", { value: cf, configurable: true });
  return req;
}

describe("edge-signals dual ingress adapter (#1947 Phase 4 & 5)", () => {
  const env = {
    FASTLY_EDGE_AUTH_SECRET_CURRENT: "secret-cur-2027",
    FASTLY_EDGE_AUTH_SECRET_NEXT: "secret-next-2027",
    FASTLY_ALLOWED_HOSTS: "go.example.com, track.example.com",
  };

  it("authenticates both CURRENT and NEXT Fastly secrets for zero-downtime rotation", () => {
    expect(verifyFastlyEdgeAuth("secret-cur-2027", env)).toBe(true);
    expect(verifyFastlyEdgeAuth("secret-next-2027", env)).toBe(true);
    expect(verifyFastlyEdgeAuth("wrong-secret", env)).toBe(false);
    expect(verifyFastlyEdgeAuth("", env)).toBe(false);
    expect(verifyFastlyEdgeAuth("secret-cur-2027", {})).toBe(false);
  });

  it("fails closed on spoofed Fastly headers and falls back to Cloudflare request.cf", () => {
    const req = makeRequest(
      "https://p.isuyee.com/c/demo",
      {
        host: "p.isuyee.com",
        "cf-connecting-ip": "203.0.113.10",
        "x-edge-auth": "forged-token",
        "x-edge-client-ip": "198.51.100.99",
        "x-edge-country": "RU",
        "x-forwarded-host": "evil.attacker.test",
      },
      { country: "US", asn: 15169, asOrganization: "Google LLC", colo: "LAX", tlsVersion: "TLSv1.3" },
    );
    const sig = extractEdgeSignals(req, env);
    expect(sig.ingress).toBe("cloudflare");
    expect(sig.authenticatedFastly).toBe(false);
    expect(sig.clientIp).toBe("203.0.113.10");
    expect(sig.country).toBe("US");
    expect(sig.asn).toBe(15169);
    expect(sig.host).toBe("p.isuyee.com");
  });

  it("accepts authenticated Fastly headers and enforces X-Forwarded-Host allowlist", () => {
    const allowedReq = makeRequest("https://p.isuyee.com/c/demo", {
      host: "p.isuyee.com",
      "x-edge-auth": "secret-next-2027",
      "x-forwarded-host": "go.example.com",
      "x-edge-client-ip": "198.51.100.25",
      "x-edge-country": "gb",
      "x-edge-asn": "AS13335",
      "x-edge-pop": "LHR",
      "x-edge-proxy-type": "vpn",
    });
    const allowedSig = extractEdgeSignals(allowedReq, env);
    expect(allowedSig.ingress).toBe("fastly");
    expect(allowedSig.authenticatedFastly).toBe(true);
    expect(allowedSig.host).toBe("go.example.com");
    expect(allowedSig.clientIp).toBe("198.51.100.25");
    expect(allowedSig.country).toBe("GB");
    expect(allowedSig.asn).toBe(13335);
    expect(allowedSig.proxyTier).toBe("datacenter_or_vpn");

    const blockedHostReq = makeRequest("https://p.isuyee.com/c/demo", {
      host: "p.isuyee.com",
      "x-edge-auth": "secret-cur-2027",
      "x-forwarded-host": "unlisted.attacker.test",
    });
    expect(extractEdgeSignals(blockedHostReq, env).host).toBe("p.isuyee.com");
  });

  it("classifies Apple/Google privacy relays as safe and only flags datacenter/VPN in observe_only", () => {
    expect(classifyEdgeProxyTier("apple")).toBe("privacy_relay");
    expect(classifyEdgeProxyTier("google")).toBe("privacy_relay");
    expect(classifyEdgeProxyTier("tor_exit")).toBe("datacenter_or_vpn");
    expect(classifyEdgeProxyTier("?")).toBe("none");

    const relayReq = makeRequest("https://p.isuyee.com/c/demo", {
      "x-edge-auth": "secret-cur-2027",
      "x-edge-proxy-type": "apple",
    });
    const relayObs = evaluateEdgeFraudObservation(extractEdgeSignals(relayReq, env), {
      hasHumanInput: false,
      dwellMs: 200,
    });
    expect(relayObs.mode).toBe("observe_only");
    expect(relayObs.proxyTier).toBe("privacy_relay");
    expect(relayObs.suspicious).toBe(false);

    const vpnReq = makeRequest("https://p.isuyee.com/c/demo", {
      "x-edge-auth": "secret-cur-2027",
      "x-edge-proxy-type": "datacenter",
    });
    const vpnObs = evaluateEdgeFraudObservation(extractEdgeSignals(vpnReq, env), {
      hasHumanInput: false,
      dwellMs: 300,
    });
    expect(vpnObs.suspicious).toBe(true);
    expect(vpnObs.reasons).toEqual(["edge_proxy:datacenter", "proxy_without_human_input", "proxy_subsecond_bounce"]);
  });
});
