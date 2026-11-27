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
    state: "inactive",
    landing_offer_mode: "paired",
    landing_pool: [],
    offer_pool: [],
    name: "Flow (copy)",
    campaign_id: "c1",
    is_default: 0,
    direct_url: null,
    rows: [{ landing_id: null, offer_id: "o1", weight: 25, position: 0 }],
  });
  expect(detail.is_default).toBe(2);
});

it("targets the Campaign where the clone action was invoked", async () => {
  vi.mocked(getEntity).mockResolvedValue({
    id: "10",
    name: "Shared",
    campaign_id: "1",
    created_at: "",
    updated_at: "",
    schema_rows: [],
  });
  await cloneFlow("10", "2");
  expect(createEntity).toHaveBeenCalledWith("flows", expect.objectContaining({ campaign_id: "2", state: "inactive" }));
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
    state: "inactive",
    landing_offer_mode: "paired",
    landing_pool: [],
    offer_pool: [],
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

it("clones complete independent pools into an inactive Regular draft with a fresh server revision", async () => {
  vi.mocked(getEntity).mockResolvedValue({
    id: "f1",
    created_at: "",
    updated_at: "",
    name: "Independent",
    state: "inactive",
    is_default: 2,
    schema_revision: "source-revision",
    landing_offer_mode: "independent",
    schema_rows: [],
    landing_pool: [{ id: "row1", flow_id: "f1", landing_id: "l1", weight: 40, position: 1 }],
    offer_pool: [{ id: "row2", flow_id: "f1", offer_id: "o1", weight: 60, position: 0 }],
  });
  await cloneFlow("f1");
  const body = vi.mocked(createEntity).mock.calls[0][1];
  expect(body).toMatchObject({
    state: "inactive",
    is_default: 0,
    landing_offer_mode: "independent",
    rows: [],
    landing_pool: [{ landing_id: "l1", weight: 40, position: 1 }],
    offer_pool: [{ offer_id: "o1", weight: 60, position: 0 }],
  });
  expect(body).not.toHaveProperty("schema_revision");
});

it.each([
  { landing_offer_mode: "independent", landing_pool: [], offer_pool: undefined },
  { landing_offer_mode: "future-mode", landing_pool: [], offer_pool: [] },
])("refuses to clone incomplete or unknown schemas %j", async (schema) => {
  vi.mocked(getEntity).mockResolvedValue({
    id: "f1",
    created_at: "",
    updated_at: "",
    name: "Draft",
    schema_rows: [],
    ...schema,
  });
  await expect(cloneFlow("f1")).rejects.toThrow();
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
