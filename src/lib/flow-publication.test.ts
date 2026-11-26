import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { adminRequest } from "./testing/admin-request";
import { drainCampaignFlowPublications, syncCampaignFlows } from "./flow-config";
import { applyMonitoringFlowAction, drainFlowRuntimePublications } from "./flow-runtime-mutation";

describe("durable publication shared by admin and Monitoring", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let snapshot: string | null;
  let put: ReturnType<typeof vi.fn>;
  let remove: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    DB = await createTestD1();
    snapshot = null;
    put = vi.fn(async (_key: string, value: string) => {
      if (_key === "flows:1") snapshot = value;
    });
    remove = vi.fn(async (key: string) => {
      if (key === "flows:1") snapshot = null;
    });
    await DB.prepare("INSERT INTO campaigns (id,name) VALUES (1,'Campaign')").run();
    await DB.prepare(
      "INSERT INTO flows (id,campaign_id,name,monitoring,direct_url,runtime_revision) VALUES (1,'1','Original',1,'https://old.example/','edit-1')",
    ).run();
  });
  afterEach(() => {
    DB.close();
    vi.useRealTimers();
  });
  const kv = () => ({ put, delete: remove }) as unknown as KVNamespace;
  const env = () => ({ DB, DOMAIN_CONFIG_CACHE: kv() });
  function holdNextWrite() {
    let release!: () => void;
    let ready!: () => void;
    const parked = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    put.mockImplementationOnce(async (_key: string, value: string) => {
      ready();
      await held;
      snapshot = value;
    });
    return { parked, release };
  }

  it("publishes per-campaign association overrides for a shared flow", async () => {
    await DB.prepare("INSERT INTO campaigns (id,name) VALUES (2,'Campaign 2')").run();
    await DB.prepare(
      "INSERT INTO flows (id,campaign_id,name,weight,position,is_default,state,runtime_revision) VALUES (2,NULL,'Shared',100,0,0,'active','rev-1')",
    ).run();
    await DB.prepare(
      `INSERT INTO campaign_flows (campaign_id,flow_id,weight,position,is_default,state,collect_clicks)
       VALUES ('1',2,10,0,0,'active',1),('2',2,90,0,2,'active',0)`,
    ).run();
    const written = new Map<string, string>();
    const sharedKv = {
      put: async (key: string, value: string) => {
        written.set(key, value);
      },
      delete: async () => undefined,
    } as unknown as KVNamespace;
    await syncCampaignFlows(sharedKv, DB, "1");
    await syncCampaignFlows(sharedKv, DB, "2");
    const one = JSON.parse(written.get("flows:1")!).find((flow: any) => flow.flowId === "2");
    const two = JSON.parse(written.get("flows:2")!).find((flow: any) => flow.flowId === "2");
    expect(one).toMatchObject({ campaignId: "1", weight: 10, isDefault: 0, collectClicks: true });
    expect(two).toMatchObject({ campaignId: "2", weight: 90, isDefault: 2, collectClicks: false });
    expect(JSON.parse(written.get("flows:1")!).some((flow: any) => flow.flowId === "1")).toBe(true);
  });

  it("repairs an older admin snapshot arriving after Monitoring disables the Flow", async () => {
    const { parked, release } = holdNextWrite();
    const admin = syncCampaignFlows(kv(), DB, "1");
    await parked;
    try {
      expect(
        await applyMonitoringFlowAction(env(), {
          flowId: 1,
          expectedRuntimeRevision: "edit-1",
          action: { type: "disable_flow" },
        }),
      ).toMatchObject({ state: "applied" });
    } finally {
      release();
      await admin;
    }
    await drainFlowRuntimePublications(env());
    expect(snapshot).toContain('"state":"inactive"');
    expect(await DB.prepare("SELECT state FROM flows WHERE id=1").first()).toEqual({ state: "inactive" });
  });

  it("repairs concurrent ordinary admin publications without a Monitoring receipt", async () => {
    const { parked, release } = holdNextWrite();
    const first = syncCampaignFlows(kv(), DB, "1");
    await parked;
    try {
      await DB.prepare("UPDATE flows SET name='Winner', direct_url='https://newer.example/' WHERE id=1").run();
      await syncCampaignFlows(kv(), DB, "1");
    } finally {
      release();
      await first;
    }
    await drainFlowRuntimePublications(env());
    expect(snapshot).toContain("https://newer.example/");
    expect((await DB.prepare("SELECT * FROM flow_runtime_mutations").all()).results).toEqual([]);
  });

  it("repairs a Monitoring snapshot delayed behind a newer admin edit", async () => {
    const { parked, release } = holdNextWrite();
    const monitor = applyMonitoringFlowAction(env(), {
      flowId: 1,
      expectedRuntimeRevision: "edit-1",
      action: { type: "disable_flow" },
    });
    await parked;
    try {
      await DB.prepare("UPDATE flows SET direct_url='https://newer.example/' WHERE id=1").run();
      await syncCampaignFlows(kv(), DB, "1");
    } finally {
      release();
      await monitor;
    }
    await drainFlowRuntimePublications(env());
    expect(snapshot).toContain("https://newer.example/");
  });

  it("retains ordinary admin KV failures for the existing Cron to repair", async () => {
    put.mockRejectedValueOnce(new Error("KV offline"));
    await expect(syncCampaignFlows(kv(), DB, "1")).rejects.toThrow("KV offline");
    await drainFlowRuntimePublications(env());
    expect(snapshot).toContain("https://old.example/");
  });

  it("publishes the empty archived Campaign after a stale active snapshot returns", async () => {
    const { parked, release } = holdNextWrite();
    const first = syncCampaignFlows(kv(), DB, "1");
    await parked;
    try {
      await DB.prepare("UPDATE flows SET archived_at='2026-11-10' WHERE id=1").run();
      await syncCampaignFlows(kv(), DB, "1");
    } finally {
      release();
      await first;
    }
    await drainFlowRuntimePublications(env());
    expect(snapshot).toBeNull();
    expect(remove).toHaveBeenCalledWith("flows:1");
  });

  it("repairs a Campaign archive delete arriving after the Campaign was restored", async () => {
    await syncCampaignFlows(kv(), DB, "1");
    let release!: () => void;
    let ready!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const parked = new Promise<void>((resolve) => {
      ready = resolve;
    });
    remove.mockImplementationOnce(async (key: string) => {
      ready();
      await held;
      if (key === "flows:1") snapshot = null;
    });
    const archive = adminRequest("/api/admin/campaigns/1", { method: "DELETE" }, env());
    await parked;
    try {
      expect((await adminRequest("/api/admin/archive/campaigns/1/restore", { method: "POST" }, env())).status).toBe(
        200,
      );
    } finally {
      release();
      expect((await archive).status).toBe(200);
    }
    await drainFlowRuntimePublications(env());
    expect(snapshot).toContain("https://old.example/");
    expect(await DB.prepare("SELECT archived_at FROM campaigns WHERE id=1").first()).toEqual({ archived_at: null });
  });

  it("does not resurrect an active Flow snapshot after Campaign archival", async () => {
    const { parked, release } = holdNextWrite();
    const first = syncCampaignFlows(kv(), DB, "1");
    await parked;
    try {
      expect((await adminRequest("/api/admin/campaigns/1", { method: "DELETE" }, env())).status).toBe(200);
    } finally {
      release();
      await first;
    }
    await drainFlowRuntimePublications(env());
    expect(snapshot).toBeNull();
    expect(await syncCampaignFlows(kv(), DB, "1")).toBe(true);
    expect(snapshot).toBeNull();
  });

  it("retains Campaign deletion as a queued empty snapshot even if cleanup is interrupted", async () => {
    await syncCampaignFlows(kv(), DB, "1");
    await DB.prepare("DELETE FROM campaigns WHERE id=1").run();
    await drainFlowRuntimePublications(env());
    expect(snapshot).toBeNull();
    await syncCampaignFlows(kv(), DB, "1");
    expect(snapshot).toBeNull();
  });

  it.each([false, true])(
    "retains repair after lease expiry even with a delayed newer acknowledgement: %s",
    async (delayAck) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-11-10T02:00:00Z"));
      const { parked, release } = holdNextWrite();
      const first = syncCampaignFlows(kv(), DB, "1");
      let releaseAck!: () => void;
      let ackReady!: () => void;
      const ackHeld = new Promise<void>((resolve) => {
        releaseAck = resolve;
      });
      const ackParked = new Promise<void>((resolve) => {
        ackReady = resolve;
      });
      let second: Promise<boolean> | undefined;
      try {
        await parked;
        await DB.prepare("UPDATE flows SET direct_url='https://newer.example/' WHERE id=1").run();
        vi.setSystemTime(new Date("2026-11-10T02:01:01Z"));
        if (delayAck) {
          const prepare = DB.prepare.bind(DB);
          let intercepted = false;
          DB.prepare = (sql: string) => {
            const statement = prepare(sql);
            if (!sql.includes("SET published_generation =") || intercepted) return statement;
            const bind = statement.bind.bind(statement);
            statement.bind = (...params: unknown[]) => {
              const bound = bind(...params);
              const run = bound.run.bind(bound);
              bound.run = async () => {
                intercepted = true;
                ackReady();
                await ackHeld;
                return run();
              };
              return bound;
            };
            return statement;
          };
        }
        second = syncCampaignFlows(kv(), DB, "1");
        if (delayAck) await ackParked;
        else expect(await second).toBe(true);
        expect(snapshot).toContain("https://newer.example/");
        release();
        expect(await first).toBe(false);
        expect(snapshot).toContain("https://old.example/");
        releaseAck();
        if (delayAck) expect(await second).toBe(false);
        expect(await drainCampaignFlowPublications(kv(), DB)).toEqual({ attempted: 1, published: 1 });
        expect(snapshot).toContain("https://newer.example/");
      } finally {
        release();
        releaseAck();
        await first;
        await second;
      }
    },
  );

  it("drains D1 edits interrupted before cache sync, including child edits and Campaign moves", async () => {
    await syncCampaignFlows(kv(), DB, "1");
    await DB.prepare("UPDATE flows SET direct_url='https://committed.example/' WHERE id=1").run();
    expect(await drainCampaignFlowPublications(kv(), DB)).toEqual({ attempted: 1, published: 1 });
    expect(snapshot).toContain("https://committed.example/");
    await DB.prepare("INSERT INTO flow_schema_rows (flow_id,weight) VALUES (1,50)").run();
    await drainCampaignFlowPublications(kv(), DB);
    expect(snapshot).toContain('"weight":50');
    await DB.prepare("UPDATE flow_schema_rows SET weight=75 WHERE flow_id=1").run();
    await drainCampaignFlowPublications(kv(), DB);
    expect(snapshot).toContain('"weight":75');
    await DB.prepare("DELETE FROM flow_schema_rows WHERE flow_id=1").run();
    await drainCampaignFlowPublications(kv(), DB);
    expect(snapshot).not.toContain('"rows"');
    await DB.prepare("INSERT INTO campaigns (id,name) VALUES (2,'Destination')").run();
    await DB.prepare("UPDATE flows SET campaign_id='2' WHERE id=1").run();
    await drainCampaignFlowPublications(kv(), DB);
    expect(snapshot).toBeNull();
    expect(put).toHaveBeenCalledWith("flows:2", expect.stringContaining("https://committed.example/"));
    await DB.prepare("DELETE FROM flows WHERE id=1").run();
    await drainCampaignFlowPublications(kv(), DB);
    expect(remove).toHaveBeenCalledWith("flows:2");
  });

  it("makes a newly recreated Campaign publishable after the old ID was removed", async () => {
    await DB.prepare("DELETE FROM campaigns WHERE id=1").run();
    await drainCampaignFlowPublications(kv(), DB);
    expect(snapshot).toBeNull();
    await DB.prepare("INSERT INTO campaigns (id,name) VALUES (1,'Recreated')").run();
    await drainCampaignFlowPublications(kv(), DB);
    expect(snapshot).toContain("https://old.example/");
  });

  it("bounds batches and isolates one failed Campaign from the next", async () => {
    await DB.prepare("INSERT INTO campaigns (id,name) VALUES (2,'Second')").run();
    put.mockRejectedValueOnce(new Error("KV offline"));
    expect(await drainCampaignFlowPublications(kv(), DB, { limit: 1 })).toEqual({ attempted: 1, published: 0 });
    expect(await drainCampaignFlowPublications(kv(), DB)).toEqual({ attempted: 2, published: 2 });
    for (const limit of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(await drainCampaignFlowPublications(kv(), DB, { limit })).toEqual({ attempted: 0, published: 0 });
    expect(await drainCampaignFlowPublications(undefined, DB)).toEqual({ attempted: 0, published: 0 });
    expect(await syncCampaignFlows(undefined, DB, "1")).toBe(false);
    expect(await syncCampaignFlows(kv(), undefined, "1")).toBe(false);
    expect(await syncCampaignFlows(kv(), DB, "")).toBe(false);
  });

  it("keeps a successful publication acknowledged if lease release bookkeeping fails", async () => {
    const prepare = DB.prepare.bind(DB);
    DB.prepare = (sql: string) => {
      if (sql.startsWith("UPDATE flow_campaign_publications SET lease_token = NULL"))
        throw new Error("release offline");
      return prepare(sql);
    };
    expect(await syncCampaignFlows(kv(), DB, "1")).toBe(true);
    expect(snapshot).toContain("https://old.example/");
    expect(await drainCampaignFlowPublications(kv(), DB)).toEqual({ attempted: 0, published: 0 });
  });
});
