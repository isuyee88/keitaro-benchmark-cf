/**
 * CampaignFlowsTable.tsx —— #676 / #719 从 EntityEditor.tsx 拆出 Campaign Flows 表，
 * 收敛至 Mantine 9 TcDataTable（同时减轻 EntityEditor.tsx 单文件体积）。
 */
import type { DataTableColumn } from "mantine-datatable";
import { useTranslation } from "react-i18next";
import FlowFavouriteButton from "./FlowFavouriteButton";
import TcDataTable from "./TcDataTable";
import { flowStatusLabel } from "../lib/flow-display";

type CampaignFlowsLabelResolver = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

export interface CampaignFlowStatsRow {
  clicks: number;
  uniques: number;
  bots: number;
}

export interface CampaignFlowsTableProps {
  flows: Array<Record<string, unknown>>;
  flowStats: Map<string, CampaignFlowStatsRow>;
  associationBusy: string | null;
  associationReset: number;
  progressionFlowId: string | null;
  clonePending: boolean;
  archivePending: boolean;
  onPatchAssociation: (flowId: string, patch: Record<string, unknown>) => void;
  onToggleProgression: (flowId: string) => void;
  onOpenEdit: (flowId: string) => void;
  onClone: (flow: Record<string, unknown>) => void;
  onDetach: (flowId: string, flowName: string) => void;
  onArchive: (flowId: string, flowName: string) => void;
}

function FlowNumericCell({
  label,
  testId,
  value,
  disabled,
  onCommit,
}: {
  label: string;
  testId: string;
  value: unknown;
  disabled: boolean;
  onCommit: (next: number) => void;
}) {
  return (
    <input
      key={`${String(value)}`}
      aria-label={label}
      className="tc-input w-16"
      data-testid={testId}
      type="number"
      min={0}
      max={10000}
      step={1}
      disabled={disabled}
      defaultValue={String(value ?? "")}
      onBlur={(e) => {
        const next = Number(e.target.value);
        if (!e.target.value.trim() || !Number.isInteger(next) || next < 0 || next > 10000) {
          e.target.value = String(value ?? 0);
          return;
        }
        if (next === Number(value)) return;
        onCommit(next);
      }}
    />
  );
}

function FlowActionsCell({
  f,
  busy,
  progressionFlowId,
  clonePending,
  archivePending,
  onToggleProgression,
  onOpenEdit,
  onClone,
  onDetach,
  onArchive,
}: {
  f: Record<string, unknown>;
  busy: boolean;
  progressionFlowId: string | null;
  clonePending: boolean;
  archivePending: boolean;
  onToggleProgression: (flowId: string) => void;
  onOpenEdit: (flowId: string) => void;
  onClone: (flow: Record<string, unknown>) => void;
  onDetach: (flowId: string, flowName: string) => void;
  onArchive: (flowId: string, flowName: string) => void;
}) {
  const { t } = useTranslation();
  const tr: CampaignFlowsLabelResolver = (key, defaultValue, values) => t(key, defaultValue, values ?? {});
  const id = String(f.id);
  const name = String(f.name ?? f.id);
  return (
    <div className="flex items-center justify-end gap-2">
      <button
        type="button"
        className="tc-link text-xs"
        aria-label={tr("campaignFlows.action.progressionAria", "Progression for {{name}}", { name })}
        aria-expanded={progressionFlowId === id}
        data-testid={`campaign-flow-progression-${f.id}`}
        onClick={() => onToggleProgression(id)}
      >
        {tr("campaignFlows.action.progression", "LP/Offer")}
      </button>
      <button
        type="button"
        className="tc-link text-xs"
        data-testid={`campaign-flow-edit-${f.id}`}
        onClick={() => onOpenEdit(id)}
      >
        {tr("campaignFlows.action.edit", "Edit")}
      </button>
      <button
        type="button"
        className="tc-link text-xs"
        data-testid={`campaign-flow-clone-${f.id}`}
        disabled={clonePending}
        onClick={() => onClone(f)}
      >
        {tr("campaignFlows.action.clone", "Clone")}
      </button>
      <button
        type="button"
        className="tc-link text-xs"
        data-testid={`campaign-flow-detach-${f.id}`}
        disabled={busy}
        onClick={() => onDetach(id, name)}
      >
        {tr("campaignFlows.action.detach", "Detach")}
      </button>
      <button
        type="button"
        className="text-xs text-[var(--tc-danger)]"
        data-testid={`campaign-flow-archive-${f.id}`}
        disabled={archivePending}
        onClick={() => onArchive(id, name)}
      >
        {tr("campaignFlows.action.archive", "Archive")}
      </button>
    </div>
  );
}

function buildConfigColumns(
  props: CampaignFlowsTableProps,
  tr: CampaignFlowsLabelResolver,
): DataTableColumn<Record<string, unknown>>[] {
  const { associationBusy, associationReset, onPatchAssociation } = props;
  return [
    {
      accessor: "name",
      title: tr("campaignFlows.col.name", "Name"),
      render: (f) => (
        <span data-testid={`campaign-flow-row-${f.id}`}>
          <FlowFavouriteButton
            flowId={String(f.id)}
            flowName={String(f.name ?? f.id)}
            isFavourite={Number(f.is_favourite) === 1}
          />
          {String(f.name ?? "—")}
        </span>
      ),
    },
    { accessor: "offer_id", title: tr("campaignFlows.col.offer", "Offer"), render: (f) => String(f.offer_id ?? "—") },
    {
      accessor: "landing_id",
      title: tr("campaignFlows.col.landing", "Landing page"),
      render: (f) => String(f.landing_id ?? "—"),
    },
    {
      accessor: "is_default",
      title: tr("campaignFlows.col.type", "Type"),
      render: (f) => (
        <select
          aria-label={tr("campaignFlows.typeAria", "Flow type for {{name}}", { name: String(f.name ?? f.id) })}
          className="tc-select"
          data-testid={`campaign-flow-type-${f.id}`}
          disabled={associationBusy === String(f.id)}
          value={String(Number(f.is_default) || 0)}
          onChange={(e) => onPatchAssociation(String(f.id), { is_default: Number(e.target.value) as 0 | 1 | 2 })}
        >
          <option value="0">{tr("campaignFlows.type.regular", "Regular")}</option>
          <option value="1">{tr("campaignFlows.type.default", "Default")}</option>
          <option value="2">{tr("campaignFlows.type.forced", "Forced")}</option>
        </select>
      ),
    },
    {
      accessor: "weight",
      title: tr("campaignFlows.col.weight", "Weight"),
      render: (f) => (
        <FlowNumericCell
          key={`w-${f.id}-${f.weight}-${associationReset}`}
          label={tr("campaignFlows.weightAria", "Weight for {{name}}", { name: String(f.name ?? f.id) })}
          testId={`campaign-flow-weight-${f.id}`}
          value={f.weight}
          disabled={associationBusy === String(f.id)}
          onCommit={(next) => onPatchAssociation(String(f.id), { weight: next })}
        />
      ),
    },
    {
      accessor: "position",
      title: tr("campaignFlows.col.position", "Position"),
      render: (f) => (
        <FlowNumericCell
          key={`p-${f.id}-${f.position}-${associationReset}`}
          label={tr("campaignFlows.positionAria", "Position for {{name}}", { name: String(f.name ?? f.id) })}
          testId={`campaign-flow-position-${f.id}`}
          value={f.position}
          disabled={associationBusy === String(f.id)}
          onCommit={(next) => onPatchAssociation(String(f.id), { position: next })}
        />
      ),
    },
  ];
}

function buildStateColumns(
  props: CampaignFlowsTableProps,
  tr: CampaignFlowsLabelResolver,
): DataTableColumn<Record<string, unknown>>[] {
  const { flowStats, associationBusy, onPatchAssociation } = props;
  return [
    {
      accessor: "state",
      title: tr("campaignFlows.col.status", "Status"),
      render: (f) => {
        const inactive = String(f.state ?? "active") !== "active";
        const name = String(f.name ?? f.id);
        return (
          <label className="inline-flex items-center gap-1" data-testid={`campaign-flow-status-${f.id}`}>
            <input
              type="checkbox"
              aria-label={tr("campaignFlows.activeAria", "Active for {{name}}", { name })}
              data-testid={`campaign-flow-active-${f.id}`}
              disabled={associationBusy === String(f.id)}
              checked={(f.association_state ?? f.state ?? "active") === "active"}
              onChange={(e) => onPatchAssociation(String(f.id), { state: e.target.checked ? "active" : "inactive" })}
            />
            {inactive ? (
              <span className="tc-badge">{flowStatusLabel("inactive", tr)}</span>
            ) : (
              flowStatusLabel("active", tr)
            )}
          </label>
        );
      },
    },
    {
      accessor: "collect_clicks",
      title: tr("campaignFlows.col.collect", "Collect"),
      render: (f) => (
        <input
          type="checkbox"
          aria-label={tr("campaignFlows.collectAria", "Collect clicks for {{name}}", {
            name: String(f.name ?? f.id),
          })}
          data-testid={`campaign-flow-collect-${f.id}`}
          disabled={associationBusy === String(f.id)}
          checked={Number(f.collect_clicks ?? 1) === 1}
          onChange={(e) => onPatchAssociation(String(f.id), { collect_clicks: e.target.checked ? 1 : 0 })}
        />
      ),
    },
    {
      accessor: "clicks",
      title: tr("campaignFlows.col.clicks", "Clicks"),
      sortable: false,
      render: (f) => (
        <span data-testid={`campaign-flow-clicks-${f.id}`}>{flowStats.get(String(f.id))?.clicks ?? "—"}</span>
      ),
    },
    {
      accessor: "uniques",
      title: tr("campaignFlows.col.uniques", "UC"),
      sortable: false,
      render: (f) => (
        <span data-testid={`campaign-flow-uniques-${f.id}`}>{flowStats.get(String(f.id))?.uniques ?? "—"}</span>
      ),
    },
    {
      accessor: "bots",
      title: tr("campaignFlows.col.bots", "Bots"),
      sortable: false,
      render: (f) => <span data-testid={`campaign-flow-bots-${f.id}`}>{flowStats.get(String(f.id))?.bots ?? "—"}</span>,
    },
  ];
}

function buildActionColumns(props: CampaignFlowsTableProps): DataTableColumn<Record<string, unknown>>[] {
  const {
    associationBusy,
    progressionFlowId,
    clonePending,
    archivePending,
    onToggleProgression,
    onOpenEdit,
    onClone,
    onDetach,
    onArchive,
  } = props;
  return [
    {
      accessor: "actions",
      title: "",
      sortable: false,
      render: (f) => (
        <FlowActionsCell
          f={f}
          busy={associationBusy === String(f.id)}
          progressionFlowId={progressionFlowId}
          clonePending={clonePending}
          archivePending={archivePending}
          onToggleProgression={onToggleProgression}
          onOpenEdit={onOpenEdit}
          onClone={onClone}
          onDetach={onDetach}
          onArchive={onArchive}
        />
      ),
    },
  ];
}

export default function CampaignFlowsTable(props: CampaignFlowsTableProps) {
  const { t } = useTranslation();
  const tr: CampaignFlowsLabelResolver = (key, defaultValue, values) => t(key, defaultValue, values ?? {});
  return (
    <div className="mt-4">
      <TcDataTable
        rows={props.flows}
        getKey={(f) => String(f.id)}
        emptyText={tr("campaignFlows.empty", "There are no flows yet.")}
        testId="campaign-flows"
        rowClassName={(f) => (String(f.state ?? "active") !== "active" ? "opacity-50" : undefined)}
        columns={[...buildConfigColumns(props, tr), ...buildStateColumns(props, tr), ...buildActionColumns(props)]}
      />
    </div>
  );
}
