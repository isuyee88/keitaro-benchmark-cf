import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "same-url-test-secret-0123456789abcd";

describe("#148 same-URL independent offers (user-approved contract)", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let token: string;
  beforeEach(async () => {
    DB = await createTestD1();
    token = (await signJwt("admin", SECRET, Date.now(), { role: "administrator" })).token;
  });
  afterEach(() => DB.close());

  const create = (name: string) =>
    app.request(
      "/api/admin/offers",
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ name, url: "https://same.example/land?utm=x", status: "active" }),
      },
      { DB, ADMIN_JWT_SECRET: SECRET } as never,
    );

  it("allows two offers with the same URL (no 409)", async () => {
    const a = await create("Original");
    const b = await create("Original (copy)");
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const rows = await DB.prepare(
      "SELECT id,name,url FROM offers WHERE url = 'https://same.example/land?utm=x' ORDER BY id ASC",
    ).all();
    expect(rows.results).toHaveLength(2);
    const [first, second] = rows.results as Array<{ id: number; name: string }>;
    expect(first.name).toBe("Original");
    expect(second.name).toBe("Original (copy)");
    expect(first.id).not.toBe(second.id);
  });
});
