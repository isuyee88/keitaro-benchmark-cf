import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({ apiFetch: vi.fn(async () => ({ rows: [], total: 0 })) }));

import { markAdminWrite, resetFreshReadForTest } from "./admin-fresh-read";
import { apiFetch } from "./api";
import { listAllEntities, listEntitiesPage } from "./entities";

afterEach(() => {
  vi.clearAllMocks();
  resetFreshReadForTest();
});

describe("listEntitiesPage fresh 参数", () => {
  it("stops a catalog before requesting another page when its owner session changes", async () => {
    let current = true;
    vi.mocked(apiFetch).mockImplementationOnce(async () => {
      current = false;
      return { rows: Array.from({ length: 250 }, (_, index) => ({ id: String(index) })), total: 251 };
    });
    await expect(
      listAllEntities(
        "offers",
        {},
        {
          beforePage: () => {
            if (!current) throw new Error("session changed");
          },
        },
      ),
    ).rejects.toThrow("session changed");
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });
  it("写后窗口内自动带 fresh=1；显式 fresh:false 不带", async () => {
    markAdminWrite();
    await listEntitiesPage("offers", { limit: 1 });
    expect(String((apiFetch as any).mock.calls.at(-1)[0])).toContain("fresh=1");

    await listEntitiesPage("offers", { limit: 1, fresh: false });
    expect(String((apiFetch as any).mock.calls.at(-1)[0])).not.toContain("fresh=1");
  });

  it("传递指标排序时间窗给服务端列表", async () => {
    await listEntitiesPage("sources", {
      limit: 25,
      sort: "clicks",
      order: "desc",
      sinceIso: "2026-11-01T00:00:00.000Z",
      untilIso: "2026-11-02T00:00:00.000Z",
    });

    const url = String((apiFetch as any).mock.calls.at(-1)[0]);
    expect(url).toContain("sort=clicks");
    expect(url).toContain("since_iso=2026-11-01T00%3A00%3A00.000Z");
    expect(url).toContain("until_iso=2026-11-02T00%3A00%3A00.000Z");
  });
});
