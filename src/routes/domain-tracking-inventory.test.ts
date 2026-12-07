import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { listCloudflareAccountDomains } from "../lib/domain-orchestration";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";

describe("Campaign bound domain tracking URL + Cloudflare account domain inventory", () => {
  let DB: any;
  let auth: { authorization: string };

  beforeEach(async () => {
    DB = await createTestD1();
    const { token } = await signJwt("admin", SECRET);
    auth = { authorization: `Bearer ${token}` };
  });

  afterEach(() => DB.close());

  it("uses campaign.domain_id hostname as tracking link origin when bound", async () => {
    await DB.prepare("INSERT INTO domains (id, hostname, https_only, is_ssl) VALUES (7, 'go.trk.example', 1, 1)").run();
    await DB.prepare(
      "INSERT INTO offers (id, name, url, status) VALUES (1, 'Offer 1', 'https://o.example/', 'active')",
    ).run();
    await DB.prepare(
      "INSERT INTO campaigns (id, name, state, default_offer_id, domain_id) VALUES (10, 'Camp', 'active', '1', '7')",
    ).run();

    const res = await app.request(
      "https://admin.example/api/admin/tracking-links",
      {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ campaignId: "10" }),
      },
      { DB, ADMIN_JWT_SECRET: SECRET, CLICK_TOKEN_SECRET: "click-secret" } as any,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string };
    expect(body.url).toBe("https://go.trk.example/c/10");
  });

  it("lists Cloudflare account zones and Worker custom domains via listCloudflareAccountDomains", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes("/zones?")) {
        return new Response(
          JSON.stringify({
            success: true,
            result: [{ id: "z1", name: "isuyee.com", status: "active", name_servers: ["ns1.cf.com"] }],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          success: true,
          result: [
            {
              id: "wd1",
              hostname: "p.isuyee.com",
              zone_id: "z1",
              zone_name: "isuyee.com",
              service: "keitaro-benchmark-cf",
            },
          ],
        }),
        { status: 200 },
      );
    });

    const inv = await listCloudflareAccountDomains(
      { CF_API_TOKEN: "tok", CF_ACCOUNT_ID: "acc-1" } as any,
      fetchMock as unknown as typeof fetch,
    );
    expect(inv.ok).toBe(true);
    if (inv.ok) {
      expect(inv.zones).toEqual([{ id: "z1", name: "isuyee.com", status: "active", nameServers: ["ns1.cf.com"] }]);
      expect(inv.workerDomains[0]).toMatchObject({ hostname: "p.isuyee.com", service: "keitaro-benchmark-cf" });
    }
  });
});
