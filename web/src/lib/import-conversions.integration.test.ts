import { afterEach, describe, expect, it, vi } from "vitest";

import { importConversions } from "../../../src/lib/import-conversions";
import { createTestD1 } from "../../../src/lib/testing/sqlite-d1";
import { errorsToCsv, importAll, toImportRows, validateRows } from "./import-conversions";

const makeRows = (count: number) =>
  toImportRows(
    Array.from({ length: count }, (_, i) => [`conversion-${i + 1}`, `click-${i + 1}`]),
    {
      conversionId: 0,
      clickId: 1,
    },
  );

describe("whole-file import validation against the real import service", () => {
  afterEach(() => vi.unstubAllGlobals());

  function bridge(db: Awaited<ReturnType<typeof createTestD1>>) {
    const sizes: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const { rows, dryRun } = JSON.parse(String(init.body));
        sizes.push(rows.length);
        const result = await importConversions(db, rows, dryRun);
        return Response.json({ ok: true, ...result });
      }),
    );
    return sizes;
  }

  it.each([
    [1, 200],
    [1, 201],
    [200, 201],
    [201, 401],
  ])("preserves duplicate rows %i/%i and exports the original row", async (first, duplicate) => {
    const db = await createTestD1();
    try {
      const sizes = bridge(db);
      const rows = makeRows(duplicate);
      rows[duplicate - 1] = { ...rows[duplicate - 1], conversionId: rows[first - 1].conversionId };
      const local = validateRows(rows);
      const result = await importAll(rows, true);
      expect(result).toMatchObject({ total: duplicate, valid: duplicate - 1, failed: 1, inserted: 0 });
      expect(result.errors).toEqual(local);
      expect(errorsToCsv(result.errors)).toContain(`\n${duplicate},conversion-${first},conversionId,`);
      expect(sizes.every((size) => size <= 200)).toBe(true);
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions").get()).toMatchObject({ n: 0 });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM postback_outbox").get()).toMatchObject({ n: 0 });
    } finally {
      db.close();
    }
  });

  it.each(["campaignId", "offerId", "flowId", "landingId", "sourceId"] as const)(
    "does not reserve a duplicate ID after invalid %s",
    async (field) => {
      const db = await createTestD1();
      try {
        bridge(db);
        const rows = makeRows(201);
        rows[0] = { ...rows[0], [field]: "x".repeat(129) };
        rows[200] = { ...rows[200], conversionId: rows[0].conversionId };
        expect(validateRows(rows)).toEqual([expect.objectContaining({ row: 1, field })]);
        const result = await importAll(rows, true);
        expect(result).toMatchObject({ total: 201, valid: 200, failed: 1 });
        expect(result.errors).toEqual(validateRows(rows));
      } finally {
        db.close();
      }
    },
  );

  it.each([200, 201, 401])("validates %i normal rows without writes", async (count) => {
    const db = await createTestD1();
    try {
      bridge(db);
      expect(await importAll(makeRows(count), true)).toMatchObject({ total: count, valid: count, failed: 0 });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions").get()).toMatchObject({ n: 0 });
    } finally {
      db.close();
    }
  });

  it("rejects an existing transaction ID attributed to a different click", async () => {
    const db = await createTestD1();
    try {
      bridge(db);
      const rows = makeRows(2);
      expect(await importAll([rows[0]], false)).toMatchObject({ inserted: 1, failed: 0 });
      expect(await importAll([{ ...rows[1], conversionId: rows[0].conversionId }], false)).toMatchObject({
        inserted: 0,
        skipped: 0,
        failed: 1,
      });
      expect(db.raw.prepare("SELECT click_id FROM conversions").get()).toMatchObject({ click_id: rows[0].clickId });
    } finally {
      db.close();
    }
  });

  it("keeps actual cross-chunk duplicates and existing IDs as skipped", async () => {
    const db = await createTestD1();
    try {
      bridge(db);
      const rows = makeRows(201);
      rows[200] = { ...rows[0] };
      expect(await importAll(rows, false)).toMatchObject({ inserted: 200, skipped: 1, failed: 0 });
      expect(await importAll(rows, false)).toMatchObject({ inserted: 0, skipped: 201, failed: 0 });
      expect(await importAll(makeRows(200), true)).toMatchObject({ valid: 200, skipped: 200, failed: 0 });
    } finally {
      db.close();
    }
  });
});
