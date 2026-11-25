import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({ apiFetch: vi.fn(async () => ({ rows: [], total: 0 })) }));

import { markAdminWrite, resetFreshReadForTest } from "./admin-fresh-read";
import { apiFetch } from "./api";
import { listEntitiesPage } from "./entities";

afterEach(() => {
  vi.clearAllMocks();
  resetFreshReadForTest();
});

describe("listEntitiesPage fresh 参数", () => {
  it("写后窗口内自动带 fresh=1；显式 fresh:false 不带", async () => {
    markAdminWrite();
    await listEntitiesPage("offers", { limit: 1 });
    expect(String((apiFetch as any).mock.calls.at(-1)[0])).toContain("fresh=1");

    await listEntitiesPage("offers", { limit: 1, fresh: false });
    expect(String((apiFetch as any).mock.calls.at(-1)[0])).not.toContain("fresh=1");
  });
});
