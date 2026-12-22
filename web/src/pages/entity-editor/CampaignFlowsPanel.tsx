/**
 * @module web/src/pages/entity-editor/CampaignFlowsPanel
 * Right-hand Flows management panel inside CampaignEditorSection (toolbar, table, and progression summary).
 */
import type { Dispatch, SetStateAction } from "react";
import { ActionIcon, Button, NativeSelect } from "@mantine/core";
import { useTranslation } from "react-i18next";
import CampaignFlowsTable from "../../components/CampaignFlowsTable";
import FlowFavouriteFilter from "../../components/FlowFavouriteFilter";
import FlowFavouriteInsert from "../../components/FlowFavouriteInsert";
import FlowProgressionSummary from "../../components/FlowProgressionSummary";
import { Icon } from "../../components/icons";
import type { CampaignFlowAssociationPatch } from "../../lib/flow-associations";
import { safeErrorMessage } from "../../lib/safe-error";
import { nowMs } from "./constants";
import type { EditorConfirmState, FlowStatsRange } from "./types";

/**
 * Props for {@link CampaignFlowsPanel}.
 */
export interface CampaignFlowsPanelProps {
  id: string | undefined;
  isNew: boolean;
  savePending?: boolean;
  campaignFlows: Array<Record<string, unknown>>;
  flowsLoading: boolean;
  flowsError: Error | null;
  refetchFlows: () => Promise<unknown>;
  flowStats: Map<string, { clicks: number; uniques: number; bots: number }>;
  refetchFlowStats: () => Promise<unknown>;
  favouriteFlowsOnly: boolean;
  setFavouriteFlowsOnly: (next: boolean) => void;
  statsRange: FlowStatsRange;
  setStatsRange: (next: FlowStatsRange) => void;
  progressionFlowId: string | null;
  setProgressionFlowId: Dispatch<SetStateAction<string | null>>;
  progressionRange: { since: string; until: string };
  setProgressionMoment: (next: number) => void;
  flowActionError: string;
  associationBusy: string | null;
  setAssociationBusy: (next: string | null) => void;
  associationReset: number;
  patchAssociation: (flowId: string, patch: CampaignFlowAssociationPatch) => void;
  clonePending: boolean;
  archivePending: boolean;
  onCloneFlow: (flow: Record<string, unknown>) => void;
  onDetachFlow: (flowId: string) => void;
  onArchiveFlow: (flowId: string) => void;
  onOpenCreateFlow: () => void;
  onOpenAttachFlow: () => void;
  onOpenFlowEditor: (flowId: string) => void;
  setEditorConfirm: (next: EditorConfirmState | null) => void;
}

function CampaignFlowsRangeTools({
  statsRange,
  setStatsRange,
  setProgressionMoment,
  onRefresh,
}: Pick<CampaignFlowsPanelProps, "statsRange" | "setStatsRange" | "setProgressionMoment"> & {
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="ml-auto flex items-center gap-2">
      <NativeSelect
        aria-label={t("common.timeRange", { defaultValue: "Time range" })}
        style={{ width: 170 }}
        data={[
          { value: "24h", label: t("campaign.flows.rangeToday", { defaultValue: "Today" }) },
          { value: "7d", label: t("campaign.flows.range7d", { defaultValue: "Last 7 days" }) },
          { value: "30d", label: t("campaign.flows.range30d", { defaultValue: "Last 30 days" }) },
        ]}
        value={statsRange}
        onChange={(e) => {
          setStatsRange(e.currentTarget.value as FlowStatsRange);
          setProgressionMoment(nowMs());
        }}
      />
      <ActionIcon
        variant="default"
        size="input-sm"
        aria-label={t("common.refresh", { defaultValue: "Refresh" })}
        onClick={onRefresh}
      >
        <Icon name="refresh" width={18} height={18} className="text-[var(--tc-text-muted)]" />
      </ActionIcon>
    </div>
  );
}

function CampaignFlowsToolbar({
  id,
  isNew,
  savePending,
  favouriteFlowsOnly,
  setFavouriteFlowsOnly,
  statsRange,
  setStatsRange,
  setProgressionMoment,
  onOpenCreateFlow,
  onOpenAttachFlow,
  onRefresh,
}: Pick<
  CampaignFlowsPanelProps,
  | "id"
  | "isNew"
  | "savePending"
  | "favouriteFlowsOnly"
  | "setFavouriteFlowsOnly"
  | "statsRange"
  | "setStatsRange"
  | "setProgressionMoment"
  | "onOpenCreateFlow"
  | "onOpenAttachFlow"
> & { onRefresh: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="action-primary"
        type="button"
        disabled={Boolean(savePending)}
        loading={Boolean(isNew && savePending)}
        onClick={onOpenCreateFlow}
      >
        {t("campaign.flows.create", { defaultValue: "Create Flow" })}
      </Button>
      <FlowFavouriteFilter value={favouriteFlowsOnly} onChange={setFavouriteFlowsOnly} />
      <Button
        type="button"
        variant="default"
        data-testid="campaign-flow-attach"
        disabled={Boolean(savePending)}
        title={t("campaign.flows.attachOrImportTitle", {
          defaultValue: "Attach a shared Flow or import an existing Flow as an independent copy",
        })}
        onClick={onOpenAttachFlow}
      >
        {t("campaign.flows.attachOrImport", { defaultValue: "Attach / Import Flow" })}
      </Button>
      <FlowFavouriteInsert
        key={id ?? "new"}
        campaignId={id ?? ""}
        disabled={isNew}
        onShowAllFlows={() => setFavouriteFlowsOnly(false)}
      />
      <CampaignFlowsRangeTools
        statsRange={statsRange}
        setStatsRange={setStatsRange}
        setProgressionMoment={setProgressionMoment}
        onRefresh={onRefresh}
      />
    </div>
  );
}

function promptFlowAction(
  setEditorConfirm: CampaignFlowsPanelProps["setEditorConfirm"],
  title: string,
  message: string,
  confirmLabel: string,
  onConfirm: () => void,
) {
  setEditorConfirm({ title, message, confirmLabel, tone: "danger", onConfirm });
}

function FlowsEmptyOrError({
  isNew,
  flowsLoading,
  flowsError,
  refetchFlows,
  emptyCount,
  favouriteFlowsOnly,
}: {
  isNew: boolean;
  flowsLoading: boolean;
  flowsError: Error | null;
  refetchFlows: () => Promise<unknown>;
  emptyCount: boolean;
  favouriteFlowsOnly: boolean;
}) {
  if (isNew) return <p className="mt-16 text-center text-sm text-[var(--tc-muted)]">There are no flows yet.</p>;
  if (flowsLoading)
    return (
      <p role="status" className="mt-8 text-sm text-[var(--tc-muted)]">
        Loading flows...
      </p>
    );
  if (flowsError) {
    return (
      <div role="alert" className="mt-4 text-sm text-[var(--tc-danger)]">
        <p>{safeErrorMessage(flowsError, "Could not load flows.")}</p>
        <Button type="button" variant="default" className="mt-2" onClick={() => void refetchFlows()}>
          Retry flows
        </Button>
      </div>
    );
  }
  if (emptyCount) {
    return (
      <p className="mt-16 text-center text-sm text-[var(--tc-muted)]">
        {favouriteFlowsOnly ? "No favourite flows in this Campaign." : "There are no flows yet."}
      </p>
    );
  }
  return null;
}

function CampaignFlowsBody(props: CampaignFlowsPanelProps) {
  const {
    isNew,
    flowsLoading,
    flowsError,
    refetchFlows,
    campaignFlows,
    favouriteFlowsOnly,
    flowStats,
    associationBusy,
    setAssociationBusy,
    associationReset,
    progressionFlowId,
    setProgressionFlowId,
    setProgressionMoment,
    clonePending,
    archivePending,
    patchAssociation,
    onOpenFlowEditor,
    onCloneFlow,
    onDetachFlow,
    onArchiveFlow,
    setEditorConfirm,
  } = props;
  const placeholder = FlowsEmptyOrError({
    isNew,
    flowsLoading,
    flowsError,
    refetchFlows,
    emptyCount: campaignFlows.length === 0,
    favouriteFlowsOnly,
  });
  if (placeholder) return placeholder;
  return (
    <CampaignFlowsTable
      flows={campaignFlows}
      flowStats={flowStats}
      associationBusy={associationBusy}
      associationReset={associationReset}
      progressionFlowId={progressionFlowId}
      clonePending={clonePending}
      archivePending={archivePending}
      onPatchAssociation={patchAssociation}
      onToggleProgression={(flowId) => {
        setProgressionFlowId((current) => (current === flowId ? null : flowId));
        setProgressionMoment(nowMs());
      }}
      onOpenEdit={onOpenFlowEditor}
      onClone={onCloneFlow}
      onDetach={(flowId, flowName) =>
        promptFlowAction(
          setEditorConfirm,
          "Detach flow",
          `Detach flow "${flowName}" from this Campaign?`,
          "Detach",
          () => {
            setAssociationBusy(flowId);
            onDetachFlow(flowId);
          },
        )
      }
      onArchive={(flowId, flowName) =>
        promptFlowAction(setEditorConfirm, "Archive flow", `Archive flow "${flowName}"?`, "Archive", () =>
          onArchiveFlow(flowId),
        )
      }
    />
  );
}

/**
 * Renders the Campaign Flows toolbar, flows table, and inline progression summary.
 */
export function CampaignFlowsPanel(props: CampaignFlowsPanelProps) {
  const { id, campaignFlows, progressionFlowId, progressionRange, setProgressionMoment, flowActionError } = props;
  const progressionFlow = campaignFlows.find((flow) => String(flow.id) === progressionFlowId);

  return (
    <div className="min-w-0 flex-1 px-6 py-4">
      <CampaignFlowsToolbar
        id={props.id}
        isNew={props.isNew}
        savePending={props.savePending}
        favouriteFlowsOnly={props.favouriteFlowsOnly}
        setFavouriteFlowsOnly={props.setFavouriteFlowsOnly}
        statsRange={props.statsRange}
        setStatsRange={props.setStatsRange}
        setProgressionMoment={setProgressionMoment}
        onOpenCreateFlow={props.onOpenCreateFlow}
        onOpenAttachFlow={props.onOpenAttachFlow}
        onRefresh={() => {
          void props.refetchFlows();
          void props.refetchFlowStats();
          setProgressionMoment(nowMs());
        }}
      />
      {flowActionError && (
        <p role="alert" data-testid="flow-action-error" className="mt-2 text-sm text-[var(--tc-danger)]">
          {flowActionError}
        </p>
      )}
      <CampaignFlowsBody {...props} />
      {progressionFlow && (
        <FlowProgressionSummary
          request={{ campaignId: String(id), flowId: String(progressionFlow.id), ...progressionRange }}
          flowName={String(progressionFlow.name ?? progressionFlow.id)}
          onRefresh={() => setProgressionMoment(nowMs())}
        />
      )}
    </div>
  );
}
