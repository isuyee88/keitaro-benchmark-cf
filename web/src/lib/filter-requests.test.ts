import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClicks } from "./clicks";
import { fetchConversions } from "./conversions";

vi.mock("./api", () => ({ apiFetch: vi.fn(async () => ({ rows: [] })) }));
import { apiFetch } from "./api";

afterEach(() => vi.clearAllMocks());

describe("log filter request contract", () => {
  it("retains a custom date upper bound in cursor mode", async () => {
    await fetchClicks({ sinceIso: "2026-11-01T00:00:00Z", untilIso: "2026-11-02T00:00:00Z" });
    const url = new URL(vi.mocked(apiFetch).mock.calls[0][0], "https://test.invalid");
    expect(url.searchParams.get("until_iso")).toBe("2026-11-02T00:00:00Z");
  });

  it.each([fetchClicks, fetchConversions])("sends all rules intact alongside pagination", async (fetchPage) => {
    const rules = [{ field: "offerId", operator: "IN_LIST" as const, values: ["offer-a", "offer-b"] }];
    await fetchPage({ sinceIso: "2026-11-01T00:00:00Z", filters: rules, limit: 25 });
    const url = new URL(vi.mocked(apiFetch).mock.calls[0][0], "https://test.invalid");
    expect(JSON.parse(url.searchParams.get("filters") ?? "null")).toEqual(rules);
    expect(url.searchParams.get("limit")).toBe("25");
  });
});
