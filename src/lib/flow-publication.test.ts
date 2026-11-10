import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { adminRequest } from "./testing/admin-request";
import { syncCampaignFlows } from "./flow-config";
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
});
