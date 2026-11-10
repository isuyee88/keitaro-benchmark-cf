import { beforeEach, describe, expect, it, vi } from "vitest";

import { apiFetch } from "./api";
import { listAllEntities } from "./entities";

vi.mock("./api", () => ({ apiFetch: vi.fn() }));

describe("complete entity option lists", () => {
  beforeEach(() => vi.resetAllMocks());

  it("keeps campaign scope on every page and reaches records beyond 250", async () => {
    const rows = Array.from({ length: 251 }, (_, i) => ({ id: String(i + 1), name: `Flow ${i + 1}` }));
    vi.mocked(apiFetch).mockImplementation(async (path) => {
      const qs = new URL(String(path), "https://example.test").searchParams;
      expect(qs.get("campaign_id")).toBe("c1");
      const offset = Number(qs.get("offset"));
      return { ok: true, total: 251, rows: rows.slice(offset, offset + Number(qs.get("limit"))) };
    });
    expect(await listAllEntities("flows", { campaignId: "c1" })).toEqual(rows);
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it("does not return a partial catalog when a later page fails", async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      total: 251,
      rows: Array.from({ length: 250 }, (_, i) => ({ id: String(i) })),
    });
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error("catalog unavailable"));
    await expect(listAllEntities("offers")).rejects.toThrow("catalog unavailable");
  });

  it("rejects an incomplete response instead of looping or presenting partial options", async () => {
    vi.mocked(apiFetch).mockResolvedValue({ total: 2, rows: [] });
    await expect(listAllEntities("offers")).rejects.toThrow(/incomplete/i);
  });

  it("supports an empty catalog and legacy responses without a total", async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({ total: 0, rows: [] });
    expect(await listAllEntities("offers")).toEqual([]);
    vi.mocked(apiFetch).mockResolvedValueOnce({ rows: [{ id: "1", name: "Offer" }] });
    expect(await listAllEntities("offers")).toEqual([{ id: "1", name: "Offer" }]);
  });
});

it("rejects exports above the explicit cap before returning any rows", async () => {
  vi.mocked(apiFetch).mockResolvedValue({ total: 5001, rows: [{ id: "1" }] });
  await expect(listAllEntities("offers", {}, { maxRows: 5000 })).rejects.toThrow(/5000/);
});

it("forwards the query cancellation signal through catalog requests", async () => {
  const controller = new AbortController();
  vi.mocked(apiFetch).mockResolvedValue({ total: 0, rows: [] });
  await listAllEntities("offers", { signal: controller.signal });
  expect(apiFetch).toHaveBeenLastCalledWith(expect.any(String), { signal: controller.signal });
});
