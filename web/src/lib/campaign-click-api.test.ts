import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "./api";
import { changeCampaignClickApiToken, getCampaignClickApiStatus } from "./campaign-click-api";

vi.mock("./api", () => ({ apiFetch: vi.fn() }));
afterEach(() => vi.resetAllMocks());

const status = { ok: true, enabled: true, has_token: true, issued_at: "2026-11-10T15:00:00.000Z" };
const token = `cai1_${"x".repeat(43)}`;

describe("Click API UI credentials boundary", () => {
  it("keeps only public metadata in the cacheable read result", async () => {
    const signal = new AbortController().signal;
    vi.mocked(apiFetch).mockResolvedValue({ ...status, token, token_hash: "internal-hash", unexpected: "value" });
    await expect(getCampaignClickApiStatus("1/2", signal)).resolves.toEqual(status);
    expect(apiFetch).toHaveBeenCalledWith("/api/admin/campaigns/1%2F2/click-api-token", { signal });
  });

  it.each([
    null,
    { ok: true },
    { ...status, enabled: "true" },
    { ...status, has_token: 1 },
    { ...status, has_token: false },
    { ...status, issued_at: "yesterday" },
  ])("rejects unavailable or inconsistent metadata instead of assuming disabled: %j", async (response) => {
    vi.mocked(apiFetch).mockResolvedValue(response);
    await expect(getCampaignClickApiStatus("1")).rejects.toThrow("Click API status is unavailable");
  });

  it("returns the newly generated secret only from the explicit rotate operation", async () => {
    vi.mocked(apiFetch).mockResolvedValue({ ...status, token, token_hash: "internal-hash" });
    await expect(changeCampaignClickApiToken("1", "rotate")).resolves.toEqual({ ...status, token });
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith("/api/admin/campaigns/1/click-api-token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "rotate" }),
    });
  });

  it.each([{ ...status }, { ...status, token: "legacy-text" }, { ...status, token, enabled: false }])(
    "does not present an incomplete rotation as confirmed: %j",
    async (response) => {
      vi.mocked(apiFetch).mockResolvedValue(response);
      await expect(changeCampaignClickApiToken("1", "rotate")).rejects.toThrow(
        "Click API change could not be confirmed",
      );
    },
  );

  it.each(["disable", "revoke"] as const)("strips unsolicited secrets from %s responses", async (action) => {
    const next = { ...status, enabled: false, has_token: action === "disable" };
    vi.mocked(apiFetch).mockResolvedValue({ ...next, token });
    await expect(changeCampaignClickApiToken("1", action)).resolves.toEqual(next);
  });

  it("rejects a revoke response that still reports a live credential", async () => {
    vi.mocked(apiFetch).mockResolvedValue({ ...status, enabled: false });
    await expect(changeCampaignClickApiToken("1", "revoke")).rejects.toThrow("Click API change could not be confirmed");
  });
});
