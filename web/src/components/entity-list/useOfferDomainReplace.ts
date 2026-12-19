/**
 * @module web/src/components/entity-list/useOfferDomainReplace
 * Offer bulk domain replacement and read-only reconciliation hook for MantineEntityList.
 */
import { useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { ApiError } from "../../lib/api";
import type { SelectionEpoch } from "../../lib/bulk-group";
import { getEntity, listEntitiesPage, updateEntity, type EntityName, type EntityRow } from "../../lib/entities";
import { refreshEntityCache } from "../../lib/entity-cache";
import { L } from "../../lib/ui-label";
import { sessionIdentity } from "../../lib/use-me";

import {
  EXPORT_MAX_ROWS,
  EXPORT_PAGE_SIZE,
  replaceHost,
  urlHost,
  type BulkResultState,
  type PendingConfirm,
  type ReplacePreviewState,
  type ReplaceProgressState,
  type ReplaceUnresolvedState,
} from "./types";

async function collectSelectedOffers({
  selected,
  total,
  listFilters,
  sortOptions,
  assertOfferWriteSession,
}: {
  selected: string[];
  total: number;
  listFilters: Record<string, unknown>;
  sortOptions: Record<string, unknown>;
  assertOfferWriteSession: () => void;
}): Promise<Map<string, EntityRow>> {
  const wanted = new Set(selected);
  const selectedRows = new Map<string, EntityRow>();
  for (let offset = 0; offset < Math.min(total, EXPORT_MAX_ROWS); offset += EXPORT_PAGE_SIZE) {
    assertOfferWriteSession();
    const data = await listEntitiesPage("offers", {
      limit: EXPORT_PAGE_SIZE,
      offset,
      ...listFilters,
      includeCapacity: true,
      ...sortOptions,
    });
    for (const row of data.rows) {
      const id = String(row.id);
      if (wanted.has(id)) selectedRows.set(id, row);
    }
    if (selectedRows.size >= wanted.size) break;
    if (data.rows.length < EXPORT_PAGE_SIZE || offset + data.rows.length >= data.total) break;
  }
  return selectedRows;
}

function classifyOffersForReplace(
  selected: string[],
  selectedRows: Map<string, EntityRow>,
  host: string,
): { confirmApplied: number; skipped: Array<{ id: string; reason: string }> } {
  let confirmApplied = 0;
  const skipped: Array<{ id: string; reason: string }> = [];
  for (const id of selected) {
    const row = selectedRows.get(id);
    const url = typeof row?.url === "string" ? row.url : "";
    const currentHost = url ? urlHost(url) : null;
    if (!row) skipped.push({ id, reason: "not found on server" });
    else if (!url) skipped.push({ id, reason: "no URL field" });
    else if (!currentHost) skipped.push({ id, reason: "invalid URL" });
    else if (currentHost === host) skipped.push({ id, reason: "host already replaced" });
    else confirmApplied += 1;
  }
  return { confirmApplied, skipped };
}

async function applyOffersReplace({
  qc,
  name,
  selected,
  selectedRows,
  skipped,
  host,
  offersIdentity,
  assertOfferWriteSession,
  setBulkBusy,
  setReplaceProgress,
  setReplacePreview,
  setSelected,
  setReplaceUnresolved,
  setReplaceDomain,
  setBulkResult,
}: {
  qc: QueryClient;
  name: EntityName;
  selected: string[];
  selectedRows: Map<string, EntityRow>;
  skipped: Array<{ id: string; reason: string }>;
  host: string;
  offersIdentity?: string;
  assertOfferWriteSession: () => void;
  setBulkBusy: React.Dispatch<React.SetStateAction<boolean>>;
  setReplaceProgress: React.Dispatch<React.SetStateAction<ReplaceProgressState | null>>;
  setReplacePreview: React.Dispatch<React.SetStateAction<ReplacePreviewState | null>>;
  setSelected: React.Dispatch<React.SetStateAction<string[]>>;
  setReplaceUnresolved: React.Dispatch<React.SetStateAction<ReplaceUnresolvedState | null>>;
  setReplaceDomain: React.Dispatch<React.SetStateAction<string>>;
  setBulkResult: React.Dispatch<React.SetStateAction<BulkResultState | null>>;
}) {
  setBulkBusy(true);
  setReplaceProgress({ done: 0, total: selected.length });
  const appliedIds: string[] = [];
  try {
    let applied = 0;
    const putFailed: Array<{ id: string; reason: string }> = [];
    let done = 0;
    for (const id of selected) {
      done += 1;
      setReplaceProgress({ done, total: selected.length });
      if (skipped.some((entry) => entry.id === id)) continue;
      const url = typeof selectedRows.get(id)?.url === "string" ? String(selectedRows.get(id)?.url) : "";
      const next = replaceHost(url, host);
      if (!next) {
        putFailed.push({ id, reason: "invalid URL" });
        continue;
      }
      try {
        assertOfferWriteSession();
        await updateEntity("offers", id, { url: next });
        appliedIds.push(id);
        applied += 1;
      } catch (error) {
        putFailed.push({ id, reason: (error as Error).message });
      }
    }
    setReplacePreview({ applied, skipped: [...skipped, ...putFailed] });
    setSelected([...new Set([...skipped, ...putFailed].map((entry) => entry.id))]);
    if (putFailed.length > 0) setReplaceUnresolved({ ids: putFailed.map((entry) => entry.id), host });
    else setReplaceDomain("");
  } catch (error) {
    setBulkResult({ updated: 0, failed: [], error: (error as Error).message });
  } finally {
    setBulkBusy(false);
    setReplaceProgress(null);
    if (appliedIds.length && offersIdentity === sessionIdentity()) void refreshEntityCache(qc, name, appliedIds);
  }
}

async function reconcileOffersReplace({
  qc,
  replaceUnresolved,
  selectionEpoch,
  assertOfferWriteSession,
  setBulkBusy,
  setReplacePreview,
  setSelected,
  setReplaceUnresolved,
  setBulkResult,
}: {
  qc: QueryClient;
  replaceUnresolved: ReplaceUnresolvedState;
  selectionEpoch: SelectionEpoch;
  assertOfferWriteSession: () => void;
  setBulkBusy: React.Dispatch<React.SetStateAction<boolean>>;
  setReplacePreview: React.Dispatch<React.SetStateAction<ReplacePreviewState | null>>;
  setSelected: React.Dispatch<React.SetStateAction<string[]>>;
  setReplaceUnresolved: React.Dispatch<React.SetStateAction<ReplaceUnresolvedState | null>>;
  setBulkResult: React.Dispatch<React.SetStateAction<BulkResultState | null>>;
}) {
  const { ids, host } = replaceUnresolved;
  const epoch = selectionEpoch.current();
  setBulkBusy(true);
  try {
    assertOfferWriteSession();
    const applied: string[] = [];
    const pending: Array<{ id: string; reason: string }> = [];
    for (const id of ids) {
      assertOfferWriteSession();
      try {
        const row = await getEntity("offers", id);
        assertOfferWriteSession();
        const url = typeof row.url === "string" ? row.url : "";
        if (urlHost(url) === host) applied.push(id);
        else pending.push({ id, reason: "host not replaced yet" });
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) continue;
        throw error;
      }
    }
    if (applied.length) await refreshEntityCache(qc, "offers", applied).catch(() => {});
    if (!selectionEpoch.isCurrent(epoch)) return;
    setReplacePreview({ applied: applied.length, skipped: pending });
    setSelected(pending.map((entry) => entry.id));
    setReplaceUnresolved(null);
  } catch (error) {
    setBulkResult({ updated: 0, failed: [], error: (error as Error).message });
  } finally {
    setBulkBusy(false);
  }
}

type UseOfferDomainReplaceParams = {
  name: EntityName;
  selected: string[];
  setSelected: React.Dispatch<React.SetStateAction<string[]>>;
  total: number;
  unknownUnresolved: boolean;
  selectionEpoch: SelectionEpoch;
  listFilters: Record<string, unknown>;
  sortOptions: Record<string, unknown>;
  offersIdentity?: string;
  assertOfferWriteSession: () => void;
  openConfirm: (request: PendingConfirm) => void;
  setBulkBusy: React.Dispatch<React.SetStateAction<boolean>>;
  setBulkResult: React.Dispatch<React.SetStateAction<BulkResultState | null>>;
};

/**
 * Manages bulk offer domain replacement and read-only reconciliation state.
 */
function buildReplaceConfirmMessage(confirmApplied: number, totalSelected: number, skippedCount: number, host: string) {
  return (
    `Replace domain in ${confirmApplied} of ${totalSelected} selected offers with "${host}"? ` +
    `${skippedCount > 0 ? `${skippedCount} skipped (invalid/missing/unchanged). ` : ""}` +
    "Path and query are preserved. Applied rows are saved immediately (no rollback)."
  );
}

async function prepareOffersReplace({
  qc,
  params,
  host,
  setReplacePreview,
  setReplaceUnresolved,
  setReplaceProgress,
  setReplaceDomain,
}: {
  qc: QueryClient;
  params: UseOfferDomainReplaceParams;
  host: string;
  setReplacePreview: React.Dispatch<React.SetStateAction<ReplacePreviewState | null>>;
  setReplaceUnresolved: React.Dispatch<React.SetStateAction<ReplaceUnresolvedState | null>>;
  setReplaceProgress: React.Dispatch<React.SetStateAction<ReplaceProgressState | null>>;
  setReplaceDomain: React.Dispatch<React.SetStateAction<string>>;
}) {
  const { name, selected, setSelected, total, listFilters, sortOptions, offersIdentity } = params;
  params.setBulkBusy(true);
  params.setBulkResult(null);
  setReplacePreview(null);
  try {
    const selectedRows = await collectSelectedOffers({
      selected,
      total,
      listFilters,
      sortOptions,
      assertOfferWriteSession: params.assertOfferWriteSession,
    });
    params.assertOfferWriteSession();
    const { confirmApplied, skipped } = classifyOffersForReplace(selected, selectedRows, host);
    params.openConfirm({
      title: L("Replace domain"),
      message: buildReplaceConfirmMessage(confirmApplied, selected.length, skipped.length, host),
      tone: "danger",
      confirmLabel: L("Replace"),
      onConfirm: () =>
        void applyOffersReplace({
          qc,
          name,
          selected,
          selectedRows,
          skipped,
          host,
          offersIdentity,
          assertOfferWriteSession: params.assertOfferWriteSession,
          setBulkBusy: params.setBulkBusy,
          setReplaceProgress,
          setReplacePreview,
          setSelected,
          setReplaceUnresolved,
          setReplaceDomain,
          setBulkResult: params.setBulkResult,
        }),
    });
  } catch (error) {
    params.setBulkResult({ updated: 0, failed: [], error: (error as Error).message });
  } finally {
    params.setBulkBusy(false);
  }
}

export function useOfferDomainReplace(params: UseOfferDomainReplaceParams) {
  const { setSelected, selectionEpoch } = params;
  const qc = useQueryClient();
  const [replaceDomain, setReplaceDomain] = useState("");
  const [replacePreview, setReplacePreview] = useState<ReplacePreviewState | null>(null);
  const [replaceUnresolved, setReplaceUnresolved] = useState<ReplaceUnresolvedState | null>(null);
  const [replaceProgress, setReplaceProgress] = useState<ReplaceProgressState | null>(null);

  const runReplaceDomain = async () => {
    const host = replaceDomain.trim().toLowerCase();
    if (!host || params.selected.length === 0 || params.unknownUnresolved || replaceUnresolved) return;
    await prepareOffersReplace({
      qc,
      params,
      host,
      setReplacePreview,
      setReplaceUnresolved,
      setReplaceProgress,
      setReplaceDomain,
    });
  };

  const reconcileReplaceDomain = () =>
    replaceUnresolved
      ? reconcileOffersReplace({
          qc,
          replaceUnresolved,
          selectionEpoch,
          assertOfferWriteSession: params.assertOfferWriteSession,
          setBulkBusy: params.setBulkBusy,
          setReplacePreview,
          setSelected,
          setReplaceUnresolved,
          setBulkResult: params.setBulkResult,
        })
      : Promise.resolve();

  return {
    replaceDomain,
    setReplaceDomain,
    replacePreview,
    setReplacePreview,
    replaceUnresolved,
    replaceProgress,
    runReplaceDomain,
    reconcileReplaceDomain,
  };
}
