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
       action_type,action_value,interval_minutes,state) VALUES (?,?,?,?,?,?,?,?,?)`,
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
      )
      .run();
    return (await DB.prepare("SELECT * FROM monitoring_tasks WHERE id=?")
      .bind(inserted.meta.last_row_id)
      .first()) as monitoring.MonitoringTaskRow;
  }
  const run = (task: monitoring.MonitoringTaskRow) => monitoring.runMonitoringTask(env(), task) as Promise<any>;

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
    expect(fetcher).toHaveBeenCalledWith("https://rotator.example/current", expect.objectContaining({ redirect: "manual" }));
  });

  it.each([
    "http://127.0.0.1/",
    '<a href="https://one.example/">One</a><a href="https://two.example/">Two</a>',
    '<script>window.location="https://script.example/"</script>',
  ])("refuses unsafe, ambiguous or executable rotator response %s", async (body) => {
    const task = await seed({ condition_type: "always", action_type: "grab_from_page", action_value: "https://rotator.example/" } as any);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
    expect(await run(task)).toMatchObject({ outcome: "met", actionApplied: false, actionState: "unavailable" });
    expect(await DB.prepare("SELECT direct_url FROM flows WHERE id=1").first()).toEqual({ direct_url: "https://old.example/" });
  });

  it("does not label a satisfied condition as an applied action when the action fails", async () => {
    const task = await seed({ condition_type: "always", action_type: "webhook", action_value: "https://hook.example/" });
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

  it("does not fake an antivirus scan without a trusted provider", async () => {
    const task = await seed({ condition_type: "av_detected" } as any);
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(await run(task)).toMatchObject({ outcome: "unavailable", cause: "av-provider-unavailable", actionApplied: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("does not treat an uninspected oversized page as missing a keyword", async () => {
    const task = await seed({ condition_type: "not_contains", condition_value: "healthy" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("x".repeat(70_000) + "healthy")));
    expect(await run(task)).toMatchObject({ outcome: "unavailable", cause: "body-limit", actionApplied: false });
  });

  it("does not follow redirects or infer text conditions from redirect bodies", async () => {
    const task = await seed({ condition_type: "not_contains", condition_value: "healthy" });
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } }));
    vi.stubGlobal("fetch", fetcher);
    expect(await run(task)).toMatchObject({ outcome: "unavailable", cause: "redirect-blocked", actionApplied: false });
    expect(fetcher).toHaveBeenCalledWith("https://target.example/lp", expect.objectContaining({ redirect: "manual" }));
  });

  it("rejects results when the task is paused while fetch is in flight", async () => {
    const task = await seed({ condition_type: "url_is_down" });
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => {
      await DB.prepare("UPDATE monitoring_tasks SET state='paused' WHERE id=?").bind(task.id).run();
      return new Response(null, { status: 503 });
    }));
    expect(await run(task)).toMatchObject({ actionApplied: false, actionState: "conflict" });
    expect(await DB.prepare("SELECT state FROM flows WHERE id=1").first()).toEqual({ state: "active" });
  });

  it("does not overwrite a Flow edited while the probe is in flight", async () => {
    const task = await seed({ condition_type: "url_is_down" });
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => {
      await DB.prepare("UPDATE flows SET name='User edit',direct_url='https://user.example/' WHERE id=1").run();
      return new Response(null, { status: 503 });
    }));
    expect(await run(task)).toMatchObject({ outcome: "met", actionApplied: false, actionState: "conflict" });
    expect(await DB.prepare("SELECT name,state,direct_url FROM flows WHERE id=1").first()).toEqual({
      name: "User edit", state: "active", direct_url: "https://user.example/",
    });
  });

  it("claims a shared task lease so concurrent manual and Cron runs probe only once", async () => {
    const task = await seed({ condition_type: "url_is_down" });
    let release!: () => void;
    let announce!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { announce = resolve; });
    const fetcher = vi.fn().mockImplementationOnce(async () => {
      announce();
      await held;
      return new Response(null, { status: 503 });
    }).mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    const first = run(task);
    await started;
    try {
      expect(await run(task)).toMatchObject({ outcome: "skipped", cause: "lease-held", actionApplied: false });
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally { release(); await first; }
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
    expect(await DB.prepare("SELECT last_result FROM monitoring_tasks WHERE id=?").bind(failed.id).first()).not.toEqual({ last_result: null });
    expect(await DB.prepare("SELECT last_result FROM monitoring_tasks WHERE id=?").bind(due.id).first()).toMatchObject({ last_result: "met:always" });
    expect(await DB.prepare("SELECT last_result FROM monitoring_tasks WHERE id=?").bind(deferred.id).first()).toEqual({ last_result: null });
  });
});
