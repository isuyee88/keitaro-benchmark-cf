import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { signJwt } from "../lib/jwt";

describe("Favourite Flow catalog and atomic insertion (#259)", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  const put = vi.fn();
  const del = vi.fn();
  const base = "/api/admin/flows/favourites";
  const input = { source_flow_id: "1", target_campaign_id: "2" };
  beforeEach(async () => {
    DB = await createTestD1();
    vi.clearAllMocks();
    DB.raw.exec("INSERT INTO campaigns (id,name) VALUES (1,'Source'),(2,'Destination'),(3,'Third')");
    DB.raw.exec(
      "INSERT INTO offers (id,name,url) VALUES (1,'O1','https://offer.example/'),(2,'O2','https://other.example/')",
    );
    DB.raw.exec("INSERT INTO landings (id,name) VALUES (1,'L1'),(2,'L2')");
    DB.raw.exec(`INSERT INTO flows (id,campaign_id,name,is_favourite,is_default,monitoring,notes,
      weight,position,collect_clicks,schema_type,offer_selection,schema_revision,runtime_revision)
      VALUES (1,'1','Template',1,2,1,'Keep these notes',67,9,0,'preload','after_click','source-schema','source-runtime')`);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    DB.close();
  });
  const call = (method: string, path: string, body?: unknown, db = DB) =>
    adminRequest(
      path,
      {
        method,
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      },
      { DB: db, DOMAIN_CONFIG_CACHE: { put, delete: del } },
    );
  const insert = (body: unknown = input) => call("POST", `${base}/insert`, body);
  const task = (over: Record<string, unknown> = {}) => {
    const row = {
      flow_id: 1,
      target_type: "url",
      target_value: "https://probe.example/",
      condition_type: "always",
      condition_value: null,
      action_type: "disable_flow",
      action_value: null,
      alternative_urls: "",
      scan_page: 0,
      interval_minutes: 25,
      state: "active",
      last_run_at: "2026-11-01T00:00:00.000Z",
      last_result: "met",
      lease_token: "old-lease",
      lease_until: "2026-12-01T00:00:00.000Z",
      ...over,
    };
    return Number(
      DB.raw
        .prepare(
          `INSERT INTO monitoring_tasks (${Object.keys(row).join(",")}) VALUES (${Object.keys(row)
            .map(() => "?")
            .join(",")})`,
        )
        .run(...Object.values(row)).lastInsertRowid,
    );
  };
  const snapshot = () =>
    Object.fromEntries(
      [
        "flows",
        "flow_schema_rows",
        "flow_landing_pool",
        "flow_offer_pool",
        "monitoring_tasks",
        "monitoring_events",
        "flow_campaign_publications",
        "progression_capture_epochs",
      ].map((table) => [table, DB.raw.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()]),
    );
  const unchangedFailure = async (status: number) => {
    const before = snapshot();
    expect((await insert()).status).toBe(status);
    expect(snapshot()).toEqual(before);
    expect(put).not.toHaveBeenCalled();
  };
  // Mutate after the consistent source read, immediately before the write transaction.
  const race = (sql: string) => {
    const batch = DB.batch.bind(DB);
    let calls = 0;
    vi.spyOn(DB, "batch").mockImplementation(async (...args: unknown[]) => {
      calls++;
      if (calls === 2) DB.raw.exec(sql);
      return batch(args[0]);
    });
  };

  it("lists shared favourites with source Campaign, literal search and stable pagination", async () => {
    DB.raw.exec(
      "INSERT INTO flows (id,campaign_id,name,is_favourite) VALUES (2,'3','Alpha',1),(3,'2','Plain',0),(4,'1','Archived',1)",
    );
    DB.raw.exec("UPDATE flows SET archived_at='2026-11-10' WHERE id=4");
    const response = await call("GET", `${base}/catalog?page=1&page_size=1`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      total: 2,
      page: 1,
      page_size: 1,
      rows: [{ id: "2", name: "Alpha", campaign_id: "3", campaign_name: "Third", schema_type: "redirect" }],
    });
    expect(await (await call("GET", `${base}/catalog?page=2&page_size=1`)).json()).toMatchObject({
      total: 2,
      rows: [{ id: "1" }],
    });
    expect(await (await call("GET", `${base}/catalog?q=source`)).json()).toMatchObject({
      total: 1,
      rows: [{ id: "1" }],
    });
    expect(await (await call("GET", `${base}/catalog?q=%25`)).json()).toMatchObject({ total: 0, rows: [] });
    DB.raw.exec("UPDATE campaigns SET archived_at='2026-11-10' WHERE id=1");
    expect(await (await call("GET", `${base}/catalog`)).json()).toMatchObject({ total: 1, rows: [{ id: "2" }] });
  });

  it("shares the same catalog across authenticated administrator identities", async () => {
    const secret = "shared-catalog-auth-secret-0123456789";
    const { token } = await signJwt("other-admin", secret);
    const response = await app.request(`${base}/catalog`, { headers: { authorization: `Bearer ${token}` } }, {
      DB,
      ADMIN_JWT_SECRET: secret,
    } as never);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ total: 1, rows: [{ id: "1" }] });
  });

  // Provenance for a shared Flow is the association, not `flows.campaign_id`. That column is a
  // derived mirror naming one arbitrary link, so keying the catalogue and the clone guard on it
  // makes a Flow still running in Campaign 3 vanish — and 404 on clone — once Campaign 1, the
  // mirror's choice, is archived.
  it("keeps a shared favourite clonable when the mirror Campaign is archived", async () => {
    DB.raw.exec("UPDATE flows SET campaign_id=NULL WHERE id=1");
    DB.raw.exec("INSERT INTO campaign_flows (campaign_id,flow_id) VALUES ('1',1),('3',1)");
    DB.raw.exec("UPDATE campaigns SET archived_at='2026-11-10' WHERE id=1");
    DB.raw.exec("UPDATE flows SET campaign_id='1' WHERE id=1"); // mirror still names the archived one
    const catalog = (await (await call("GET", `${base}/catalog`)).json()) as any;
    expect(catalog).toMatchObject({ total: 1, rows: [{ id: "1", campaign_id: "3", campaign_name: "Third" }] });
    expect((await insert({ source_flow_id: "1", target_campaign_id: "2" })).status).toBe(201);
  });

  it("searches Unicode and treats underscores and percent signs literally", async () => {
    DB.raw.exec("UPDATE flows SET name='收藏 🧭 _literal%' WHERE id=1");
    for (const q of ["收藏", "🧭", "_literal%"])
      expect(await (await call("GET", `${base}/catalog?q=${encodeURIComponent(q)}`)).json()).toMatchObject({
        total: 1,
        rows: [{ id: "1" }],
      });
    expect(await (await call("GET", `${base}/catalog?q=${encodeURIComponent("' OR 1=1 --")}`)).json()).toMatchObject({
      total: 0,
      rows: [],
    });
  });

  it.each([
    "page=01",
    "page=1e2",
    "page=0x10",
    "page=1&page=2",
    "page_size=20&page_size=1",
    "q=a&q=b",
    "unknown=value",
  ])("rejects ambiguous or noncanonical catalog parameters: %s", async (query) => {
    expect((await call("GET", `${base}/catalog?${query}`)).status).toBe(400);
  });

  it("atomically copies paired configuration and all task settings into an inactive Regular draft", async () => {
    DB.raw.exec("UPDATE flows SET offer_id='1',landing_id='1' WHERE id=1");
    DB.raw.exec(
      "INSERT INTO flow_schema_rows (flow_id,landing_id,offer_id,weight,position) VALUES (1,'1','1',70,5),(1,'2','2',30,8)",
    );
    task();
    task({
      target_type: "offer",
      target_value: "2",
      action_type: "grab_from_page",
      action_value: "https://rotator.example/",
      alternative_urls: "https://backup.example/",
      scan_page: 1,
      state: "paused",
    });
    const original = snapshot();
    const response = await insert();
    expect(response.status).toBe(201);
    const result = (await response.json()) as { row: Record<string, any>; monitoring_tasks_copied: number };
    expect(result).toMatchObject({
      ok: true,
      monitoring_tasks_copied: 2,
      row: {
        campaign_id: "2",
        name: "Template (copy)",
        state: "inactive",
        is_default: 0,
        is_favourite: 0,
        monitoring: 1,
        notes: "Keep these notes",
        weight: 67,
        position: 9,
        collect_clicks: 0,
        schema_type: "preload",
        offer_selection: "after_click",
      },
    });
    expect(result.row.id).not.toBe("1");
    expect(result.row.schema_revision).toMatch(/^[\da-f-]{36}$/);
    expect(result.row.runtime_revision).toMatch(/^[\da-f-]{36}$/);
    expect(result.row.schema_rows).toEqual([
      { landing_id: "1", offer_id: "1", weight: 70, position: 5 },
      { landing_id: "2", offer_id: "2", weight: 30, position: 8 },
    ]);
    const copies = DB.raw.prepare("SELECT * FROM monitoring_tasks WHERE flow_id=? ORDER BY id").all(result.row.id);
    expect(copies).toHaveLength(2);
    for (let i = 0; i < copies.length; i++) {
      const source = (original.monitoring_tasks as Record<string, unknown>[])[i];
      expect(copies[i]).toMatchObject(
        Object.fromEntries(
          [
            "target_type",
            "target_value",
            "condition_type",
            "condition_value",
            "action_type",
            "action_value",
            "alternative_urls",
            "scan_page",
            "interval_minutes",
          ].map((key) => [key, source[key]]),
        ),
      );
      expect(copies[i]).toMatchObject({
        state: "paused",
        last_run_at: null,
        last_result: null,
        lease_token: null,
        lease_until: null,
      });
      expect(copies[i].id).not.toBe(source.id);
      expect(copies[i].task_revision).not.toBe(source.task_revision);
    }
    expect(DB.raw.prepare("SELECT * FROM flows WHERE id=1").get()).toEqual((original.flows as unknown[])[0]);
    expect(DB.raw.prepare("SELECT * FROM monitoring_tasks WHERE flow_id=1 ORDER BY id").all()).toEqual(
      original.monitoring_tasks,
    );
    expect(DB.raw.prepare("SELECT * FROM monitoring_events").all()).toEqual([]);
    expect(DB.raw.prepare("SELECT * FROM progression_capture_epochs").all()).toEqual([]);
    expect(
      DB.raw.prepare("SELECT * FROM monitoring_tasks WHERE flow_id=? AND state='active'").all(result.row.id),
    ).toEqual([]);
    expect(put).toHaveBeenCalledWith("flows:2", expect.any(String));
    expect(put.mock.calls.some(([key]) => key === "flows:1")).toBe(false);
  });

  it("copies independent pools with fresh child ids and permits paused targets and an inactive Campaign", async () => {
    DB.raw.exec("UPDATE flows SET landing_offer_mode='independent' WHERE id=1");
    DB.raw.exec("INSERT INTO flow_landing_pool (flow_id,landing_id,weight,position) VALUES (1,1,0,3),(1,2,100,4)");
    DB.raw.exec("INSERT INTO flow_offer_pool (flow_id,offer_id,weight,position) VALUES (1,1,45,0),(1,2,55,2)");
    DB.raw.exec(
      "UPDATE offers SET status='paused'; UPDATE landings SET state='paused'; UPDATE campaigns SET state='inactive' WHERE id=2",
    );
    const response = await insert();
    expect(response.status).toBe(201);
    const { row } = (await response.json()) as { row: Record<string, any> };
    expect(row).toMatchObject({
      landing_offer_mode: "independent",
      landing_pool: [
        { landing_id: "1", weight: 0, position: 3 },
        { landing_id: "2", weight: 100, position: 4 },
      ],
      offer_pool: [
        { offer_id: "1", weight: 45, position: 0 },
        { offer_id: "2", weight: 55, position: 2 },
      ],
      schema_rows: [],
    });
    expect(
      DB.raw.prepare("SELECT min(id) AS id FROM flow_landing_pool WHERE flow_id=?").get(row.id).id,
    ).toBeGreaterThan(2);
  });

  it("preserves Filters and excludes source event history and capture authority", async () => {
    const filters = '{"__negate":["country"],"country":["US"]}';
    DB.raw.prepare("UPDATE flows SET filters=? WHERE id=1").run(filters);
    const sourceTask = task();
    DB.raw
      .prepare(
        `INSERT INTO monitoring_events (id,task_id,flow_id,task_revision,flow_revision,source,started_at,
      condition_outcome,cause,action_type,action_state) VALUES ('source-event',?,1,'old-task','old-flow','manual','2026-11-01','met','always','disable_flow','applied')`,
      )
      .run(sourceTask);
    DB.raw.exec(
      "INSERT INTO progression_capture_deployments (id,resource_role,worker_version_id,worker_version_tag,release_message,evidence) VALUES ('deployment','production','worker','tag','release','evidence')",
    );
    DB.raw.exec(
      "INSERT INTO progression_capture_epochs (generation,resource_role,campaign_id,flow_id,deployment_id) VALUES ('business:source','production','1','1','deployment')",
    );
    const before = snapshot();
    const response = await insert();
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ row: { filters } });
    const after = snapshot();
    expect(after.monitoring_events).toEqual(before.monitoring_events);
    expect(after.progression_capture_epochs).toEqual(before.progression_capture_epochs);
  });

  it("keeps a Unicode copy name within the 200-character contract without splitting a surrogate pair", async () => {
    DB.raw.prepare("UPDATE flows SET name=? WHERE id=1").run("🧭".repeat(100));
    const response = await insert();
    expect(response.status).toBe(201);
    const { row } = (await response.json()) as { row: { name: string } };
    expect(row.name).toBe("🧭".repeat(96) + " (copy)");
    expect(row.name.length).toBeLessThanOrEqual(200);
  });

  it.each([
    "UPDATE flows SET direct_url='https://external.example/path' WHERE id=1",
    "UPDATE flows SET action_type='show_html',action_payload='<h1>  Exact bytes  </h1>' WHERE id=1",
    "UPDATE flows SET action_type='send_to_campaign',action_payload='3' WHERE id=1",
  ])("preserves valid Direct and Action configuration: %s", async (sql) => {
    DB.raw.exec(sql);
    const source = DB.raw.prepare("SELECT direct_url,action_type,action_payload FROM flows WHERE id=1").get();
    const response = await insert();
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ row: source });
  });

  it.each([
    "UPDATE flows SET is_favourite=0 WHERE id=1",
    "UPDATE flows SET archived_at='2026-11-10' WHERE id=1",
    "UPDATE campaigns SET archived_at='2026-11-10' WHERE id=1",
    "UPDATE campaigns SET archived_at='2026-11-10' WHERE id=2",
    "UPDATE flows SET campaign_id='999' WHERE id=1",
  ])("rejects unavailable source or Campaign without writes: %s", async (sql) => {
    DB.raw.exec(sql);
    await unchangedFailure(404);
  });

  it.each([
    "UPDATE flows SET offer_id='999' WHERE id=1",
    "UPDATE flows SET landing_id='999' WHERE id=1",
    "UPDATE flows SET offer_id='1' WHERE id=1; UPDATE offers SET archived_at='2026-11-10' WHERE id=1",
    "INSERT INTO flow_schema_rows (flow_id,offer_id) VALUES (1,'999')",
    "INSERT INTO flow_schema_rows (flow_id,landing_id) VALUES (1,'999')",
    "UPDATE flows SET direct_url='http://unsafe.example/' WHERE id=1",
    "UPDATE flows SET filters='broken-json' WHERE id=1",
    "UPDATE flows SET action_type='send_to_campaign',action_payload='2' WHERE id=1",
    "UPDATE flows SET action_type='send_to_campaign',action_payload='999' WHERE id=1",
    "UPDATE flows SET action_type='send_to_campaign',action_payload='3' WHERE id=1; UPDATE campaigns SET state='inactive' WHERE id=3",
  ])("rejects stale references or legacy-invalid configuration atomically: %s", async (sql) => {
    DB.raw.exec(sql);
    await unchangedFailure(400);
  });

  it("rejects invalid task configuration without silently dropping any task", async () => {
    task({ target_value: "http://127.0.0.1/" });
    await unchangedFailure(400);
  });

  it("rejects a missing offer referenced only by a paused Monitoring task", async () => {
    task({ target_type: "offer", target_value: "999", state: "paused" });
    await unchangedFailure(400);
  });

  it.each([
    "UPDATE flows SET direct_url='https://localhost/path' WHERE id=1",
    "UPDATE flows SET direct_url='https://external.example/',action_type='show_404' WHERE id=1",
    "UPDATE flows SET landing_offer_mode='independent',action_payload='orphan payload' WHERE id=1",
    "INSERT INTO flow_schema_rows (flow_id,offer_id,weight) VALUES (1,'1',-1)",
  ])("rejects unsafe origin, conflicts and invalid stored child settings: %s", async (sql) => {
    DB.raw.exec(sql);
    await unchangedFailure(400);
  });

  it.each([
    "UPDATE flows SET is_favourite=0 WHERE id=1",
    "UPDATE flows SET runtime_revision='new-runtime',notes='new edit' WHERE id=1",
    "UPDATE flows SET schema_revision='new-schema' WHERE id=1",
    "UPDATE campaigns SET archived_at='2026-11-10' WHERE id=1",
    "UPDATE campaigns SET archived_at='2026-11-10' WHERE id=2",
    "INSERT INTO flow_schema_rows (flow_id,offer_id) VALUES (1,'1')",
  ])("guards a concurrent source edit or Campaign change in the write transaction: %s", async (sql) => {
    race(sql);
    expect((await insert()).status).toBe(409);
    expect(DB.raw.prepare("SELECT count(*) AS n FROM flows").get().n).toBe(1);
    expect(put).not.toHaveBeenCalled();
  });

  it.each([
    "UPDATE monitoring_tasks SET condition_value='edited' WHERE flow_id=1",
    "DELETE FROM monitoring_tasks WHERE flow_id=1",
    "INSERT INTO monitoring_tasks (flow_id,target_type,target_value,condition_type,action_type) VALUES (1,'url','https://other.example/','always','disable_flow')",
  ])("guards the complete task configuration version set: %s", async (sql) => {
    task();
    race(sql);
    expect((await insert()).status).toBe(409);
    expect(DB.raw.prepare("SELECT count(*) AS n FROM flows").get().n).toBe(1);
    expect(DB.raw.prepare("SELECT count(*) AS n FROM monitoring_tasks WHERE flow_id<>1").get().n).toBe(0);
  });

  it.each(["UPDATE offers SET archived_at='2026-11-10' WHERE id=1", "UPDATE landings SET state='archived' WHERE id=1"])(
    "rechecks reference eligibility inside the insertion transaction: %s",
    async (sql) => {
      DB.raw.exec("UPDATE flows SET offer_id='1',landing_id='1' WHERE id=1");
      race(sql);
      expect((await insert()).status).toBe(409);
      expect(DB.raw.prepare("SELECT count(*) AS n FROM flows").get().n).toBe(1);
    },
  );

  it("rechecks Send to Campaign state during the insertion transaction", async () => {
    DB.raw.exec("UPDATE flows SET action_type='send_to_campaign',action_payload='3' WHERE id=1");
    race("UPDATE campaigns SET state='inactive' WHERE id=3");
    expect((await insert()).status).toBe(409);
    expect(DB.raw.prepare("SELECT count(*) AS n FROM flows").get().n).toBe(1);
  });

  it("guards independent pool edits even when the parent revision did not change", async () => {
    DB.raw.exec("UPDATE flows SET landing_offer_mode='independent' WHERE id=1");
    DB.raw.exec("INSERT INTO flow_offer_pool (flow_id,offer_id,weight) VALUES (1,1,50)");
    race("UPDATE flow_offer_pool SET weight=75 WHERE flow_id=1");
    expect((await insert()).status).toBe(409);
    expect(DB.raw.prepare("SELECT count(*) AS n FROM flows").get().n).toBe(1);
  });

  it("allows a concurrent run receipt without copying its result or lease", async () => {
    task();
    race(
      "UPDATE monitoring_tasks SET last_result='new run',last_run_at='2026-11-10',lease_token='running' WHERE flow_id=1",
    );
    const response = await insert();
    expect(response.status).toBe(201);
    const { row } = (await response.json()) as { row: { id: string } };
    expect(
      DB.raw
        .prepare("SELECT state,last_run_at,last_result,lease_token FROM monitoring_tasks WHERE flow_id=?")
        .get(row.id),
    ).toEqual({ state: "paused", last_run_at: null, last_result: null, lease_token: null });
  });

  it("returns the committed draft when KV publication fails and leaves durable repair work", async () => {
    put.mockRejectedValueOnce(new Error("KV unavailable"));
    const response = await insert();
    expect(response.status).toBe(201);
    const publication = DB.raw
      .prepare("SELECT generation,published_generation FROM flow_campaign_publications WHERE campaign_id='2'")
      .get();
    expect(publication.generation).toBeGreaterThan(publication.published_generation);
  });

  it("returns a safe catalog failure without disclosing D1 diagnostic details", async () => {
    vi.spyOn(DB, "batch").mockRejectedValueOnce(new Error("private SQL diagnostic"));
    const response = await call("GET", `${base}/catalog`);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, status: 500, error: "Unable to load favourite Flows" });
  });

  it("rolls back the parent, children and every task if the final child insert fails", async () => {
    task();
    task();
    DB.raw.exec("INSERT INTO flow_schema_rows (flow_id,offer_id) VALUES (1,'1')");
    DB.raw.exec(
      "CREATE TRIGGER simulate_copy_failure BEFORE INSERT ON monitoring_tasks WHEN NEW.flow_id<>1 BEGIN SELECT RAISE(ABORT,'private SQL diagnostic'); END",
    );
    const before = snapshot();
    const response = await insert();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      ok: false,
      status: 500,
      code: "insert_outcome_unknown",
      error: "Unable to insert favourite Flow",
    });
    expect(snapshot()).toEqual(before);
  });

  it("uses a fixed six-statement write batch and at most 100 bindings with a large task set", async () => {
    for (let index = 0; index < 120; index++) task();
    const prepare = DB.prepare.bind(DB);
    const bindings: number[] = [];
    vi.spyOn(DB, "prepare").mockImplementation((...args: unknown[]) => {
      const statement = prepare(args[0]);
      const bind = statement.bind.bind(statement);
      statement.bind = (...params: unknown[]) => {
        bindings.push(params.length);
        return bind(...params);
      };
      return statement;
    });
    const batch = vi.spyOn(DB, "batch");
    const response = await insert();
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ monitoring_tasks_copied: 120 });
    expect(batch.mock.calls[1][0]).toHaveLength(6);
    expect(Math.max(...bindings)).toBeLessThanOrEqual(100);
  });

  it("explicitly rejects excessive task counts without making a partial copy", async () => {
    for (let index = 0; index < 1001; index++) task();
    await unchangedFailure(400);
  });

  it("bounds serialized task payloads below the D1 single-value size limit", async () => {
    const alternative_urls = Array.from(
      { length: 16 },
      (_, index) => `https://backup${index}.example/${"a".repeat(1500)}`,
    ).join("\n");
    for (let index = 0; index < 45; index++) task({ alternative_urls });
    await unchangedFailure(400);
  });

  it("also bounds JSON object overhead when the raw configuration arrays fit the read budget", async () => {
    for (let index = 0; index < 1000; index++) task({ condition_value: "a".repeat(850) });
    await unchangedFailure(400);
  });

  it.each([
    {},
    null,
    [],
    { ...input, source_flow_id: 1 },
    { ...input, target_campaign_id: "01" },
    { ...input, is_favourite: true },
  ])("accepts only strict source and destination ids: %j", async (body) => {
    expect((await insert(body)).status).toBe(400);
  });
  it.each(["page=0", "page=1.1", "page_size=0", "page_size=101", "q=" + "a".repeat(201)])(
    "validates catalog parameters: %s",
    async (query) => {
      expect((await call("GET", `${base}/catalog?${query}`)).status).toBe(400);
    },
  );
  it("rejects malformed JSON and requires existing source and target ids", async () => {
    expect((await adminRequest(`${base}/insert`, { method: "POST", body: "{" }, { DB })).status).toBe(400);
    expect((await insert({ ...input, source_flow_id: "999" })).status).toBe(404);
    expect((await insert({ ...input, target_campaign_id: "999" })).status).toBe(404);
  });
  it.each(["catalog", "insert"])("requires authentication and no-store responses for %s", async (suffix) => {
    const response = await app.request(
      `${base}/${suffix}`,
      { method: suffix === "catalog" ? "GET" : "POST", body: suffix === "catalog" ? undefined : JSON.stringify(input) },
      { DB, ADMIN_JWT_SECRET: "auth-secret-test-0123456789abcdef" } as never,
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
