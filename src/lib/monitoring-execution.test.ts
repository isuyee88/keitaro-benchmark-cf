import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as monitoring from "./monitoring";
import { createTestD1 } from "./testing/sqlite-d1";

describe("#172 Monitoring actions and execution safety", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let put: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    DB = await createTestD1();
    put = vi.fn().mockResolvedValue(undefined);
    await DB.prepare("INSERT INTO campaigns (id, name) VALUES (1, 'Campaign')").run();
    await DB.prepare(
      "INSERT INTO flows (id, campaign_id, name, monitoring, direct_url) VALUES (1, '1', 'Monitored', 1, 'https://old.example/')",
    ).run();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    DB.close();
  });
  const env = () => ({ DB, DOMAIN_CONFIG_CACHE: { put, delete: vi.fn() } }) as any;
  async function seed(partial: Partial<monitoring.MonitoringTaskRow> = {}) {
    const task = {
      flow_id: 1,
      target_type: "url",
      target_value: "https://target.example/lp",
      condition_type: "not_respond",
      condition_value: null,
      action_type: "disable_flow",
      action_value: null,
      interval_minutes: 15,
      state: "active",
      ...partial,
    };
    const inserted = await DB.prepare(
      `INSERT INTO monitoring_tasks (flow_id,target_type,target_value,condition_type,condition_value,
       action_type,action_value,interval_minutes,state,scan_page) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    )
      .bind(
        task.flow_id,
        task.target_type,
        task.target_value,
        task.condition_type,
        task.condition_value,
        task.action_type,
        task.action_value,
        task.interval_minutes,
        task.state,
        task.scan_page ?? 0,
      )
      .run();
    return (await DB.prepare("SELECT * FROM monitoring_tasks WHERE id=?")
      .bind(inserted.meta.last_row_id)
      .first()) as monitoring.MonitoringTaskRow;
  }
  const run = (task: monitoring.MonitoringTaskRow) => monitoring.runMonitoringTask(env(), task) as Promise<any>;

  it.each([
    { condition_type: "always", status: 200, body: "", outcome: "met", cause: "always", requests: 0 },
    { condition_type: "not_respond", status: 404, body: "removed", outcome: "met", cause: "http-404", requests: 1 },
    { condition_type: "not_respond", status: 200, body: "healthy", outcome: "not_met", cause: "http-200", requests: 1 },
    {
      condition_type: "contains",
      status: 200,
      body: "marker",
      outcome: "met",
      cause: "http-200:contains",
      requests: 1,
    },
    {
      condition_type: "contains",
      status: 200,
      body: "other",
      outcome: "not_met",
      cause: "http-200:no-contains",
      requests: 1,
    },
    {
      condition_type: "av_detected",
      status: 200,
      body: "",
      outcome: "unavailable",
      cause: "av-provider-unavailable",
      requests: 0,
    },
  ] as const)("Do nothing records $condition_type / $outcome without business side effects", async (example) => {
    const task = await seed({
      condition_type: example.condition_type,
      condition_value: "marker",
      action_type: "do_nothing",
      // A legacy/stale action URL must never be called by this action.
      action_value: "https://old-webhook.example/",
    });
    const before = await DB.prepare("SELECT * FROM flows WHERE id=1").first();
    const campaign = await DB.prepare("SELECT * FROM campaigns WHERE id=1").first();
    const fetcher = vi.fn().mockImplementation(() => new Response(example.body, { status: example.status }));
    vi.stubGlobal("fetch", fetcher);
    const cache = { put, delete: vi.fn() };
    const result = await monitoring.runMonitoringTask({ DB, DOMAIN_CONFIG_CACHE: cache } as any, task);
    expect(result).toMatchObject({
      outcome: example.outcome,
      cause: example.cause,
      actionApplied: false,
      actionState: "not_applied",
      ...(example.outcome === "met" ? { actionReason: "configured-do-nothing" } : {}),
    });
    expect(fetcher).toHaveBeenCalledTimes(example.requests);
    if (example.requests) expect(fetcher.mock.calls[0][0]).toBe(task.target_value);
    expect(await DB.prepare("SELECT * FROM flows WHERE id=1").first()).toEqual(before);
    expect(await DB.prepare("SELECT * FROM campaigns WHERE id=1").first()).toEqual(campaign);
    expect((await DB.prepare("SELECT * FROM flow_runtime_mutations").all()).results).toEqual([]);
    expect(cache.put).not.toHaveBeenCalled();
    expect(cache.delete).not.toHaveBeenCalled();
    expect(
      await DB.prepare("SELECT last_run_at,last_result,lease_token,lease_until FROM monitoring_tasks WHERE id=?")
        .bind(task.id)
        .first(),
    ).toEqual({
      last_run_at: result.last_run_at,
      last_result: result.last_result,
      lease_token: null,
      lease_until: null,
    });
    expect((await DB.prepare("SELECT * FROM monitoring_events").all()).results).toEqual([
      expect.objectContaining({
        source: "manual",
        condition_outcome: example.outcome,
        cause: example.cause,
        action_type: "do_nothing",
        action_state: "not_applied",
        action_applied: 0,
        action_reason: example.outcome === "met" ? "configured-do-nothing" : null,
        completed_at: result.last_run_at,
      }),
    ]);
  });

  it("runs a due Do nothing task through Cron and respects its next interval", async () => {
    const task = await seed({ condition_type: "always", action_type: "do_nothing" });
    const before = await DB.prepare("SELECT * FROM flows WHERE id=1").first();
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const result = await monitoring.runDueMonitoringTasks(env());
    expect(result).toMatchObject({
      attempted: 1,
      results: [
        { outcome: "met", actionState: "not_applied", actionApplied: false, actionReason: "configured-do-nothing" },
      ],
    });
    expect(await monitoring.runDueMonitoringTasks(env())).toEqual({ attempted: 0, results: [] });
    expect(await DB.prepare("SELECT last_run_at FROM monitoring_tasks WHERE id=?").bind(task.id).first()).toEqual({
      last_run_at: result.results[0].last_run_at,
    });
    expect((await DB.prepare("SELECT source,action_applied FROM monitoring_events").all()).results).toEqual([
      { source: "cron", action_applied: 0 },
    ]);
    expect(await DB.prepare("SELECT * FROM flows WHERE id=1").first()).toEqual(before);
    expect((await DB.prepare("SELECT * FROM flow_runtime_mutations").all()).results).toEqual([]);
    expect(put).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("not_respond really disables the Flow and publishes its Campaign snapshot", async () => {
    const task = await seed({ condition_type: "not_respond" } as any);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 })));
    const result = await run(task);
    expect(result).toMatchObject({ outcome: "met", actionApplied: true, actionState: "applied" });
    expect(await DB.prepare("SELECT state FROM flows WHERE id=1").first()).toEqual({ state: "inactive" });
    expect(put).toHaveBeenCalled();
    const events = await DB.prepare("SELECT condition_outcome,action_applied FROM monitoring_events").all();
    expect(events.results).toEqual([{ condition_outcome: "met", action_applied: 1 }]);
  });

  it.each([404, 410])("disables the Flow when a removed landing responds HTTP %d", async (status) => {
    const task = await seed();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Page removed", { status })));
    expect(await run(task)).toMatchObject({ outcome: "met", cause: `http-${status}`, actionApplied: true });
    expect(await DB.prepare("SELECT state FROM flows WHERE id=1").first()).toEqual({ state: "inactive" });
  });

  it("replaces a direct URL through the runtime mutation boundary", async () => {
    const task = await seed({
      condition_type: "always",
      action_type: "replace_direct_url",
      action_value: "https://new.example/lp",
    });
    const result = await run(task);
    expect(result).toMatchObject({ outcome: "met", actionApplied: true });
    expect(await DB.prepare("SELECT direct_url FROM flows WHERE id=1").first()).toEqual({
      direct_url: "https://new.example/lp",
    });
  });

  it.each([
    ["https://rotated.example/path", "https://rotated.example/path"],
    ["rotated.example/path", "https://rotated.example/path"],
    ['<a href="https://rotated.example/path">Destination</a>', "https://rotated.example/path"],
  ])("grabs a safe rotator response %s without executing page scripts", async (body, expected) => {
    const task = await seed({
      condition_type: "always",
      action_type: "grab_from_page",
      action_value: "https://rotator.example/current",
    } as any);
    const fetcher = vi.fn().mockResolvedValue(new Response(body));
    vi.stubGlobal("fetch", fetcher);
    expect(await run(task)).toMatchObject({ outcome: "met", actionApplied: true });
    expect(await DB.prepare("SELECT direct_url FROM flows WHERE id=1").first()).toEqual({ direct_url: expected });
    expect(fetcher).toHaveBeenCalledWith(
      "https://rotator.example/current",
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it.each([
    "http://127.0.0.1/",
    '<a href="https://one.example/">One</a><a href="https://two.example/">Two</a>',
    '<script>window.location="https://script.example/"</script>',
  ])("refuses unsafe, ambiguous or executable rotator response %s", async (body) => {
    const task = await seed({
      condition_type: "always",
      action_type: "grab_from_page",
      action_value: "https://rotator.example/",
    } as any);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
    expect(await run(task)).toMatchObject({ outcome: "met", actionApplied: false, actionState: "unavailable" });
    expect(await DB.prepare("SELECT direct_url FROM flows WHERE id=1").first()).toEqual({
      direct_url: "https://old.example/",
    });
  });

  it("does not label a satisfied condition as an applied action when the action fails", async () => {
    const task = await seed({
      condition_type: "always",
      action_type: "webhook",
      action_value: "https://hook.example/",
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("secret-bearing network details")));
    const result = await run(task);
    expect(result).toMatchObject({ outcome: "met", actionApplied: false, actionState: "error" });
    expect(JSON.stringify(result)).not.toContain("secret-bearing");
  });

  it("never fetches an internal monitoring target", async () => {
    const task = await seed({ target_value: "http://169.254.169.254/latest", condition_type: "url_is_down" });
    const fetcher = vi.fn().mockResolvedValue(new Response("x", { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    const result = await run(task);
    expect(result).toMatchObject({ outcome: "unavailable", actionApplied: false });
    expect(fetcher).not.toHaveBeenCalled();
    expect(await DB.prepare("SELECT state FROM flows WHERE id=1").first()).toEqual({ state: "active" });
  });

  it("blocks unsafe webhook destinations even for an always condition", async () => {
    const task = await seed({ condition_type: "always", action_type: "webhook", action_value: "http://127.0.0.1/" });
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(await run(task)).toMatchObject({ outcome: "met", actionApplied: false, actionState: "unavailable" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([0, 1])("does not fake an antivirus scan without a provider when scan_page=%d", async (scan_page) => {
    const task = await seed({ condition_type: "av_detected", scan_page } as any);
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(await run(task)).toMatchObject({
      outcome: "unavailable",
      cause: "av-provider-unavailable",
      actionApplied: false,
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(await DB.prepare("SELECT state FROM flows WHERE id=1").first()).toEqual({ state: "active" });
  });

  it("does not treat an uninspected oversized page as missing a keyword", async () => {
    const task = await seed({ condition_type: "not_contains", condition_value: "healthy" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("x".repeat(70_000) + "healthy")));
    expect(await run(task)).toMatchObject({ outcome: "unavailable", cause: "body-limit", actionApplied: false });
  });

  it("does not follow redirects or infer text conditions from redirect bodies", async () => {
    const task = await seed({ condition_type: "not_contains", condition_value: "healthy" });
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } }));
    vi.stubGlobal("fetch", fetcher);
    expect(await run(task)).toMatchObject({ outcome: "unavailable", cause: "redirect-blocked", actionApplied: false });
    expect(fetcher).toHaveBeenCalledWith("https://target.example/lp", expect.objectContaining({ redirect: "manual" }));
  });

  it("rejects results when the task is paused while fetch is in flight", async () => {
    const task = await seed({ condition_type: "url_is_down" });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => {
        await DB.prepare("UPDATE monitoring_tasks SET state='paused' WHERE id=?").bind(task.id).run();
        return new Response(null, { status: 503 });
      }),
    );
    expect(await run(task)).toMatchObject({ actionApplied: false, actionState: "conflict" });
    expect(await DB.prepare("SELECT state FROM flows WHERE id=1").first()).toEqual({ state: "active" });
  });

  it("does not overwrite a Flow edited while the probe is in flight", async () => {
    const task = await seed({ condition_type: "url_is_down" });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => {
        await DB.prepare("UPDATE flows SET name='User edit',direct_url='https://user.example/' WHERE id=1").run();
        return new Response(null, { status: 503 });
      }),
    );
    expect(await run(task)).toMatchObject({ outcome: "met", actionApplied: false, actionState: "conflict" });
    expect(await DB.prepare("SELECT name,state,direct_url FROM flows WHERE id=1").first()).toEqual({
      name: "User edit",
      state: "active",
      direct_url: "https://user.example/",
    });
  });

  it("claims a shared task lease so concurrent manual and Cron runs probe only once", async () => {
    const task = await seed({ condition_type: "url_is_down" });
    let release!: () => void;
    let announce!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      announce = resolve;
    });
    const fetcher = vi
      .fn()
      .mockImplementationOnce(async () => {
        announce();
        await held;
        return new Response(null, { status: 503 });
      })
      .mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    const first = run(task);
    await started;
    try {
      expect(await run(task)).toMatchObject({ outcome: "skipped", cause: "lease-held", actionApplied: false });
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      release();
      await first;
    }
  });

  it("requires an enabled existing Flow before probing", async () => {
    const task = await seed({ condition_type: "url_is_down" });
    await DB.prepare("UPDATE flows SET monitoring=0 WHERE id=1").run();
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(await run(task)).toMatchObject({ outcome: "skipped", actionApplied: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("supports bounded due-task processing while isolating per-task failures", async () => {
    expect(typeof (monitoring as any).runDueMonitoringTasks).toBe("function");
    const failed = await seed({ target_value: "http://127.0.0.1/", condition_type: "url_is_down" });
    const due = await seed({ condition_type: "always" });
    const deferred = await seed({ condition_type: "always" });
    const result = await (monitoring as any).runDueMonitoringTasks(env(), { limit: 2 });
    expect(result).toMatchObject({ attempted: 2 });
    expect(await DB.prepare("SELECT last_result FROM monitoring_tasks WHERE id=?").bind(failed.id).first()).not.toEqual(
      { last_result: null },
    );
    expect(await DB.prepare("SELECT last_result FROM monitoring_tasks WHERE id=?").bind(due.id).first()).toMatchObject({
      last_result: "met:always",
    });
    expect(await DB.prepare("SELECT last_result FROM monitoring_tasks WHERE id=?").bind(deferred.id).first()).toEqual({
      last_result: null,
    });
  });

  it("keeps task settings revision and updated_at stable when only recording a result", async () => {
    const task = await seed({ condition_type: "contains", condition_value: "healthy" });
    const before = await DB.prepare("SELECT task_revision,updated_at FROM monitoring_tasks WHERE id=?")
      .bind(task.id)
      .first();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("healthy")));
    await run(task);
    expect(
      await DB.prepare("SELECT task_revision,updated_at FROM monitoring_tasks WHERE id=?").bind(task.id).first(),
    ).toEqual(before);
  });

  it("never applies a late probe after its lease has expired", async () => {
    const task = await seed({ condition_type: "url_is_down" });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => {
        await DB.prepare("UPDATE monitoring_tasks SET lease_until='2000-01-01T00:00:00.000Z' WHERE id=?")
          .bind(task.id)
          .run();
        return new Response(null, { status: 503 });
      }),
    );
    expect(await run(task)).toMatchObject({ actionApplied: false, actionState: "conflict" });
    expect(await DB.prepare("SELECT last_result FROM monitoring_tasks WHERE id=?").bind(task.id).first()).toEqual({
      last_result: null,
    });
    expect(await DB.prepare("SELECT state FROM flows WHERE id=1").first()).toEqual({ state: "active" });
  });

  it("checks task versions after non-matching probes as well as successful conditions", async () => {
    const task = await seed({ condition_type: "contains", condition_value: "healthy" });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => {
        await DB.prepare("UPDATE monitoring_tasks SET condition_value='edited' WHERE id=?").bind(task.id).run();
        return new Response("missing");
      }),
    );
    expect(await run(task)).toMatchObject({ outcome: "not_met", actionApplied: false, actionState: "conflict" });
    expect(
      await DB.prepare("SELECT condition_value,last_result FROM monitoring_tasks WHERE id=?").bind(task.id).first(),
    ).toEqual({ condition_value: "edited", last_result: null });
  });

  it("rechecks the Flow after fetching a replacement rotator", async () => {
    const task = await seed({
      condition_type: "always",
      action_type: "grab_from_page",
      action_value: "https://rotator.example/",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => {
        await DB.prepare("UPDATE flows SET direct_url='https://user.example/' WHERE id=1").run();
        return new Response("https://rotated.example/");
      }),
    );
    expect(await run(task)).toMatchObject({ outcome: "met", actionApplied: false, actionState: "conflict" });
    expect(await DB.prepare("SELECT direct_url FROM flows WHERE id=1").first()).toEqual({
      direct_url: "https://user.example/",
    });
  });

  it("can replace from a configured alternative without silently skipping unsafe entries", async () => {
    const task = await seed({ condition_type: "always", action_type: "replace_direct_url" });
    await DB.prepare("UPDATE monitoring_tasks SET alternative_urls=? WHERE id=?")
      .bind("https://backup.example/\nhttps://backup2.example/", task.id)
      .run();
    expect(await run(task)).toMatchObject({ actionApplied: true });
    expect(await DB.prepare("SELECT direct_url FROM flows WHERE id=1").first()).toEqual({
      direct_url: "https://backup.example/",
    });
    await DB.prepare("UPDATE monitoring_tasks SET alternative_urls=? WHERE id=?")
      .bind("https://backup.example/\nhttp://127.0.0.1/", task.id)
      .run();
    expect(await run(task)).toMatchObject({ actionApplied: false, actionState: "unavailable" });
  });

  it("distinguishes a rejected webhook from an applied condition action", async () => {
    const task = await seed({
      condition_type: "always",
      action_type: "webhook",
      action_value: "https://hook.example/",
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
    expect(await run(task)).toMatchObject({
      outcome: "met",
      actionApplied: false,
      actionState: "error",
      actionReason: "webhook-http-503",
    });
  });

  it("does not repeat a finished due task selected by a stale Cron batch", async () => {
    const task = await seed({
      condition_type: "always",
      action_type: "webhook",
      action_value: "https://hook.example/",
    });
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetcher);
    expect(await monitoring.runMonitoringTask(env(), task, { source: "cron" })).toMatchObject({ actionApplied: true });
    expect(await monitoring.runMonitoringTask(env(), task, { source: "cron" })).toMatchObject({
      outcome: "skipped",
      actionApplied: false,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await DB.prepare("SELECT source FROM monitoring_events").all()).results).toEqual([{ source: "cron" }]);
  });

  it("selects the exact due interval while excluding paused and leased tasks", async () => {
    const now = Math.floor(Date.now() / 1000) * 1000;
    const recent = await seed({ condition_type: "always" });
    const due = await seed({ condition_type: "always" });
    const paused = await seed({ state: "paused", condition_type: "always" });
    const leased = await seed({ condition_type: "always" });
    await DB.prepare("UPDATE monitoring_tasks SET last_run_at=? WHERE id=?")
      .bind(new Date(now - 15 * 60_000 + 1).toISOString(), recent.id)
      .run();
    await DB.prepare("UPDATE monitoring_tasks SET last_run_at=? WHERE id=?")
      .bind(new Date(now - 15 * 60_000).toISOString(), due.id)
      .run();
    await DB.prepare("UPDATE monitoring_tasks SET lease_token='other',lease_until=? WHERE id=?")
      .bind(new Date(now + 60_000).toISOString(), leased.id)
      .run();
    const result = await monitoring.runDueMonitoringTasks(env(), { now });
    expect(result.attempted).toBe(1);
    expect(result.results[0]).toMatchObject({ outcome: "met" });
    expect((await DB.prepare("SELECT task_id FROM monitoring_events").all()).results).toEqual([{ task_id: due.id }]);
    expect(paused.id).not.toBe(due.id);
  });

  it("preserves an applied action if recording its event fails after the mutation commits", async () => {
    const task = await seed({ condition_type: "always" });
    const batch = DB.batch.bind(DB);
    DB.batch = (statements: any[]) => {
      if (statements.some((statement) => statement.sql?.includes("UPDATE monitoring_events")))
        throw new Error("receipt unavailable");
      return batch(statements);
    };
    const result = await run(task);
    expect(result).toMatchObject({ actionApplied: true, actionState: "applied", recordingState: "unavailable" });
    expect(await DB.prepare("SELECT state FROM flows WHERE id=1").first()).toEqual({ state: "inactive" });
  });

  it("sanitizes database failures before a lease is acquired", async () => {
    const task = await seed({});
    DB.prepare = () => {
      throw new Error("credential-bearing database error");
    };
    const result = await run(task);
    expect(result).toMatchObject({ outcome: "error", cause: "execution-unavailable", actionApplied: false });
    expect(JSON.stringify(result)).not.toContain("credential-bearing");
  });
});
