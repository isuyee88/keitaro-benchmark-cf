import { afterEach, expect, it, vi } from "vitest";
import { ApiError, apiFetch } from "./api";
import {
  insertFavouriteFlow,
  listFavouriteFlows,
  favouriteInsertFailure,
  favouriteSchemaLabel,
} from "./flow-favourite-insert";

vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), apiFetch: vi.fn() }));
afterEach(() => vi.resetAllMocks());

it("queries the shared catalogue with an encoded search and caller cancellation", async () => {
  const signal = new AbortController().signal;
  const result = { ok: true, rows: [], total: 0, page: 2, page_size: 20 };
  vi.mocked(apiFetch).mockResolvedValue(result);
  await expect(listFavouriteFlows("A&B 🚀", 2, signal)).resolves.toEqual(result);
  expect(apiFetch).toHaveBeenCalledWith(
    "/api/admin/flows/favourites/catalog?q=A%26B+%F0%9F%9A%80&page=2&page_size=20",
    {
      signal,
    },
  );
});

it("sends only source and target identifiers once and returns the confirmed copy", async () => {
  const result = {
    ok: true,
    row: { id: "99", campaign_id: "2", name: "Favourite (copy)" },
    monitoring_tasks_copied: 2,
  };
  vi.mocked(apiFetch).mockResolvedValue(result);
  await expect(insertFavouriteFlow("12", "2")).resolves.toEqual(result);
  expect(apiFetch).toHaveBeenCalledTimes(1);
  expect(apiFetch).toHaveBeenCalledWith("/api/admin/flows/favourites/insert", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source_flow_id: "12", target_campaign_id: "2" }),
  });
});

it("keeps known rejections distinct from an unknown write result", () => {
  expect(favouriteInsertFailure(new ApiError("Source changed; select it again", 409))).toEqual({
    message: "Source changed; select it again",
    unknown: false,
  });
  for (const error of [
    new ApiError("Timeout", 0, "timeout"),
    new TypeError("Failed to fetch"),
    new ApiError("Insert failed", 500, "insert_outcome_unknown"),
  ]) {
    expect(favouriteInsertFailure(error)).toEqual({
      message:
        "The insert result is unknown. Check the Campaign flows for a copy, then reload this page before inserting again.",
      unknown: true,
    });
  }
});

it.each([
  null,
  { ok: true },
  { ok: true, row: { id: "2", campaign_id: "wrong", name: "Copy" }, monitoring_tasks_copied: 0 },
  { ok: true, row: { id: 2, campaign_id: "2", name: "Copy" }, monitoring_tasks_copied: 0 },
  { ok: true, row: { id: "invalid", campaign_id: "2", name: "Copy" }, monitoring_tasks_copied: 0 },
  { ok: true, row: { id: "2", campaign_id: "2", name: null }, monitoring_tasks_copied: 0 },
  { ok: true, row: { id: "2", campaign_id: "2", name: "Copy" }, monitoring_tasks_copied: 1.5 },
  { ok: true, row: { id: "2", campaign_id: "2", name: "Copy" }, monitoring_tasks_copied: -1 },
])("does not treat an unconfirmed response as safe to repeat: %j", async (response) => {
  vi.mocked(apiFetch).mockResolvedValue(response);
  await expect(insertFavouriteFlow("1", "2")).rejects.toMatchObject({ status: 0, code: "unknown_insert_result" });
  expect(apiFetch).toHaveBeenCalledTimes(1);
});

it("labels the actual schema mode without confusing delivery types and the pool layout", () => {
  expect(favouriteSchemaLabel("paired")).toBe("Paired rows");
  expect(favouriteSchemaLabel("independent")).toBe("Independent pools");
  expect(favouriteSchemaLabel("direct")).toBe("Direct URL");
  expect(favouriteSchemaLabel("action")).toBe("Action");
  expect(favouriteSchemaLabel("future")).toBe("future");
});
