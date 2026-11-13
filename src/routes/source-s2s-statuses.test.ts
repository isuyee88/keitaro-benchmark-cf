import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { createCt3 } from "../lib/ct3";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { drainPostbackOutbox } from "../lib/postback-outbox";
import { conversionTypesSchema } from "../lib/settings";
import type { Env } from "../types";

const SECRET = "source-scope-test-secret";
const KEY = "source-scope-test-key";

describe("Source S2S status scope across real HTTP and SQLite", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;
  let env: Env;
  beforeEach(async () => {
    db = await createTestD1();
    env = {
      ENVIRONMENT: "test",
      DB: db,
      CLICK_TOKEN_SECRET: SECRET,
      POSTBACK_KEY: KEY,
      DOMAIN_CONFIG_CACHE: { get: async () => null, put: async () => undefined },
      POSTBACK_RATE_LIMITER: { limit: async () => ({ success: true }) },
    } as unknown as Env;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    db.close();
  });

  const api = (path: string, method = "GET", body?: unknown) =>
    adminRequest(
      path,
      {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env as unknown as Record<string, unknown>,
    );

  it("creates, reads, changes and clears the scope without altering the existing Source URL", async () => {
    const created = await api("/api/admin/sources", "POST", {
      name: "Scoped Source",
      s2s_postback: "https://source.example/pb",
      s2s_statuses: '["sale","lead"]',
    });
    expect(created.status).toBe(201);
    const { row } = (await created.json()) as { row: { id: string; s2s_statuses: string } };
    expect(row.s2s_statuses).toBe('["sale","lead"]');
    const path = `/api/admin/sources/${row.id}`;
    expect(await (await api(path)).json()).toMatchObject({ row: { s2s_statuses: '["sale","lead"]' } });
    expect((await api(path, "PUT", { ...row, s2s_statuses: '["rejected"]' })).status).toBe(200);
    expect(await (await api(path)).json()).toMatchObject({
      row: { s2s_statuses: '["rejected"]', s2s_postback: "https://source.example/pb" },
    });
    expect((await api(path, "PUT", { ...row, s2s_statuses: null })).status).toBe(200);
    expect(await (await api(path)).json()).toMatchObject({ row: { s2s_statuses: null } });
    expect((await api(path, "PUT", { ...row, s2s_statuses: '["custom"]' })).status).toBe(400);
    expect(await (await api(path)).json()).toMatchObject({ row: { s2s_statuses: null } });
  });

  it("GET Postback queues only matching normalized statuses, preserves filtered conversions and sends no rejected target", async () => {
    // The type switch and Source scope are intersected; enable the former to exercise the latter.
    env = {
      ...env,
      DOMAIN_CONFIG_CACHE: {
        get: async () =>
          JSON.stringify({
            conversionTypes: conversionTypesSchema.parse({}).items.map((type) => ({ ...type, sendPostback: true })),
          }),
        put: async () => undefined,
      } as unknown as Env["DOMAIN_CONFIG_CACHE"],
    };
    db.exec(
      "INSERT INTO sources(id,name,s2s_postback,s2s_statuses) VALUES(7,'Source','https://source.example/pb?status={status}','[\"sale\"]')",
    );
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    for (const [conversionId, status] of [
      ["filtered", "lead"],
      ["matched", "approved"],
    ]) {
      const token = await createCt3().sign(
        {
          clickId: `${conversionId}-click`,
          sourceId: "7",
          campaignId: "",
          offerId: "",
          flowId: "",
          landingId: "",
          variant: "",
          issuedAt: new Date().toISOString(),
        },
        SECRET,
      );
      const query = new URLSearchParams({ clickId: token, conversionId, status });
      const response = await app.request(`/api/postback?${query}`, { headers: { "x-postback-key": KEY } }, env);
      expect(response.status).toBe(200);
      expect(
        (await db.prepare("SELECT conversion_id FROM conversions WHERE conversion_id=?").bind(conversionId).first())
          ?.conversion_id,
      ).toBe(conversionId);
    }
    expect((await db.prepare("SELECT conversion_id,url FROM postback_outbox").all()).results).toEqual([
      { conversion_id: "matched", url: "https://source.example/pb?status=sale" },
    ]);
    expect(await drainPostbackOutbox(db)).toMatchObject({ attempted: 1, delivered: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://source.example/pb?status=sale");
  });
});
