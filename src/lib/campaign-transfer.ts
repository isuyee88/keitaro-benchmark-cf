import { campaignTransferTargetId } from "../../shared/flow-schema";
import { hotPathSession } from "./hot-path-session";

export const MAX_CAMPAIGN_TRANSFERS = 8;

export type CampaignTransferDecision<T> =
  { readonly kind: "terminal"; readonly value: T } | { readonly kind: "transfer"; readonly targetCampaignId: string };

export interface CampaignTransferCampaign extends Readonly<Record<string, unknown>> {
  readonly id: number | string;
  readonly state: string;
  readonly archived_at: string | null;
}

type TargetFailure = "invalid_target" | "self_transfer" | "target_unavailable" | "storage_unavailable";
type TransferFailure = TargetFailure | "cycle" | "hop_limit" | "selection_unavailable";
type TargetResult = { ok: true; campaign: CampaignTransferCampaign } | { ok: false; reason: TargetFailure };
type Database = Pick<D1Database, "prepare"> & Partial<Pick<D1Database, "withSession">>;
type TransferRoot = { readonly entryCampaignId: string };
interface TransferState<Root> {
  readonly root: Readonly<Root>;
  readonly entryCampaignId: string;
  readonly path: readonly string[];
  readonly hops: number;
}
export type CampaignTransferResult<Root, T> = TransferState<Root> &
  ({ ok: true; terminalCampaignId: string; value: T } | { ok: false; reason: TransferFailure });

const primary = (db: Database) => (typeof db.withSession === "function" ? hotPathSession(db) : db);

async function readTarget(db: Pick<D1Database, "prepare">, target: string): Promise<TargetResult> {
  try {
    const campaign = await db
      .prepare("SELECT * FROM campaigns WHERE id = ? LIMIT 1")
      .bind(target)
      .first<CampaignTransferCampaign>();
    if (!campaign || String(campaign.id) !== target || campaign.state !== "active" || campaign.archived_at !== null)
      return { ok: false, reason: "target_unavailable" };
    return { ok: true, campaign };
  } catch {
    return { ok: false, reason: "storage_unavailable" };
  }
}

/** Administrative checks and runtime traversal share the same live, primary-D1 target eligibility. */
export async function validateCampaignTransferTarget(
  db: Database,
  value: unknown,
  sourceCampaignId?: string | null,
): Promise<TargetResult> {
  const target = campaignTransferTargetId(value);
  if (!target) return { ok: false, reason: "invalid_target" };
  if (target === sourceCampaignId?.trim()) return { ok: false, reason: "self_transfer" };
  try {
    return await readTarget(primary(db), target);
  } catch {
    return { ok: false, reason: "storage_unavailable" };
  }
}

/**
 * Traverse Campaign decisions internally. The caller owns entry accounting and final delivery;
 * this module never calls HTTP handlers, AE, DO, KV or D1 writes. The same immutable root is
 * passed to each selector, so target configuration cannot replace original source/macros/cost.
 */
export async function followCampaignTransfers<Root extends TransferRoot, T>(
  db: Database,
  input: { readonly root: Readonly<Root>; readonly initialDecision: CampaignTransferDecision<T> },
  selectCampaign: (
    campaignId: string,
    root: Readonly<Root>,
    campaign: CampaignTransferCampaign,
  ) => Promise<CampaignTransferDecision<T> | null>,
): Promise<CampaignTransferResult<Root, T>> {
  const root = input.root;
  const entryCampaignId = root.entryCampaignId;
  let path: readonly string[] = [entryCampaignId];
  let decision = input.initialDecision;
  let session: Pick<D1Database, "prepare"> | undefined;
  const state = () => ({ root, entryCampaignId, path, hops: path.length - 1 });
  while (decision.kind === "transfer") {
    if (path.length - 1 >= MAX_CAMPAIGN_TRANSFERS) return { ok: false, reason: "hop_limit", ...state() };
    const target = campaignTransferTargetId(decision.targetCampaignId);
    if (!target) return { ok: false, reason: "invalid_target", ...state() };
    if (target === path[path.length - 1]) return { ok: false, reason: "self_transfer", ...state() };
    if (path.includes(target)) return { ok: false, reason: "cycle", ...state() };
    try {
      session ??= primary(db);
    } catch {
      return { ok: false, reason: "storage_unavailable", ...state() };
    }
    const checked = await readTarget(session, target);
    if (!checked.ok) return { ...checked, ...state() };
    path = [...path, target];
    try {
      const next = await selectCampaign(target, root, checked.campaign);
      if (!next || (next.kind !== "terminal" && next.kind !== "transfer"))
        return { ok: false, reason: "selection_unavailable", ...state() };
      decision = next;
    } catch {
      return { ok: false, reason: "selection_unavailable", ...state() };
    }
  }
  return { ok: true, terminalCampaignId: path[path.length - 1], value: decision.value, ...state() };
}
