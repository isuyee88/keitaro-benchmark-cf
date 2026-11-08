import { beforeEach, describe, expect, it } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

describe("campaign-scoped entity lists", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let authorization: string;
  const secret = "campaign-scope-test-secret-0123456789";

  beforeEach(async () => {
    DB = await createTestD1();
    authorization = `Bearer ${(await signJwt("admin", secret)).token}`;
  });

  const get = (path: string) =>
    app.request(path, { headers: { authorization } }, { DB, ADMIN_JWT_SECRET: secret } as never);

  it("filters before pagination and counts only the requested campaign", async () => {
    const insert = DB.raw.prepare("INSERT INTO flows (name, campaign_id, position) VALUES (?, ?, ?)");
    for (let i = 0; i < 260; i++) insert.run(`Other ${i}`, "other", i);
    for (let i = 0; i < 251; i++) insert.run(`Target ${i}`, "target", i);
    DB.raw.prepare("UPDATE flows SET archived_at = '2026-11-09' WHERE name = 'Target 250'").run();

    const response = await get("/api/admin/flows?campaign_id=target&limit=200&sort=position&order=asc");
    expect(response.status).toBe(200);
    const first = (await response.json()) as { total: number; rows: { campaign_id: string; name: string }[] };
    expect(first.total).toBe(250);
    expect(first.rows).toHaveLength(200);
    expect(first.rows.every((r) => r.campaign_id === "target")).toBe(true);
    const last = (await (
      await get("/api/admin/flows?campaign_id=target&limit=200&offset=200&sort=position&order=asc")
    ).json()) as typeof first;
    expect(last.rows).toHaveLength(50);
    expect(last.rows.at(-1)?.name).toBe("Target 249");
  });

  it("binds campaign scope as a value and rejects unsupported/oversized scope", async () => {
    DB.raw.prepare("INSERT INTO flows (name, campaign_id) VALUES ('Flow', 'target')").run();
    const result = (await (await get(`/api/admin/flows?campaign_id=${encodeURIComponent("' OR 1=1 --")}`)).json()) as {
      total: number;
    };
    expect(result.total).toBe(0);
    expect((await get(`/api/admin/flows?campaign_id=${"x".repeat(129)}`)).status).toBe(400);
    expect((await get("/api/admin/offers?campaign_id=target")).status).toBe(400);
  });
});
