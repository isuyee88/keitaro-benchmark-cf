import { beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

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
  async function save(value: unknown) {
    const writes: string[] = [];
    const { token } = await signJwt("admin", secret);
    const response = await app.request(
      "/api/admin/settings/bots",
      {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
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
  it("persists rules, audits the save, and invalidates routing snapshots containing the previous global list", async () => {
    const { response, writes } = await save({ uaRules: rules });
    expect(response.status).toBe(200);
    const row = await DB.prepare("SELECT value FROM app_settings WHERE key='bots'").first<{ value: string }>();
    expect(JSON.parse(row!.value).uaRules).toEqual(rules);
    expect(writes).toContain("livecfg:v1:version");
    const audit = await DB.prepare("SELECT after_json FROM settings_audit WHERE settings_key='bots'").first<{
      after_json: string;
    }>();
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
    const row = await DB.prepare("SELECT value FROM app_settings WHERE key='bots'").first<{ value: string }>();
    expect(JSON.parse(row!.value).uaRules).toEqual([]);
  });
  it("rejects invalid matching before database writes", async () => {
    const { response, writes } = await save({ uaRules: [{ ...rules[0], match: "regex" }] });
    expect(response.status).toBe(400);
    expect(writes).toEqual([]);
    expect(await DB.prepare("SELECT value FROM app_settings WHERE key='bots'").first()).toBeNull();
  });
});
