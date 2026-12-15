import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetchClicks: vi.fn(), fetchConversions: vi.fn() }));
vi.mock("./clicks", () => ({ fetchClicks: mocks.fetchClicks }));
vi.mock("./conversions", () => ({ fetchConversions: mocks.fetchConversions }));

import {
  LOG_EXPORT_MAX_ROWS,
  collectClicksForExport,
  collectConversionsForExport,
  serverClicksExportUrl,
} from "./log-export";
import { CSV_EXPORT_MAX_BYTES, csvExportNote, fitCsvToByteLimit } from "./csv";

const args = { sinceIso: "2026-11-01T00:00:00.000Z", untilIso: "2026-11-02T00:00:00.000Z" };
const clickRow = (id: string) => ({ clickId: id }) as never;
const conversionRow = (id: number) => ({ id }) as never;

beforeEach(() => {
  mocks.fetchClicks.mockReset();
  mocks.fetchConversions.mockReset();
});

describe("#494 collectClicksForExport", () => {
  it("chains the composite cursor until the server reports no next page", async () => {
    mocks.fetchClicks
      .mockResolvedValueOnce({
        rows: [clickRow("a"), clickRow("b")],
        nextBefore: "2026-11-01T10:00:00Z",
        nextBeforeId: "b",
      })
      .mockResolvedValueOnce({ rows: [clickRow("c")], nextBefore: null, nextBeforeId: null });

    const result = await collectClicksForExport({ ...args, filters: [] });

    expect(result).toEqual({ rows: [clickRow("a"), clickRow("b"), clickRow("c")], truncated: false });
    expect(mocks.fetchClicks).toHaveBeenCalledTimes(2);
    expect(mocks.fetchClicks.mock.calls[0][0]).toMatchObject({
      sinceIso: args.sinceIso,
      untilIso: args.untilIso,
      limit: 200,
      cursor: undefined,
    });
    expect(mocks.fetchClicks.mock.calls[1][0].cursor).toEqual({ before: "2026-11-01T10:00:00Z", beforeId: "b" });
  });

  it("stops at the row cap and reports the truncation", async () => {
    mocks.fetchClicks.mockResolvedValue({
      rows: Array.from({ length: 200 }, (_, i) => clickRow(`c${i}`)),
      nextBefore: "2026-11-01T10:00:00Z",
      nextBeforeId: "c199",
      hasMore: true,
    });

    const result = await collectClicksForExport(args);

    expect(result.rows).toHaveLength(LOG_EXPORT_MAX_ROWS);
    expect(result.truncated).toBe(true);
    expect(mocks.fetchClicks).toHaveBeenCalledTimes(LOG_EXPORT_MAX_ROWS / 200);
  });

  it("uses offset paging in sort mode instead of the cursor", async () => {
    mocks.fetchClicks
      .mockResolvedValueOnce({ rows: [clickRow("a"), clickRow("b")], nextBefore: null, hasMore: true })
      .mockResolvedValueOnce({ rows: [clickRow("c")], nextBefore: null, hasMore: false });

    const result = await collectClicksForExport({ ...args, sort: "clickId", order: "asc" });

    expect(result.rows).toHaveLength(3);
    expect(mocks.fetchClicks.mock.calls[0][0]).toMatchObject({ sort: "clickId", order: "asc", offset: 0 });
    expect(mocks.fetchClicks.mock.calls[1][0]).toMatchObject({ sort: "clickId", offset: 2 });
    expect(mocks.fetchClicks.mock.calls[1][0].cursor).toBeUndefined();
  });
});

describe("#494 collectConversionsForExport", () => {
  it("uses the displayed observation snapshot for every exported page", async () => {
    const contextSnapshotIso = "2026-11-01T11:00:00.000Z";
    mocks.fetchConversions
      .mockResolvedValueOnce({
        rows: [conversionRow(2)],
        nextBefore: "2026-11-01T10:00:00.000Z",
        nextBeforeId: 2,
        contextSnapshotIso: "2026-11-01T12:00:00.000Z",
      })
      .mockResolvedValueOnce({ rows: [conversionRow(1)], nextBefore: null });
    await collectConversionsForExport({ ...args, contextSnapshotIso });
    expect(mocks.fetchConversions.mock.calls.map(([query]) => query.contextSnapshotIso)).toEqual([
      contextSnapshotIso,
      contextSnapshotIso,
    ]);
  });
  it("keeps the first page snapshot for later pages", async () => {
    mocks.fetchConversions
      .mockResolvedValueOnce({
        rows: [conversionRow(3), conversionRow(2)],
        nextBefore: "2026-11-01T10:00:00.000Z",
        nextBeforeId: 2,
        contextSnapshotIso: "2026-11-01T12:00:00.000Z",
      })
      .mockResolvedValueOnce({ rows: [conversionRow(1)], nextBefore: null, nextBeforeId: null });

    const result = await collectConversionsForExport(args);

    expect(result).toEqual({ rows: [conversionRow(3), conversionRow(2), conversionRow(1)], truncated: false });
    expect(mocks.fetchConversions.mock.calls[1][0]).toMatchObject({
      cursor: { before: "2026-11-01T10:00:00.000Z", beforeId: 2 },
      contextSnapshotIso: "2026-11-01T12:00:00.000Z",
    });
  });

  it("advances by offset in sort mode and stops on a short page", async () => {
    mocks.fetchConversions
      .mockResolvedValueOnce({
        rows: Array.from({ length: 200 }, (_, i) => conversionRow(200 - i)),
        nextBefore: null,
      })
      .mockResolvedValueOnce({ rows: [conversionRow(0)], nextBefore: null });

    const result = await collectConversionsForExport({ ...args, sort: "revenue", order: "desc" });

    expect(result.rows).toHaveLength(201);
    expect(mocks.fetchConversions.mock.calls[1][0]).toMatchObject({ sort: "revenue", offset: 200 });
  });
});

describe("#1538 export carries the active search", () => {
  it("passes the search to every clicks export page", async () => {
    mocks.fetchClicks
      .mockResolvedValueOnce({
        rows: [clickRow("a"), clickRow("b")],
        nextBefore: "2026-11-01T10:00:00Z",
        nextBeforeId: "b",
      })
      .mockResolvedValueOnce({ rows: [clickRow("c")], nextBefore: null, nextBeforeId: null });

    await collectClicksForExport({ ...args, filters: [], idSearch: "tid-42" });

    expect(mocks.fetchClicks.mock.calls.map(([query]) => query.idSearch)).toEqual(["tid-42", "tid-42"]);
  });
  it("passes the search to every conversions export page", async () => {
    mocks.fetchConversions
      .mockResolvedValueOnce({
        rows: [conversionRow(2)],
        nextBefore: "2026-11-01T10:00:00.000Z",
        nextBeforeId: 2,
        contextSnapshotIso: "2026-11-01T12:00:00.000Z",
      })
      .mockResolvedValueOnce({ rows: [conversionRow(1)], nextBefore: null });

    await collectConversionsForExport({ ...args, filters: [], idSearch: "tid-42" });

    expect(mocks.fetchConversions.mock.calls.map(([query]) => query.idSearch)).toEqual(["tid-42", "tid-42"]);
  });
  it("keeps the search in the server-side export request", () => {
    const filters = [{ field: "country", operator: "EQUALS" as const, values: ["US"] }];
    const url = new URL(
      serverClicksExportUrl("csv", { ...args, filters, idSearch: "tid-42" }),
      "https://local.invalid",
    );
    expect(url.pathname).toBe("/api/admin/clicks/export");
    expect(url.searchParams.get("format")).toBe("csv");
    expect(url.searchParams.get("since_iso")).toBe(args.sinceIso);
    expect(url.searchParams.get("until_iso")).toBe(args.untilIso);
    expect(url.searchParams.get("q")).toBe("tid-42");
    expect(JSON.parse(url.searchParams.get("filters")!)).toEqual(filters);

    const html = new URL(serverClicksExportUrl("html", { ...args, idSearch: "tid-42" }), "https://local.invalid");
    expect(html.searchParams.get("format")).toBe("html");
    expect(new URL(serverClicksExportUrl("csv", args), "https://local.invalid").searchParams.has("q")).toBe(false);
  });
});

describe("exportNote", () => {
  it("states the exact count, and says so when the cap truncated the export", () => {
    expect(csvExportNote(2, false)).toBe("Exported 2 matching row(s).");
    expect(csvExportNote(LOG_EXPORT_MAX_ROWS, true)).toBe(
      "Exported 5,000 matching rows; an export limit was reached (5,000 rows or 2 MiB). Narrow the date range or filters for a smaller export.",
    );
  });
});

describe("#494 fitCsvToByteLimit", () => {
  const build = (rows: string[]) => ["id,value", ...rows].join("\r\n");

  it("keeps the whole result when it fits the server content limit", () => {
    const rows = ["a,1", "b,2"];
    expect(fitCsvToByteLimit(rows, build)).toEqual({ rows, csv: build(rows), trimmed: false });
  });

  it("trims to the longest prefix that fits and reports it", () => {
    // 每行 1000 字节；只允许 2500 字节时表头 + 2 行放得下，第 3 行放不下。
    const rows = Array.from({ length: 5 }, (_, i) => `${i},${"x".repeat(996)}`);
    const fitted = fitCsvToByteLimit(rows, build, 2500);
    expect(fitted.trimmed).toBe(true);
    expect(fitted.rows).toHaveLength(2);
    expect(fitted.csv).toBe(build(rows.slice(0, 2)));
    expect(new TextEncoder().encode(fitted.csv).byteLength).toBeLessThanOrEqual(2500);
  });

  it("defaults to the 2 MiB budget that /api/admin/exports enforces", () => {
    expect(CSV_EXPORT_MAX_BYTES).toBe(1_900_000);
  });

  it("includes the UTF-8 BOM when finding the longest complete prefix", () => {
    const rows = ["报告", "a"];
    const render = (items: string[]) => ["id", ...items].join("\r\n");
    const fitted = fitCsvToByteLimit(rows, render, 13);
    expect(fitted).toEqual({ rows: ["报告"], csv: "id\r\n报告", trimmed: true });
    expect(new TextEncoder().encode(`\uFEFF${fitted.csv}`).byteLength).toBe(13);
  });

  it("refuses an oversized header instead of returning a still-oversized empty export", () => {
    expect(() => fitCsvToByteLimit(["a"], () => "header too wide", 8)).toThrow(/header|limit/i);
  });
});
