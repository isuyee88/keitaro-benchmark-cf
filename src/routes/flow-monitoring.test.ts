import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";

describe("Monitoring API configuration, actions and history", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    DB = await createTestD1();
    await DB.prepare("INSERT INTO campaigns (id,name) VALUES (1,'Campaign')").run();
    await DB.prepare("INSERT INTO flows (id,campaign_id,name,monitoring,direct_url) VALUES (1,'1','Flow',1,'https://old.example/')").run();
  });
  afterEach(() => { DB.close(); vi.unstubAllGlobals(); });
  const base = "/api/admin/flows/1/monitoring-tasks";
  const payload = { target_type: "url", target_value: "https://probe.example/", condition_type: "always", action_type: "disable_flow" };
  const call = (method: string, path: string, body?: unknown) => adminRequest(path, {
    method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  }, { DB, DOMAIN_CONFIG_CACHE: { put: vi.fn(), delete: vi.fn() } });
  const create = async (body = payload) => (await (await call("POST", base, body)).json()) as { task: Record<string, unknown> };

  it.each(["not_respond", "av_detected"])("accepts the documented condition %s", async (condition_type) => {
    expect((await call("POST", base, { ...payload, condition_type })).status).toBe(201);
  });

  it("persists rotator source, alternatives and page scan settings", async () => {
    const body = { ...payload, action_type: "grab_from_page", action_value: "https://rotator.example/", alternative_urls: "https://fallback.example/\nhttps://second.example/", scan_page: 1 };
    const response = await call("POST", base, body);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ task: { alternative_urls: body.alternative_urls, scan_page: 1, task_revision: expect.any(String) } });
  });

  it.each([
    { target_value: "http://169.254.169.254/" },
    { target_value: "https://probe.example/{macro}" },
    { target_type: "offer", target_value: "not-an-id" },
    { action_type: "webhook", action_value: "http://127.0.0.1/" },
    { action_type: "grab_from_page", action_value: "https://private.local/" },
    { alternative_urls: "https://valid.example/\nhttp://127.0.0.1/" },
    { scan_page: 2 },
  ])("rejects invalid or unsafe settings: %j", async (patch) => {
    expect((await call("POST", base, { ...payload, ...patch })).status).toBe(400);
  });

  it("compares the loaded task revision and refuses stale saves", async () => {
    const { task } = await create();
    const path = `${base}/${task.id}`;
    expect((await call("PUT", path, { ...payload, task_revision: task.task_revision, state: "paused" })).status).toBe(200);
    expect((await call("PUT", path, { ...payload, task_revision: task.task_revision })).status).toBe(409);
    expect(await DB.prepare("SELECT state FROM monitoring_tasks WHERE id=?").bind(task.id).first()).toEqual({ state: "paused" });
  });

  it("rejects caller generated task revisions on creation", async () => {
    expect((await call("POST", base, { ...payload, task_revision: "forged" })).status).toBe(400);
  });

  it("exposes condition and actual action outcomes in bounded history", async () => {
    const { task } = await create();
    const run = await call("POST", `${base}/${task.id}/run`);
    expect(run.status).toBe(200);
    expect(await run.json()).toMatchObject({ run: { outcome: "met", actionApplied: true, actionState: "applied" } });
    const events = await call("GET", "/api/admin/flows/1/monitoring-events?limit=1&offset=0");
    expect(events.status).toBe(200);
    expect(await events.json()).toMatchObject({ total: 1, events: [{ task_id: task.id, source: "manual", condition_outcome: "met", action_applied: 1, action_state: "applied" }] });
    expect((await call("GET", "/api/admin/flows/1/monitoring-events?limit=1000")).status).toBe(400);
  });

  it.each(["PUT", "POST", "DELETE"])("hides archived parent task operations: %s", async (method) => {
    const { task } = await create();
    await DB.prepare("UPDATE flows SET archived_at='2026-11-10' WHERE id=1").run();
    const path = `${base}/${task.id}${method === "POST" ? "/run" : ""}`;
    expect((await call(method, path, method === "PUT" ? payload : undefined)).status).toBe(404);
    expect(await DB.prepare("SELECT id FROM monitoring_tasks WHERE id=?").bind(task.id).first()).not.toBeNull();
  });
});
