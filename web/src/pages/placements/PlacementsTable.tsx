/**
 * @module web/src/pages/placements/PlacementsTable
 * Table view for placement behavioral telemetry, micro-conversion/Pay-Per-Call funnel columns, and stop-loss actions.
 */
import { Badge, Button, Group, Text } from "@mantine/core";
import TcDataTable, { type TcDataTableColumn } from "../../components/TcDataTable";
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

function formatPct(num: number, denom: number): string {
  return denom > 0 ? `${((num / denom) * 100).toFixed(1)}%` : "—";
}

function formatOptionalCount(val: number | undefined): string {
  return typeof val === "number" && Number.isFinite(val) ? String(val) : "—";
}

function formatDwell(totalMs: number, clicks: number): string {
  return clicks > 0 ? `${(totalMs / clicks / 1000).toFixed(1)}s` : "—";
}

function formatAvgScroll(item: PlacementStatItem, denom: number): string {
  if (typeof item.avgMaxScrollPct === "number" && denom > 0) return `${item.avgMaxScrollPct.toFixed(1)}%`;
  if (typeof item.totalMaxScrollPct === "number" && denom > 0) {
    return `${(item.totalMaxScrollPct / denom).toFixed(1)}%`;
  }
  return "—";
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

function PlacementActionsCell({
  item,
  copiedId,
  unblockPending,
  onCopy,
  onUnblock,
}: {
  item: PlacementStatItem;
  copiedId: string | null;
  unblockPending: boolean;
  onCopy: (key: string, text: string) => void;
  onUnblock: (campaignId: string, siteId: string) => void;
}) {
  const rowKey = `${item.campaignId}\0${item.siteId}`;
  return (
    <Group gap="xs" wrap="nowrap">
      <Button size="sm" variant="default" onClick={() => onCopy(rowKey, item.siteId)}>
        {copiedId === rowKey ? "Copied" : "Copy ID"}
      </Button>
      {item.status === "blocked" && (
        <Button
          size="sm"
          variant="light"
          color="teal"
          loading={unblockPending}
          onClick={() => onUnblock(item.campaignId, item.siteId)}
        >
          Unblock
        </Button>
      )}
    </Group>
  );
}

function buildTelemetryMetricColumns(): TcDataTableColumn<PlacementStatItem>[] {
  const denomOf = (item: PlacementStatItem) => item.uniqueClicks || item.clicks;
  return [
    { accessor: "siteId", title: "Site ID", render: (item) => <Text fw={600}>{item.siteId}</Text> },
    { accessor: "campaignId", title: "Campaign" },
    { accessor: "clicks", title: "Clicks" },
    {
      accessor: "totalActiveDwellMs",
      title: "Avg Dwell",
      render: (item) => formatDwell(item.totalActiveDwellMs, denomOf(item)),
    },
    {
      accessor: "interactiveVisitors",
      title: "Interactive",
      render: (item) => formatPct(item.interactiveVisitors, denomOf(item)),
    },
    {
      accessor: "engagedVisitors",
      title: "Engaged%",
      render: (item) => formatPct(item.engagedVisitors ?? item.scrollToOffer1Count, denomOf(item)),
    },
    { accessor: "avgMaxScrollPct", title: "Avg Scroll", render: (item) => formatAvgScroll(item, denomOf(item)) },
    {
      accessor: "scrollToOffer1Count",
      title: "Scroll #1",
      render: (item) => formatPct(item.scrollToOffer1Count, denomOf(item)),
    },
    { accessor: "zoomVisitors", title: "Zoom", render: (item) => formatPct(item.zoomVisitors ?? 0, denomOf(item)) },
    { accessor: "lpClicks", title: "LP CTR", render: (item) => formatPct(item.lpClicks, denomOf(item)) },
    { accessor: "callIntents", title: "Tel Clicks", render: (item) => formatOptionalCount(item.callIntents) },
    {
      accessor: "qualifiedCalls",
      title: "Qualified Calls",
      render: (item) => formatOptionalCount(item.qualifiedCalls),
    },
    {
      accessor: "conversions",
      title: "Conv / Spend",
      render: (item) => `${item.conversions} / $${item.spend.toFixed(2)}`,
    },
  ];
}

function buildPlacementColumns({
  matchMap,
  copiedId,
  unblockPending,
  onCopy,
  onUnblock,
}: Omit<PlacementsTableProps, "rows" | "isPending">): TcDataTableColumn<PlacementStatItem>[] {
  const keyOf = (item: PlacementStatItem) => `${item.campaignId}\0${item.siteId}`;
  return [
    ...buildTelemetryMetricColumns(),
    {
      accessor: "status",
      title: "Status",
      render: (item) => <StatusBadge item={item} match={matchMap.get(keyOf(item))} />,
    },
    {
      accessor: "lastRuleTier",
      title: "Reason",
      sortable: false,
      render: (item) => {
        const match = matchMap.get(keyOf(item));
        return (
          <Text size="xs" c={match ? "red" : "dimmed"} lineClamp={2}>
            {match?.reason || (item.lastRuleTier ? `Last triggered: ${item.lastRuleTier} (${item.status})` : "—")}
          </Text>
        );
      },
    },
    {
      accessor: "__actions",
      title: "Actions",
      sortable: false,
      render: (item) => (
        <PlacementActionsCell
          item={item}
          copiedId={copiedId}
          unblockPending={unblockPending}
          onCopy={onCopy}
          onUnblock={onUnblock}
        />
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
  const columns = buildPlacementColumns({ matchMap, copiedId, unblockPending, onCopy, onUnblock });
  return (
    <TcDataTable<PlacementStatItem>
      testId="placements-table"
      rows={[...rows]}
      getKey={(item) => `${item.campaignId}\0${item.siteId}`}
      columns={columns}
      fetching={isPending}
      emptyText="No placement telemetry data yet. Once visitors load a local landing page, /t/e metrics appear here."
      resizableColumns
      storeColumnsKey="placements.columns.v1"
      columnToggleKey="placements.columns-visible.v1"
    />
  );
}
