import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";

describe("Campaign binding generations and Flow edit concurrency", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  const put = vi.fn();
  beforeEach(async () => {
    DB = await createTestD1();
    put.mockClear();
  });
  afterEach(() => DB.close());
  const call = (method: string, path: string, body: unknown) =>
    adminRequest(
      path,
      {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      { DB, DOMAIN_CONFIG_CACHE: { put, delete: vi.fn() } },
    );

  it("preserves bindings for name/notes/group edits and rotates only changed binding rules", async () => {
    const initial = { name: "Campaign", bind_visitors: "s", cookies_ttl: 3600 };
    const created = await call("POST", "/api/admin/campaigns", initial);
    const { row } = (await created.json()) as { row: Record<string, unknown> };
    expect(typeof row.binding_generation).toBe("string");
    const generation = row.binding_generation;
    const metadata = await call("PUT", `/api/admin/campaigns/${row.id}`, {
      ...initial,
      name: "Renamed",
      notes: "metadata only",
      group_name: "Group",
    });
    expect(metadata.status).toBe(200);
    expect(await metadata.json()).toMatchObject({ row: { binding_generation: generation } });
    const updated = await call("PUT", `/api/admin/campaigns/${row.id}`, { ...initial, cookies_ttl: 7200 });
    const next = (await updated.json()) as { row: Record<string, unknown> };
    expect(typeof next.row.binding_generation).toBe("string");
    expect(next.row.binding_generation).not.toBe(generation);
    const campaignKey = `campaign:${row.id}`;
    const epochKey = `livecfg:v1:epoch:${row.id}`;
    expect(put.mock.calls.map(([key]) => key).sort()).toEqual([
      campaignKey,
      campaignKey,
      campaignKey,
      epochKey,
      epochKey,
      epochKey,
    ]);
    const snapshots = put.mock.calls.filter(([key]) => key === campaignKey).map(([, value]) => JSON.parse(value));
    const epochValues = put.mock.calls.filter(([key]) => key === epochKey).map(([, value]) => value);
    expect(epochValues.every((value) => typeof value === "string" && value.length > 0)).toBe(true);
    expect(new Set(epochValues).size).toBe(epochValues.length);
    expect(snapshots[0].bindingGeneration).toBe(generation);
    expect(snapshots[1].bindingGeneration).toBe(generation);
    expect(snapshots.at(-1).bindingGeneration).toBe(next.row.binding_generation);
  });

  it("rejects an in-flight non-Schema save after another writer changes the Flow", async () => {
    const created = await call("POST", "/api/admin/flows", { name: "Original", state: "inactive", weight: 100 });
    const { row } = (await created.json()) as { row: Record<string, unknown> };
    const batch = DB.batch.bind(DB);
    let release!: () => void;
    let ready!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const parked = new Promise<void>((resolve) => {
      ready = resolve;
    });
    let intercept = true;
    DB.batch = async (statements: { sql?: string }[]) => {
      if (intercept && statements.some((s) => s.sql?.startsWith("UPDATE flows"))) {
        intercept = false;
        ready();
        await blocked;
      }
      return batch(statements);
    };
    const stale = call("PUT", `/api/admin/flows/${row.id}`, { name: "Stale", weight: 30 });
    await parked;
    try {
      const winner = await call("PUT", `/api/admin/flows/${row.id}`, { name: "Winner", weight: 80 });
      expect(winner.status).toBe(200);
      const saved = (await winner.json()) as { row: Record<string, unknown> };
      expect(saved.row.schema_revision).toBe(row.schema_revision);
      expect(saved.row.runtime_revision).not.toBe(row.runtime_revision);
    } finally {
      release();
    }
    expect((await stale).status).toBe(409);
    expect(DB.raw.prepare("SELECT name,weight FROM flows WHERE id=?").get(row.id)).toEqual({
      name: "Winner",
      weight: 80,
    });
  });

  it("accepts current edit revisions, rejects stale revisions, and refuses client-generated creation revisions", async () => {
    const created = await call("POST", "/api/admin/flows", { name: "Original", state: "inactive" });
    const { row } = (await created.json()) as { row: Record<string, unknown> };
    expect(typeof row.runtime_revision).toBe("string");
    const update = await call("PUT", `/api/admin/flows/${row.id}`, {
      name: "Renamed",
      runtime_revision: row.runtime_revision,
    });
    expect(update.status).toBe(200);
    expect(
      (await call("PUT", `/api/admin/flows/${row.id}`, { name: "Stale", runtime_revision: row.runtime_revision }))
        .status,
    ).toBe(409);
    expect(
      (await call("POST", "/api/admin/flows", { name: "Forged", runtime_revision: "chosen-by-client" })).status,
    ).toBe(400);
  });
});
