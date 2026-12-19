/**
 * @module web/src/pages/entity-editor/useFlowEditorState
 * Hook managing Flow Schema rows, independent pools, monitoring tasks, and payload dirty-state tracking.
 */
import { useEffect, useRef, useState } from "react";
import type { MonitoringDraft } from "../../components/FlowMonitoringDrafts";
import type { FlowSchemaMode } from "../../../../shared/flow-schema";
import type { EntityName } from "../../lib/entities";
import {
  flowFilterCount,
  flowMonitoringCount,
  type FlowCountState,
  type FlowFilterDraftCount,
} from "../../lib/flow-display";
import { useFlowMonitoringTasks } from "../../lib/flow-monitoring";
import type { FlowPoolEntry } from "../../lib/flow-pools";
import type { FlowRowEntry } from "./types";

/**
 * Options for {@link useFlowEditorState}.
 */
export interface UseFlowEditorStateOptions {
  name: EntityName;
  id: string | undefined;
  isNew: boolean;
  seenQData: unknown;
  qIsError: boolean;
  filtersValue: string;
}

/**
 * Serializes Flow Schema, pool, and monitoring draft state for dirty comparison.
 */
export function buildFlowPayloadSignature(params: {
  schemaRows: FlowRowEntry[];
  schemaMode: FlowSchemaMode | null;
  landingPool: FlowPoolEntry[];
  offerPool: FlowPoolEntry[];
  monitoringDrafts: MonitoringDraft[];
}): string {
  return JSON.stringify({
    schemaRows: params.schemaRows,
    schemaMode: params.schemaMode,
    landingPool: params.landingPool,
    offerPool: params.offerPool,
    monitoringDrafts: params.monitoringDrafts.map((draft) => draft.form),
  });
}

function useFlowPayloadSnapshots(flowPayloadNow: string) {
  const flowPayloadNowRef = useRef(flowPayloadNow);
  const flowPayloadCleanRef = useRef(flowPayloadNow);
  const [pendingPayloadClean, setPendingPayloadClean] = useState<string | null>(null);
  const submittedPayloadSnapshot = useRef<string>("");
  const [pendingRecoveryBaseline, setPendingRecoveryBaseline] = useState<{ form: string; payload: string } | null>(
    null,
  );
  const recoveryBaselineRef = useRef<{ form: string; payload: string } | null>(null);

  useEffect(() => {
    if (pendingRecoveryBaseline !== null) recoveryBaselineRef.current = pendingRecoveryBaseline;
  }, [pendingRecoveryBaseline]);

  useEffect(() => {
    flowPayloadNowRef.current = flowPayloadNow;
  }, [flowPayloadNow]);

  useEffect(() => {
    if (pendingPayloadClean !== null) flowPayloadCleanRef.current = pendingPayloadClean;
  }, [pendingPayloadClean]);

  const markPayloadSubmitted = () => {
    submittedPayloadSnapshot.current = flowPayloadNowRef.current;
  };
  const markPayloadClean = (payload?: string) => {
    flowPayloadCleanRef.current = payload ?? submittedPayloadSnapshot.current;
  };
  const isPayloadDirty = () => flowPayloadNowRef.current !== flowPayloadCleanRef.current;

  return {
    submittedPayloadSnapshot,
    recoveryBaselineRef,
    setPendingPayloadClean,
    setPendingRecoveryBaseline,
    markPayloadSubmitted,
    markPayloadClean,
    isPayloadDirty,
  };
}

/**
 * Manages Flow-specific Schema, pool, monitoring, and payload dirty-snapshot state.
 */
export function useFlowEditorState({ name, id, isNew, seenQData, qIsError, filtersValue }: UseFlowEditorStateOptions) {
  const [filterDraftCount, setFilterDraftCount] = useState<FlowFilterDraftCount>();
  const [monitoringDrafts, setMonitoringDrafts] = useState<MonitoringDraft[]>([]);
  const [validateMonitoring, setValidateMonitoring] = useState(false);
  const [schemaRows, setSchemaRows] = useState<FlowRowEntry[]>([]);
  const [schemaMode, setSchemaMode] = useState<FlowSchemaMode | null>("landings");
  const [landingPool, setLandingPool] = useState<FlowPoolEntry[]>([]);
  const [offerPool, setOfferPool] = useState<FlowPoolEntry[]>([]);
  const [schemaRevision, setSchemaRevision] = useState<string>();
  const [runtimeRevision, setRuntimeRevision] = useState<string>();
  const [schemaLoadError, setSchemaLoadError] = useState("");
  const [schemaTransferError, setSchemaTransferError] = useState("");
  const [monitoringFlowChanged, setMonitoringFlowChanged] = useState(false);

  const flowPayloadNow = buildFlowPayloadSignature({
    schemaRows,
    schemaMode,
    landingPool,
    offerPool,
    monitoringDrafts,
  });
  const snapshots = useFlowPayloadSnapshots(flowPayloadNow);

  const monitoringTasks = useFlowMonitoringTasks(
    name === "flows" && !isNew ? id : undefined,
    name === "flows" && !isNew && seenQData !== null && !qIsError,
  );

  const savedFilterCount: FlowCountState =
    !isNew && seenQData === null
      ? { status: qIsError ? "error" : "loading" }
      : flowFilterCount(filtersValue, filterDraftCount);

  const savedMonitoringCount: FlowCountState = isNew
    ? { status: "known", count: monitoringDrafts.length }
    : qIsError
      ? { status: "error" }
      : flowMonitoringCount(monitoringTasks);

  return {
    filterDraftCount,
    setFilterDraftCount,
    monitoringDrafts,
    setMonitoringDrafts,
    validateMonitoring,
    setValidateMonitoring,
    schemaRows,
    setSchemaRows,
    schemaMode,
    setSchemaMode,
    landingPool,
    setLandingPool,
    offerPool,
    setOfferPool,
    schemaRevision,
    setSchemaRevision,
    runtimeRevision,
    setRuntimeRevision,
    schemaLoadError,
    setSchemaLoadError,
    schemaTransferError,
    setSchemaTransferError,
    monitoringFlowChanged,
    setMonitoringFlowChanged,
    ...snapshots,
    monitoringTasks,
    savedFilterCount,
    savedMonitoringCount,
  };
}
