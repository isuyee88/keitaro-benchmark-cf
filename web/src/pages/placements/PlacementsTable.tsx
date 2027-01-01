/**
 * @module web/src/pages/placements/PlacementsTable
 * Table view for placement behavioral telemetry and per-row stop-loss actions.
 */
import { Badge, Button, Group, ScrollArea, Table, Text } from "@mantine/core";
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
  if (item.status === "alerted")
    return (
      <Badge color="orange" variant="light">
        Alerted
      </Badge>
    );
  return (
    <Badge color="teal" variant="light">
      Healthy
    </Badge>
  );
}

function PlacementRow({
  item,
  match,
  rowKey,
  copiedId,
  unblockPending,
  onCopy,
  onUnblock,
}: {
  item: PlacementStatItem;
  match?: PlacementEvaluationMatch;
  rowKey: string;
  copiedId: string | null;
  unblockPending: boolean;
  onCopy: (key: string, text: string) => void;
  onUnblock: (campaignId: string, siteId: string) => void;
}) {
  const denom = item.uniqueClicks || item.clicks;
  return (
    <Table.Tr>
      <Table.Td fw={600}>{item.siteId}</Table.Td>
      <Table.Td>{item.campaignId}</Table.Td>
      <Table.Td>{item.clicks}</Table.Td>
      <Table.Td>{formatDwell(item.totalActiveDwellMs, denom)}</Table.Td>
      <Table.Td>{formatPct(item.interactiveVisitors, denom)}</Table.Td>
      <Table.Td>{formatAvgScroll(item, denom)}</Table.Td>
      <Table.Td>{formatPct(item.scrollToOffer1Count, denom)}</Table.Td>
      <Table.Td>{formatPct(item.zoomVisitors ?? 0, denom)}</Table.Td>
      <Table.Td>{formatPct(item.lpClicks, denom)}</Table.Td>
      <Table.Td>{`${item.conversions} / $${item.spend.toFixed(2)}`}</Table.Td>
      <Table.Td>
        <StatusBadge item={item} match={match} />
      </Table.Td>
      <Table.Td>
        <Text size="xs" c={match ? "red" : "dimmed"} lineClamp={2}>
          {match?.reason || (item.lastRuleTier ? `Last triggered: ${item.lastRuleTier} (${item.status})` : "—")}
        </Text>
      </Table.Td>
      <Table.Td>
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
      </Table.Td>
    </Table.Tr>
  );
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
  return (
    <ScrollArea>
      <Table striped highlightOnHover withTableBorder>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Site ID</Table.Th>
            <Table.Th>Campaign</Table.Th>
            <Table.Th>Clicks</Table.Th>
            <Table.Th>Avg Dwell</Table.Th>
            <Table.Th>Interactive</Table.Th>
            <Table.Th>Avg Scroll</Table.Th>
            <Table.Th>Scroll #1</Table.Th>
            <Table.Th>Zoom</Table.Th>
            <Table.Th>LP CTR</Table.Th>
            <Table.Th>Conv / Spend</Table.Th>
            <Table.Th>Status</Table.Th>
            <Table.Th>Reason</Table.Th>
            <Table.Th>Actions</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.length === 0 ? (
            <Table.Tr>
              <Table.Td colSpan={13}>
                <Text size="sm" c="dimmed" ta="center" py="lg">
                  {isPending
                    ? "Loading placement telemetry…"
                    : "No placement telemetry data yet. Once visitors load a local landing page, /t/e metrics appear here."}
                </Text>
              </Table.Td>
            </Table.Tr>
          ) : (
            rows.map((item) => {
              const key = `${item.campaignId}\0${item.siteId}`;
              return (
                <PlacementRow
                  key={key}
                  item={item}
                  match={matchMap.get(key)}
                  rowKey={key}
                  copiedId={copiedId}
                  unblockPending={unblockPending}
                  onCopy={onCopy}
                  onUnblock={onUnblock}
                />
              );
            })
          )}
        </Table.Tbody>
      </Table>
    </ScrollArea>
  );
}
