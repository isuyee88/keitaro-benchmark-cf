import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { adminRequest } from "../lib/testing/admin-request";

describe("Send to Campaign save/read-back eligibility", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    db = await createTestD1();
    db.raw.exec("INSERT INTO campaigns(id,name) VALUES(1,'Parent'),(2,'Target')");
  });
  afterEach(() => db.close());
  const save = (target = "2") =>
    adminRequest(
      "/api/admin/flows",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Send",
          campaign_id: "1",
          action_type: "send_to_campaign",
          action_payload: target,
        }),
      },
      { DB: db },
    );

  it("persists a valid target and reads the configured action back independently", async () => {
    const created = await save();
    expect(created.status).toBe(201);
    const body = (await created.json()) as { row: { id: string } };
    const response = await adminRequest(`/api/admin/flows/${body.row.id}`, {}, { DB: db });
    expect(await response.json()).toMatchObject({
      row: { campaign_id: "1", action_type: "send_to_campaign", action_payload: "2" },
    });
  });
  it.each(["1", "999"])("refuses self or nonexistent target %s before inserting", async (target) => {
    expect((await save(target)).status).toBe(400);
    expect(db.raw.prepare("SELECT id FROM flows").all()).toEqual([]);
  });
  it.each(["state='inactive'", "archived_at='2026-11-10T00:00:00.000Z'"])("refuses target %s", async (change) => {
    db.raw.exec(`UPDATE campaigns SET ${change} WHERE id=2`);
    expect((await save()).status).toBe(400);
    expect(db.raw.prepare("SELECT id FROM flows").all()).toEqual([]);
  });
});
