import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { listSettingsAudit } from "../lib/settings-audit";

describe("editable Bot UA catalog API", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  const secret = "ua-catalog-test-secret-0123456789abcdef";
  const rules = [
    {
      id: "node",
      pattern: "node",
      match: "exact",
      enabled: true,
      category: "programmatic",
      source: "arcjet",
      comment: "",
    },
  ];
  beforeEach(async () => {
    DB = await createTestD1();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    DB.close();
  });
  async function save(value: unknown, revision?: string) {
    const writes: string[] = [];
    const { token } = await signJwt("admin", secret);
    const response = await app.request(
      "/api/admin/settings/bots",
      {
        method: "PUT",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          ...(revision === undefined ? {} : { "if-match": revision }),
        },
        body: JSON.stringify(value),
      },
      {
        DB,
        ADMIN_JWT_SECRET: secret,
        DOMAIN_CONFIG_CACHE: {
          put: async (key: string) => {
            writes.push(key);
          },
        },
      } as any,
    );
    return { response, writes };
  }
  async function readRevision() {
    const { token } = await signJwt("admin", secret);
    const response = await app.request("/api/admin/settings", { headers: { authorization: `Bearer ${token}` } }, {
      DB,
      ADMIN_JWT_SECRET: secret,
    } as any);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as any;
    expect(body.botSettingsRevision).toMatch(/^"[0-9a-f]{64}"$/);
    return body.botSettingsRevision as string;
  }
  it("saves with a current revision and rejects stale or malformed conditional saves without side effects", async () => {
    const initial = await readRevision();
    expect((await save({ uaRules: rules }, initial)).response.status).toBe(200);
    const current = await readRevision();
    expect(current).not.toBe(initial);
    const stale = await save({ uaRules: [] }, initial);
    expect(stale.response.status).toBe(412);
    expect(stale.writes).toEqual([]);
    expect((await save({ uaRules: [] }, "*")).response.status).toBe(400);
    expect(await readRevision()).toBe(current);
    expect((await DB.prepare("SELECT COUNT(*) AS n FROM settings_audit").first())!.n).toBe(1);
  });
  it("atomically rejects a conditional save when another writer changes the row after comparison", async () => {
    await save({ uaRules: rules });
    const revision = await readRevision();
    const newer = [{ ...rules[0], enabled: false }];
    const prepare = DB.prepare.bind(DB);
    let changed = false;
    vi.spyOn(DB, "prepare").mockImplementation((sql: unknown) => {
      if (typeof sql !== "string") throw new TypeError("SQL must be a string");
      if (!changed && sql.includes("INSERT INTO app_settings (key, value)")) {
        changed = true;
        DB.raw.prepare("UPDATE app_settings SET value=? WHERE key='bots'").run(JSON.stringify({ uaRules: newer }));
      }
      return prepare(sql);
    });
    const rejected = await save({ uaRules: [] }, revision);
    expect(rejected.response.status).toBe(412);
    expect(rejected.writes).toEqual([]);
    expect(
      JSON.parse((await DB.prepare("SELECT value FROM app_settings WHERE key='bots'").first())!.value).uaRules,
    ).toEqual(newer);
  });
  it("does not overwrite a concurrent first insert when the revision represents an absent row", async () => {
    const revision = await readRevision();
    const prepare = DB.prepare.bind(DB);
    let inserted = false;
    vi.spyOn(DB, "prepare").mockImplementation((sql: unknown) => {
      if (typeof sql !== "string") throw new TypeError("SQL must be a string");
      if (!inserted && sql.includes("INSERT INTO app_settings (key, value)")) {
        inserted = true;
        DB.raw.prepare("INSERT INTO app_settings(key,value) VALUES('bots',?)").run(JSON.stringify({ uaRules: rules }));
      }
      return prepare(sql);
    });
    const rejected = await save({ uaRules: [] }, revision);
    expect(rejected.response.status).toBe(412);
    expect(rejected.writes).toEqual([]);
    expect(
      JSON.parse((await DB.prepare("SELECT value FROM app_settings WHERE key='bots'").first())!.value).uaRules,
    ).toEqual(rules);
    expect((await DB.prepare("SELECT COUNT(*) AS n FROM settings_audit").first())!.n).toBe(0);
  });
  it("rejects a conditional save if the row disappears after comparison", async () => {
    await save({ uaRules: rules });
    const revision = await readRevision();
    const prepare = DB.prepare.bind(DB);
    let removed = false;
    vi.spyOn(DB, "prepare").mockImplementation((sql: unknown) => {
      if (typeof sql !== "string") throw new TypeError("SQL must be a string");
      if (!removed && sql.includes("INSERT INTO app_settings (key, value)")) {
        removed = true;
        DB.raw.prepare("DELETE FROM app_settings WHERE key='bots'").run();
      }
      return prepare(sql);
    });
    const rejected = await save({ uaRules: [] }, revision);
    expect(rejected.response.status).toBe(412);
    expect(rejected.writes).toEqual([]);
    expect(await DB.prepare("SELECT value FROM app_settings WHERE key='bots'").first()).toBeNull();
  });
  it("persists rules, audits the save, and invalidates routing snapshots containing the previous global list", async () => {
    const { response, writes } = await save({ uaRules: rules });
    expect(response.status).toBe(200);
    const row = await DB.prepare("SELECT value FROM app_settings WHERE key='bots'").first();
    expect(JSON.parse(row!.value).uaRules).toEqual(rules);
    expect(writes).toContain("livecfg:v1:version");
    const audit = await DB.prepare("SELECT after_json FROM settings_audit WHERE settings_key='bots'").first();
    expect(JSON.parse(audit!.after_json).uaRules).toEqual(rules);
  });
  it("preserves the catalog when an older settings client omits the new field", async () => {
    await DB.prepare("INSERT INTO app_settings(key,value) VALUES ('bots',?)")
      .bind(JSON.stringify({ uaRules: rules }))
      .run();
    const { response } = await save({ extraSignatures: "LegacyBot" });
    expect(response.status).toBe(200);
    expect(((await response.json()) as any).value.uaRules).toEqual(rules);
    expect((await save({ uaRules: [] })).response.status).toBe(200);
    const row = await DB.prepare("SELECT value FROM app_settings WHERE key='bots'").first();
    expect(JSON.parse(row!.value).uaRules).toEqual([]);
  });
  it("rejects invalid matching before database writes", async () => {
    const { response, writes } = await save({ uaRules: [{ ...rules[0], match: "regex" }] });
    expect(response.status).toBe(400);
    expect(writes).toEqual([]);
    expect(await DB.prepare("SELECT value FROM app_settings WHERE key='bots'").first()).toBeNull();
  });
  it("rejects an old client save if the catalog changed after its read", async () => {
    await save({ uaRules: rules });
    const newer = [{ ...rules[0], enabled: false }];
    const prepare = DB.prepare.bind(DB);
    let changed = false;
    vi.spyOn(DB, "prepare").mockImplementation((...args: unknown[]) => {
      const sql = String(args[0]);
      if (!changed && sql.includes("INSERT INTO app_settings (key, value)")) {
        changed = true;
        DB.raw.prepare("UPDATE app_settings SET value=? WHERE key='bots'").run(JSON.stringify({ uaRules: newer }));
      }
      return prepare(sql);
    });
    const { response } = await save({ extraSignatures: "LegacyBot" });
    expect(response.status).toBe(409);
    expect(
      JSON.parse((await DB.prepare("SELECT value FROM app_settings WHERE key='bots'").first())!.value).uaRules,
    ).toEqual(newer);
  });
  it("prevents a stale legacy form from resurrecting a signature already managed by the catalog", async () => {
    await save({ uaRules: [{ ...rules[0], enabled: false }], extraSignatures: "" });
    const { response } = await save({ extraSignatures: "node\nManualAutomation", emptyUaAsBot: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      value: { extraSignatures: "ManualAutomation", uaRules: [{ ...rules[0], enabled: false }] },
    });
  });
  it("bounds the audit list payload when catalog history contains large snapshots", async () => {
    const large = JSON.stringify({ notes: "x".repeat(450_000) });
    for (let i = 0; i < 12; i++) {
      await DB.prepare(
        "INSERT INTO settings_audit(settings_key,actor,before_json,after_json) VALUES('bots','test',?,?)",
      )
        .bind(large, large)
        .run();
    }
    const rows = await listSettingsAudit({ DB } as any, 200);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(12);
    expect(rows.map((row) => row.id)).toEqual([12, 11, 10, 9]);
  });
});
