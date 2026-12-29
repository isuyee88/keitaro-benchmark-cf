/**
 * @module web/src/pages/Placements
 * Placement behavior quality & L1/L2/L3 stop-loss center (manual copy-to-exclude + rule config).
 */
import { Button, Group, Select, Stack, Text, TextInput, Title } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { PlacementStopLossAlert } from "../components/PlacementStopLossAlert";
import {
  evaluatePlacements,
  fetchPlacementRules,
  fetchPlacementStats,
  formatSiteIdsForExclusion,
  unblockPlacementApi,
  type PlacementEvaluationMatch,
  type PlacementStatItem,
} from "../lib/placements-api";
import { PlacementRuleDrawer } from "./placements/PlacementRuleDrawer";
import { PlacementsTable } from "./placements/PlacementsTable";

const STATUS_OPTIONS = [
  { value: "all", label: "All Placements" },
  { value: "flagged", label: "Flagged (Stop-Loss Alert)" },
  { value: "active", label: "Active Only" },
  { value: "blocked", label: "Blocked" },
];

function filterRows(
  list: readonly PlacementStatItem[],
  statusFilter: string,
  matchMap: ReadonlyMap<string, PlacementEvaluationMatch>,
): PlacementStatItem[] {
  if (statusFilter === "flagged") return list.filter((it) => matchMap.has(`${it.campaignId}\0${it.siteId}`));
  if (statusFilter === "blocked" || statusFilter === "blacklisted") {
    return list.filter((it) => it.status === "blocked");
  }
  if (statusFilter === "active") return list.filter((it) => it.status !== "blocked");
  return [...list];
}

function usePlacementsData(cid: string | undefined, statusFilter: string) {
  const qc = useQueryClient();
  const statsQuery = useQuery({
    queryKey: ["placement-stats", cid || "all"],
    queryFn: () => fetchPlacementStats({ campaignId: cid, limit: 300 }),
  });
  const evalQuery = useQuery({
    queryKey: ["placements-evaluate-dryrun", cid || "all"],
    queryFn: () => evaluatePlacements({ campaignId: cid, persist: false }),
  });
  const rulesQuery = useQuery({ queryKey: ["placement-rules"], queryFn: fetchPlacementRules });

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ["placement-stats"] });
    void qc.invalidateQueries({ queryKey: ["placements-evaluate-dryrun"] });
  };
  const unblockMut = useMutation({ mutationFn: unblockPlacementApi, onSuccess: invalidateAll });
  const persistEvalMut = useMutation({
    mutationFn: () => evaluatePlacements({ campaignId: cid, persist: true }),
    onSuccess: invalidateAll,
  });

  const matchMap = useMemo(() => {
    const map = new Map<string, PlacementEvaluationMatch>();
    for (const m of evalQuery.data?.matches ?? []) map.set(`${m.campaignId}\0${m.siteId}`, m);
    return map;
  }, [evalQuery.data]);

  const rows = useMemo(
    () => filterRows(statsQuery.data?.items ?? [], statusFilter, matchMap),
    [statsQuery.data, statusFilter, matchMap],
  );
  const flaggedIdsText = useMemo(
    () => formatSiteIdsForExclusion((evalQuery.data?.matches ?? []).map((m) => m.siteId)),
    [evalQuery.data],
  );
  const activeRule = useMemo(() => {
    const items = rulesQuery.data?.items ?? [];
    const globalRule = items.find((r) => r.campaignId === "*") ?? rulesQuery.data?.defaults ?? null;
    if (!cid) return globalRule;
    const exact = items.find((r) => r.campaignId === cid);
    if (exact) return exact;
    return globalRule ? { ...globalRule, campaignId: cid } : null;
  }, [rulesQuery.data, cid]);

  return {
    statsQuery,
    unblockMut,
    persistEvalMut,
    matchMap,
    rows,
    flaggedIdsText,
    activeRule,
    invalidateAll: () => {
      void qc.invalidateQueries({ queryKey: ["placement-rules"] });
      invalidateAll();
    },
  };
}

function PlacementsHeader({
  flaggedIdsText,
  copiedAll,
  evalPending,
  onCopyAll,
  onRunEval,
  onOpenRules,
}: {
  flaggedIdsText: string;
  copiedAll: boolean;
  evalPending: boolean;
  onCopyAll: () => void;
  onRunEval: () => void;
  onOpenRules: () => void;
}) {
  return (
    <Group justify="space-between" align="center" wrap="wrap" gap="sm">
      <div>
        <Title order={3}>Placement Quality &amp; Stop-Loss</Title>
        <Text size="sm" c="dimmed">
          Landing engagement telemetry (active dwell, interaction rate, scroll reach, LP CTR) &amp; L1/L2/L3 stop-loss
        </Text>
      </div>
      <Group gap="xs" wrap="wrap">
        {flaggedIdsText && (
          <Button size="sm" color="red" onClick={onCopyAll}>
            {copiedAll ? "Copied All Flagged IDs!" : "Copy All Flagged Site IDs"}
          </Button>
        )}
        <Button size="sm" variant="light" loading={evalPending} onClick={onRunEval}>
          Run Stop-Loss Now
        </Button>
        <Button size="sm" variant="default" onClick={onOpenRules}>
          Configure Rules
        </Button>
      </Group>
    </Group>
  );
}

export default function Placements() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [campaignFilter, setCampaignFilter] = useState(searchParams.get("campaignId") || "");
  const [statusFilter, setStatusFilter] = useState(searchParams.get("status") || "all");
  const [ruleDrawerOpen, setRuleDrawerOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const cid = campaignFilter.trim() || undefined;
  const data = usePlacementsData(cid, statusFilter);

  const copyText = (key: string, text: string) => {
    if (!text) return;
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopiedId(key);
        setTimeout(() => setCopiedId(null), 2000);
      })
      .catch(() => {});
  };

  return (
    <Stack gap="md" p="md">
      <PlacementsHeader
        flaggedIdsText={data.flaggedIdsText}
        copiedAll={copiedId === "__all__"}
        evalPending={data.persistEvalMut.isPending}
        onCopyAll={() => copyText("__all__", data.flaggedIdsText)}
        onRunEval={() => data.persistEvalMut.mutate()}
        onOpenRules={() => setRuleDrawerOpen(true)}
      />
      <PlacementStopLossAlert campaignId={cid} showManageLink={false} />
      <Group gap="sm" wrap="wrap">
        <TextInput
          placeholder="Filter by Campaign ID (e.g. 84)"
          size="sm"
          value={campaignFilter}
          onChange={(e) => setCampaignFilter(e.currentTarget.value)}
        />
        <Select
          size="sm"
          value={statusFilter}
          data={STATUS_OPTIONS}
          onChange={(v) => {
            const next = v || "all";
            setStatusFilter(next);
            const nextParams = new URLSearchParams(searchParams);
            nextParams.set("status", next);
            setSearchParams(nextParams, { replace: true });
          }}
        />
        <Button size="sm" variant="subtle" onClick={() => void data.statsQuery.refetch()}>
          Refresh
        </Button>
      </Group>
      <PlacementsTable
        rows={data.rows}
        matchMap={data.matchMap}
        isPending={data.statsQuery.isPending}
        copiedId={copiedId}
        unblockPending={data.unblockMut.isPending}
        onCopy={copyText}
        onUnblock={(campaignId, siteId) => data.unblockMut.mutate({ campaignId, siteId })}
      />
      <PlacementRuleDrawer
        opened={ruleDrawerOpen}
        onClose={() => setRuleDrawerOpen(false)}
        initialRule={data.activeRule}
        onSaved={data.invalidateAll}
      />
    </Stack>
  );
}
