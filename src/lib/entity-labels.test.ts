import { describe, expect, it, vi } from "vitest";

import { loadEntityLabels, rowEntityLabels } from "./entity-labels";

function fakeDb(rows: Record<string, Array<{ id: unknown; name: unknown }>>) {
  const queries: Array<{ sql: string; bindings: unknown[] }> = [];
  const db = {
    prepare(sql: string) {
      const entry = { sql, bindings: [] as unknown[] };
      queries.push(entry);
      return {
        bind(...bindings: unknown[]) {
          entry.bindings = bindings;
          return { all: async () => ({ results: rows[entry.sql] ?? [] }) };
        },
      };
    },
  };
  return { db: db as unknown as D1Database, queries };
}

describe("entity labels", () => {
  it("queries each referenced table once and drops empty names", async () => {
    const { db, queries } = fakeDb({
      "SELECT id, name FROM campaigns WHERE id IN (?)": [{ id: 1, name: "C" }],
      "SELECT id, name FROM offers WHERE id IN (?)": [{ id: 2, name: "" }],
    });
    const labels = await loadEntityLabels(db, { campaigns: ["1", "1", ""], offers: ["2"] });
    expect(labels).toEqual({ campaigns: { "1": "C" } });
    expect(queries).toHaveLength(2);
  });

  it("skips tables without ids and stays within D1's bound-parameter limit", async () => {
    const { db, queries } = fakeDb({});
    const ids = Array.from({ length: 201 }, (_, i) => String(i + 1));
    await loadEntityLabels(db, { flows: ids });
    expect(queries).toHaveLength(3);
    expect(queries.map((query) => query.bindings.length)).toEqual([99, 99, 3]);
    for (const query of queries) expect(query.bindings.length).toBeLessThanOrEqual(100);
  });

  it("keeps other tables when one table query fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const db = {
        prepare: (sql: string) => {
          if (sql.includes("FROM offers")) throw new Error("database unavailable");
          return {
            bind: () => ({ all: async () => ({ results: [{ id: "1", name: "Camp One" }] }) }),
          };
        },
      };
      const labels = await loadEntityLabels(db as unknown as D1Database, {
        campaigns: ["1"],
        offers: ["2"],
      });
      expect(labels).toEqual({ campaigns: { "1": "Camp One" } });
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ event: "entity_labels_unavailable", table: "offers" }),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("maps row ids to names", () => {
    expect(
      rowEntityLabels(
        { campaigns: { "1": "C" }, offers: { "2": "O" }, flows: { "3": "F" }, landings: {}, sources: {} },
        { campaignId: "1", offerId: "2", flowId: "3", landingId: null, sourceId: "" },
      ),
    ).toEqual({ campaign: "C", offer: "O", flow: "F", landing: undefined, source: undefined });
  });
});
