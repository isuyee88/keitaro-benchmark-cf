import { describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { geoProfilesSchema } from "../lib/settings";

const path = "/api/runtime/geo-profiles";
const profile = { id: "custom", name: "Custom countries", countries: ["DE", "United States"] };
const normalizedProfile = { ...profile, countries: ["DE", "US"] };
const env = (row: unknown = null) => {
  const first = vi.fn().mockResolvedValue(row);
  const bind = vi.fn().mockReturnValue({ first });
  return {
    ADMIN_JWT_SECRET: "test-admin-secret-0123456789abcdef",
    DB: { prepare: vi.fn().mockReturnValue({ bind }) },
    DOMAIN_CONFIG_CACHE: { get: vi.fn(), put: vi.fn() },
    POSTBACK_KEY: "private-postback-fixture",
    first,
    bind,
  };
};

describe("#253 narrow authenticated Geo profile projection", () => {
  it.each([undefined, "Bearer malformed.jwt.%%%"])("authenticates %s before D1/KV access", async (authorization) => {
    const e = env();
    const response = await app.request(path, { headers: authorization ? { authorization } : {} }, e as never);
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(e.DB.prepare).not.toHaveBeenCalled();
    expect(e.DOMAIN_CONFIG_CACHE.get).not.toHaveBeenCalled();
    expect(e.DOMAIN_CONFIG_CACHE.put).not.toHaveBeenCalled();
  });
  it("returns legal presets only when the setting row is genuinely absent", async () => {
    const e = env();
    const response = await adminRequest(path, {}, e);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, items: geoProfilesSchema.parse({}).items });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(e.DB.prepare.mock.calls[0][0]).toMatch(/^SELECT value FROM app_settings WHERE key = \? LIMIT 1$/);
    expect(e.bind).toHaveBeenCalledExactlyOnceWith("geo_profiles");
    expect(e.first).toHaveBeenCalledTimes(1);
    expect(e.DOMAIN_CONFIG_CACHE.get).not.toHaveBeenCalled();
    expect(e.DOMAIN_CONFIG_CACHE.put).not.toHaveBeenCalled();
  });
  it("keeps empty data empty and projects only normalized profile fields", async () => {
    for (const [stored, expected] of [
      [{ items: [] }, []],
      [
        { items: [{ ...profile, name: "  Custom countries  ", extra: "private" }], postback: { key: "private" } },
        [normalizedProfile],
      ],
      [
        { items: [{ id: "no-countries", name: "Compatible empty countries" }] },
        [{ id: "no-countries", name: "Compatible empty countries", countries: [] }],
      ],
    ]) {
      const e = env({ value: JSON.stringify(stored) });
      const response = await adminRequest(path, {}, e);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, items: expected });
      expect(e.DOMAIN_CONFIG_CACHE.get).not.toHaveBeenCalled();
      expect(e.DOMAIN_CONFIG_CACHE.put).not.toHaveBeenCalled();
    }
  });
  it.each([
    undefined,
    {},
    { value: null },
    { value: 1 },
    { value: "{bad" },
    { value: "null" },
    { value: "{}" },
    { value: '{"items":null}' },
    { value: '{"items":{}}' },
    { value: JSON.stringify({ items: [{ ...profile, countries: [null] }] }) },
    { value: JSON.stringify({ items: [{ ...profile, id: "x".repeat(65) }] }) },
    { value: JSON.stringify({ items: [{ ...profile, name: "x".repeat(101) }] }) },
    { value: JSON.stringify({ items: [{ ...profile, countries: ["x".repeat(81)] }] }) },
    { value: JSON.stringify({ items: Array.from({ length: 201 }, () => profile) }) },
    { value: JSON.stringify({ items: [{ ...profile, countries: Array.from({ length: 301 }, () => "US") }] }) },
    { value: " ".repeat(32 * 1024 * 1024 + 1) },
  ])("fails invalid storage safely without inventing default profiles: case %#", async (row) => {
    const e = env();
    e.first.mockResolvedValue(row);
    const response = await adminRequest(path, {}, e);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      ok: false,
      code: "geo_profiles_unavailable",
      error: "Geo profiles unavailable",
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(e.DOMAIN_CONFIG_CACHE.get).not.toHaveBeenCalled();
    expect(e.DOMAIN_CONFIG_CACHE.put).not.toHaveBeenCalled();
  });
  it("returns safe503 for missing bindings and database failures without leaking secrets", async () => {
    const e = env();
    for (const DB of [
      undefined,
      {},
      {
        prepare: () => {
          throw new Error("private SQL credential");
        },
      },
      e.DB,
    ]) {
      e.first.mockRejectedValue(new Error("private SQL credential"));
      const response = await adminRequest(path, {}, { ...e, DB });
      expect(response.status).toBe(503);
      expect(await response.text()).not.toMatch(/private|credential|postback|SQL/);
      expect(e.DOMAIN_CONFIG_CACHE.put).not.toHaveBeenCalled();
    }
  });
  it("reads only the selected row against the real migrated SQLite schema", async () => {
    const DB = await createTestD1();
    const e = env();
    try {
      DB.raw
        .prepare("INSERT INTO app_settings (key, value) VALUES (?, ?)")
        .run("postback", '{"key":"private-postback-fixture"}');
      DB.raw
        .prepare("INSERT INTO app_settings (key, value) VALUES (?, ?)")
        .run("geo_profiles", JSON.stringify({ items: [profile] }));
      const response = await adminRequest(path, {}, { ...e, DB });
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ ok: true, items: [normalizedProfile] });
      expect(text).not.toMatch(/private|postback|settings/);
      expect(e.DOMAIN_CONFIG_CACHE.get).not.toHaveBeenCalled();
      expect(e.DOMAIN_CONFIG_CACHE.put).not.toHaveBeenCalled();
    } finally {
      DB.close();
    }
  });
});
