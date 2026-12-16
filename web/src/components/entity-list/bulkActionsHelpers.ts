/**
 * @module web/src/components/entity-list/bulkActionsHelpers
 * Pure async helpers for bulk entity selection, chunked execution, and reconciliation.
 */
import type { QueryClient } from "@tanstack/react-query";

import { apiFetch, ApiError } from "../../lib/api";
import {
  classifyReconciled,
  maskBulkReason,
  runBulkGroupAssignment,
  type BulkAssignmentOutcome,
  type SelectionEpoch,
} from "../../lib/bulk-group";
import { getEntity, listEntitiesPage, type BulkDeliveryReference, type EntityName } from "../../lib/entities";
import { refreshEntityCache } from "../../lib/entity-cache";
import { sessionIdentity } from "../../lib/use-me";

import {
  EXPORT_MAX_ROWS,
  EXPORT_PAGE_SIZE,
  type BulkAction,
  type BulkResultState,
  type UnresolvedBulkState,
} from "./types";

function isSessionIntact(name: EntityName, offersIdentity?: string, campaignsIdentity?: string): boolean {
  return (
    (name !== "offers" || offersIdentity === sessionIdentity()) &&
    (name !== "campaigns" || campaignsIdentity === sessionIdentity())
  );
}

/**
 * Applies a chunked bulk assignment/state/clone/delete outcome to cache, unresolved state, and selection.
 */
export async function applyBulkOutcome({
  qc,
  name,
  action,
  targetGroup,
  stateValue,
  outcome,
  epoch,
  isCurrent,
  offersIdentity,
  campaignsIdentity,
  setUnresolved,
  setBulkResult,
  setSelected,
  onSuccessClear,
}: {
  qc: QueryClient;
  name: EntityName;
  action: BulkAction;
  targetGroup: string;
  stateValue?: string;
  outcome: BulkAssignmentOutcome;
  epoch: number;
  isCurrent: (e: number) => boolean;
  offersIdentity?: string;
  campaignsIdentity?: string;
  setUnresolved: React.Dispatch<React.SetStateAction<UnresolvedBulkState | null>>;
  setBulkResult: React.Dispatch<React.SetStateAction<BulkResultState | null>>;
  setSelected: React.Dispatch<React.SetStateAction<string[]>>;
  onSuccessClear?: () => void;
}) {
  const sessionIntact = isSessionIntact(name, offersIdentity, campaignsIdentity);
  if (sessionIntact && outcome.confirmedSuccess.length) {
    await refreshEntityCache(qc, name, outcome.confirmedSuccess).catch(() => {});
  }
  const failed = outcome.confirmedFailed.map((f) => ({
    id: f.id,
    reason: maskBulkReason(f.reason),
    ...(f.references?.length ? { references: f.references } : {}),
  }));
  if (sessionIntact && outcome.unknown.length > 0) {
    setUnresolved({
      action,
      unknown: outcome.unknown,
      untried: outcome.untried,
      target: targetGroup,
      ...(stateValue ? { stateValue } : {}),
      failed,
    });
  }
  if (!isCurrent(epoch) || !sessionIntact) return;
  setBulkResult({
    updated: outcome.updated,
    failed,
    unknown: outcome.unknown,
    untried: outcome.untried,
    error: outcome.error,
    ...(action === "assign" ? { targetGroup } : {}),
    action,
  });
  setSelected(failed.map((f) => f.id));
  if (failed.length === 0 && outcome.unknown.length === 0) onSuccessClear?.();
}

async function fetchReconcileRows(name: EntityName, ids: string[], assertListSession: () => void) {
  const rows: Array<{ id: string; groupName: string | null; state: string; archived: boolean }> = [];
  for (const id of ids) {
    assertListSession();
    try {
      const row = await getEntity(name, id);
      assertListSession();
      rows.push({
        id,
        groupName: (row.group_name as string | null | undefined) ?? null,
        state: String(row.state ?? row.status ?? ""),
        archived: Boolean(row.archived_at),
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) continue;
      throw error;
    }
  }
  return rows;
}

/**
 * Fetches all matching entity IDs across pages up to `EXPORT_MAX_ROWS`.
 */
export async function fetchAllMatchingIds({
  name,
  total,
  listFilters,
  sortOptions,
  selectionEpoch,
  assertListSession,
}: {
  name: EntityName;
  total: number;
  listFilters: Record<string, unknown>;
  sortOptions: Record<string, unknown>;
  selectionEpoch: SelectionEpoch;
  assertListSession: () => void;
}): Promise<{ epoch: number; ids: string[] } | null> {
  selectionEpoch.bump();
  const epoch = selectionEpoch.current();
  const ids: string[] = [];
  for (let offset = 0; offset < Math.min(total, EXPORT_MAX_ROWS); offset += EXPORT_PAGE_SIZE) {
    assertListSession();
    const data = await listEntitiesPage(name, { limit: EXPORT_PAGE_SIZE, offset, ...listFilters, ...sortOptions });
    assertListSession();
    if (!selectionEpoch.isCurrent(epoch)) return null;
    ids.push(...data.rows.map((row) => String(row.id)));
    if (data.rows.length === 0) break;
  }
  assertListSession();
  return selectionEpoch.isCurrent(epoch) ? { epoch, ids: [...new Set(ids)] } : null;
}

/**
 * Reconciles interrupted bulk actions (assign/state/delete/clone) by reading current server state.
 */
export async function reconcileUnresolvedBulk({
  qc,
  name,
  unresolved,
  selectionEpoch,
  assertListSession,
  setBulkResult,
  setSelected,
  setUnresolved,
}: {
  qc: QueryClient;
  name: EntityName;
  unresolved: UnresolvedBulkState;
  selectionEpoch: SelectionEpoch;
  assertListSession: () => void;
  setBulkResult: React.Dispatch<React.SetStateAction<BulkResultState | null>>;
  setSelected: React.Dispatch<React.SetStateAction<string[]>>;
  setUnresolved: React.Dispatch<React.SetStateAction<UnresolvedBulkState | null>>;
}) {
  const { action, unknown: ids, untried, target: targetGroup, failed, stateValue } = unresolved;
  const epoch = selectionEpoch.current();
  assertListSession();
  if (action === "clone") {
    await qc.invalidateQueries({ queryKey: ["entities", name] });
    setBulkResult((current) => ({
      ...(current ?? { updated: 0, failed, unknown: ids, untried }),
      action,
      unknown: ids,
      untried,
      error: undefined,
      acknowledged: true,
    }));
    setUnresolved(null);
    return;
  }
  const rows = await fetchReconcileRows(name, ids, assertListSession);
  const archiveTarget = "__archived__";
  const mapped = rows.map((row) => ({
    id: row.id,
    groupName: action === "assign" ? row.groupName : action === "state" ? row.state : row.archived ? archiveTarget : "",
  }));
  const target = action === "assign" ? targetGroup : action === "state" ? (stateValue ?? "") : archiveTarget;
  const classified = classifyReconciled(ids, target, mapped);
  if (classified.alreadyApplied.length) await refreshEntityCache(qc, name, classified.alreadyApplied).catch(() => {});
  if (!selectionEpoch.isCurrent(epoch)) return;
  assertListSession();
  setBulkResult((current) => ({
    ...(current ?? { updated: 0, failed, unknown: ids, untried, action }),
    action,
    reconciled: classified,
    error: undefined,
    targetGroup,
  }));
  const keep = new Set(failed.map((f) => f.id));
  for (const id of classified.pending) keep.add(id);
  setSelected([...keep]);
  setUnresolved(null);
}

/**
 * Executes a chunked POST bulk endpoint (state/clone/delete).
 */
export async function runChunkedBulkPost({
  ids,
  epoch,
  isCurrent,
  endpoint,
  payload,
  assertListSession,
}: {
  ids: string[];
  epoch: number;
  isCurrent: (e: number) => boolean;
  endpoint: string;
  payload: (chunk: string[]) => Record<string, unknown>;
  assertListSession: () => void;
}) {
  return runBulkGroupAssignment({
    ids,
    epoch,
    isCurrent,
    assign: async (chunk) => {
      assertListSession();
      const data = await apiFetch<{
        ok: true;
        updated?: number;
        failed?: Array<{ id: string; reason: string; references?: BulkDeliveryReference[] }>;
      }>(endpoint, {
        method: "POST",
        timeoutMs: 45_000,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload(chunk)),
      });
      assertListSession();
      return { updated: Number(data.updated ?? 0), failed: data.failed ?? [] };
    },
  });
}
