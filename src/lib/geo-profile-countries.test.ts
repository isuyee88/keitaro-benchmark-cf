import { describe, expect, it, vi } from "vitest";
import { geoProfilesSchema } from "./settings";
import { readGeoProfileOptions } from "./geo-profiles";
import { createTestD1 } from "./testing/sqlite-d1";
import { adminRequest } from "./testing/admin-request";
import { parseFlowFilters } from "../../shared/flow-filters";
import { normalizeClickInput } from "./click-input";
import { evaluateFlowFilters } from "./flow-filter-runtime";

describe("Geo profile country producer/consumer contract", () => {
  it("normalizes known names and codes without discarding unknown historical values", () => {
    const input = {
      items: [{ id: "geo", name: "Custom", countries: [" us ", "United States", "Germany", "DE", "ZZ", "Atlantis"] }],
    };
    expect(geoProfilesSchema.parse(input).items[0].countries).toEqual(["US", "DE", "ZZ", "Atlantis"]);
    expect(input.items[0].countries).toEqual([" us ", "United States", "Germany", "DE", "ZZ", "Atlantis"]);
  });

  it("keeps explicit empty groups empty and rejects malformed or over-bound data", () => {
    expect(
      geoProfilesSchema.parse({ items: [{ id: "empty", name: "Empty", countries: [] }] }).items[0].countries,
    ).toEqual([]);
    for (const countries of [[null], [" "], ["x".repeat(81)], Array.from({ length: 301 }, () => "US")]) {
      expect(geoProfilesSchema.safeParse({ items: [{ id: "bad", name: "Bad", countries }] }).success).toBe(false);
    }
  });

  it("repairs recognized legacy names in the read-only projection and produces executable Flow filters", async () => {
    const original = JSON.stringify({
      items: [{ id: "legacy", name: "Legacy", countries: ["United States", "Germany", "us"] }],
    });
    const first = vi.fn().mockResolvedValue({ value: original });
    const prepare = vi.fn().mockReturnValue({ bind: vi.fn().mockReturnValue({ first }) });
    const profiles = await readGeoProfileOptions({ DB: { prepare } } as never);
    expect(profiles[0].countries).toEqual(["US", "DE"]);
    expect(prepare).toHaveBeenCalledExactlyOnceWith("SELECT value FROM app_settings WHERE key = ? LIMIT 1");
    const parsed = parseFlowFilters({
      version: 2,
      mode: "AND",
      rows: [{ type: "country", values: profiles[0].countries }],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    for (const [country, state] of [
      ["US", "match"],
      ["DE", "match"],
      ["FR", "no_match"],
    ]) {
      const input = normalizeClickInput({ url: new URL("https://track.test/c/country"), cf: { country } });
      expect(evaluateFlowFilters(parsed.config, input).state).toBe(state);
    }
  });

  it("writes and independently reads the same canonical values through Settings and the narrow runtime API", async () => {
    const DB = await createTestD1();
    const cache = new Map<string, string>();
    const bindings = {
      ENVIRONMENT: "test",
      DB,
      DOMAIN_CONFIG_CACHE: {
        get: async (key: string) => cache.get(key) ?? null,
        put: async (key: string, value: string) => {
          cache.set(key, value);
        },
      },
    };
    try {
      const put = await adminRequest(
        "/api/admin/settings/geo_profiles",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            items: [
              { id: "custom", name: "Custom", countries: ["Germany", "AT", "Switzerland", "de", "Legacy country"] },
            ],
          }),
        },
        bindings,
      );
      expect(put.status).toBe(200);
      const expected = [{ id: "custom", name: "Custom", countries: ["DE", "AT", "CH", "Legacy country"] }];
      const stored = (await DB.prepare("SELECT value FROM app_settings WHERE key = ?")
        .bind("geo_profiles")
        .first()) as { value: string } | null;
      expect(JSON.parse(stored!.value)).toEqual({ items: expected });
      const settings = await adminRequest("/api/admin/settings", {}, bindings);
      expect(settings.status).toBe(200);
      expect(
        ((await settings.json()) as { settings: { geo_profiles: { items: unknown[] } } }).settings.geo_profiles.items,
      ).toEqual(expected);
      const runtime = await adminRequest("/api/runtime/geo-profiles", {}, bindings);
      expect(runtime.status).toBe(200);
      expect(await runtime.json()).toEqual({ ok: true, items: expected });
    } finally {
      DB.close();
    }
  });
});
