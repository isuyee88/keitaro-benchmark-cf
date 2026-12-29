/**
 * @module web/src/components/PlacementStopLossAlert
 * Strong visual alert strip surfacing flagged L1/L2/L3 placements with one-click Site ID copy.
 */
import { Alert, Badge, Button, Group, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { evaluatePlacements, formatSiteIdsForExclusion, type PlacementEvaluationMatch } from "../lib/placements-api";

export interface PlacementStopLossAlertProps {
  campaignId?: string;
  showManageLink?: boolean;
}

function TierBadges({ matches }: { matches: readonly PlacementEvaluationMatch[] }) {
  const counts = { L1: 0, L2: 0, L3: 0 };
  for (const m of matches) counts[m.tier] += 1;
  return (
    <>
      {counts.L1 > 0 && (
        <Badge color="red" variant="filled" size="sm">
          L1 Bot/Misclick: {counts.L1}
        </Badge>
      )}
      {counts.L2 > 0 && (
        <Badge color="orange" variant="filled" size="sm">
          L2 Low Intent: {counts.L2}
        </Badge>
      )}
      {counts.L3 > 0 && (
        <Badge color="grape" variant="filled" size="sm">
          L3 ROI Stop: {counts.L3}
        </Badge>
      )}
    </>
  );
}

export function PlacementStopLossAlert({ campaignId, showManageLink = true }: PlacementStopLossAlertProps) {
  const [copied, setCopied] = useState(false);

  const evalQuery = useQuery({
    queryKey: ["placements-evaluate-dryrun", campaignId || "all"],
    queryFn: () => evaluatePlacements({ campaignId: campaignId || undefined, persist: false }),
    staleTime: 60_000,
    retry: false,
  });

  const matches = evalQuery.data?.matches ?? [];
  if (evalQuery.isError || matches.length === 0) return null;

  const isSevere = matches.some((m) => m.tier === "L1" || m.tier === "L3");
  const exclusionText = formatSiteIdsForExclusion(matches.map((m) => m.siteId));
  const title = `Stop-Loss Alert: ${matches.length} low-quality placement${matches.length > 1 ? "s" : ""} flagged`;

  const handleCopy = async () => {
    if (!exclusionText) return;
    try {
      await navigator.clipboard.writeText(exclusionText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      /* ignore clipboard error */
    }
  };

  return (
    <Alert
      color={isSevere ? "red" : "orange"}
      variant="light"
      mb="md"
      title={title}
      data-testid="placement-stoploss-alert"
    >
      <Group justify="space-between" align="center" wrap="wrap" gap="sm">
        <Group gap="xs" wrap="wrap">
          <Text size="sm">Review or exclude these Site IDs in your traffic source to stop budget bleed:</Text>
          <TierBadges matches={matches} />
        </Group>
        <Group gap="xs" wrap="wrap">
          {exclusionText && (
            <Button size="sm" variant="filled" color="red" onClick={handleCopy}>
              {copied ? "Copied Site IDs!" : "Copy Flagged Site IDs"}
            </Button>
          )}
          {showManageLink && (
            <Button component={Link} to="/placements?status=flagged" size="sm" variant="default">
              Open Stop-Loss Center
            </Button>
          )}
        </Group>
      </Group>
    </Alert>
  );
}
