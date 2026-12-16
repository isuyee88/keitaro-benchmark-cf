/**
 * @module web/src/components/entity-list/useEntityBulkActions
 * Bulk selection, group assignment, state/clone/delete actions, and reconciliation hook.
 */
import { useCallback, useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";

import { runBulkGroupAssignment, type SelectionEpoch } from "../../lib/bulk-group";
import { bulkAssignGroup, type EntityName } from "../../lib/entities";
import i18n from "../../lib/i18n";
import { L } from "../../lib/ui-label";

import {
  applyBulkOutcome,
  fetchAllMatchingIds,
  reconcileUnresolvedBulk,
  runChunkedBulkPost,
} from "./bulkActionsHelpers";
import { REPORT_DIM, type BulkResultState, type PendingConfirm, type UnresolvedBulkState } from "./types";
import { useOfferDomainReplace } from "./useOfferDomainReplace";

/** Input parameters for `useEntityBulkActions`. */
export interface UseEntityBulkActionsParams {
  name: EntityName;
  selected: string[];
  setSelected: React.Dispatch<React.SetStateAction<string[]>>;
  pageIds: string[];
  total: number;
  scopeActionable: boolean;
  selectionEpoch: SelectionEpoch;
  listFilters: Record<string, unknown>;
  sortOptions: Record<string, unknown>;
  offersIdentity?: string;
  campaignsIdentity?: string;
  assertListSession: () => void;
  assertOfferWriteSession: () => void;
  openConfirm: (request: PendingConfirm) => void;
}

type BulkStateSetters = {
  bulkBusy: boolean;
  selectAllBusy: boolean;
  unknownUnresolved: boolean;
  bulkGroup: string;
  unresolved: UnresolvedBulkState | null;
  setBulkGroup: React.Dispatch<React.SetStateAction<string>>;
  setBulkBusy: React.Dispatch<React.SetStateAction<boolean>>;
  setSelectAllBusy: React.Dispatch<React.SetStateAction<boolean>>;
  setBulkResult: React.Dispatch<React.SetStateAction<BulkResultState | null>>;
  setUnresolved: React.Dispatch<React.SetStateAction<UnresolvedBulkState | null>>;
};

function computeInvertedSelection(current: string[], pageIds: string[]): string[] {
  const next = new Set(current);
  for (const id of pageIds) {
    if (next.has(id)) next.delete(id);
    else next.add(id);
  }
  return [...next];
}

function openBulkReportConfirm({
  name,
  selected,
  openConfirm,
  setBulkResult,
  navigate,
}: {
  name: EntityName;
  selected: string[];
  openConfirm: (request: PendingConfirm) => void;
  setBulkResult: React.Dispatch<React.SetStateAction<BulkResultState | null>>;
  navigate: ReturnType<typeof useNavigate>;
}) {
  const dim = REPORT_DIM[name];
  if (!dim) return;
  const encoded = `in:${selected.join(",")}`;
  if (encoded.length > 120) {
    setBulkResult({
      updated: 0,
      failed: [],
      error: i18n.t("bulk.reportTooMany", {
        defaultValue:
          "Selection is too large for a shared report URL (limit 120 characters). Narrow the selection and retry.",
      }),
    });
    return;
  }
  openConfirm({
    title: L("Report"),
    message: i18n.t("bulk.reportConfirm", {
      defaultValue: `Open a report for {{count}} selected ${name}?`,
      count: selected.length,
      name,
    }),
    tone: "default",
    confirmLabel: L("Open"),
    onConfirm: () => navigate(`/reports/create?dims=${dim}&filter_${dim}=${encodeURIComponent(encoded)}`),
  });
}

function useBulkSelectionAndAssign(params: UseEntityBulkActionsParams, state: BulkStateSetters) {
  const qc = useQueryClient();
  const { name, selected, setSelected, pageIds, total, scopeActionable, selectionEpoch } = params;

  const invertPage = () => {
    if (scopeActionable) setSelected((current) => computeInvertedSelection(current, pageIds));
  };

  const selectAllMatching = async () => {
    if (total === 0 || !scopeActionable) return;
    state.setSelectAllBusy(true);
    state.setBulkResult(null);
    try {
      const res = await fetchAllMatchingIds({
        name,
        total,
        listFilters: params.listFilters,
        sortOptions: params.sortOptions,
        selectionEpoch,
        assertListSession: params.assertListSession,
      });
      if (res) setSelected(res.ids);
    } catch (error) {
      state.setBulkResult({ updated: 0, failed: [], error: (error as Error).message });
    } finally {
      state.setSelectAllBusy(false);
    }
  };

  const executeBulkAssign = async (targetGroup: string) => {
    const epoch = selectionEpoch.current();
    state.setBulkBusy(true);
    state.setBulkResult(null);
    try {
      const outcome = await runBulkGroupAssignment({
        ids: selected,
        epoch,
        isCurrent: selectionEpoch.isCurrent,
        assign: async (chunk) => {
          params.assertListSession();
          const result = await bulkAssignGroup(name, chunk, targetGroup);
          params.assertListSession();
          return result;
        },
      });
      await applyBulkOutcome({
        qc,
        name,
        action: "assign",
        targetGroup,
        outcome,
        epoch,
        isCurrent: selectionEpoch.isCurrent,
        offersIdentity: params.offersIdentity,
        campaignsIdentity: params.campaignsIdentity,
        setUnresolved: state.setUnresolved,
        setBulkResult: state.setBulkResult,
        setSelected,
        onSuccessClear: () => state.setBulkGroup(""),
      });
    } finally {
      state.setBulkBusy(false);
    }
  };

  const runBulkAssign = () => {
    if (!state.bulkGroup || selected.length === 0 || !scopeActionable || state.unknownUnresolved) return;
    const targetGroup = state.bulkGroup;
    params.openConfirm({
      title: L("Assign group"),
      message: i18n.t("bulk.assignConfirm", {
        defaultValue: `Assign {{count}} selected ${name} to group "{{group}}"?`,
        count: selected.length,
        name,
        group: targetGroup,
      }),
      tone: "default",
      confirmLabel: L("Assign"),
      onConfirm: () => void executeBulkAssign(targetGroup),
    });
  };

  return { invertPage, selectAllMatching, runBulkAssign };
}

function useBulkMutationsAndReconcile(params: UseEntityBulkActionsParams, state: BulkStateSetters) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { name, selected, setSelected, scopeActionable, selectionEpoch } = params;

  const reconcileUnknown = async () => {
    if (!state.unresolved) return;
    const epoch = selectionEpoch.current();
    state.setBulkBusy(true);
    try {
      await reconcileUnresolvedBulk({
        qc,
        name,
        unresolved: state.unresolved,
        selectionEpoch,
        assertListSession: params.assertListSession,
        setBulkResult: state.setBulkResult,
        setSelected,
        setUnresolved: state.setUnresolved,
      });
    } catch (error) {
      if (selectionEpoch.isCurrent(epoch)) {
        state.setBulkResult((current) => (current ? { ...current, error: (error as Error).message } : current));
      }
    } finally {
      state.setBulkBusy(false);
    }
  };

  const executeBulkAction = async (opts: {
    action: "state" | "clone" | "delete";
    endpoint: string;
    payload: (chunk: string[]) => Record<string, unknown>;
    stateValue?: string;
  }) => {
    if (selected.length === 0 || !scopeActionable || state.unknownUnresolved || state.bulkBusy || state.selectAllBusy)
      return;
    const epoch = selectionEpoch.current();
    state.setBulkBusy(true);
    state.setBulkResult(null);
    try {
      const outcome = await runChunkedBulkPost({
        ids: selected,
        epoch,
        isCurrent: selectionEpoch.isCurrent,
        endpoint: opts.endpoint,
        payload: opts.payload,
        assertListSession: params.assertListSession,
      });
      await applyBulkOutcome({
        qc,
        name,
        action: opts.action,
        targetGroup: "",
        stateValue: opts.stateValue,
        outcome,
        epoch,
        isCurrent: selectionEpoch.isCurrent,
        offersIdentity: params.offersIdentity,
        campaignsIdentity: params.campaignsIdentity,
        setUnresolved: state.setUnresolved,
        setBulkResult: state.setBulkResult,
        setSelected,
      });
    } finally {
      state.setBulkBusy(false);
    }
  };

  const runBulkReport = () => {
    if (selected.length === 0 || !scopeActionable || state.bulkBusy) return;
    openBulkReportConfirm({
      name,
      selected,
      openConfirm: params.openConfirm,
      setBulkResult: state.setBulkResult,
      navigate,
    });
  };

  return { reconcileUnknown, executeBulkAction, runBulkReport };
}

function buildBulkActionShortcuts(
  name: EntityName,
  selectedCount: number,
  openConfirm: (request: PendingConfirm) => void,
  executeBulkAction: (opts: {
    action: "state" | "clone" | "delete";
    endpoint: string;
    payload: (chunk: string[]) => Record<string, unknown>;
    stateValue?: string;
  }) => Promise<void>,
) {
  return {
    runBulkEnable: () =>
      void executeBulkAction({
        action: "state",
        endpoint: `/api/admin/${name}/bulk-state`,
        payload: (chunk) => ({ ids: chunk, state: "active" }),
        stateValue: "active",
      }),
    runBulkDisable: () => {
      const off = name === "campaigns" ? "inactive" : "paused";
      void executeBulkAction({
        action: "state",
        endpoint: `/api/admin/${name}/bulk-state`,
        payload: (chunk) => ({ ids: chunk, state: off }),
        stateValue: off,
      });
    },
    runBulkClone: () =>
      void executeBulkAction({
        action: "clone",
        endpoint: `/api/admin/${name}/bulk-clone`,
        payload: (chunk) => ({ ids: chunk }),
      }),
    runBulkDelete: () =>
      openConfirm({
        title: L("Delete"),
        message: i18n.t("bulk.deleteConfirm", {
          defaultValue: `Delete {{count}} selected ${name}? They are archived and can be restored from Archive.`,
          count: selectedCount,
          name,
        }),
        tone: "danger",
        confirmLabel: i18n.t("bulk.deleteConfirmAction", { defaultValue: "Archive" }),
        onConfirm: () =>
          void executeBulkAction({
            action: "delete",
            endpoint: `/api/admin/${name}/bulk-delete`,
            payload: (chunk) => ({ ids: chunk }),
          }),
      }),
  };
}

/**
 * Manages bulk entity actions (select-all, invert, group assign, state/clone/delete, report, replace-domain, and reconciliation).
 */
export function useEntityBulkActions(params: UseEntityBulkActionsParams) {
  const { name, selected, setSelected, total, selectionEpoch, listFilters, sortOptions, offersIdentity } = params;
  const [bulkGroup, setBulkGroup] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [selectAllBusy, setSelectAllBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState<BulkResultState | null>(null);
  const [unresolved, setUnresolved] = useState<UnresolvedBulkState | null>(null);
  const unknownUnresolved = unresolved !== null;

  const state: BulkStateSetters = {
    bulkBusy,
    selectAllBusy,
    unknownUnresolved,
    bulkGroup,
    unresolved,
    setBulkGroup,
    setBulkBusy,
    setSelectAllBusy,
    setBulkResult,
    setUnresolved,
  };
  const domainReplace = useOfferDomainReplace({
    name,
    selected,
    setSelected,
    total,
    unknownUnresolved,
    selectionEpoch,
    listFilters,
    sortOptions,
    offersIdentity,
    assertOfferWriteSession: params.assertOfferWriteSession,
    openConfirm: params.openConfirm,
    setBulkBusy,
    setBulkResult,
  });
  const resetBulkUiState = useCallback(() => {
    setBulkResult(null);
    setBulkGroup("");
  }, []);
  const selectionHandlers = useBulkSelectionAndAssign(params, state);
  const { reconcileUnknown, executeBulkAction, runBulkReport } = useBulkMutationsAndReconcile(params, state);

  return {
    bulkGroup,
    setBulkGroup,
    bulkBusy,
    selectAllBusy,
    bulkResult,
    setBulkResult,
    unresolved,
    unknownUnresolved,
    ...domainReplace,
    resetBulkUiState,
    ...selectionHandlers,
    reconcileUnknown,
    ...buildBulkActionShortcuts(name, selected.length, params.openConfirm, executeBulkAction),
    runBulkReport,
  };
}
