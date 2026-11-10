import { ApiError, apiFetch } from "./api";

export interface FavouriteFlowTemplate {
  id: string;
  name: string;
  campaign_id: string;
  campaign_name: string;
  schema_type: string;
  landing_offer_mode: "paired" | "independent";
  schema_mode: "paired" | "independent" | "direct" | "action";
}

export interface FavouriteFlowCatalogue {
  ok: true;
  rows: FavouriteFlowTemplate[];
  total: number;
  page: number;
  page_size: number;
}

export interface FavouriteFlowInsertResult {
  ok: true;
  row: { id: string; campaign_id: string; name: string };
  monitoring_tasks_copied: number;
}

export function listFavouriteFlows(query: string, page: number, signal?: AbortSignal) {
  const params = new URLSearchParams({ q: query, page: String(page), page_size: "20" });
  return apiFetch<FavouriteFlowCatalogue>(`/api/admin/flows/favourites/catalog?${params}`, { signal });
}

export async function insertFavouriteFlow(sourceFlowId: string, targetCampaignId: string) {
  const result = await apiFetch<FavouriteFlowInsertResult | null>("/api/admin/flows/favourites/insert", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source_flow_id: sourceFlowId, target_campaign_id: targetCampaignId }),
  });
  if (
    result?.ok !== true ||
    !result.row ||
    typeof result.row.id !== "string" ||
    !/^[1-9]\d*$/.test(result.row.id) ||
    result.row.campaign_id !== targetCampaignId ||
    typeof result.row.name !== "string" ||
    !Number.isSafeInteger(result.monitoring_tasks_copied) ||
    result.monitoring_tasks_copied < 0
  ) {
    throw new ApiError("Insert response could not be confirmed", 0, "unknown_insert_result");
  }
  return result;
}

export function favouriteInsertFailure(error: unknown): { message: string; unknown: boolean } {
  if (error instanceof ApiError && error.status > 0 && error.status < 500) {
    return { message: error.message, unknown: false };
  }
  return {
    message:
      "The insert result is unknown. Check the Campaign flows for a copy, then reload this page before inserting again.",
    unknown: true,
  };
}

export function favouriteSchemaLabel(schema: string) {
  return (
    (
      {
        paired: "Paired rows",
        independent: "Independent pools",
        direct: "Direct URL",
        action: "Action",
      } as Record<string, string>
    )[schema] ?? schema
  );
}
