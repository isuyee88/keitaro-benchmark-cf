import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Env } from "../types";
import { requireAdmin } from "../lib/auth";
import { authenticateClickApiToken } from "../lib/click-api-token";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { campaignClickApi } from "./campaign-click-api";

const SECRET = "click-api-admin-test-secret-0123456789";
const app = new Hono<{ Bindings: Env }>();
app.use("/api/admin/*", requireAdmin);
app.route("/api/admin/campaigns", campaignClickApi);

describe("Campaign Click API credentials", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let authorization: string;

  beforeEach(async () => {
    DB = await createTestD1();
    DB.withSession = vi.fn(() => ({ prepare: DB.prepare }));
    authorization = `Bearer ${(await signJwt("admin", SECRET)).token}`;
    await DB.prepare(
      "INSERT INTO campaigns (id, name, token, cookies_ttl) VALUES (1, 'Campaign', 'legacy-arbitrary-token', 3600)",
    ).run();
  });
  afterEach(() => DB?.close());

  const request = (body?: unknown, id = "1", authenticated = true) =>
    app.request(
      `/api/admin/campaigns/${id}/click-api-token`,
      {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json", ...(authenticated ? { authorization } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      { DB, ADMIN_JWT_SECRET: SECRET } as Env,
    );

  const rotate = async () => {
    const response = await request({ action: "rotate" });
    expect(response.status).toBe(200);
    return (await response.json()) as { token: string; issued_at: string };
  };

  it("requires an admin JWT for metadata and all credential mutations", async () => {
    expect((await request(undefined, "1", false)).status).toBe(401);
    for (const action of ["rotate", "disable", "revoke"]) {
      expect((await request({ action }, "1", false)).status).toBe(401);
    }
    expect((await DB.prepare("SELECT COUNT(*) AS n FROM campaign_click_api_tokens").first()).n).toBe(0);
  });

  it("starts disabled and does not authenticate the legacy Campaign token", async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true, enabled: false, has_token: false, issued_at: null });
    expect(await authenticateClickApiToken(DB, "legacy-arbitrary-token")).toEqual({ ok: false, status: 401 });
  });

  it("generates an unguessable token once and stores only its SHA-256 digest", async () => {
    const response = await request({ action: "rotate" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as { token: string; issued_at: string };
    expect(body).toMatchObject({ ok: true, enabled: true, has_token: true });
    expect(body.token).toMatch(/^cai1_[A-Za-z0-9_-]{43}$/);
    expect(Number.isFinite(Date.parse(body.issued_at))).toBe(true);
    const row = await DB.prepare("SELECT * FROM campaign_click_api_tokens WHERE campaign_id=1").first();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.token));
    const expectedHash = [...new Uint8Array(digest)].map((n) => n.toString(16).padStart(2, "0")).join("");
    expect(row.token_hash).toBe(expectedHash);
    expect(JSON.stringify(row)).not.toContain(body.token);
    const metadata = await (await request()).json();
    expect(metadata).toEqual({ ok: true, enabled: true, has_token: true, issued_at: body.issued_at });
    expect(JSON.stringify(metadata)).not.toContain(expectedHash);
    expect(await authenticateClickApiToken(DB, body.token)).toEqual({
      ok: true,
      campaign: { id: "1", default_offer_id: null, default_source_id: null, cookies_ttl: 3600 },
    });
    expect(DB.withSession).toHaveBeenCalledWith("first-primary");
  });

  it("rotation invalidates the old token immediately", async () => {
    const first = await rotate();
    const second = await rotate();
    expect(second.token).not.toBe(first.token);
    expect(await authenticateClickApiToken(DB, first.token)).toEqual({ ok: false, status: 401 });
    expect(await authenticateClickApiToken(DB, second.token)).toMatchObject({ ok: true });
  });

  it("disable preserves the known token as 409 and never echoes a secret", async () => {
    const first = await rotate();
    const response = await request({ action: "disable" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, enabled: false, has_token: true, issued_at: first.issued_at });
    expect(await authenticateClickApiToken(DB, first.token)).toEqual({ ok: false, status: 409 });
    expect(await authenticateClickApiToken(DB, `cai1_${"A".repeat(43)}`)).toEqual({ ok: false, status: 401 });
    expect(await (await request()).json()).toMatchObject({ enabled: false, has_token: true });
    expect(await authenticateClickApiToken(DB, (await rotate()).token)).toMatchObject({ ok: true });
  });

  it("revoke clears the digest without deleting the credential record", async () => {
    const { token } = await rotate();
    const response = await request({ action: "revoke" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, enabled: false, has_token: false });
    const row = await DB.prepare("SELECT * FROM campaign_click_api_tokens WHERE campaign_id=1").first();
    expect(row).toMatchObject({ token_hash: null, enabled: 0 });
    expect(await authenticateClickApiToken(DB, token)).toEqual({ ok: false, status: 401 });
  });

  it.each(["disable", "revoke"])("%s is idempotent before a token exists", async (action) => {
    for (let n = 0; n < 2; n++) {
      expect((await request({ action })).status).toBe(200);
      expect(await (await request()).json()).toEqual({ ok: true, enabled: false, has_token: false, issued_at: null });
    }
  });

  it("allows configuration on an inactive Campaign but authentication fails closed", async () => {
    await DB.prepare("UPDATE campaigns SET state='inactive' WHERE id=1").run();
    const { token } = await rotate();
    expect(await authenticateClickApiToken(DB, token)).toEqual({ ok: false, status: 401 });
    await DB.prepare("UPDATE campaigns SET state='active' WHERE id=1").run();
    expect(await authenticateClickApiToken(DB, token)).toMatchObject({ ok: true });
  });

  it("rejects archived Campaigns in metadata, management and authentication", async () => {
    const { token } = await rotate();
    const before = await DB.prepare("SELECT * FROM campaign_click_api_tokens WHERE campaign_id=1").first();
    await DB.prepare("UPDATE campaigns SET archived_at='2026-11-10' WHERE id=1").run();
    expect((await request()).status).toBe(404);
    for (const action of ["rotate", "disable", "revoke"]) expect((await request({ action })).status).toBe(404);
    expect(await DB.prepare("SELECT * FROM campaign_click_api_tokens WHERE campaign_id=1").first()).toEqual(before);
    expect(await authenticateClickApiToken(DB, token)).toEqual({ ok: false, status: 401 });
  });

  it("cannot inherit credentials through a copied Campaign row", async () => {
    const { token } = await rotate();
    await DB.prepare("INSERT INTO campaigns (id,name,token) SELECT 2,name,token FROM campaigns WHERE id=1").run();
    expect(await (await request(undefined, "2")).json()).toEqual({
      ok: true,
      enabled: false,
      has_token: false,
      issued_at: null,
    });
    expect(await authenticateClickApiToken(DB, token)).toMatchObject({ ok: true, campaign: { id: "1" } });
  });

  it("does not expose a credential hash through Campaign SELECT *", async () => {
    await rotate();
    const row = await DB.prepare("SELECT * FROM campaigns WHERE id=1").first();
    expect(row.token).toBe("legacy-arbitrary-token");
    expect(row).not.toHaveProperty("token_hash");
    expect(row).not.toHaveProperty("click_api_token");
  });

  it.each([
    {},
    { action: "enable" },
    { action: "rotate", token: "chosen-secret" },
    { action: "rotate", enabled: true },
    { action: "disable", campaign_id: "2" },
    null,
    [],
  ])("rejects invalid or unrecognized management fields: %j", async (body) => {
    expect((await request(body)).status).toBe(400);
    expect((await DB.prepare("SELECT COUNT(*) AS n FROM campaign_click_api_tokens").first()).n).toBe(0);
  });

  it("returns 400 for malformed JSON and invalid Campaign ids, 404 for missing Campaigns", async () => {
    const malformed = await app.request(
      "/api/admin/campaigns/1/click-api-token",
      {
        method: "POST",
        headers: { authorization, "content-type": "application/json" },
        body: "{",
      },
      { DB, ADMIN_JWT_SECRET: SECRET } as Env,
    );
    expect(malformed.status).toBe(400);
    expect((await request(undefined, "invalid")).status).toBe(400);
    expect((await request({ action: "rotate" }, "9007199254740992")).status).toBe(400);
    expect((await request(undefined, "999")).status).toBe(404);
    expect((await request({ action: "rotate" }, "999")).status).toBe(404);
  });

  it("reports storage failure without exposing database errors or token material", async () => {
    DB.withSession = () => {
      throw new Error("internal database credentials should stay private");
    };
    for (const body of [undefined, { action: "rotate" }]) {
      const response = await request(body);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ ok: false, error: "Click API credential storage unavailable" });
    }
  });
});
