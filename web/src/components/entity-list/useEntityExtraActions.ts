/**
 * @module web/src/components/entity-list/useEntityExtraActions
 * Offer CSV import and domain/group row mutation hooks for MantineEntityList.
 */
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { apiFetch, ApiError } from "../../lib/api";
import { deleteEntity, type EntityName, type EntityRow } from "../../lib/entities";
import { refreshEntityCache } from "../../lib/entity-cache";
import { groupOccupancyDetail, occupancyTotal, type GroupOccupancy } from "../../lib/groups-occupancy";
import i18n from "../../lib/i18n";
import { L } from "../../lib/ui-label";

import { entityTr, parseCsvRows, type ImportPreviewState, type PendingConfirm } from "./types";

/**
 * Manages offer CSV dry-run preview and confirmed import.
 */
export function useOfferCsvImport(onResetCsvInput: () => void) {
  const qc = useQueryClient();
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<ImportPreviewState | null>(null);
  const [importRows, setImportRows] = useState<Array<Record<string, unknown>>>([]);

  const handleOfferCsvFile = async (file: File | undefined) => {
    if (!file) return;
    setImportError(null);
    setImportPreview(null);
    try {
      const rows = parseCsvRows(await file.text());
      if (rows.length === 0) {
        setImportError(i18n.t("csvImport.empty", { defaultValue: "No rows parsed from the CSV file." }));
        return;
      }
      setImportRows(rows);
      setImportBusy(true);
      const preview = await apiFetch<{
        ok: true;
        total: number;
        valid: number;
        skipped: Array<{ index: number; reason: string }>;
        failed: Array<{ index: number; reason: string }>;
      }>(`/api/admin/offers/import`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rows, dryRun: true }),
      });
      setImportPreview({ ...preview });
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "CSV import failed");
    } finally {
      setImportBusy(false);
    }
  };

  const confirmOfferImport = async () => {
    if (importRows.length === 0 || importBusy || !importPreview) return;
    setImportBusy(true);
    try {
      const result = await apiFetch<{
        ok: true;
        total: number;
        valid: number;
        inserted: number;
        skipped: Array<{ index: number; reason: string }>;
        failed: Array<{ index: number; reason: string }>;
      }>(`/api/admin/offers/import`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rows: importRows, dryRun: false }),
      });
      setImportPreview({
        total: importPreview.total,
        valid: result.inserted + result.failed.length,
        skipped: result.skipped,
        failed: result.failed,
      });
      void refreshEntityCache(qc, "offers");
      onResetCsvInput();
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "CSV import failed");
    } finally {
      setImportBusy(false);
    }
  };

  return {
    importBusy,
    importError,
    setImportError,
    importPreview,
    setImportPreview,
    handleOfferCsvFile,
    confirmOfferImport,
  };
}

function useDomainRowActions(name: EntityName, openConfirm: (request: PendingConfirm) => void) {
  const qc = useQueryClient();
  const [cfBusyId, setCfBusyId] = useState<string | null>(null);
  const [cfError, setCfError] = useState<string | null>(null);
  const [recheckBusyIds, setRecheckBusyIds] = useState<string[]>([]);
  const recheckInFlight = useRef<Set<string>>(new Set());
  const [recheckError, setRecheckError] = useState<string | null>(null);

  const applyCfAction = async (row: EntityRow, action: "attach" | "detach") => {
    if (name !== "domains") return;
    setCfBusyId(String(row.id));
    setCfError(null);
    try {
      await apiFetch(`/api/admin/domains/${row.id}/${action}`, { method: "POST" });
      await qc.invalidateQueries({ queryKey: ["entities", "domains"] });
    } catch (error) {
      setCfError((error as Error).message || entityTr("entityList.cfOperationFailed", "cloudflare operation failed"));
    } finally {
      setCfBusyId(null);
    }
  };

  const toggleCf = (row: EntityRow) => {
    if (name !== "domains") return;
    if (row.cf_status !== "attached") {
      void applyCfAction(row, "attach");
      return;
    }
    const hostname = String(row.hostname ?? row.id);
    openConfirm({
      title: i18n.t("domains.detachConfirmTitle", { defaultValue: "Detach from Cloudflare" }),
      message: i18n.t("domains.detachConfirmBody", {
        hostname,
        defaultValue: `Detach "${hostname}" from Cloudflare? Its custom domain binding will be removed and the hostname stops serving tracker traffic until it is attached again.`,
      }),
      tone: "danger",
      confirmLabel: i18n.t("domains.detachConfirmAction", { defaultValue: "Detach" }),
      onConfirm: () => void applyCfAction(row, "detach"),
    });
  };

  const recheckDomain = async (row: EntityRow) => {
    if (name !== "domains") return;
    const id = String(row.id);
    if (recheckInFlight.current.has(id)) return;
    recheckInFlight.current.add(id);
    setRecheckBusyIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
    setRecheckError(null);
    try {
      await apiFetch(`/api/admin/domains/${id}/check`, { method: "POST" });
      await qc.invalidateQueries({ queryKey: ["entities", "domains"] });
    } catch (error) {
      setRecheckError(
        error instanceof ApiError && error.status === 409
          ? L("Domain changed during recheck")
          : (error as Error).message || entityTr("entityList.domainCheckFailed", "domain check failed"),
      );
    } finally {
      recheckInFlight.current.delete(id);
      setRecheckBusyIds((ids) => ids.filter((busy) => busy !== id));
    }
  };

  return { cfBusyId, cfError, setCfError, recheckBusyIds, recheckError, setRecheckError, toggleCf, recheckDomain };
}

function useGroupDeleteAction(name: EntityName, openConfirm: (request: PendingConfirm) => void) {
  const qc = useQueryClient();
  const [groupDeleteBusyId, setGroupDeleteBusyId] = useState<string | null>(null);
  const [groupDeleteError, setGroupDeleteError] = useState<string | null>(null);

  const doDeleteGroup = async (id: string) => {
    setGroupDeleteBusyId(id);
    setGroupDeleteError(null);
    try {
      await deleteEntity("groups", id);
      await refreshEntityCache(qc, "groups", [id]);
      await qc.invalidateQueries({ queryKey: ["entities", "groups"] });
    } catch (error) {
      setGroupDeleteError((error as Error).message || entityTr("entityList.deleteFailed", "delete failed"));
    } finally {
      setGroupDeleteBusyId(null);
    }
  };

  const confirmDeleteGroup = (row: EntityRow) => {
    if (name !== "groups") return;
    const id = String(row.id);
    const groupLabel = String(row.name ?? row.id);
    const occupancy = row["occupancy"] as GroupOccupancy | null;
    const inUse = row["occupancy_status"] !== "unavailable" && occupancyTotal(occupancy) > 0;
    const detail = groupOccupancyDetail(occupancy, L);
    openConfirm({
      title: L("Delete"),
      message: inUse
        ? i18n.t("groups.deleteInUse", {
            defaultValue: `Group "${groupLabel}" is referenced by {{total}} objects ({{detail}}). Groups in use cannot be archived until those references are removed or reassigned.`,
            name: groupLabel,
            total: occupancyTotal(occupancy),
            detail,
          })
        : i18n.t("groups.deleteEmpty", {
            defaultValue: `Delete group "${groupLabel}"? It will be archived and can be restored from Archive.`,
            name: groupLabel,
          }),
      tone: "danger",
      confirmLabel: i18n.t("bulk.deleteConfirmAction", { defaultValue: "Archive" }),
      onConfirm: () => void doDeleteGroup(id),
    });
  };

  return { groupDeleteBusyId, groupDeleteError, setGroupDeleteError, confirmDeleteGroup };
}

/**
 * Manages domain Cloudflare/DNS actions and group delete confirmation.
 */
export function useDomainAndGroupRowActions(name: EntityName, openConfirm: (request: PendingConfirm) => void) {
  const domainActions = useDomainRowActions(name, openConfirm);
  const groupActions = useGroupDeleteAction(name, openConfirm);
  return { ...domainActions, ...groupActions };
}
