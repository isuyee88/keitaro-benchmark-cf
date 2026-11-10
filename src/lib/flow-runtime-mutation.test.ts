import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { applyMonitoringFlowAction, drainFlowRuntimePublications } from "./flow-runtime-mutation";

describe("Monitoring Flow CAS and durable cache publication", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let put: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    DB = await createTestD1();
    put = vi.fn().mockResolvedValue(undefined);
    await DB.prepare("INSERT INTO campaigns (id,name) VALUES (1,'Campaign')").run();
    await DB.prepare(
      "INSERT INTO flows (id,campaign_id,name,monitoring,direct_url,notes,runtime_revision) VALUES (1,'1','Original',1,'https://old.example/','keep','edit-1')",
    ).run();
  });
  afterEach(() => DB.close());
  const env = () => ({ DB, DOMAIN_CONFIG_CACHE: { put, delete: vi.fn() } }) as any;
  const input = () => ({ flowId: 1, expectedRuntimeRevision: "edit-1", action: { type: "disable_flow" as const } });
  const flow = () => DB.prepare("SELECT * FROM flows WHERE id=1").first();
  async function leasedTask() {
    await DB.prepare(
      "INSERT INTO monitoring_tasks (id,flow_id,target_type,target_value,condition_type,action_type,task_revision,lease_token,lease_until) VALUES (1,1,'url','https://probe.example/','always','disable_flow','task-1','lease-1',?)",
    )
      .bind(new Date(Date.now() + 60_000).toISOString())
      .run();
    const task = await DB.prepare("SELECT task_revision FROM monitoring_tasks WHERE id=1").first();
    return { ...input(), taskId: 1, expectedTaskRevision: task.task_revision as string, leaseToken: "lease-1" };
  }

  it("changes only the intended runtime fields and publishes a complete snapshot", async () => {
    const before = await flow();
    expect(await applyMonitoringFlowAction(env(), input())).toMatchObject({
      state: "applied",
      publicationState: "published",
    });
    const saved = await flow();
    expect(saved).toMatchObject({
      state: "inactive",
      name: "Original",
      notes: "keep",
      direct_url: "https://old.example/",
      schema_revision: before.schema_revision,
    });
    expect(saved.runtime_revision).not.toBe("edit-1");
    expect(put).toHaveBeenCalledWith("flows:1", expect.stringContaining('"state":"inactive"'), expect.any(Object));
    expect(await DB.prepare("SELECT publication_state FROM flow_runtime_mutations").first()).toEqual({
      publication_state: "published",
    });
  });

  it("rejects a stale Flow revision without publishing or creating a receipt", async () => {
    await DB.prepare("UPDATE flows SET name='Winner' WHERE id=1").run();
    expect(await applyMonitoringFlowAction(env(), input())).toMatchObject({ state: "conflict" });
    expect(await flow()).toMatchObject({ name: "Winner", state: "active" });
    expect(put).not.toHaveBeenCalled();
    expect((await DB.prepare("SELECT * FROM flow_runtime_mutations").all()).results).toEqual([]);
  });

  it("replaces an existing Direct URL with fresh schema and runtime revisions", async () => {
    const before = await flow();
    expect(
      await applyMonitoringFlowAction(env(), {
        ...input(),
        action: { type: "replace_direct_url", value: "https://new.example/" },
      }),
    ).toMatchObject({ state: "applied" });
    const saved = await flow();
    expect(saved).toMatchObject({ name: "Original", notes: "keep", direct_url: "https://new.example/" });
    expect(saved.schema_revision).not.toBe(before.schema_revision);
    expect(saved.runtime_revision).not.toBe("edit-1");
  });

  it.each(["http://new.example/", "https://127.0.0.1/", "https://new.example/{macro}", "https://u:p@new.example/"])(
    "rejects unsafe replacement %s",
    async (value) => {
      expect(
        await applyMonitoringFlowAction(env(), { ...input(), action: { type: "replace_direct_url", value } }),
      ).toMatchObject({ state: "unavailable" });
      expect(await flow()).toMatchObject({ runtime_revision: "edit-1" });
      expect(put).not.toHaveBeenCalled();
    },
  );

  it("rejects a replacement pointing back to the tracker origin used at execution", async () => {
    expect(
      await applyMonitoringFlowAction(
        { ...env(), TRACKER_ORIGIN: "https://tracker.example/" },
        {
          ...input(),
          action: { type: "replace_direct_url", value: "https://tracker.example/c/loop" },
        },
      ),
    ).toMatchObject({ state: "unavailable" });
    expect(
      await applyMonitoringFlowAction(env(), {
        ...input(),
        requestUrl: "https://preview.example/admin/flows/1",
        action: { type: "replace_direct_url", value: "https://preview.example/c/loop" },
      }),
    ).toMatchObject({ state: "unavailable" });
    expect(put).not.toHaveBeenCalled();
  });

  it("rejects alternate tracker domains atomically with the Direct URL change", async () => {
    await DB.prepare("INSERT INTO domains (hostname) VALUES ('alternate.example')").run();
    expect(
      await applyMonitoringFlowAction(env(), {
        ...input(),
        action: { type: "replace_direct_url", value: "https://alternate.example/c/loop" },
      }),
    ).toMatchObject({ state: "conflict" });
    expect(await flow()).toMatchObject({ direct_url: "https://old.example/" });
  });

  it.each(["http://localhost:5173/admin/flows/1", "https://preview.example/admin/flows/1"])(
    "also rejects the configured tracker while executing from %s",
    async (requestUrl) => {
      expect(
        await applyMonitoringFlowAction(
          { ...env(), TRACKER_ORIGIN: "https://tracker.example/" },
          {
            ...input(),
            requestUrl,
            action: { type: "replace_direct_url", value: "https://tracker.example/c/loop" },
          },
        ),
      ).toMatchObject({ state: "unavailable", reason: "invalid-replacement-url" });
      expect(await flow()).toMatchObject({ direct_url: "https://old.example/", runtime_revision: "edit-1" });
      expect(put).not.toHaveBeenCalled();
    },
  );

  it("refuses to convert a Landing/Offer schema into Direct URL implicitly", async () => {
    await DB.prepare("UPDATE flows SET direct_url=NULL WHERE id=1").run();
    const current = await flow();
    expect(
      await applyMonitoringFlowAction(env(), {
        ...input(),
        expectedRuntimeRevision: current.runtime_revision,
        action: { type: "replace_direct_url", value: "https://new.example/" },
      }),
    ).toMatchObject({ state: "conflict" });
    expect(await flow()).toMatchObject({ direct_url: null });
  });

  it.each(["UPDATE flows SET archived_at='2026-11-10' WHERE id=1", "UPDATE flows SET monitoring=0 WHERE id=1"])(
    "does not mutate an unavailable Flow: %s",
    async (sql) => {
      await DB.prepare(sql).run();
      const current = await flow();
      expect(
        await applyMonitoringFlowAction(env(), { ...input(), expectedRuntimeRevision: current.runtime_revision }),
      ).toMatchObject({ state: "conflict" });
      expect(put).not.toHaveBeenCalled();
    },
  );

  it("checks task state, revision and lease in the same transaction as the Flow CAS", async () => {
    const task = await leasedTask();
    const batch = DB.batch.bind(DB);
    DB.batch = async (statements: unknown[]) => {
      await DB.prepare("UPDATE monitoring_tasks SET state='paused' WHERE id=1").run();
      return batch(statements);
    };
    expect(await applyMonitoringFlowAction(env(), task)).toMatchObject({ state: "conflict" });
    expect(await flow()).toMatchObject({ state: "active", runtime_revision: "edit-1" });
  });

  it("refuses expired leases and incomplete task guards", async () => {
    const task = await leasedTask();
    await DB.prepare("UPDATE monitoring_tasks SET lease_until='2000-01-01T00:00:00.000Z' WHERE id=1").run();
    expect(await applyMonitoringFlowAction(env(), task)).toMatchObject({ state: "conflict" });
    expect(await applyMonitoringFlowAction(env(), { ...input(), taskId: 1 })).toMatchObject({ state: "unavailable" });
  });

  it("recognizes replay of a committed task lease without applying the action again", async () => {
    const task = await leasedTask();
    expect(await applyMonitoringFlowAction(env(), task)).toMatchObject({ state: "applied" });
    const saved = await flow();
    expect(await applyMonitoringFlowAction(env(), task)).toMatchObject({ state: "applied" });
    expect((await flow()).runtime_revision).toBe(saved.runtime_revision);
    expect(put).toHaveBeenCalledTimes(1);
    expect(
      await applyMonitoringFlowAction(env(), {
        ...task,
        action: { type: "replace_direct_url", value: "https://other.example/" },
      }),
    ).toMatchObject({ state: "conflict" });
  });

  it("recovers a committed write receipt after the D1 response is lost", async () => {
    const task = await leasedTask();
    const batch = DB.batch.bind(DB);
    DB.batch = async (statements: unknown[]) => {
      await batch(statements);
      throw new Error("transport failed after commit");
    };
    expect(await applyMonitoringFlowAction(env(), task)).toMatchObject({ state: "applied" });
    expect(await flow()).toMatchObject({ state: "inactive" });
  });

  it("reports unknown results without blindly retrying a mutation", async () => {
    const batch = vi.fn().mockRejectedValue(new Error("credentials must not escape"));
    DB.batch = batch;
    const result = await applyMonitoringFlowAction(env(), input());
    expect(result).toMatchObject({ state: "unavailable", reason: "mutation-result-unknown" });
    expect(JSON.stringify(result)).not.toContain("credentials");
    expect(batch).toHaveBeenCalledTimes(1);
  });

  it("rolls back the Flow when durable publication recording fails", async () => {
    DB.exec(
      "CREATE TRIGGER reject_mutation BEFORE INSERT ON flow_runtime_mutations BEGIN SELECT RAISE(ABORT,'receipt unavailable'); END;",
    );
    expect(await applyMonitoringFlowAction(env(), input())).toMatchObject({ state: "unavailable" });
    expect(await flow()).toMatchObject({ state: "active", runtime_revision: "edit-1" });
    expect(put).not.toHaveBeenCalled();
  });

  it("retains a durable pending publication when KV is unavailable, then drains it", async () => {
    put.mockRejectedValueOnce(new Error("KV unavailable"));
    expect(await applyMonitoringFlowAction(env(), input())).toMatchObject({
      state: "applied",
      publicationState: "pending",
      reason: "cache-publication-pending",
    });
    expect(await flow()).toMatchObject({ state: "inactive" });
    expect(await drainFlowRuntimePublications(env())).toMatchObject({ attempted: 1, published: 1 });
    expect(await DB.prepare("SELECT publication_state FROM flow_runtime_mutations").first()).toEqual({
      publication_state: "published",
    });
  });

  it("keeps publication pending if a newer edit lands while the old snapshot is written", async () => {
    put.mockImplementationOnce(async () => {
      await DB.prepare("UPDATE flows SET name='Newer' WHERE id=1").run();
    });
    expect(await applyMonitoringFlowAction(env(), input())).toMatchObject({
      state: "applied",
      publicationState: "pending",
    });
    expect(await drainFlowRuntimePublications(env())).toMatchObject({ published: 1 });
    expect(put.mock.calls.at(-1)?.[1]).toContain('"state":"inactive"');
  });

  it("retains pending work when the KV binding is absent", async () => {
    expect(await applyMonitoringFlowAction({ DB } as any, input())).toMatchObject({
      state: "applied",
      publicationState: "pending",
    });
    expect(await drainFlowRuntimePublications({ DB } as any)).toMatchObject({ attempted: 0, published: 0 });
  });

  it("bounds drain work and serializes concurrent publishers for a Campaign", async () => {
    put.mockRejectedValueOnce(new Error("offline"));
    await applyMonitoringFlowAction(env(), input());
    let release!: () => void;
    let ready!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      ready = resolve;
    });
    put.mockImplementationOnce(async () => {
      ready();
      await held;
    });
    const first = drainFlowRuntimePublications(env(), { limit: 1 });
    await started;
    try {
      expect(await drainFlowRuntimePublications(env(), { limit: 1 })).toMatchObject({ published: 0 });
    } finally {
      release();
      await first;
    }
    expect(await drainFlowRuntimePublications(env(), { limit: 0 })).toMatchObject({ attempted: 0 });
  });

  it.each([false, true])(
    "requeues a late expired publisher even when the replacement acknowledgement is delayed: %s",
    async (delayAcknowledgement) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-11-10T01:00:00Z"));
      let release!: () => void;
      let ready!: () => void;
      const parked = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let releaseAck!: () => void;
      let ackReady!: () => void;
      const ackHeld = new Promise<void>((resolve) => {
        releaseAck = resolve;
      });
      const ackParked = new Promise<void>((resolve) => {
        ackReady = resolve;
      });
      let snapshot = "";
      put.mockImplementationOnce(async (_key: string, value: string) => {
        ready();
        await held;
        snapshot = value;
      });
      put.mockImplementation(async (_key: string, value: string) => {
        snapshot = value;
      });
      const first = applyMonitoringFlowAction(env(), input());
      let second: ReturnType<typeof drainFlowRuntimePublications> | undefined;
      try {
        await parked;
        await DB.prepare("UPDATE flows SET direct_url='https://newer.example/' WHERE id=1").run();
        vi.setSystemTime(new Date("2026-11-10T01:01:01Z"));
        if (delayAcknowledgement) {
          const prepare = DB.prepare.bind(DB);
          DB.prepare = (sql: string) => {
            const statement = prepare(sql);
            if (sql.includes("SET publication_state = 'published', published_at")) {
              const bind = statement.bind.bind(statement);
              statement.bind = (...params: unknown[]) => {
                const bound = bind(...params);
                const run = bound.run.bind(bound);
                bound.run = async () => {
                  ackReady();
                  await ackHeld;
                  return run();
                };
                return bound;
              };
            }
            return statement;
          };
        }
        second = drainFlowRuntimePublications(env());
        if (delayAcknowledgement) await ackParked;
        else expect(await second).toMatchObject({ published: 1 });
        expect(snapshot).toContain("https://newer.example/");
        release();
        await first;
        releaseAck();
        await second;
        expect(snapshot).toContain("https://old.example/");
        expect(
          await DB.prepare(
            "SELECT COUNT(*) AS n FROM flow_runtime_mutations WHERE publication_state='pending'",
          ).first(),
        ).toEqual({ n: 1 });
        expect(await drainFlowRuntimePublications(env())).toMatchObject({ published: 1 });
        expect(snapshot).toContain("https://newer.example/");
      } finally {
        release();
        releaseAck();
        await first;
        await second;
        vi.useRealTimers();
      }
    },
  );
});
