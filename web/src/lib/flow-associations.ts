import { ApiError, apiFetch } from "./api";

/**
 * Campaign ↔ Flow association writes.
 *
 * `weight/position/is_default/state/collect_clicks` belong to the *association row*, not the Flow:
 * the same shared Flow can route at 100 in one Campaign and be paused in another. Every call here
 * addresses `/api/admin/flows/:id/attach…`, which writes `campaign_flows` and republishes that
 * Campaign's traffic configuration.
 */
export interface CampaignFlowAssociationPatch {
  weight?: number;
  position?: number;
  is_default?: 0 | 1 | 2;
  state?: "active" | "inactive";
  collect_clicks?: 0 | 1;
}

export interface FlowAttachResult {
  attached: number;
  skipped: number;
}

/** Attach one Flow to 1..100 Campaigns in a single request. */
export function attachFlowToCampaigns(flowId: string, campaignIds: string[]): Promise<FlowAttachResult> {
  return apiFetch<FlowAttachResult>(`/api/admin/flows/${encodeURIComponent(flowId)}/attach`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ campaign_ids: campaignIds }),
  });
}

/** Update this Campaign's routing for a Flow. 409 when another Flow already holds Default/Forced. */
export function updateFlowAssociation(
  flowId: string,
  campaignId: string,
  patch: CampaignFlowAssociationPatch,
): Promise<void> {
  return apiFetch<void>(`/api/admin/flows/${encodeURIComponent(flowId)}/attach/${encodeURIComponent(campaignId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
}

/**
 * Detach a Flow from one Campaign, leaving the Flow itself and its other associations intact.
 * Returns false when the pair was already unlinked (server 404), so callers can treat it as done.
 */
export async function detachFlowFromCampaign(flowId: string, campaignId: string): Promise<boolean> {
  try {
    await apiFetch<void>(`/api/admin/flows/${encodeURIComponent(flowId)}/attach/${encodeURIComponent(campaignId)}`, {
      method: "DELETE",
    });
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return false;
    throw error;
  }
}
