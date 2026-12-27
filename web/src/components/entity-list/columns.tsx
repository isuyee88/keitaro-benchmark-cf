/**
 * @module web/src/components/entity-list/columns
 * DataTable column definitions, header sort/drag/resize controls, and cell renderers for MantineEntityList.
 */
import { Link } from "react-router";
import { Group, UnstyledButton } from "@mantine/core";
import type { DataTableColumn } from "mantine-datatable";

import DragHandle from "../../components/DragHandle";
import EntityRefLink from "../../components/EntityRefLink";
import FlowFavouriteButton from "../../components/FlowFavouriteButton";
import type { EntityConfig, EntityName, EntityRow } from "../../lib/entities";
import { metricText, metricTone } from "../../lib/entity-metrics";
import type { ListColumn } from "../../lib/entity-ui";
import { groupOccupancyDetail, occupancyTotal, type GroupOccupancy } from "../../lib/groups-occupancy";
import i18n from "../../lib/i18n";
import type { ReportRow } from "../../lib/report";
import { L } from "../../lib/ui-label";
import type { useColumnReorder } from "../../lib/use-column-reorder";

import { EntityActionsCell, EntityNameActions, EntitySortIcon, GroupFilterLink } from "./EntityRowActions";
import { REPORT_DIM, entitySortLabel, entityTr } from "./types";

/** Input parameters for `buildEntityColumns`. */
export interface BuildEntityColumnsParams {
  name: EntityName;
  config: EntityConfig;
  narrow: boolean;
  writable: boolean;
  visibleColumns: ListColumn[];
  sortableKeys: Set<string>;
  sort: string;
  order: "asc" | "desc";
  reorder: ReturnType<typeof useColumnReorder>;
  columnWidth: (key: string) => number;
  startResize: (key: string, event: React.PointerEvent<HTMLElement>) => void;
  resizeByKey: (key: string, event: React.KeyboardEvent<HTMLElement>) => void;
  resetColumnWidth?: (key: string) => void;
  sortByColumn: (key: string) => void;
  stats: Map<string, ReportRow>;
  statsLoading: boolean;
  statsError: boolean;
  sourceNames: Map<string, string>;
  networkNames: Map<string, string>;
  entityCellText: (column: ListColumn, row: EntityRow) => string;
  duplicate: (row: EntityRow) => Promise<void>;
  duplicateBusyId: string | null;
  cfBusyId: string | null;
  recheckBusyIds: string[];
  groupDeleteBusyId: string | null;
  onToggleCf: (row: EntityRow) => void;
  onRecheckDomain: (row: EntityRow) => Promise<void>;
  onConfirmDeleteGroup: (row: EntityRow) => void;
  onExportRow: (row: EntityRow) => Promise<void>;
}

type CellRenderContext = Pick<
  BuildEntityColumnsParams,
  | "name"
  | "config"
  | "narrow"
  | "writable"
  | "stats"
  | "statsLoading"
  | "statsError"
  | "sourceNames"
  | "networkNames"
  | "entityCellText"
  | "duplicate"
  | "duplicateBusyId"
>;

type ColumnHeaderTitleProps = {
  name: EntityName;
  column: ListColumn;
  index: number;
  totalColumns: number;
  sortable: boolean;
  sort: string;
  order: "asc" | "desc";
  reorder: ReturnType<typeof useColumnReorder>;
  width: number;
  sortByColumn: (key: string) => void;
  startResize: (key: string, event: React.PointerEvent<HTMLElement>) => void;
  resizeByKey: (key: string, event: React.KeyboardEvent<HTMLElement>) => void;
  resetColumnWidth?: (key: string) => void;
};

function ColumnHeaderResizeHandle({
  name,
  column,
  width,
  startResize,
  resizeByKey,
  resetColumnWidth,
}: Pick<ColumnHeaderTitleProps, "name" | "column" | "width" | "startResize" | "resizeByKey" | "resetColumnWidth">) {
  return (
    <span
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={i18n.t("ui.column.resizeWithWidth", {
        label: L(column.label),
        width: String(width),
        defaultValue: `Resize ${L(column.label)}, current ${width} px, ←/→ ±16 each`,
      })}
      aria-valuenow={width}
      aria-valuemin={60}
      aria-valuemax={600}
      className="tc-col-resize"
      data-testid={`${name}-col-resize-${column.key}`}
      onPointerDown={(event) => startResize(column.key, event)}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onDoubleClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        resetColumnWidth?.(column.key);
      }}
      onKeyDown={(event) => resizeByKey(column.key, event)}
    />
  );
}

function ColumnHeaderTitle({
  name,
  column,
  index,
  totalColumns,
  sortable,
  sort,
  order,
  reorder,
  width,
  sortByColumn,
  startResize,
  resizeByKey,
  resetColumnWidth,
}: ColumnHeaderTitleProps) {
  const tooltip = column.hint
    ? L(column.hint)
    : entityTr("entityList.colHeaderTooltip", "{{label}} — drag to reorder", { label: L(column.label) });

  return (
    <span
      data-testid={`${name}-col-header-${column.key}`}
      data-col-key={column.key}
      title={tooltip}
      {...reorder.headerProps(column.key)}
      className={`tc-col-drag ${reorder.over === column.key ? "tc-col-drag-over" : ""}`}
    >
      {sortable ? (
        <UnstyledButton
          type="button"
          aria-label={entitySortLabel(L(column.label), sort === column.key ? order : null)}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            sortByColumn(column.key);
          }}
          style={{
            display: "inline-flex",
            alignItems: "center",
            flex: "1 1 auto",
            minWidth: 0,
            padding: 0,
            border: 0,
            background: "transparent",
            color: "inherit",
            font: "inherit",
            fontWeight: "inherit",
            textAlign: "left",
            cursor: "pointer",
          }}
        >
          {L(column.label)}
          <EntitySortIcon state={sort === column.key ? order : "none"} />
        </UnstyledButton>
      ) : (
        <span>{L(column.label)}</span>
      )}
      <span
        aria-hidden="true"
        className="tc-drag-handle tc-col-drag-handle"
        data-testid={`${name}-col-grip-${column.key}`}
      >
        <DragHandle />
      </span>
      {index < totalColumns - 1 && (
        <ColumnHeaderResizeHandle
          name={name}
          column={column}
          width={width}
          startResize={startResize}
          resizeByKey={resizeByKey}
          resetColumnWidth={resetColumnWidth}
        />
      )}
    </span>
  );
}

function renderCampaignCountCell(name: EntityName, row: EntityRow) {
  if (name !== "campaigns") return "—";
  const status = row.flow_count_status;
  if (status === "unavailable" || status === "denied") {
    const testId = status === "unavailable" ? `${name}-count-unavailable-${row.id}` : `${name}-count-denied-${row.id}`;
    const label = status === "unavailable" ? L("Count temporarily unavailable") : L("Flows access required");
    return (
      <span data-testid={testId} title={label}>
        {label}
      </span>
    );
  }
  return row.flow_count == null ? (
    <span data-testid={`flows-${row.id}`}>—</span>
  ) : (
    <Link to={`/campaigns/${encodeURIComponent(String(row.id))}`} data-testid={`flows-${row.id}`}>
      {String(row.flow_count)}
    </Link>
  );
}

function renderRelationCountCell(name: EntityName, column: ListColumn, row: EntityRow, fallback: () => string) {
  if (row[`${column.key}_status`] === "unavailable") {
    return (
      <span data-testid={`${name}-count-unavailable-${row.id}`} title={L("Count temporarily unavailable")}>
        {L("Count temporarily unavailable")}
      </span>
    );
  }
  if ((name === "networks" || name === "landings") && column.key === "offer_count" && row.offer_count != null) {
    const param = name === "networks" ? "network" : "landing";
    return (
      <Link to={`/offers?${param}=${encodeURIComponent(String(row.id))}`} data-testid={`${name}-count-link-${row.id}`}>
        {String(row.offer_count)}
      </Link>
    );
  }
  return fallback();
}

function renderNameCell(row: EntityRow, ctx: CellRenderContext) {
  const { name, config, narrow, writable } = ctx;
  const label = String(name === "domains" ? (row.hostname ?? "") : (row.name ?? row.id));
  return (
    <Group gap={4} wrap="nowrap" className="tc-name-cell">
      {name === "flows" && (
        <FlowFavouriteButton flowId={String(row.id)} flowName={label} isFavourite={Number(row.is_favourite) === 1} />
      )}
      <Link className="tc-link tc-campaign-name" to={`${config.path}/${row.id}`} title={label}>
        {label}
      </Link>
      <EntityNameActions
        row={row}
        onDuplicate={(targetRow) => void ctx.duplicate(targetRow)}
        duplicateBusy={ctx.duplicateBusyId === String(row.id)}
        entityLabel={config.singular}
        reportDim={REPORT_DIM[name]}
        allowCopyLink={name === "campaigns" || name === "landings"}
        allowDuplicate={writable}
        narrow={narrow}
      />
    </Group>
  );
}

function renderMetricCell(column: ListColumn, row: EntityRow, ctx: CellRenderContext) {
  if (!column.metric) return null;
  const statsRow = ctx.stats.get(String(row.id));
  const text = ctx.statsLoading || ctx.statsError ? "—" : metricText(column.metric, statsRow);
  const tone = metricTone(
    column.metric,
    statsRow && column.metric !== "botShare" ? statsRow[column.metric] : undefined,
  );
  return tone ? <span className={tone}>{text}</span> : text;
}

function renderReferenceCell(column: ListColumn, row: EntityRow, ctx: CellRenderContext) {
  if (column.key === "source") {
    const sourceId = String(row.default_source_id ?? row.source ?? "");
    return <EntityRefLink entity="sources" id={sourceId} label={ctx.sourceNames.get(sourceId) ?? (sourceId || "—")} />;
  }
  if (column.key === "network_id") {
    const networkId = String(row.network_id ?? "");
    return (
      <EntityRefLink entity="networks" id={networkId} label={ctx.networkNames.get(networkId) ?? (networkId || "—")} />
    );
  }
  return <GroupFilterLink basePath={ctx.config.path} group={row.group_name as string | null | undefined} />;
}

function renderEntityCell(column: ListColumn, row: EntityRow, ctx: CellRenderContext) {
  if (column.kind === "name") return renderNameCell(row, ctx);
  if (column.kind === "count") return renderCampaignCountCell(ctx.name, row);
  if (column.metric) return renderMetricCell(column, row, ctx);
  if (column.key === "id") return String(row.id);
  if (column.key === "offer_count" || column.key === "campaigns_count") {
    return renderRelationCountCell(ctx.name, column, row, () => ctx.entityCellText(column, row));
  }
  if (column.key === "source" || column.key === "network_id" || column.key === "group") {
    return renderReferenceCell(column, row, ctx);
  }
  return ctx.entityCellText(column, row);
}

function buildGroupsCountColumn(name: EntityName): DataTableColumn<EntityRow>[] {
  if (name !== "groups") return [];
  return [
    {
      accessor: "occupancy",
      title: L("Count"),
      width: 88,
      resizable: false,
      sortable: false,
      render: (row) => {
        if (row["occupancy_status"] === "unavailable") {
          return (
            <span data-testid={`group-occupancy-unavailable-${row.id}`} title={L("Count temporarily unavailable")}>
              —
            </span>
          );
        }
        const occupancy = row["occupancy"] as GroupOccupancy | null;
        const detail = groupOccupancyDetail(occupancy, L);
        return (
          <span data-testid={`group-occupancy-${row.id}`} title={detail ? `${L("Groups")}: ${detail}` : undefined}>
            {occupancyTotal(occupancy)}
          </span>
        );
      },
    },
  ];
}

/**
 * Builds the `DataTableColumn<EntityRow>[]` array including data columns, Groups occupancy count, and `__actions`.
 */
export function buildEntityColumns(params: BuildEntityColumnsParams): DataTableColumn<EntityRow>[] {
  const { name, narrow, writable, visibleColumns, sortableKeys, sort, order, reorder } = params;
  const columns: DataTableColumn<EntityRow>[] = visibleColumns.map((column, index) => ({
    accessor: column.key,
    title: (
      <ColumnHeaderTitle
        name={name}
        column={column}
        index={index}
        totalColumns={visibleColumns.length}
        sortable={sortableKeys.has(column.key)}
        sort={sort}
        order={order}
        reorder={reorder}
        width={params.columnWidth(column.key)}
        sortByColumn={params.sortByColumn}
        startResize={params.startResize}
        resizeByKey={params.resizeByKey}
        resetColumnWidth={params.resetColumnWidth}
      />
    ),
    width: params.columnWidth(column.key),
    textAlign: column.align === "right" ? "right" : undefined,
    cellsClassName: column.align === "right" || column.kind === "id" ? "tabular-nums" : undefined,
    sortable: false,
    resizable: false,
    ...(column.kind === "name" && !narrow && visibleColumns[0]?.kind === "name"
      ? { customCellAttributes: () => ({ "data-pinned": "left" }) }
      : {}),
    render: (row) => renderEntityCell(column, row, params),
  }));

  const actionIconCount = 1 + (name === "domains" && writable ? 2 : 0) + (name === "groups" && writable ? 1 : 0);
  const actionsWidth = name === "domains" && writable ? 96 : name === "groups" && writable ? 68 : 44;
  const narrowActionsWidth = Math.max(actionsWidth, actionIconCount * 44 + (actionIconCount - 1) * 4 + 16);

  return [
    ...columns,
    ...buildGroupsCountColumn(name),
    {
      accessor: "__actions",
      title: "",
      width: narrow ? narrowActionsWidth : actionsWidth,
      resizable: false,
      render: (row) => (
        <EntityActionsCell
          name={name}
          row={row}
          writable={writable}
          narrow={narrow}
          cfBusyId={params.cfBusyId}
          recheckBusyIds={params.recheckBusyIds}
          groupDeleteBusyId={params.groupDeleteBusyId}
          onToggleCf={params.onToggleCf}
          onRecheckDomain={params.onRecheckDomain}
          onConfirmDeleteGroup={params.onConfirmDeleteGroup}
          onExportRow={params.onExportRow}
        />
      ),
    },
  ];
}
