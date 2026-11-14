import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { flowSchema, flowRowsSchema, flowLandingPoolSchema, flowOfferPoolSchema } from "../lib/entities";
import { flowCreationPayload, parseFlowCreation } from "../lib/flow-creation";

interface CreationResponse {
  row: { id: string; name: string; state: string; schema_rows: Record<string, unknown>[] };
  monitoring_tasks?: Record<string, unknown>[];
}

describe("atomic Flow creation with Monitoring (#172)", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  const put = vi.fn();
  const del = vi.fn();

  beforeEach(async () => {
    DB = await createTestD1();
    vi.clearAllMocks();
    DB.raw.exec("INSERT INTO offers (id,name,url) VALUES (1,'Offer','https://offer.example/')");
    DB.raw.exec("INSERT INTO landings (id,name) VALUES (1,'Landing')");
    DB.raw.exec("INSERT INTO campaigns (id,name,state) VALUES (1,'Campaign','inactive')");
  });
  afterEach(() => DB.close());

  const call = (method: string, path: string, body?: unknown) =>
    adminRequest(
      path,
      {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      { DB, DOMAIN_CONFIG_CACHE: { put, delete: del } },
    );
  const task = (state: "active" | "paused") => ({
    target_type: "url",
    target_value: "https://probe.example/",
    condition_type: "always",
    action_type: "do_nothing",
    state,
  });
  const flow = () => ({
    name: "Monitored draft",
    campaign_id: "1",
    state: "inactive",
    monitoring: 1,
    rows: [{ landing_id: "1", offer_id: "1", weight: 100, position: 0 }],
  });
  const draft = () => ({
    ...flow(),
    create_request_id: "0938579e-44ae-4c27-91fc-bb6d751bf3e6",
    monitoring_tasks: [task("active"), task("paused")],
  });
  const rows = (table: string): Record<string, unknown>[] => DB.raw.prepare(`SELECT * FROM ${table}`).all();

  it("accepts the inactive parent fixture through the existing writer", async () => {
    const response = await call("POST", "/api/admin/flows", flow());
    expect(response.status).toBe(201);
    const body = (await response.json()) as CreationResponse;
    expect(body.row).toMatchObject({ name: flow().name, state: "inactive", schema_rows: flow().rows });
    expect(rows("flows")).toHaveLength(1);
    expect(rows("flow_schema_rows")).toHaveLength(1);
    expect(rows("monitoring_tasks")).toHaveLength(0);
  });

  it("atomically creates parent, schema, monitoring tasks and original response receipt", async () => {
    const response = await call("POST", "/api/admin/flows", draft());
    expect(response.status).toBe(201);
    const body = (await response.json()) as CreationResponse;
    expect(body.row).toMatchObject({ name: flow().name, state: "inactive", schema_rows: flow().rows });
    // Assert persisted business data before inspecting the new receipt table.
    expect(rows("monitoring_tasks")).toHaveLength(2);
    expect(body.monitoring_tasks).toEqual(rows("monitoring_tasks"));
    expect(body.monitoring_tasks).toEqual([
      expect.objectContaining({ ...task("active"), flow_id: Number(body.row.id), interval_minutes: 15 }),
      expect.objectContaining({ ...task("paused"), flow_id: Number(body.row.id), interval_minutes: 15 }),
    ]);
    const read = await call("GET", `/api/admin/flows/${body.row.id}/monitoring-tasks`);
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ tasks: body.monitoring_tasks });
    expect(rows("flows")).toHaveLength(1);
    expect(rows("flow_schema_rows")).toHaveLength(1);
    const receipts = rows("flow_creation_receipts");
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ request_id: draft().create_request_id, flow_id: Number(body.row.id) });
    expect(JSON.parse(String(receipts[0].response_json))).toEqual(body);
  });

  it("replays the original creation for the same UUID without duplicate writes", async () => {
    const firstResponse = await call("POST", "/api/admin/flows", draft());
    expect(firstResponse.status).toBe(201);
    const first = (await firstResponse.json()) as CreationResponse;
    const replayResponse = await call("POST", "/api/admin/flows", draft());
    expect(replayResponse.status).toBe(201);
    const replay = (await replayResponse.json()) as CreationResponse;
    // A replay must return the original public ID, even with otherwise valid input.
    expect(replay.row.id).toBe(first.row.id);
    expect(replay).toEqual(first);
    expect(rows("flows")).toHaveLength(1);
    expect(rows("flow_schema_rows")).toHaveLength(1);
    expect(rows("monitoring_tasks")).toHaveLength(2);
    expect(rows("flow_creation_receipts")).toHaveLength(1);
  });
});
function jsonFunctionArguments(sql: string): number[] {
  const masked = sql.replace(/'(?:''|[^'])*'/g, "''");
  return [...masked.matchAll(/\bjson_\w+\s*\(/g)].map((match) => {
    const start = match.index + match[0].length;
    let depth = 1;
    let count = 1;
    for (let i = start; i < masked.length; i++) {
      if (masked[i] === "(") depth++;
      else if (masked[i] === ")" && --depth === 0) return i === start ? 0 : count;
      else if (masked[i] === "," && depth === 1) count++;
    }
    throw new Error("Unclosed SQL function");
  });
}

describe("Flow creation receipt and transaction invariants (#172)", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  const put = vi.fn();
  const del = vi.fn();
  beforeEach(async () => {
    DB = await createTestD1();
    vi.clearAllMocks();
    DB.raw.exec("INSERT INTO offers (id,name,url) VALUES (1,'Offer','https://offer.example/')");
    DB.raw.exec("INSERT INTO landings (id,name) VALUES (1,'Landing')");
    DB.raw.exec("INSERT INTO campaigns (id,name,state) VALUES (1,'Campaign','inactive')");
  });
  afterEach(() => DB.close());
  const call = (method: string, path: string, body?: unknown) =>
    adminRequest(
      path,
      {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      { DB, DOMAIN_CONFIG_CACHE: { put, delete: del } },
    );
  const task = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    target_type: "url",
    target_value: "https://probe.example/",
    condition_type: "always",
    action_type: "disable_flow",
    ...over,
  });
  const draft = (over: Record<string, unknown> = {}) => ({
    name: "Monitored draft",
    campaign_id: "1",
    state: "inactive",
    monitoring: 1,
    rows: [{ landing_id: "1", offer_id: "1", weight: 100, position: 0 }],
    create_request_id: "0938579e-44ae-4c27-91fc-bb6d751bf3e6",
    monitoring_tasks: [task(), task({ target_type: "offer", target_value: "1", state: "paused" })],
    ...over,
  });
  const create = (body = draft()) => call("POST", "/api/admin/flows", body);
  const normalizedPayload = (body: ReturnType<typeof draft>) => {
    const envelope = parseFlowCreation(body, false);
    if (!envelope.success || !envelope.creation) throw new Error("invalid test creation envelope");
    return flowCreationPayload(
      flowSchema.parse(body),
      {
        rows: flowRowsSchema.parse(body.rows),
        landing_pool: flowLandingPoolSchema.parse([]),
        offer_pool: flowOfferPoolSchema.parse([]),
      },
      envelope.creation,
    );
  };
  const sizedDraft = (bytes: number) => {
    const prefix = "https://backup.example/";
    const base = draft({
      monitoring_tasks: Array.from({ length: 50 }, () =>
        task({ alternative_urls: Array.from({ length: 16 }, () => prefix).join("\n") }),
      ),
    });
    const extra = bytes - new TextEncoder().encode(normalizedPayload(base)).length;
    const payload = draft({
      monitoring_tasks: Array.from({ length: 50 }, (_, taskIndex) =>
        task({
          alternative_urls: Array.from(
            { length: 16 },
            (_, urlIndex) =>
              prefix + "a".repeat(Math.floor(extra / 800) + (taskIndex * 16 + urlIndex < extra % 800 ? 1 : 0)),
          ).join("\n"),
        }),
      ),
    });
    expect(new TextEncoder().encode(normalizedPayload(payload)).length).toBe(bytes);
    return payload;
  };
  const rows = (table: string) => DB.raw.prepare(`SELECT * FROM ${table}`).all();
  const emptyWrites = () => {
    for (const table of ["flows", "flow_schema_rows", "flow_landing_pool", "flow_offer_pool", "monitoring_tasks"])
      expect(rows(table)).toEqual([]);
    expect(put).not.toHaveBeenCalled();
  };

  it("keeps every JSON SQL function within D1's 32-argument contract and preserves explicit nulls", async () => {
    const prepare = vi.spyOn(DB, "prepare");
    const response = await create();
    expect(response.status).toBe(201);
    const body: any = await response.json();
    const argumentCounts = prepare.mock.calls.flatMap(([sql]) => jsonFunctionArguments(String(sql)));
    expect(argumentCounts.length).toBeGreaterThan(0);
    expect(Math.max(...argumentCounts)).toBeLessThanOrEqual(32);
    expect(body.row).toMatchObject({ notes: null, direct_url: null, archived_at: null });
    expect(body.monitoring_tasks[0]).toMatchObject({
      condition_value: null,
      action_value: null,
      lease_token: null,
      lease_until: null,
      last_run_at: null,
      last_result: null,
    });
    expect(body.row.schema_rows).toEqual(draft().rows);
  });

  it("accepts and replays the exact 900,000-byte normalized payload boundary below the D1 row limit", async () => {
    const payload = sizedDraft(900_000);
    const response = await create(payload);
    expect(response.status).toBe(201);
    const body = await response.json();
    const receipt = rows("flow_creation_receipts")[0];
    const bytes = Object.values(receipt).reduce<number>(
      (sum, value) => sum + new TextEncoder().encode(String(value)).length,
      0,
    );
    expect(bytes).toBeLessThan(2_000_000);
    const replay = await create(payload);
    expect(replay.status).toBe(201);
    expect(await replay.json()).toEqual(body);
    expect(rows("monitoring_tasks")).toHaveLength(50);
    expect(rows("flow_creation_receipts")).toHaveLength(1);
  });

  it.each(["ascii", "utf8"])("rejects an oversized normalized %s payload before any writes", async (encoding) => {
    const atLimit = sizedDraft(encoding === "utf8" ? 899_999 : 900_000);
    const payload = {
      ...atLimit,
      monitoring_tasks: atLimit.monitoring_tasks.map((entry, index) =>
        index === 0
          ? { ...entry, alternative_urls: String(entry.alternative_urls) + (encoding === "utf8" ? "中" : "a") }
          : entry,
      ),
    };
    const normalized = normalizedPayload(payload);
    if (encoding === "utf8") {
      expect(normalized.length).toBe(900_000);
      expect(new TextEncoder().encode(normalized).length).toBe(900_002);
    }
    const batch = vi.spyOn(DB, "batch");
    const response = await create(payload);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "FLOW_CREATE_PAYLOAD_TOO_LARGE", max_bytes: 900_000 });
    expect(batch).not.toHaveBeenCalled();
    emptyWrites();
    expect(rows("flow_creation_receipts")).toEqual([]);
  });

  it("rejects fifty individually valid 32KB alternative URL lists as an oversized creation", async () => {
    const prefix = "https://backup.example/";
    const alternativeUrls = Array.from({ length: 16 }, () => prefix + "a".repeat(2047 - prefix.length)).join("\n");
    expect(alternativeUrls.length).toBe(32_767);
    const response = await create(
      draft({ monitoring_tasks: Array.from({ length: 50 }, () => task({ alternative_urls: alternativeUrls })) }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "FLOW_CREATE_PAYLOAD_TOO_LARGE" });
    emptyWrites();
  });

  it("creates independent pools with Monitoring in the same transaction", async () => {
    const response = await create(
      draft({
        rows: [],
        landing_offer_mode: "independent",
        landing_pool: [{ landing_id: "1" }],
        offer_pool: [{ offer_id: "1" }],
      }),
    );
    expect(response.status).toBe(201);
    const body: any = await response.json();
    expect(body.row.landing_pool).toEqual([{ landing_id: "1", weight: 100, position: 0 }]);
    expect(body.row.offer_pool).toEqual([{ offer_id: "1", weight: 100, position: 0 }]);
    expect(body.monitoring_tasks).toHaveLength(2);
  });

  it("reports indexed validation without saving an otherwise valid parent or first task", async () => {
    const response = await create(draft({ monitoring_tasks: [task(), task({ target_value: "http://127.0.0.1/" })] }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ issues: [{ path: "monitoring_tasks.1.target_value" }] });
    emptyWrites();
  });

  it.each([
    "id",
    "flow_id",
    "task_revision",
    "lease_token",
    "lease_until",
    "last_run_at",
    "last_result",
    "created_at",
    "updated_at",
    "extra",
  ])("rejects client-controlled task %s", async (key) => {
    const response = await create(draft({ monitoring_tasks: [task({ [key]: "injected" })] }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ issues: [{ path: `monitoring_tasks.0.${key}` }] });
    emptyWrites();
  });

  it.each([
    { create_request_id: undefined },
    { create_request_id: "invalid" },
    { create_request_id: null },
    { monitoring_tasks: null },
    { monitoring_tasks: {} },
    { monitoring_tasks: [null] },
    { monitoring_tasks: Array.from({ length: 51 }, () => task()) },
  ])("rejects malformed creation envelope %j", async (over) => {
    expect((await create(draft(over))).status).toBe(400);
    emptyWrites();
  });

  it("rolls back all writes when the second task insert fails", async () => {
    DB.raw.exec(
      "CREATE TRIGGER fail_second_task BEFORE INSERT ON monitoring_tasks WHEN NEW.target_type='offer' BEGIN SELECT RAISE(ABORT,'injected task failure'); END",
    );
    expect(
      (
        await create(
          draft({
            rows: [],
            landing_offer_mode: "independent",
            landing_pool: [{ landing_id: "1" }],
            offer_pool: [{ offer_id: "1" }],
          }),
        )
      ).status,
    ).toBe(500);
    emptyWrites();
    expect(rows("flow_creation_receipts")).toEqual([]);
  });

  it("rolls back parent, schema and tasks when receipt persistence fails", async () => {
    DB.raw.exec(
      "CREATE TRIGGER fail_receipt BEFORE INSERT ON flow_creation_receipts BEGIN SELECT RAISE(ABORT,'injected receipt failure'); END",
    );
    expect((await create()).status).toBe(500);
    emptyWrites();
  });

  it("replays the exact response for equivalent normalized input without duplicates", async () => {
    const first: any = await (await create()).json();
    const response = await create(
      draft({
        name: "  Monitored draft  ",
        monitoring_tasks: [
          task({
            target_value: " https://probe.example/ ",
            interval_minutes: 15,
            state: "active",
            condition_value: null,
          }),
          task({ target_type: "offer", target_value: "1", state: "paused" }),
        ],
      }),
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(first);
    expect(rows("flows")).toHaveLength(1);
    expect(rows("monitoring_tasks")).toHaveLength(2);
    expect(rows("flow_creation_receipts")).toHaveLength(1);
  });

  it("preserves the original receipt after later edits and referenced target archival", async () => {
    const payload = draft({ rows: [], landing_offer_mode: "independent", offer_pool: [{ offer_id: "1" }] });
    const first: any = await (await create(payload)).json();
    DB.raw.exec(
      "UPDATE flows SET name='Later edit'; UPDATE monitoring_tasks SET state='paused'; UPDATE offers SET archived_at='2026-11-11'",
    );
    const response = await create(payload);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(first);
    expect(rows("flows")[0].name).toBe("Later edit");
  });

  it("returns a distinct 409 for an existing key with a different normalized payload", async () => {
    await create();
    const response = await create(draft({ name: "Different" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "flow_create_request_conflict" });
    expect(rows("flows")).toHaveLength(1);
    expect(rows("monitoring_tasks")).toHaveLength(2);
  });

  it.each([false, true])("serializes competing receipt transactions (different payload=%s)", async (different) => {
    const batch = DB.batch.bind(DB);
    let release!: () => void;
    let signal!: () => void;
    const parked = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let intercept = true;
    DB.batch = async (statements: any[]) => {
      if (intercept && statements.some((s) => s.sql.startsWith("INSERT INTO flows"))) {
        intercept = false;
        signal();
        await blocked;
      }
      return batch(statements);
    };
    const loser = create();
    await parked;
    const winner = await create(draft(different ? { name: "Winning draft" } : {}));
    expect(winner.status).toBe(201);
    const winnerBody = await winner.json();
    release();
    const response = await loser;
    expect(response.status).toBe(different ? 409 : 201);
    if (!different) expect(await response.json()).toEqual(winnerBody);
    expect(rows("flows")).toHaveLength(1);
    expect(rows("monitoring_tasks")).toHaveLength(2);
    expect(rows("flow_creation_receipts")).toHaveLength(1);
  });

  it.each(["monitoring_tasks", "create_request_id"])("rejects creation-only field %s on PUT", async (key) => {
    const first: any = await (await create()).json();
    const response = await call("PUT", `/api/admin/flows/${first.row.id}`, {
      name: "Wrong",
      [key]: draft()[key as keyof ReturnType<typeof draft>],
    });
    expect(response.status).toBe(400);
    expect(rows("flows")[0].name).toBe("Monitored draft");
    expect(rows("monitoring_tasks")).toHaveLength(2);
  });

  it("keeps legacy clients compatible and permits a keyed create without tasks", async () => {
    const legacy = await create({ name: "Legacy", state: "inactive" } as ReturnType<typeof draft>);
    expect(legacy.status).toBe(201);
    expect(await legacy.json()).not.toHaveProperty("monitoring_tasks");
    const response = await create(draft({ monitoring_tasks: undefined }));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ monitoring_tasks: [] });
    expect(rows("flows")).toHaveLength(2);
  });

  it("keeps all bound statements within 100 parameters with fifty tasks", async () => {
    const prepare = DB.prepare.bind(DB);
    const bindingCounts: number[] = [];
    DB.prepare = (sql: string) => {
      const statement = prepare(sql);
      const bind = statement.bind.bind(statement);
      statement.bind = (...params: unknown[]) => {
        bindingCounts.push(params.length);
        return bind(...params);
      };
      return statement;
    };
    const response = await create(draft({ monitoring_tasks: Array.from({ length: 50 }, () => task()) }));
    expect(response.status).toBe(201);
    expect(rows("monitoring_tasks")).toHaveLength(50);
    expect(bindingCounts.length).toBeGreaterThan(50);
    expect(Math.max(...bindingCounts)).toBeLessThanOrEqual(100);
  });

  it("resolves an unknown batch result from its committed receipt without replaying writes", async () => {
    const batch = DB.batch.bind(DB);
    let lostResponse = false;
    DB.batch = async (statements: unknown[]) => {
      const result = await batch(statements);
      if (!lostResponse && statements.some((statement: any) => statement.sql?.startsWith("INSERT INTO flows"))) {
        lostResponse = true;
        throw new Error("injected response loss after commit");
      }
      return result;
    };
    const response = await create();
    expect(response.status).toBe(201);
    const result = await response.json();
    expect(rows("flows")).toHaveLength(1);
    expect(rows("monitoring_tasks")).toHaveLength(2);
    expect(rows("flow_creation_receipts")).toHaveLength(1);
    expect(JSON.parse(String(rows("flow_creation_receipts")[0].response_json))).toEqual(result);
  });

  it("returns an explicit uncommitted conflict when a target is archived after validation", async () => {
    const batch = DB.batch.bind(DB);
    let changed = false;
    DB.batch = async (statements: unknown[]) => {
      if (!changed && statements.some((statement: any) => statement.sql?.startsWith("INSERT INTO flows"))) {
        changed = true;
        DB.raw.exec("UPDATE offers SET status='archived' WHERE id=1");
      }
      return batch(statements);
    };
    const response = await create();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "flow_create_not_committed" });
    emptyWrites();
    expect(rows("flow_creation_receipts")).toEqual([]);
    // No receipt was committed, so repairing the target permits this original request.
    DB.raw.exec("UPDATE offers SET status='active' WHERE id=1");
    expect((await create()).status).toBe(201);
    expect(rows("flows")).toHaveLength(1);
    expect(rows("monitoring_tasks")).toHaveLength(2);
  });

  it("returns an explicit uncommitted conflict for an occupied independent candidate ID", async () => {
    const batch = DB.batch.bind(DB);
    let inserted = false;
    DB.batch = async (statements: unknown[]) => {
      if (!inserted && statements.some((statement: any) => statement.sql?.startsWith("INSERT INTO flows"))) {
        inserted = true;
        DB.raw.exec("INSERT INTO flows (id,campaign_id,name,state) VALUES (1,'1','Concurrent winner','inactive')");
      }
      return batch(statements);
    };
    const response = await create(
      draft({
        state: "active",
        rows: [],
        landing_offer_mode: "independent",
        landing_pool: [],
        offer_pool: [{ offer_id: "1" }],
      }),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "flow_create_not_committed" });
    expect(rows("flows")).toEqual([expect.objectContaining({ id: 1, name: "Concurrent winner" })]);
    for (const table of [
      "flow_schema_rows",
      "flow_landing_pool",
      "flow_offer_pool",
      "monitoring_tasks",
      "flow_creation_receipts",
    ])
      expect(rows(table)).toEqual([]);
    expect(put).not.toHaveBeenCalled();
  });
});
