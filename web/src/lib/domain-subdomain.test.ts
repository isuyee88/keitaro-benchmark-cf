import { describe, expect, it } from "vitest";
import { buildSubdomainHostname, extractRootDomainOptions, normalizeSubdomainPrefix } from "./domain-subdomain";

describe("domain-subdomain helpers (#1651 PR-4)", () => {
  it("normalizes whitespace, leading/trailing dots, and case", () => {
    expect(normalizeSubdomainPrefix("  .TRK.Sub.  ")).toBe("trk.sub");
    expect(normalizeSubdomainPrefix("...")).toBe("");
  });

  it("builds valid 2nd/3rd/4th-level hostnames", () => {
    expect(buildSubdomainHostname("trk", "example.com")).toEqual({ ok: true, hostname: "trk.example.com" });
    expect(buildSubdomainHostname(" .Go.EU. ", "Example.COM")).toEqual({ ok: true, hostname: "go.eu.example.com" });
  });

  it("rejects empty or invalid DNS labels", () => {
    expect(buildSubdomainHostname("", "example.com")).toEqual({ ok: false, reason: "empty" });
    expect(buildSubdomainHostname("bad..label", "example.com")).toEqual({ ok: false, reason: "invalid" });
    expect(buildSubdomainHostname("-bad", "example.com")).toEqual({ ok: false, reason: "invalid" });
    expect(buildSubdomainHostname("bad_char", "example.com")).toEqual({ ok: false, reason: "invalid" });
  });

  it("deduplicates and sorts root domain options", () => {
    expect(
      extractRootDomainOptions([{ name: "b.com" }, { name: "a.com" }], [{ zoneName: "a.com" }, { zoneName: "c.net" }]),
    ).toEqual(["a.com", "b.com", "c.net"]);
  });
});
