/**
 * @module web/src/pages/placements/PlacementsTable
 * Table view for placement behavioral telemetry and per-row stop-loss actions, unified on TcDataTable.
 */
import { useMemo } from "react";
import { Badge, Button, Group, Text } from "@mantine/core";
import type { DataTableColumn } from "mantine-datatable";
import TcDataTable from "../../components/TcDataTable";
import type { PlacementEvaluationMatch, PlacementStatItem } from "../../lib/placements-api";

export interface PlacementsTableProps {
  rows: readonly PlacementStatItem[];
  matchMap: ReadonlyMap<string, PlacementEvaluationMatch>;
  isPending: boolean;
  copiedId: string | null;
  unblockPending: boolean;
  onCopy: (key: string, text: string) => void;
  onUnblock: (campaignId: string, siteId: string) => void;
}

interface PlacementTableRow {
  rowKey: string;
  item: PlacementStatItem;
  match?: PlacementEvaluationMatch;
  siteId: string;
  campaignId: string;
  clicks: number;
  avgDwellSec: number;
  interactivePct: number;
  avgScrollPct: number;
  scrollOffer1Pct: number;
  zoomPct: number;
  lpCtrPct: number;
  spend: number;
  statusLabel: string;
  reasonText: string;
}

function pctValue(num: number, denom: number): number {
  return denom > 0 ? (num / denom) * 100 : -1;
}

function formatPctValue(val: number): string {
  return val >= 0 ? `${val.toFixed(1)}%` : "—";
}

function avgScrollValue(item: PlacementStatItem, denom: number): number {
  if (typeof item.avgMaxScrollPct === "number" && denom > 0) return item.avgMaxScrollPct;
  if (typeof item.totalMaxScrollPct === "number" && denom > 0) return item.totalMaxScrollPct / denom;
  return -1;
}

function statusSortLabel(item: PlacementStatItem, match?: PlacementEvaluationMatch): string {
  if (item.status === "blocked") return "Blocked";
  if (match?.tier === "L1") return "L1 Bot/Misclick";
  if (match?.tier === "L2") return "L2 Low Intent";
  if (match?.tier === "L3") return "L3 ROI Stop";
  if (item.status === "bid_lowered") return "Bid Lowered";
  if (item.status === "alerted") return "Alerted";
  return "Healthy";
}

function StatusBadge({ item, match }: { item: PlacementStatItem; match?: PlacementEvaluationMatch }) {
  if (item.status === "blocked") return <Badge color="dark">Blocked</Badge>;
  if (match?.tier === "L1") return <Badge color="red">L1 Bot/Misclick</Badge>;
  if (match?.tier === "L2") return <Badge color="orange">L2 Low Intent</Badge>;
  if (match?.tier === "L3") return <Badge color="grape">L3 ROI Stop</Badge>;
  if (item.status === "bid_lowered") return <Badge color="yellow">Bid Lowered</Badge>;
  if (item.status === "alerted") {
    return (
      <Badge color="orange" variant="light">
        Alerted
      </Badge>
    );
  }
  return (
    <Badge color="teal" variant="light">
      Healthy
    </Badge>
  );
}

function toTableRows(
  rows: readonly PlacementStatItem[],
  matchMap: ReadonlyMap<string, PlacementEvaluationMatch>,
): PlacementTableRow[] {
  return rows.map((item) => {
    const rowKey = `${item.campaignId}\0${item.siteId}`;
    const match = matchMap.get(rowKey);
    const denom = item.uniqueClicks || item.clicks;
    const reasonText =
      match?.reason || (item.lastRuleTier ? `Last triggered: ${item.lastRuleTier} (${item.status})` : "—");
    return {
      rowKey,
      item,
      match,
      siteId: item.siteId,
      campaignId: item.campaignId,
      clicks: item.clicks,
      avgDwellSec: denom > 0 ? item.totalActiveDwellMs / denom / 1000 : -1,
      interactivePct: pctValue(item.interactiveVisitors, denom),
      avgScrollPct: avgScrollValue(item, denom),
      scrollOffer1Pct: pctValue(item.scrollToOffer1Count, denom),
      zoomPct: pctValue(item.zoomVisitors ?? 0, denom),
      lpCtrPct: pctValue(item.lpClicks, denom),
      spend: item.spend,
      statusLabel: statusSortLabel(item, match),
      reasonText,
    };
  });
}

function buildColumns({
  copiedId,
  unblockPending,
  onCopy,
  onUnblock,
}: Pick<
  PlacementsTableProps,
  "copiedId" | "unblockPending" | "onCopy" | "onUnblock"
>): DataTableColumn<PlacementTableRow>[] {
  return [
    {
      accessor: "siteId",
      title: "Site ID",
      render: (r) => (
        <Text fw={600} size="sm">
          {r.siteId}
        </Text>
      ),
    },
    { accessor: "campaignId", title: "Campaign" },
    { accessor: "clicks", title: "Clicks", textAlign: "right" },
    {
      accessor: "avgDwellSec",
      title: "Avg Dwell",
      textAlign: "right",
      render: (r) => (r.avgDwellSec >= 0 ? `${r.avgDwellSec.toFixed(1)}s` : "—"),
    },
    {
      accessor: "interactivePct",
      title: "Interactive",
      textAlign: "right",
      render: (r) => formatPctValue(r.interactivePct),
    },
    {
      accessor: "avgScrollPct",
      title: "Avg Scroll",
      textAlign: "right",
      render: (r) => formatPctValue(r.avgScrollPct),
    },
    {
      accessor: "scrollOffer1Pct",
      title: "Scroll #1",
      textAlign: "right",
      render: (r) => formatPctValue(r.scrollOffer1Pct),
    },
    {
      accessor: "zoomPct",
      title: "Zoom",
      textAlign: "right",
      render: (r) => formatPctValue(r.zoomPct),
    },
    {
      accessor: "lpCtrPct",
      title: "LP CTR",
      textAlign: "right",
      render: (r) => formatPctValue(r.lpCtrPct),
    },
    {
      accessor: "spend",
      title: "Conv / Spend",
      textAlign: "right",
      render: (r) => `${r.item.conversions} / $${r.item.spend.toFixed(2)}`,
    },
    {
      accessor: "statusLabel",
      title: "Status",
      render: (r) => <StatusBadge item={r.item} match={r.match} />,
    },
    {
      accessor: "reasonText",
      title: "Reason",
      render: (r) => (
        <Text size="xs" c={r.match ? "red" : "dimmed"} lineClamp={2}>
          {r.reasonText}
        </Text>
      ),
    },
    {
      accessor: "__actions",
      title: "Actions",
      sortable: false,
      render: (r) => (
        <Group gap="xs" wrap="nowrap">
          <Button size="sm" variant="default" onClick={() => onCopy(r.rowKey, r.item.siteId)}>
            {copiedId === r.rowKey ? "Copied" : "Copy ID"}
          </Button>
          {r.item.status === "blocked" && (
            <Button
              size="sm"
              variant="light"
              color="teal"
              loading={unblockPending}
              onClick={() => onUnblock(r.item.campaignId, r.item.siteId)}
            >
              Unblock
            </Button>
          )}
        </Group>
      ),
    },
  ];
}

export function PlacementsTable({
  rows,
  matchMap,
  isPending,
  copiedId,
  unblockPending,
  onCopy,
  onUnblock,
}: PlacementsTableProps) {
  const tableRows = useMemo(() => toTableRows(rows, matchMap), [rows, matchMap]);
  const columns = useMemo(
    () => buildColumns({ copiedId, unblockPending, onCopy, onUnblock }),
    [copiedId, unblockPending, onCopy, onUnblock],
  );

  return (
    <TcDataTable<PlacementTableRow>
      testId="placements-table"
      rows={tableRows}
      columns={columns}
      getKey={(r) => r.rowKey}
      fetching={isPending}
      resizableColumns
      storeColumnsKey="placements.columns.v1"
      columnToggleKey="placements.columns-visible.v1"
      emptyText={
        isPending
          ? "Loading placement telemetry…"
          : "No placement telemetry data yet. Once visitors load a local landing page, /t/e metrics appear here."
      }
    />
  );
}
