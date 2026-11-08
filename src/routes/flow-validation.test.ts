import { beforeEach, describe, expect, it } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

describe("Flow rows validation at the API boundary", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let authorization: string;
  const secret = "flow-validation-test-secret-0123456789";
  beforeEach(async () => {
    DB = await createTestD1();
    authorization = `Bearer ${(await signJwt("admin", secret)).token}`;
    DB.raw.prepare("INSERT INTO flows (id, name, campaign_id) VALUES (1, 'Original', '1')").run();
    DB.raw.prepare("INSERT INTO flow_schema_rows (flow_id, weight) VALUES (1, 50)").run();
  });

  const write = (method: string, rows: unknown) =>
    app.request(
      method === "POST" ? "/api/admin/flows" : "/api/admin/flows/1",
      {
        method,
        headers: { authorization, "content-type": "application/json" },
        body: JSON.stringify({ name: "Changed", rows }),
      },
      { DB, ADMIN_JWT_SECRET: secret } as never,
    );

  for (const method of ["POST", "PUT"]) {
    it.each(
      [null, {}, "invalid", [{ weight: -1 }], [{ offer_id: 7 }], Array.from({ length: 51 }, () => ({}))].map(
        (rows) => ({ rows }),
      ),
    )(`${method} rejects invalid rows $rows without any write`, async ({ rows }) => {
      const response = await write(method, rows);
      expect(response.status).toBe(400);
      const body = (await response.json()) as { issues: { path: string }[] };
      expect(body.issues.some((issue) => issue.path === "rows" || issue.path.startsWith("rows."))).toBe(true);
      expect(DB.raw.prepare("SELECT name FROM flows").all()).toEqual([{ name: "Original" }]);
      expect(DB.raw.prepare("SELECT weight FROM flow_schema_rows").all()).toEqual([{ weight: 50 }]);
    });
  }
});
