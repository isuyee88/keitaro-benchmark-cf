import { apiFetch } from "./api";

export interface CampaignClickApiStatus {
  ok: true;
  enabled: boolean;
  has_token: boolean;
  issued_at: string | null;
}

export interface CampaignClickApiRotation extends CampaignClickApiStatus {
  token: string;
}

export type CampaignClickApiAction = "rotate" | "disable" | "revoke";

const STATUS_UNAVAILABLE = "Click API status is unavailable";
const CHANGE_UNCONFIRMED = "Click API change could not be confirmed";
const TOKEN_PATTERN = /^cai1_[A-Za-z0-9_-]{43}$/;

function statusFromResponse(value: unknown): CampaignClickApiStatus | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (
    row.ok !== true ||
    typeof row.enabled !== "boolean" ||
    typeof row.has_token !== "boolean" ||
    (row.enabled && !row.has_token) ||
    !(row.issued_at === null || (typeof row.issued_at === "string" && Number.isFinite(Date.parse(row.issued_at))))
  )
    return null;
  return {
    ok: true,
    enabled: row.enabled,
    has_token: row.has_token,
    issued_at: row.issued_at as string | null,
  };
}

export async function getCampaignClickApiStatus(
  campaignId: string,
  signal?: AbortSignal,
): Promise<CampaignClickApiStatus> {
  let response: unknown;
  try {
    response = await apiFetch<unknown>(`/api/admin/campaigns/${encodeURIComponent(campaignId)}/click-api-token`, {
      signal,
    });
  } catch {
    throw new Error(STATUS_UNAVAILABLE);
  }
  const status = statusFromResponse(response);
  if (!status) throw new Error(STATUS_UNAVAILABLE);
  return status;
}

export async function changeCampaignClickApiToken(
  campaignId: string,
  action: CampaignClickApiAction,
): Promise<CampaignClickApiStatus | CampaignClickApiRotation> {
  let response: unknown;
  try {
    response = await apiFetch<unknown>(`/api/admin/campaigns/${encodeURIComponent(campaignId)}/click-api-token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action }),
    });
  } catch {
    throw new Error(CHANGE_UNCONFIRMED);
  }
  const status = statusFromResponse(response);
  if (!status) throw new Error(CHANGE_UNCONFIRMED);

  const row = response as Record<string, unknown>;
  if (action === "rotate") {
    if (status.enabled && status.has_token && typeof row.token === "string" && TOKEN_PATTERN.test(row.token))
      return { ...status, token: row.token };
    throw new Error(CHANGE_UNCONFIRMED);
  }
  if (action === "disable" && !status.enabled && status.has_token) return status;
  if (action === "revoke" && !status.enabled && !status.has_token) return status;
  throw new Error(CHANGE_UNCONFIRMED);
}
