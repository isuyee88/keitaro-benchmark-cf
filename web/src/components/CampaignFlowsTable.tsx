/**
 * @module web/src/components/CampaignFlowsTable
 * #676 / #719 从 EntityEditor.tsx 拆出 Campaign Flows 表，
 * 收敛至 Mantine 9 TcDataTable（同时减轻 EntityEditor.tsx 单文件体积）。
 */
import { useState } from "react";
import { ActionIcon, Button, Checkbox, Group, Menu, NativeSelect, TextInput } from "@mantine/core";
import type { DataTableColumn } from "mantine-datatable";
import { useTranslation } from "react-i18next";
import FlowFavouriteButton from "./FlowFavouriteButton";
import TcDataTable from "./TcDataTable";
import { flowStatusLabel } from "../lib/flow-display";

type CampaignFlowsLabelResolver = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

/** 单个 Flow 的点击统计摘要。 */
export interface CampaignFlowStatsRow {
  clicks: number;
  uniques: number;
  bots: number;
}

/** CampaignFlowsTable 组件属性。 */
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
  const [invalid, setInvalid] = useState(false);
  return (
    <TextInput
      key={`${String(value)}`}
      size="xs"
      w={64}
      aria-label={label}
      data-testid={testId}
      type="number"
      min={0}
      max={10000}
      step={1}
      disabled={disabled}
      error={invalid}
      defaultValue={String(value ?? "")}
      onChange={() => {
        if (invalid) setInvalid(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          e.currentTarget.value = String(value ?? 0);
          setInvalid(false);
          e.currentTarget.blur();
        }
      }}
      onBlur={(e) => {
        const next = Number(e.currentTarget.value);
        if (!e.currentTarget.value.trim() || !Number.isInteger(next) || next < 0 || next > 10000) {
          e.currentTarget.value = String(value ?? 0);
          setInvalid(true);
          return;
        }
        setInvalid(false);
        if (next === Number(value)) return;
        onCommit(next);
      }}
    />
  );
}

interface FlowActionsCellProps {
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
}

function FlowMoreMenu({
  f,
  id,
  name,
  busy,
  clonePending,
  archivePending,
  tr,
  onClone,
  onDetach,
  onArchive,
}: Pick<
  FlowActionsCellProps,
  "f" | "busy" | "clonePending" | "archivePending" | "onClone" | "onDetach" | "onArchive"
> & {
  id: string;
  name: string;
  tr: CampaignFlowsLabelResolver;
}) {
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <ActionIcon
          variant="subtle"
          size="sm"
          aria-label={tr("campaignFlows.action.moreAria", "More actions for {{name}}", { name })}
          data-testid={`campaign-flow-more-${f.id}`}
        >
          ⋯
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item data-testid={`campaign-flow-clone-${f.id}`} disabled={clonePending} onClick={() => onClone(f)}>
          {tr("campaignFlows.action.clone", "Clone")}
        </Menu.Item>
        <Menu.Divider />
        <Menu.Item
          color="red"
          data-testid={`campaign-flow-detach-${f.id}`}
          disabled={busy}
          onClick={() => onDetach(id, name)}
        >
          {tr("campaignFlows.action.detach", "Detach")}
        </Menu.Item>
        <Menu.Item
          color="red"
          data-testid={`campaign-flow-archive-${f.id}`}
          disabled={archivePending}
          onClick={() => onArchive(id, name)}
        >
          {tr("campaignFlows.action.archive", "Archive")}
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

function FlowActionsCell(props: FlowActionsCellProps) {
  const { t } = useTranslation();
  const tr: CampaignFlowsLabelResolver = (key, defaultValue, values) => t(key, defaultValue, values ?? {});
  const id = String(props.f.id);
  const name = String(props.f.name ?? props.f.id);
  return (
    <Group gap={4} justify="flex-end" wrap="nowrap">
      <Button
        variant="subtle"
        size="compact-xs"
        aria-label={tr("campaignFlows.action.progressionAria", "Progression for {{name}}", { name })}
        aria-expanded={props.progressionFlowId === id}
        data-testid={`campaign-flow-progression-${props.f.id}`}
        onClick={() => props.onToggleProgression(id)}
      >
        {tr("campaignFlows.action.progression", "LP/Offer")}
      </Button>
      <Button
        variant="subtle"
        size="compact-xs"
        data-testid={`campaign-flow-edit-${props.f.id}`}
        onClick={() => props.onOpenEdit(id)}
      >
        {tr("campaignFlows.action.edit", "Edit")}
      </Button>
      <FlowMoreMenu {...props} id={id} name={name} tr={tr} />
    </Group>
  );
}

function renderFlowTarget(id: unknown, name: unknown) {
  if (id == null || id === "") return "—";
  const label = typeof name === "string" ? name.trim() : "";
  const text = label ? `${label} (#${String(id)})` : `#${String(id)}`;
  return <span className="block max-w-[180px] truncate" title={text}>{text}</span>;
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
    { accessor: "offer_id", title: tr("campaignFlows.col.offer", "Offer"), render: (f) => renderFlowTarget(f.offer_id, f.offer_name) },
    { accessor: "landing_id", title: tr("campaignFlows.col.landing", "Landing page"), render: (f) => renderFlowTarget(f.landing_id, f.landing_name) },
    {
      accessor: "is_default",
      title: tr("campaignFlows.col.type", "Type"),
      render: (f) => (
        <NativeSelect
          size="xs"
          aria-label={tr("campaignFlows.typeAria", "Flow type for {{name}}", { name: String(f.name ?? f.id) })}
          data-testid={`campaign-flow-type-${f.id}`}
          disabled={associationBusy === String(f.id)}
          value={String(Number(f.is_default) || 0)}
          onChange={(e) => onPatchAssociation(String(f.id), { is_default: Number(e.currentTarget.value) as 0 | 1 | 2 })}
          data={[
            { value: "0", label: tr("campaignFlows.type.regular", "Regular") },
            { value: "1", label: tr("campaignFlows.type.default", "Default") },
            { value: "2", label: tr("campaignFlows.type.forced", "Forced") },
          ]}
        />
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
          <Group gap={6} wrap="nowrap" data-testid={`campaign-flow-status-${f.id}`}>
            <Checkbox
              size="xs"
              aria-label={tr("campaignFlows.activeAria", "Active for {{name}}", { name })}
              data-testid={`campaign-flow-active-${f.id}`}
              disabled={associationBusy === String(f.id)}
              checked={(f.association_state ?? f.state ?? "active") === "active"}
              onChange={(e) =>
                onPatchAssociation(String(f.id), { state: e.currentTarget.checked ? "active" : "inactive" })
              }
            />
            {inactive ? (
              <span className="tc-badge">{flowStatusLabel("inactive", tr)}</span>
            ) : (
              flowStatusLabel("active", tr)
            )}
          </Group>
        );
      },
    },
    {
      accessor: "collect_clicks",
      title: tr("campaignFlows.col.collect", "Collect"),
      render: (f) => (
        <Checkbox
          size="xs"
          aria-label={tr("campaignFlows.collectAria", "Collect clicks for {{name}}", {
            name: String(f.name ?? f.id),
          })}
          data-testid={`campaign-flow-collect-${f.id}`}
          disabled={associationBusy === String(f.id)}
          checked={Number(f.collect_clicks ?? 1) === 1}
          onChange={(e) => onPatchAssociation(String(f.id), { collect_clicks: e.currentTarget.checked ? 1 : 0 })}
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
  return [
    {
      accessor: "actions",
      title: "",
      sortable: false,
      render: (f) => (
        <FlowActionsCell
          f={f}
          busy={props.associationBusy === String(f.id)}
          progressionFlowId={props.progressionFlowId}
          clonePending={props.clonePending}
          archivePending={props.archivePending}
          onToggleProgression={props.onToggleProgression}
          onOpenEdit={props.onOpenEdit}
          onClone={props.onClone}
          onDetach={props.onDetach}
          onArchive={props.onArchive}
        />
      ),
    },
  ];
}

/** Campaign 关联 Flows 表格组件。 */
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
        pinFirst
        resizableColumns
        storeColumnsKey="campaign-flows-v1"
        columnToggleKey="campaign-flows-cols-v1"
        rowClassName={(f) => (String(f.state ?? "active") !== "active" ? "opacity-50" : undefined)}
        columns={[...buildConfigColumns(props, tr), ...buildStateColumns(props, tr), ...buildActionColumns(props)]}
      />
    </div>
  );
}
