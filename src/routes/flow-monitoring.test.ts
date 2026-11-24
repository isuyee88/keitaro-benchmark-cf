import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";

describe("Monitoring API configuration, actions and history", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    DB = await createTestD1();
    await DB.prepare("INSERT INTO campaigns (id,name) VALUES (1,'Campaign')").run();
    await DB.prepare(
      "INSERT INTO flows (id,campaign_id,name,monitoring,direct_url) VALUES (1,'1','Flow',1,'https://old.example/')",
    ).run();
  });
  afterEach(() => {
    DB.close();
    vi.unstubAllGlobals();
  });
  const base = "/api/admin/flows/1/monitoring-tasks";
  const payload = {
    target_type: "url",
    target_value: "https://probe.example/",
    condition_type: "always",
    action_type: "disable_flow",
  };
  const call = (method: string, path: string, body?: unknown) =>
    adminRequest(
      path,
      {
        method,
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      },
      { DB, DOMAIN_CONFIG_CACHE: { put: vi.fn(), delete: vi.fn() } },
    );
  const create = async (body: Record<string, unknown> = payload) =>
    (await (await call("POST", base, body)).json()) as { task: Record<string, unknown> };

  it.each(["not_respond", "av_detected"])("accepts the documented condition %s", async (condition_type) => {
    expect((await call("POST", base, { ...payload, condition_type })).status).toBe(201);
  });

  it("creates a Do nothing task without an action URL and reads it independently", async () => {
    const response = await call("POST", base, { ...payload, action_type: "do_nothing" });
    expect(response.status).toBe(201);
    const { task } = (await response.json()) as { task: { id: number } };
    expect(await (await call("GET", base)).json()).toMatchObject({
      tasks: [{ id: task.id, action_type: "do_nothing", action_value: null }],
    });
    const before = await DB.prepare("SELECT * FROM flows WHERE id=1").first();
    expect(await (await call("POST", `${base}/${task.id}/run`)).json()).toMatchObject({
      run: {
        outcome: "met",
        actionApplied: false,
        actionState: "not_applied",
        actionReason: "configured-do-nothing",
      },
    });
    expect(await DB.prepare("SELECT * FROM flows WHERE id=1").first()).toEqual(before);
    expect(await (await call("GET", "/api/admin/flows/1/monitoring-events")).json()).toMatchObject({
      total: 1,
      events: [{ action_type: "do_nothing", condition_outcome: "met", action_applied: 0 }],
    });
  });

  it("switches a webhook to Do nothing and clears its saved action URL with revision protection", async () => {
    const { task } = await create({ ...payload, action_type: "webhook", action_value: "https://hook.example/" });
    const body = {
      ...payload,
      action_type: "do_nothing",
      action_value: null,
      task_revision: task.task_revision,
    };
    expect((await call("PUT", `${base}/${task.id}`, body)).status).toBe(200);
    const read = (await (await call("GET", base)).json()) as { tasks: Array<Record<string, unknown>> };
    expect(read.tasks[0]).toMatchObject({ id: task.id, action_type: "do_nothing", action_value: null });
    expect(read.tasks[0].task_revision).not.toBe(task.task_revision);
    expect((await call("PUT", `${base}/${task.id}`, body)).status).toBe(409);
  });

  it("persists rotator source, alternatives and page scan settings", async () => {
    const body = {
      ...payload,
      action_type: "grab_from_page",
      action_value: "https://rotator.example/",
      alternative_urls: "https://fallback.example/\nhttps://second.example/",
      scan_page: 1,
    };
    const response = await call("POST", base, body);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      task: { alternative_urls: body.alternative_urls, scan_page: 1, task_revision: expect.any(String) },
    });
  });

  it.each([null, ""])(
    "creates and executes replacement from alternatives with no primary URL: %j",
    async (action_value) => {
      const alternative_urls = Array.from({ length: 16 }, (_, index) => `https://backup${index}.example/`).join("\n");
      const response = await call("POST", base, {
        ...payload,
        action_type: "replace_direct_url",
        action_value,
        alternative_urls,
      });
      expect(response.status).toBe(201);
      const { task } = (await response.json()) as { task: { id: number } };
      const run = await call("POST", `${base}/${task.id}/run`);
      expect(run.status).toBe(200);
      expect(await run.json()).toMatchObject({ run: { outcome: "met", actionApplied: true, actionState: "applied" } });
      expect(await DB.prepare("SELECT direct_url FROM flows WHERE id=1").first()).toEqual({
        direct_url: "https://backup0.example/",
      });
      expect(
        (
          await call("POST", base, {
            ...payload,
            action_type: "replace_direct_url",
            action_value: "https://primary.example/",
            alternative_urls,
          })
        ).status,
      ).toBe(400);
    },
  );

  it("rejects replacement when neither a primary nor alternatives exist", async () => {
    expect(
      (await call("POST", base, { ...payload, action_type: "replace_direct_url", action_value: null })).status,
    ).toBe(400);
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
    expect((await call("PUT", path, { ...payload, task_revision: task.task_revision, state: "paused" })).status).toBe(
      200,
    );
    expect((await call("PUT", path, { ...payload, task_revision: task.task_revision })).status).toBe(409);
    expect(await DB.prepare("SELECT state FROM monitoring_tasks WHERE id=?").bind(task.id).first()).toEqual({
      state: "paused",
    });
  });

  it("fences a real SQL write when a competing save changes the task after it was loaded", async () => {
    const { task } = await create();
    const prepare = DB.prepare.bind(DB);
    let raced = false;
    vi.spyOn(DB, "prepare").mockImplementation((...args: unknown[]) => {
      const sql = args[0];
      if (typeof sql !== "string") throw new TypeError("SQL must be a string");
      const statement = prepare(sql);
      if (!sql.startsWith("UPDATE monitoring_tasks SET target_type")) return statement;
      return {
        bind: (...parameters: unknown[]) => {
          const bound = statement.bind(...parameters);
          return {
            run: async () => {
              if (!raced) {
                raced = true;
                await prepare("UPDATE monitoring_tasks SET state='paused' WHERE id=?").bind(task.id).run();
              }
              return bound.run();
            },
          };
        },
      };
    });
    expect((await call("PUT", `${base}/${task.id}`, { ...payload, task_revision: task.task_revision })).status).toBe(
      409,
    );
    expect(await prepare("SELECT state FROM monitoring_tasks WHERE id=?").bind(task.id).first()).toEqual({
      state: "paused",
    });
  });

  it("refuses an in-flight save if the Flow is archived before the SQL write", async () => {
    const { task } = await create();
    const prepare = DB.prepare.bind(DB);
    vi.spyOn(DB, "prepare").mockImplementation((...args: unknown[]) => {
      const sql = args[0];
      if (typeof sql !== "string") throw new TypeError("SQL must be a string");
      const statement = prepare(sql);
      if (!sql.startsWith("UPDATE monitoring_tasks SET target_type")) return statement;
      return {
        bind: (...parameters: unknown[]) => {
          const bound = statement.bind(...parameters);
          return {
            run: async () => {
              await prepare("UPDATE flows SET archived_at='2026-11-10' WHERE id=1").run();
              return bound.run();
            },
          };
        },
      };
    });
    expect(
      (await call("PUT", `${base}/${task.id}`, { ...payload, state: "paused", task_revision: task.task_revision }))
        .status,
    ).toBe(404);
    expect(await prepare("SELECT state FROM monitoring_tasks WHERE id=?").bind(task.id).first()).toEqual({
      state: "active",
    });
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
    expect(await events.json()).toMatchObject({
      total: 1,
      events: [
        { task_id: task.id, source: "manual", condition_outcome: "met", action_applied: 1, action_state: "applied" },
      ],
    });
    expect((await call("GET", "/api/admin/flows/1/monitoring-events?limit=1001")).status).toBe(400);
    expect((await call("GET", "/api/admin/flows/1/monitoring-events?limit=1000")).status).toBe(200);
  });

  it("paginates history with a stable timestamp/id order and accurate totals", async () => {
    const { task } = await create();
    for (const id of ["event-1", "event-2", "event-3"])
      await DB.prepare(
        `INSERT INTO monitoring_events
        (id,task_id,flow_id,task_revision,flow_revision,source,started_at,condition_outcome,cause,action_type,action_state)
        VALUES (?,?,'1','task','flow','manual','2026-11-10T00:00:00Z','not_met','probe','disable_flow','not_applied')`,
      )
        .bind(id, task.id)
        .run();
    const response = await call("GET", "/api/admin/flows/1/monitoring-events?limit=2&offset=1");
    expect(response.status).toBe(200);
    const history = (await response.json()) as {
      limit: number;
      offset: number;
      total: number;
      events: Array<{ id: string }>;
    };
    expect(history).toMatchObject({ limit: 2, offset: 1, total: 3 });
    expect(history.events.map((event) => event.id)).toEqual(["event-2", "event-1"]);
    expect(await (await call("GET", "/api/admin/flows/1/monitoring-events?limit=250&offset=3")).json()).toMatchObject({
      total: 3,
      events: [],
    });
    for (const query of [
      "limit=0",
      "limit=-1",
      "limit=1.5",
      "limit=",
      "offset=-1",
      "offset=1.5",
      "offset=9007199254740992",
    ])
      expect((await call("GET", `/api/admin/flows/1/monitoring-events?${query}`)).status).toBe(400);
  });

  it("bounds replacement candidates to 16 safe HTTPS URLs", async () => {
    const alternatives = Array.from({ length: 15 }, (_, i) => `https://fallback${i}.example/`).join("\n");
    expect(
      (
        await call("POST", base, {
          ...payload,
          action_type: "replace_direct_url",
          action_value: "https://primary.example/",
          alternative_urls: alternatives,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await call("POST", base, {
          ...payload,
          action_type: "replace_direct_url",
          action_value: "https://primary.example/",
          alternative_urls: alternatives + "\nhttps://overflow.example/",
        })
      ).status,
    ).toBe(400);
    expect((await call("POST", base, { ...payload, alternative_urls: "http://fallback.example/" })).status).toBe(400);
  });

  it.each(["PUT", "POST", "DELETE"])("hides archived parent task operations: %s", async (method) => {
    const { task } = await create();
    await DB.prepare("UPDATE flows SET archived_at='2026-11-10' WHERE id=1").run();
    const path = `${base}/${task.id}${method === "POST" ? "/run" : ""}`;
    expect((await call(method, path, method === "PUT" ? payload : undefined)).status).toBe(404);
    expect(await DB.prepare("SELECT id FROM monitoring_tasks WHERE id=?").bind(task.id).first()).not.toBeNull();
  });
});
