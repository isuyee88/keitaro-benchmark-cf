import { Badge, Button, Drawer, Group, SimpleGrid, Stack, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { JsonViewer } from "../../components/JsonViewer";

export interface ProposalMetrics {
  clicks: number;
  conversions: number;
  spend: number;
  revenue: number;
  roi: number;
  aipReadOnly?: boolean;
  executionMode?: "legacy" | "aip_readonly";
  accountScope?: string;
  window?: string;
  deadline?: string;
  version?: string;
  costSource?: string;
  blockCode?: string;
  feishuReceipt?: string;
}

export interface ProposalItem {
  id: string;
  campaignId: string;
  targetType: string;
  targetId: string;
  action: "pause" | "blacklist" | "scale_up" | "lower_bid";
  reason: string;
  metrics: ProposalMetrics;
  status: string;
  executionMode?: "legacy" | "aip_readonly";
  reviewedBy: string | null;
  createdAt: string;
}

export const KNOWN_PROPOSAL_STATUSES = new Set(["pending", "approved", "rejected", "executed", "expired"]);

export function isAipReadOnlyItem(item: Pick<ProposalItem, "id" | "executionMode" | "metrics">): boolean {
  return (
    item.executionMode === "aip_readonly" ||
    item.id.startsWith("aip:") ||
    item.metrics?.aipReadOnly === true ||
    item.metrics?.executionMode === "aip_readonly"
  );
}

export function proposalStatusColor(status: string): string {
  switch (status) {
    case "pending":
      return "yellow";
    case "approved":
      return "blue";
    case "executed":
      return "green";
    case "rejected":
      return "red";
    case "expired":
      return "gray";
    default:
      return "orange";
  }
}

function MetricCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded border border-[var(--tc-border)] p-2">
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Text size="sm" fw={600}>
        {value}
      </Text>
    </div>
  );
}

function evidenceRows(proposal: ProposalItem): Array<{ label: string; value: string }> {
  const m = proposal.metrics;
  const roiLabel = typeof m.roi === "number" && Number.isFinite(m.roi) ? `${m.roi}%` : "—";
  return [
    { label: "Clicks", value: String(m.clicks ?? "—") },
    { label: "Conversions", value: String(m.conversions ?? "—") },
    { label: "Spend", value: typeof m.spend === "number" ? `$${m.spend}` : "—" },
    { label: "Revenue", value: typeof m.revenue === "number" ? `$${m.revenue}` : "—" },
    { label: "ROI", value: roiLabel },
    { label: "Reviewed By", value: proposal.reviewedBy ?? "—" },
    { label: "Account Scope", value: m.accountScope ?? "—" },
    { label: "Window", value: m.window ?? "—" },
    { label: "Deadline", value: m.deadline ?? "—" },
    { label: "Version", value: m.version ?? "—" },
    { label: "Cost Source", value: m.costSource ?? "—" },
    { label: "Block Code", value: m.blockCode ?? "—" },
  ];
}

function ProposalEvidenceBody({ proposal, onClose }: { proposal: ProposalItem; onClose: () => void }) {
  const { t } = useTranslation();
  const readOnly = isAipReadOnlyItem(proposal);
  return (
    <Stack gap="sm">
      <Group gap="xs" wrap="wrap">
        <Badge color={proposalStatusColor(proposal.status)} variant="light">
          {proposal.status}
        </Badge>
        <Badge variant="outline" color={readOnly ? "violet" : "gray"}>
          {readOnly ? "AIP 只读证据" : "Legacy"}
        </Badge>
        <Text size="xs" c="dimmed" ff="monospace">
          {proposal.id}
        </Text>
      </Group>

      <Text size="sm" fw={600}>
        {proposal.action.toUpperCase()} · Campaign #{proposal.campaignId} · {proposal.targetType} ({proposal.targetId})
      </Text>
      <Text size="xs" c="dimmed">
        {proposal.reason}
      </Text>

      <SimpleGrid cols={2} spacing="xs">
        {evidenceRows(proposal).map((row) => (
          <MetricCell key={row.label} label={row.label} value={row.value} />
        ))}
      </SimpleGrid>

      {proposal.metrics.feishuReceipt && (
        <Text size="xs" c="dimmed">
          Feishu Receipt: <code className="font-mono">{proposal.metrics.feishuReceipt}</code>
        </Text>
      )}
      <Text size="xs" c="dimmed">
        Created: {proposal.createdAt}
      </Text>
      <JsonViewer
        value={proposal}
        title={t("settings.proposals.rawEvidence", { defaultValue: "Raw Evidence JSON" })}
        defaultCollapsed
        testId="proposal-evidence-json"
        maxHeight={300}
      />
      <Group justify="flex-end" mt="sm">
        <Button variant="default" mih={36} onClick={onClose} data-testid="proposal-evidence-close">
          {t("common.close", { defaultValue: "Close" })}
        </Button>
      </Group>
    </Stack>
  );
}

export default function ProposalEvidenceDrawer({
  proposal,
  onClose,
}: {
  proposal: ProposalItem | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Drawer
      opened={proposal !== null}
      onClose={onClose}
      position="right"
      size="md"
      title={t("settings.proposals.evidenceTitle", { defaultValue: "Proposal Evidence & Audit" })}
      data-testid="proposal-evidence-drawer"
    >
      {proposal && <ProposalEvidenceBody proposal={proposal} onClose={onClose} />}
    </Drawer>
  );
}
