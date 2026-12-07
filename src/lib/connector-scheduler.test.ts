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
});
