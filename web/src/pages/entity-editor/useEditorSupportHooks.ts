/**
 * @module web/src/pages/entity-editor/useEditorSupportHooks
 * Supporting hooks for EntityEditor detail queries, leave guards, dialog layers, and form snapshots.
 */
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useSearchParams } from "react-router";
import type { LandingWorkspaceTab } from "../../components/LandingEditorWorkspace";
import { apiFetch } from "../../lib/api";
import { useDialogLayer } from "../../lib/dialog-layer";
import { entityConfig, getEntity, rowToForm } from "../../lib/entities";
import { registerEditTreeGuard } from "../../lib/entity-leave-guard";
import { flowTypeForm } from "../../lib/flow-type-form";
import { queryKeys } from "../../lib/query-keys";
import { canRead, canWrite, sessionIdentity, useMe } from "../../lib/use-me";
import type { DomainHostRow, EditorConfirmState, EntityEditorProps } from "./types";

/**
 * Manages URL-synced tab selection and Flow type tab gating.
 */
export function useEditorTabsState(
  editorTabs: readonly string[] | undefined,
  formIsDefault: string | number | undefined,
  isFlows: boolean,
) {
  const [searchParams, setSearchParams] = useSearchParams();
  const tabFromUrl = (raw: string | null) => (raw && editorTabs?.includes(raw) ? raw : (editorTabs?.[0] ?? ""));
  const [requestedTab, setTab] = useState(() => tabFromUrl(searchParams.get("tab")));
  const [seenTabParam, setSeenTabParam] = useState<string | null>(searchParams.get("tab"));
  const tabParam = searchParams.get("tab");
  if (seenTabParam !== tabParam) {
    setSeenTabParam(tabParam);
    setTab(tabFromUrl(tabParam));
  }
  const changeTab = (next: string) => {
    setTab(next);
    const params = new URLSearchParams(searchParams);
    if (next === (editorTabs?.[0] ?? "")) params.delete("tab");
    else params.set("tab", next);
    setSearchParams(params);
  };
  const flowType = flowTypeForm(formIsDefault, requestedTab);
  const tab = isFlows ? flowType.effectiveTab : requestedTab;
  return { searchParams, setSearchParams, changeTab, flowType, tab };
}

/**
 * Manages the entity form state, clean/submitted snapshots, and dirty checking.
 */
export function useEditorFormSnapshots(config: ReturnType<typeof entityConfig>) {
  const [form, setForm] = useState<Record<string, string | number>>(() => rowToForm(config));
  const formRef = useRef<Record<string, string | number>>(form);
  const cleanMirror = useRef<string>(JSON.stringify(rowToForm(config)));
  const [pendingClean, setPendingClean] = useState<string | null>(null);
  const submittedFormSnapshot = useRef<string>("");

  useEffect(() => {
    if (pendingClean !== null) cleanMirror.current = pendingClean;
  }, [pendingClean]);

  useEffect(() => {
    formRef.current = form;
  }, [form]);

  const markCleanSnapshot = (value: string) => {
    cleanMirror.current = value;
  };
  const markFormSubmitted = (value: Record<string, string | number>) => {
    submittedFormSnapshot.current = JSON.stringify(value);
  };
  const isFormDirty = () => JSON.stringify(formRef.current) !== cleanMirror.current;

  return {
    form,
    setForm,
    formRef,
    setPendingClean,
    submittedFormSnapshot,
    markCleanSnapshot,
    markFormSubmitted,
    isFormDirty,
  };
}

/**
 * Fetches entity detail and Landing page references with RBAC checks for Offers.
 */
export function useEntityDetailQueries(name: EntityEditorProps["name"], id: string | undefined, isNew: boolean) {
  const { me: sessionMe, loaded: meLoaded } = useMe();
  const offersReadable = name !== "offers" || (meLoaded && canRead(sessionMe, "offers"));
  const offersBlocked = name === "offers" && !(meLoaded && canWrite(sessionMe, "offers"));
  const offersIdentity = name === "offers" ? sessionIdentity() : undefined;

  const q = useQuery({
    queryKey: queryKeys.entities.detail(name, id!, offersIdentity),
    queryFn: () => {
      if (name === "offers" && (!offersReadable || offersIdentity !== sessionIdentity())) {
        throw new Error("offers read permission required");
      }
      return getEntity(name, id!);
    },
    enabled: !isNew && offersReadable,
    retry: false,
  });

  const landingRefsQ = useQuery({
    queryKey: ["landing", id, "references"],
    queryFn: () =>
      apiFetch<{
        ok: boolean;
        references: Array<{
          flow_id: number;
          flow_name: string;
          campaign_id: number | null;
          campaign_name: string | null;
        }>;
      }>(`/api/admin/landings/${encodeURIComponent(id!)}/references`),
    enabled: name === "landings" && !isNew && Boolean(id),
    staleTime: 30_000,
  });

  return { offersReadable, offersBlocked, offersIdentity, q, landingRefsQ };
}

/**
 * Registers navigation leave guards, Escape handling for Campaign editor, and dialog layer refs.
 */
export function useEditorGuardsAndLayers(params: {
  name: EntityEditorProps["name"];
  uiEditor: string;
  leaveTo: string;
  navigate: (to: string) => void;
  close: () => void;
  isFormDirty: () => boolean;
  isPayloadDirty: () => boolean;
  moreHosts: DomainHostRow[];
  inlineFlowDirty: boolean;
  flowOverlayId: string | null;
  flowOpen: boolean;
  attachOpen: boolean;
  mabOpen: boolean;
  editorConfirm: EditorConfirmState | null;
  requestCloseInlineFlow: () => void;
}) {
  const location = useLocation();
  const inlineFlowDialogRef = useRef<HTMLDivElement>(null);
  const entityModalDialogRef = useRef<HTMLDivElement>(null);
  const entityModalCloseRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const currentSearch = new URLSearchParams(location.search);
    return registerEditTreeGuard({
      isDirty: () =>
        params.isFormDirty() ||
        (params.name === "flows" && params.isPayloadDirty()) ||
        (params.name === "domains" && params.moreHosts.some((row) => row.value.trim() !== "")) ||
        (params.name === "campaigns" && params.inlineFlowDirty),
      stillEditing: (next) =>
        next.pathname === location.pathname &&
        (params.name !== "flows" || new URLSearchParams(next.search).get("flow") === currentSearch.get("flow")),
    });
  }, [params, location.pathname, location.search]);

  useEffect(() => {
    if (params.uiEditor !== "campaign") return;
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !params.flowOverlayId &&
        !params.flowOpen &&
        !params.attachOpen &&
        !params.mabOpen &&
        !params.editorConfirm
      ) {
        params.navigate(params.leaveTo);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [params]);

  const inlineFlowLayer = useDialogLayer(
    inlineFlowDialogRef,
    () => {
      if (params.flowOpen) params.requestCloseInlineFlow();
    },
    undefined,
    params.flowOpen,
  );
  const entityModalLayer = useDialogLayer(
    entityModalDialogRef,
    params.close,
    entityModalCloseRef,
    params.uiEditor !== "campaign",
  );

  return { inlineFlowDialogRef, entityModalDialogRef, entityModalCloseRef, inlineFlowLayer, entityModalLayer };
}

/**
 * Local UI state for tracking link copy feedback, Landing meta collapse, confirm dialog, and Domain hosts.
 */
export function useEditorLocalUiState() {
  const [copied, setCopied] = useState(false);
  const [trackingMethod, setTrackingMethod] = useState<"js" | "code">("js");
  const [landingMetaCollapsed, setLandingMetaCollapsed] = useState(false);
  const [landingTabOverride, setLandingTabOverride] = useState<LandingWorkspaceTab | null>(null);
  const [editorConfirm, setEditorConfirm] = useState<EditorConfirmState | null>(null);
  const [moreHosts, setMoreHosts] = useState<DomainHostRow[]>([]);
  const [seenQData, setSeenQData] = useState<unknown>(null);
  return {
    copied,
    setCopied,
    trackingMethod,
    setTrackingMethod,
    landingMetaCollapsed,
    setLandingMetaCollapsed,
    landingTabOverride,
    setLandingTabOverride,
    editorConfirm,
    setEditorConfirm,
    moreHosts,
    setMoreHosts,
    seenQData,
    setSeenQData,
  };
}
