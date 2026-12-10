import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { signJwt } from "./jwt";
import { createTestD1 } from "./testing/sqlite-d1";
import { listSyncJobs } from "./sync-jobs";
import { isConnectorJobDue, parseScheduleIntervalMs, runDueConnectorSyncs } from "./connector-scheduler";
import { readSourceConnectorConfig } from "../modules/sources/connector/registry";

const SECRET = "connector-scheduler-test-secret-0123456789abcdef";

function memKv() {
  const map = new Map<string, string>();
  return {
    get: vi.fn(async (k: string) => map.get(k) ?? null),
    put: vi.fn(async (k: string, v: string) => {
      map.set(k, v);
    }),
    delete: vi.fn(async (k: string) => {
      map.delete(k);
    }),
    map,
  };
}

describe("connector-scheduler (scheduled Source & Network auto-sync)", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;

  beforeEach(async () => {
    DB = await createTestD1();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    DB.close();
  });

  it("parses schedule intervals with safe bounds and checks due window", () => {
    expect(parseScheduleIntervalMs("15m")).toBe(15 * 60_000);
    expect(parseScheduleIntervalMs("5m")).toBe(15 * 60_000); // clamped to 15m min
    expect(parseScheduleIntervalMs("hourly")).toBe(60 * 60_000);
    expect(parseScheduleIntervalMs("daily")).toBe(24 * 60 * 60_000);

    const now = Date.parse("2026-12-07T12:00:00.000Z");
    expect(isConnectorJobDue({ enabled: false, schedule: "15m", lastRunAt: null }, now)).toBe(false);
    expect(isConnectorJobDue({ enabled: true, schedule: "15m", lastRunAt: null }, now)).toBe(true);
    expect(isConnectorJobDue({ enabled: true, schedule: "30m", lastRunAt: "2026-12-07T11:45:00.000Z" }, now)).toBe(
      false,
    );
    expect(isConnectorJobDue({ enabled: true, schedule: "30m", lastRunAt: "2026-12-07T11:29:00.000Z" }, now)).toBe(
      true,
    );
  });

  it("registers sync_job on PUT, runs due scheduled source cost sync using encrypted D1 token, and respects cooldown", async () => {
    await DB.prepare("INSERT INTO sources (id, name, status) VALUES (7, 'Trillion Live', 'active')").run();
    const kv = memKv();
    const env = {
      DB,
      DOMAIN_CONFIG_CACHE: kv,
      ADMIN_JWT_SECRET: SECRET,
      ENVIRONMENT: "test",
    } as never;
    const { token } = await signJwt("admin", SECRET);

    const putRes = await app.request(
      "/api/admin/sources/7/cost-connector",
      {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          kind: "trillion",
          apiToken: "tril_live_secret_9876",
          syncMode: "scheduled",
          syncIntervalMinutes: 30,
          updatePolicy: "upsert",
        }),
      },
      env,
    );
    expect(putRes.status).toBe(200);

    const jobs = await listSyncJobs(DB);
    expect(jobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "source_cost:7",
          kind: "source_cost",
          targetId: "7",
          schedule: "30m",
          enabled: true,
        }),
      ]),
    );

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(String(url)).toContain("trillion.com/api.html");
      expect((init?.headers as Record<string, string>)?.authorization).toBe("Bearer tril_live_secret_9876");
      return new Response(
        '<?xml version="1.0"?><results><result Campaign="camp-a" Keyword="kw1" Clicks="10" Cost="1.50"/></results>',
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const t1 = Date.now();
    const first = await runDueConnectorSyncs(env, t1);
    expect(first).toEqual({ attempted: 1, succeeded: 1, failed: 0, disabled: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const updatedCfg = await readSourceConnectorConfig(kv as never, "7");
    expect(updatedCfg?.lastSyncStatus).toBe("ok");
    expect(updatedCfg?.lastSyncSummary).toContain("$1.5");

    // 10 minutes later (< 30m interval) → skipped with 0 external fetches
    const second = await runDueConnectorSyncs(env, t1 + 10 * 60_000);
    expect(second).toEqual({ attempted: 0, succeeded: 0, failed: 0, disabled: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("auto-disables scheduled sync_job when target network is archived", async () => {
    await DB.prepare(
      "INSERT INTO networks (id, name, status, archived_at) VALUES (9, 'Old Net', 'active', '2026-12-07T00:00:00.000Z')",
    ).run();
    const kv = memKv();
    const env = { DB, DOMAIN_CONFIG_CACHE: kv, ADMIN_JWT_SECRET: SECRET, ENVIRONMENT: "test" } as never;
    const { token } = await signJwt("admin", SECRET);

    await app.request(
      "/api/admin/networks/9/connector",
      {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          kind: "generic_json",
          offersUrl: "https://net.example/offers.json",
          syncMode: "scheduled",
          syncIntervalMinutes: 60,
        }),
      },
      env,
    );

    const res = await runDueConnectorSyncs(env, Date.now());
    expect(res).toEqual({ attempted: 1, succeeded: 0, failed: 0, disabled: 1 });
    const job = (await listSyncJobs(DB)).find((j) => j.id === "network_offers:9");
    expect(job?.enabled).toBe(false);
    expect(job?.lastStatus).toBe("disabled");
  });

  it("rotates cursor across jobs and records timeout status so a slow job cannot starve others (P1-p)", async () => {
    await DB.prepare(
      "INSERT INTO networks (id, name, status) VALUES (1, 'Slow Net', 'active'), (2, 'Fast Net', 'active')",
    ).run();
    const kv = memKv();
    const env = { DB, DOMAIN_CONFIG_CACHE: kv, ADMIN_JWT_SECRET: SECRET, ENVIRONMENT: "test" } as never;
    const { token } = await signJwt("admin", SECRET);

    for (const id of ["1", "2"]) {
      await app.request(
        `/api/admin/networks/${id}/connector`,
        {
          method: "PUT",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({
            kind: "generic_csv",
            offersUrl: `https://net${id}.example/offers.csv`,
            syncMode: "scheduled",
            syncIntervalMinutes: 15,
          }),
        },
        env,
      );
    }

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("net1.example")) {
          return await new Promise<Response>((resolve) => {
            setTimeout(
              () => resolve(new Response("name,url,status\nSlow,https://s.example/,active", { status: 200 })),
              80,
            );
          });
        }
        return new Response("name,url,status\nFast,https://f.example/,active", { status: 200 });
      }),
    );

    const t1 = Date.now();
    // Tick 1: maxPerTick=1, jobTimeoutMs=20 -> Slow Net (job 1) times out and gets last_status='timeout'
    const first = await runDueConnectorSyncs(env, t1, { maxPerTick: 1, jobTimeoutMs: 20 });
    expect(first).toEqual({ attempted: 1, succeeded: 0, failed: 1, disabled: 0 });
    const job1AfterFirst = (await listSyncJobs(DB)).find((j) => j.id === "network_offers:1");
    expect(job1AfterFirst?.lastStatus).toBe("timeout");
    expect(job1AfterFirst?.lastRunAt).not.toBeNull();

    // Tick 2 (1s later): Fast Net (never ran) must run first instead of Slow Net starving the queue
    const second = await runDueConnectorSyncs(env, t1 + 1000, { maxPerTick: 1, jobTimeoutMs: 500 });
    expect(second).toEqual({ attempted: 1, succeeded: 1, failed: 0, disabled: 0 });
    const job2AfterSecond = (await listSyncJobs(DB)).find((j) => j.id === "network_offers:2");
    expect(job2AfterSecond?.lastStatus).toBe("ok");
  });

  it("paginates network_offers sync with cursor across ticks and uses D1 batch (P1-p)", async () => {
    await DB.prepare("INSERT INTO networks (id, name, status) VALUES (3, 'Big Net', 'active')").run();
    const kv = memKv();
    const env = { DB, DOMAIN_CONFIG_CACHE: kv, ADMIN_JWT_SECRET: SECRET, ENVIRONMENT: "test" } as never;
    const { token } = await signJwt("admin", SECRET);

    await app.request(
      "/api/admin/networks/3/connector",
      {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          kind: "generic_csv",
          offersUrl: "https://big.example/offers.csv",
          syncMode: "scheduled",
          syncIntervalMinutes: 15,
        }),
      },
      env,
    );

    const csv = [
      "name,url,status,payout",
      "Offer1,https://o1.example/,active,1.0",
      "Offer2,https://o2.example/,active,2.0",
      "Offer3,https://o3.example/,active,3.0",
    ].join("\n");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(csv, { status: 200 })),
    );

    const t1 = Date.now();
    // pageSize=2 -> first tick writes 2 offers and saves cursor="2"
    const r1 = await runDueConnectorSyncs(env, t1, { offerPageSize: 2 });
    expect(r1).toEqual({ attempted: 1, succeeded: 1, failed: 0, disabled: 0 });
    const jobAfter1 = (await listSyncJobs(DB)).find((j) => j.id === "network_offers:3");
    expect(jobAfter1?.cursor).toBe("2");
    const count1 = (await DB.prepare("SELECT COUNT(*) AS n FROM offers WHERE network_id = '3'").first()) as {
      n: number;
    };
    expect(count1.n).toBe(2);

    // Next tick (cursor="2" means continuation is immediately due even before 15m interval)
    const r2 = await runDueConnectorSyncs(env, t1 + 1000, { offerPageSize: 2 });
    expect(r2).toEqual({ attempted: 1, succeeded: 1, failed: 0, disabled: 0 });
    const jobAfter2 = (await listSyncJobs(DB)).find((j) => j.id === "network_offers:3");
    expect(jobAfter2?.cursor).toBeNull();
    const count2 = (await DB.prepare("SELECT COUNT(*) AS n FROM offers WHERE network_id = '3'").first()) as {
      n: number;
    };
    expect(count2.n).toBe(3);
  });
});
