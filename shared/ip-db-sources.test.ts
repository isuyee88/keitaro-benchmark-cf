import { describe, expect, it } from "vitest";
import { IP_DB_SOURCES, normalizeIpDbSettings } from "./ip-db-sources";

it("catalog ids are unique, HTTPS, and declare hosts/maxBytes", () => {
  const ids = IP_DB_SOURCES.map((s) => s.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const s of IP_DB_SOURCES) {
    expect(s.url.startsWith("https://")).toBe(true);
    expect(s.allowedHosts.length).toBeGreaterThan(0);
    expect(s.maxBytes).toBeGreaterThan(0);
  }
});
it("normalizes defaults and drops unknown sources", () => {
  const c = normalizeIpDbSettings({
    sources: { "iplogs-tor-exits": { enabled: false, cadence: "monthly" }, nope: { enabled: true, cadence: "daily" } },
  });
  expect(c.autoUpdate).toBe(false);
  expect(c.updateHourUtc).toBe(3);
  expect(c.updateMinuteUtc).toBe(37);
  expect(c.sources["iplogs-tor-exits"]).toEqual({ enabled: false, cadence: "monthly" });
  expect(c.sources.nope).toBeUndefined();
  expect(c.sources["aws-ip-ranges"]).toEqual({ enabled: true, cadence: "daily" });
});
