/**
 * @module web/src/components/OfferUrlAssistCard
 * Live assistant rendered right under the Offer URL input:
 * 1. When a Network is selected, shows a live preview of the final outbound URL with
 *    auto-appended `network.offer_parameters` (e.g. `uid={click_id}`) and warns on duplicates.
 * 2. When no Network is selected and the pasted URL matches a known affiliate network
 *    domain (e.g. PartnerBoost / Impact), offers a 1-click suggestion chip to bind it.
 */
import { useQuery } from "@tanstack/react-query";
import { Badge, Button } from "@mantine/core";
import { getEntity, listEntities } from "../lib/entities";
import { buildOfferOutboundPreview, detectNetworkFromOfferUrl } from "../lib/offer-url-preview";

interface Props {
  url: string;
  networkId: string;
  onSelectNetwork: (networkId: string) => void;
}

export default function OfferUrlAssistCard({ url, networkId, onSelectNetwork }: Props) {
  const trimmedUrl = url.trim();
  const cleanNetworkId = networkId.trim();

  const networkQ = useQuery({
    queryKey: ["entity", "networks", cleanNetworkId],
    queryFn: () => getEntity("networks", cleanNetworkId),
    enabled: Boolean(cleanNetworkId && trimmedUrl),
    staleTime: 60_000,
  });

  const networksListQ = useQuery({
    queryKey: ["offer-url-detect-networks"],
    queryFn: () => listEntities("networks", 100),
    enabled: Boolean(!cleanNetworkId && trimmedUrl.startsWith("http")),
    staleTime: 60_000,
  });

  const preview =
    cleanNetworkId && networkQ.data ? buildOfferOutboundPreview(trimmedUrl, networkQ.data.offer_parameters) : null;

  const suggestion =
    !cleanNetworkId && networksListQ.data?.length ? detectNetworkFromOfferUrl(trimmedUrl, networksListQ.data) : null;

  if (suggestion) {
    return (
      <div
        className="mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] px-3 py-2 text-xs"
        data-testid="offer-network-suggestion"
      >
        <span className="text-[var(--tc-text)]">
          检测到 <strong>{suggestion.networkName}</strong> 追踪链接，建议关联该联盟以自动追加出站参数。
        </span>
        <Button
          type="button"
          size="compact-xs"
          variant="light"
          data-testid="offer-network-suggestion-apply"
          onClick={() => onSelectNetwork(suggestion.networkId)}
        >
          一键关联 {suggestion.networkName} (#{suggestion.networkId})
        </Button>
      </div>
    );
  }

  if (!preview) return null;

  return (
    <div
      className="mt-1.5 space-y-1.5 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] px-3 py-2 text-xs"
      data-testid="offer-outbound-preview"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-medium text-[var(--tc-text)]">出站自动合并预览</span>
        {preview.addedParams.map((p) => (
          <Badge key={p.name} size="xs" variant="light" color="teal">
            +{p.name}={p.value}
          </Badge>
        ))}
        {preview.duplicateParams.map((name) => (
          <Badge key={name} size="xs" variant="light" color="yellow">
            已包含 {name}（无需重复填写）
          </Badge>
        ))}
      </div>
      <code className="block break-all font-mono text-xs text-[var(--tc-muted)]">{preview.previewUrl}</code>
    </div>
  );
}
