/**
 * @module web/src/pages/entity-editor/CampaignTrackingPanel
 * Tracking tab panels inside CampaignEditorSection (Offer pool, tracking link generator, outbound macro builder).
 */
import { Button, TextInput, UnstyledButton } from "@mantine/core";
import CampaignOfferPoolCard from "../../components/CampaignOfferPoolCard";
import OutboundTrackingBuilder from "../../components/OutboundTrackingBuilder";
import { trackingOutboundPreview } from "../../lib/tracking-link-preview";

/**
 * Props for {@link CampaignTrackingPanel}.
 */
export interface CampaignTrackingPanelProps {
  id: string;
  form: Record<string, string | number>;
  onPrimaryOfferChange: (primaryId: string) => void;
  trackingMethod: "js" | "code";
  setTrackingMethod: (next: "js" | "code") => void;
  copied: boolean;
  setCopied: (next: boolean) => void;
  tracking: {
    isPending: boolean;
    error: unknown;
    data?: { url: string };
    mutate: () => void;
  };
}

function TrackingLinkResult({
  url,
  copied,
  setCopied,
  trackingQuery,
  forwardQuery,
}: {
  url: string;
  copied: boolean;
  setCopied: (next: boolean) => void;
  trackingQuery: string;
  forwardQuery: boolean;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <TextInput
          readOnly
          data-testid="tracking-link-url"
          aria-label="跟踪链接"
          value={url}
          style={{ flex: 1, minWidth: 0 }}
          styles={{ input: { fontFamily: "monospace", fontSize: 12 } }}
          onFocus={(e) => e.currentTarget.select()}
        />
        <Button
          type="button"
          variant="default"
          data-testid="tracking-copy-button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          {copied ? "已复制" : "Copy to clipboard"}
        </Button>
      </div>
      <div data-testid="tracking-url-query" className="rounded-md bg-[var(--tc-surface)] px-3 py-2">
        <span className="block text-xs text-[var(--tc-text-muted)]">Offer 参数示意（保存配置后生效）</span>
        <code className="block break-all font-mono text-xs text-[var(--tc-text)]">{trackingQuery}</code>
      </div>
      {forwardQuery && (
        <p data-testid="tracking-query-forwarding" className="text-xs text-[var(--tc-muted)]">
          启用 Send query params 后透传允许的实际入站参数；归因参数由系统自动管理。
        </p>
      )}
    </div>
  );
}

/**
 * Renders the Campaign Tracking tab panels (Offer pool, tracking link issuer, outbound macro builder).
 */
export function CampaignTrackingPanel({
  id,
  form,
  onPrimaryOfferChange,
  trackingMethod,
  setTrackingMethod,
  copied,
  setCopied,
  tracking,
}: CampaignTrackingPanelProps) {
  const trackingQuery = trackingOutboundPreview(form);

  return (
    <>
      <CampaignOfferPoolCard
        campaignId={id}
        defaultOfferId={String(form.default_offer_id ?? "")}
        onPrimaryOfferChange={onPrimaryOfferChange}
      />
      <section data-testid="tracking-link-panel" className="space-y-2 border-t border-[var(--tc-border)] pt-4">
        <h2 className="text-sm font-medium">Tracking link</h2>
        <div className="tc-seg w-full max-w-[400px]" role="group" aria-label="Choose tracking method">
          <UnstyledButton
            type="button"
            aria-pressed={trackingMethod === "js"}
            data-testid="tracking-method-js"
            onClick={() => setTrackingMethod("js")}
          >
            Campaign tracking link
          </UnstyledButton>
          <UnstyledButton
            type="button"
            aria-pressed={trackingMethod === "code"}
            data-testid="tracking-method-code"
            onClick={() => setTrackingMethod("code")}
          >
            For landing pages
          </UnstyledButton>
        </div>
        <p className="text-xs text-[var(--tc-muted)]">
          {trackingMethod === "js"
            ? "稳定投放地址可重复使用，目标按已保存的 Campaign / Flow 配置实时选择；此链接可直接复制用于广告投放。"
            : "外部落地页可使用同一稳定投放地址，目标按已保存的 Campaign / Flow 配置选择；复制相同链接即可。"}
        </p>
        <p className="text-xs text-[var(--tc-muted)]">
          subid 是系统为每次点击生成的点击 ID，无需手动填写；公开跟踪链接不需要附加 token。
        </p>
        <Button
          variant="action-primary"
          type="button"
          data-testid="tracking-link-button"
          disabled={tracking.isPending}
          onClick={() => {
            setCopied(false);
            tracking.mutate();
          }}
        >
          {tracking.isPending ? "生成中…" : "生成跟踪链接"}
        </Button>
        {Boolean(tracking.error) && (
          <p role="alert" className="text-sm text-[var(--tc-neg)]">
            {(tracking.error as Error).message}
          </p>
        )}
        {tracking.data && (
          <TrackingLinkResult
            url={tracking.data.url}
            copied={copied}
            setCopied={setCopied}
            trackingQuery={trackingQuery}
            forwardQuery={form.send_query_params === 1}
          />
        )}
      </section>
      <OutboundTrackingBuilder key={id} campaignId={id} sourceId={String(form.default_source_id ?? "")} />
    </>
  );
}
