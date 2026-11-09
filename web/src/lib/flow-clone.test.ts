import { afterEach, expect, it, vi } from "vitest";
import { createEntity, getEntity } from "./entities";
import { cloneFlow } from "./flow-clone";

vi.mock("./entities", () => ({ getEntity: vi.fn(), createEntity: vi.fn() }));
afterEach(() => vi.resetAllMocks());

it("copies fresh writable values and child rows without mutating the source", async () => {
  const detail = Object.freeze({
    id: "f1",
    created_at: "old",
    updated_at: "old",
    archived_at: null,
    name: "Flow",
    campaign_id: "c1",
    is_default: 2,
    direct_url: null,
    schema_rows: Object.freeze([
      Object.freeze({ id: "child", flow_id: "f1", landing_id: null, offer_id: "o1", weight: 25, position: 0 }),
    ]),
  });
  vi.mocked(getEntity).mockResolvedValue(detail);
  await cloneFlow("f1");
  expect(getEntity).toHaveBeenCalledWith("flows", "f1");
  expect(createEntity).toHaveBeenCalledWith("flows", {
    name: "Flow (copy)",
    campaign_id: "c1",
    is_default: 0,
    direct_url: null,
    rows: [{ landing_id: null, offer_id: "o1", weight: 25, position: 0 }],
  });
  expect(detail.is_default).toBe(2);
});

it("preserves direct URL flows with explicitly empty child rows", async () => {
  vi.mocked(getEntity).mockResolvedValue({
    id: "f1",
    created_at: "",
    updated_at: "",
    name: "Direct",
    direct_url: "https://example.test",
    schema_rows: [],
  });
  await cloneFlow("f1");
  expect(createEntity).toHaveBeenCalledWith("flows", {
    name: "Direct (copy)",
    direct_url: "https://example.test",
    is_default: 0,
    rows: [],
  });
});

it("does not create a copy when a complete schema cannot be read", async () => {
  vi.mocked(getEntity).mockRejectedValueOnce(new Error("read failed"));
  await expect(cloneFlow("f1")).rejects.toThrow("read failed");
  vi.mocked(getEntity).mockResolvedValue({ id: "f1", created_at: "", updated_at: "" });
  await expect(cloneFlow("f1")).rejects.toThrow("Flow schema unavailable");
  expect(createEntity).not.toHaveBeenCalled();
});

it.each([
  { direct_url: "https://example.test", action_type: "show_text", schema_rows: [] },
  { direct_url: "https://example.test", schema_rows: [{ weight: 100 }] },
  { action_type: "show_text", schema_rows: [{ weight: 100 }] },
])("requires repair before cloning conflicting targets %j", async (target) => {
  vi.mocked(getEntity).mockResolvedValue({ id: "f1", name: "Legacy", created_at: "", updated_at: "", ...target });
  await expect(cloneFlow("f1")).rejects.toThrow("repair");
  expect(createEntity).not.toHaveBeenCalled();
});
