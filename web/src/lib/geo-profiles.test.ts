import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchGeoProfiles, geoProfilesQueryKey, invalidateGeoProfiles, parseGeoProfiles } from "./geo-profiles";
import { QueryClient } from "@tanstack/react-query";

const profile = { id: "custom", name: "Custom", countries: ["DE", "United States"] };
afterEach(() => vi.unstubAllGlobals());
describe("#253 independent strict bounded Geo profile decoder", () => {
  it("accepts explicit empty and compatible normalized country values", () => {
    expect(parseGeoProfiles({ ok: true, items: [] })).toEqual([]);
    expect(parseGeoProfiles({ ok: true, items: [profile, { ...profile, countries: [] }] })).toEqual([
      profile,
      { ...profile, countries: [] },
    ]);
  });
  it.each([
    null,
    {},
    [],
    { ok: false, items: [] },
    { ok: true, items: null },
    { ok: true, items: {} },
    { ok: true, items: [], postback: { key: "private" } },
    { ok: true, items: [{ ...profile, key: "private" }] },
    { ok: true, items: [{ ...profile, countries: undefined }] },
    { ok: true, items: [{ ...profile, countries: [null] }] },
    { ok: true, items: [{ ...profile, id: "x".repeat(65) }] },
    { ok: true, items: [{ ...profile, name: "x".repeat(101) }] },
    { ok: true, items: [{ ...profile, countries: ["x".repeat(81)] }] },
    { ok: true, items: [{ ...profile, name: " Custom " }] },
    { ok: true, items: [{ ...profile, id: "" }] },
    { ok: true, items: Array.from({ length: 201 }, () => profile) },
    { ok: true, items: [{ ...profile, countries: Array.from({ length: 301 }, () => "US") }] },
  ])("rejects malformed and over-bound data without a settings/default fallback: %j", (value) => {
    expect(() => parseGeoProfiles(value)).toThrow();
  });
  it("fetches only the narrow endpoint with no-store and caller cancellation", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ ok: true, items: [profile] }));
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    expect(await fetchGeoProfiles(controller.signal)).toEqual([profile]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe("/api/runtime/geo-profiles");
    expect(fetch.mock.calls[0][1]).toMatchObject({ cache: "no-store", signal: expect.any(AbortSignal) });
    fetch.mockResolvedValue(Response.json({ ok: false, error: "Unavailable" }, { status: 503 }));
    await expect(fetchGeoProfiles()).rejects.toMatchObject({ status: 503 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("invalidates only the Geo profile projection after a save", async () => {
    const client = new QueryClient();
    client.setQueryData(geoProfilesQueryKey, [profile]);
    client.setQueryData(["unrelated"], []);
    await invalidateGeoProfiles(client);
    expect(client.getQueryState(geoProfilesQueryKey)?.isInvalidated).toBe(true);
    expect(client.getQueryState(["unrelated"])?.isInvalidated).toBe(false);
    client.clear();
  });
  it("forwards cancellation without retrying or requesting whole Settings", async () => {
    const fetch = vi.fn().mockImplementation(
      (_path: string, options: RequestInit) =>
        new Promise((_resolve, reject) => {
          options.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
            once: true,
          });
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const caller = new AbortController();
    const pending = fetchGeoProfiles(caller.signal);
    caller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/runtime/geo-profiles", expect.anything());
  });
});
