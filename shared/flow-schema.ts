/** Schema mode is derived from targets, not the historical schema_type delivery field. */
export type FlowSchemaMode = "landings" | "direct" | "action";
export const FLOW_ACTION_TYPES = ["show_text", "show_html", "show_404", "do_nothing", "send_to_campaign"] as const;
export type FlowActionType = (typeof FLOW_ACTION_TYPES)[number];
export type LandingOfferMode = "paired" | "independent";

export function campaignTransferTargetId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const target = value.trim();
  return /^[1-9]\d{0,18}$/.test(target) ? target : null;
}

export function campaignTransferTargetError(value: unknown, sourceCampaignId?: string | null): string | null {
  const target = campaignTransferTargetId(value);
  if (!target) return "Choose a valid target Campaign.";
  if (target === sourceCampaignId?.trim()) return "Choose a different Campaign.";
  return null;
}

export interface FlowSchemaInput {
  directUrl?: string | null;
  actionType?: string | null;
  rows?: readonly unknown[] | null;
  offerId?: string | null;
  landingId?: string | null;
  landingOfferMode?: string | null;
  landingPool?: readonly unknown[] | null;
  offerPool?: readonly unknown[] | null;
}

export function inspectFlowSchema(input: FlowSchemaInput): { mode: FlowSchemaMode; conflicts: boolean } {
  const direct = Boolean(input.directUrl?.trim());
  const action = Boolean(input.actionType?.trim());
  const rows = Boolean(input.rows?.length);
  const pools = Boolean(input.landingPool?.length || input.offerPool?.length);
  const independent = input.landingOfferMode === "independent";
  return {
    mode: direct ? "direct" : action ? "action" : "landings",
    conflicts:
      Number(direct) + Number(action) + Number(rows) > 1 ||
      (independent && Boolean(direct || action || rows || input.offerId || input.landingId)) ||
      (!independent && pools),
  };
}

/** Missing mode is the historical paired contract; unknown modes are never executable. */
export function flowModeUnavailable(mode: unknown): boolean {
  return mode !== undefined && mode !== "paired" && mode !== "independent";
}

export function validFlowDirectUrl(value: string, requestUrl?: string): boolean {
  try {
    const target = new URL(value);
    const host = (url: URL) => `${url.hostname.toLowerCase().replace(/\.+$/, "")}:${url.port}`;
    return (
      target.protocol === "https:" &&
      !target.username &&
      !target.password &&
      (!requestUrl || host(target) !== host(new URL(requestUrl)))
    );
  } catch {
    return false;
  }
}

export type FlowTarget =
  { mode: "direct"; directUrl: string } | { mode: "action"; actionType: FlowActionType } | { mode: "landings" };

/** Old conflicting records retain the click engine's existing Direct -> Action -> Offer priority. */
export function resolveFlowTarget(input: FlowSchemaInput, requestUrl: string): FlowTarget {
  if (input.directUrl && validFlowDirectUrl(input.directUrl, requestUrl)) {
    return { mode: "direct", directUrl: input.directUrl };
  }
  if (FLOW_ACTION_TYPES.some((type) => type === input.actionType)) {
    return { mode: "action", actionType: input.actionType as FlowActionType };
  }
  return { mode: "landings" };
}
