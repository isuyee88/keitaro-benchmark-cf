// OutboundTrackingBuilder.tsx —— #438: outbound Tracking Link macro builder for an existing Campaign.
import { useMemo, useRef, useState } from "react";
import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
import { createTrackingLink, listAllEntities, type TrackingLinkTargets } from "../lib/entities";
import {
  OUTBOUND_CHANNELS,
  OUTBOUND_MACRO_KEYS,
  outboundMacroGroups,
  renderOutboundChannelTrackingLink,
} from "../lib/outbound-macros";

const TARGETS = [
  { key: "offerId", entity: "offers", label: "Fallback offer" },
  { key: "flowId", entity: "flows", label: "Flow" },
  { key: "sourceId", entity: "sources", label: "Traffic source" },
] as const;

// The click route verifies signed entry links with the CT3 seven-day token lifetime.
const SIGNED_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export default function OutboundTrackingBuilder({ campaignId }: { campaignId: string | null }) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [channel, setChannel] = useState<keyof typeof OUTBOUND_CHANNELS>("generic");
  const [signedMode, setSignedMode] = useState(false);
  const [targets, setTargets] = useState<TrackingLinkTargets>({});
  const [copyFeedback, setCopyFeedback] = useState<{ url: string; status: "copied" | "error" } | null>(null);
  const copyAttempt = useRef(0);

  const catalogs = useQueries({
    queries: TARGETS.map(({ entity }) => {
      const flowCampaignId = entity === "flows" ? (campaignId ?? undefined) : undefined;
      return {
        queryKey: ["outbound-tracking-targets", entity, flowCampaignId],
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          listAllEntities(entity, { state: "active", campaignId: flowCampaignId, signal }),
        enabled: signedMode && !!campaignId,
      };
    }),
  });
  const signed = useMutation({
    mutationFn: async (selection: TrackingLinkTargets) => {
      if (!campaignId) throw new Error("Save the campaign before building a tracking link");
      const result = await createTrackingLink(campaignId, [], selection);
      if (!result?.token || !result.url || !Number.isFinite(Date.parse(result.issuedAt))) {
        throw new Error("The server did not return a signed tracking link. Try generating it again.");
      }
      return result;
    },
  });
  const hasTargets = TARGETS.some(({ key }) => Boolean(targets[key]));
  const validTargets = TARGETS.every(({ key }, index) => {
    const id = targets[key];
    return !id || catalogs[index].data?.some((row) => row.id === id);
  });
  const expiresAt = signed.data ? new Date(Date.parse(signed.data.issuedAt) + SIGNED_LINK_TTL_MS) : null;

  const base = useQuery({
    queryKey: ["campaign", campaignId, "outbound-tracking-base"],
    queryFn: () => {
      if (!campaignId) throw new Error("Save the campaign before building a tracking link");
      return createTrackingLink(campaignId);
    },
    enabled: !!campaignId && !signedMode,
    staleTime: Number.POSITIVE_INFINITY,
  });

  const baseUrl = (signedMode ? signed.data : base.data)?.url ?? "";
  // Keep canonical catalog order so the rendered query is stable regardless of click order.
  const orderedSelection = useMemo(() => OUTBOUND_MACRO_KEYS.filter((key) => selected.has(key)), [selected]);
  const link = useMemo(() => {
    if (!baseUrl) return "";
    return renderOutboundChannelTrackingLink(baseUrl, channel, orderedSelection);
  }, [baseUrl, channel, orderedSelection]);
  const { base: baseKeys, subIds } = outboundMacroGroups();

  const clearCopyFeedback = () => {
    copyAttempt.current += 1;
    setCopyFeedback(null);
  };
  const copyLink = async () => {
    const attempt = ++copyAttempt.current;
    setCopyFeedback(null);
    try {
      await navigator.clipboard.writeText(link);
      if (copyAttempt.current === attempt) setCopyFeedback({ url: link, status: "copied" });
    } catch {
      if (copyAttempt.current === attempt) setCopyFeedback({ url: link, status: "error" });
    }
  };
  const copyStatus = copyFeedback?.url === link ? copyFeedback.status : undefined;

  const toggle = (key: string) => {
    clearCopyFeedback();
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const groups: Array<{ title: string; keys: string[] }> = [
    { title: "Base params", keys: baseKeys },
    { title: "Sub IDs", keys: subIds },
  ];

  return (
    <section
      data-testid="outbound-tracking-builder"
      aria-label="Outbound tracking link macros"
      className="space-y-3 rounded border border-[var(--tc-border)] p-3"
    >
      <h3 className="text-sm font-medium">Outbound tracking link (macros)</h3>
      <p className="text-xs text-[var(--tc-muted)]">
        Select macros to expand. The traffic source substitutes each literal {"{placeholder}"} with a per-click value;
        attribution stays signed per click via the existing token mechanism.
      </p>
      {!campaignId && <p className="text-xs text-[var(--tc-muted)]">Save the campaign to generate a link.</p>}
      {!signedMode && base.isError && (
        <p role="alert" data-testid="outbound-tracking-error" className="text-sm text-[var(--tc-danger)]">
          {base.error instanceof Error ? base.error.message : "Tracking link unavailable for this campaign"}
        </p>
      )}
      {!signedMode && base.isFetching && <p className="text-sm text-[var(--tc-muted)]">Loading base tracking link…</p>}

      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          data-testid="outbound-signed-mode"
          checked={signedMode}
          disabled={!campaignId}
          onChange={(event) => {
            setSignedMode(event.target.checked);
            setTargets({});
            signed.reset();
            clearCopyFeedback();
          }}
        />
        Use a signed link
      </label>
      {signedMode && (
        <fieldset className="space-y-2">
          <legend className="text-xs font-medium">Signed link targets</legend>
          <p className="text-xs text-[var(--tc-muted)]">
            Choose at least one option. Flow routing takes priority over the fallback offer. Signed links expire 7 days
            after generation.
          </p>
          {TARGETS.map(({ key, label }, index) => {
            const catalog = catalogs[index];
            return (
              <div key={key} className="space-y-1">
                <label className="block space-y-1 text-xs">
                  <span>{label}</span>
                  <select
                    className="tc-select w-full"
                    value={targets[key] ?? ""}
                    disabled={!catalog.data}
                    onChange={(event) => {
                      const value = event.target.value;
                      setTargets((current) => ({ ...current, [key]: value }));
                      signed.reset();
                      clearCopyFeedback();
                    }}
                  >
                    <option value="">{catalog.isPending ? "Loading…" : "Use campaign settings"}</option>
                    {catalog.data?.map((row) => (
                      <option key={row.id} value={row.id}>
                        {String(row.name || row.id)}
                      </option>
                    ))}
                  </select>
                </label>
                {catalog.isError && (
                  <p role="alert" className="text-xs text-[var(--tc-danger)]">
                    Could not load {label.toLowerCase()} options.{" "}
                    <button type="button" onClick={() => void catalog.refetch()}>
                      Retry
                    </button>
                  </p>
                )}
              </div>
            );
          })}
          {!validTargets && (
            <p role="alert" className="text-xs text-[var(--tc-danger)]">
              A selected target is no longer available. Update the selection before generating another link.
            </p>
          )}
          <button
            type="button"
            data-testid="outbound-tracking-sign"
            disabled={!hasTargets || !validTargets || signed.isPending}
            onClick={() => {
              clearCopyFeedback();
              signed.mutate(targets);
            }}
          >
            {signed.isPending ? "Generating…" : "Generate signed link"}
          </button>
          {signed.isError && (
            <p role="alert" className="text-xs text-[var(--tc-danger)]">
              {signed.error.message}
            </p>
          )}
          {expiresAt && (
            <p className="text-xs text-[var(--tc-muted)]" data-testid="outbound-tracking-expiry">
              Expires{" "}
              <time dateTime={expiresAt.toISOString()}>
                {expiresAt.toISOString().slice(0, 16).replace("T", " ")} UTC
              </time>
              .
            </p>
          )}
        </fieldset>
      )}

      <label className="block space-y-1 text-xs">
        <span>Traffic channel</span>
        <select
          aria-label="Traffic channel"
          data-testid="outbound-channel"
          className="tc-select w-full"
          value={channel}
          onChange={(event) => {
            setChannel(event.target.value as keyof typeof OUTBOUND_CHANNELS);
            clearCopyFeedback();
          }}
        >
          {Object.keys(OUTBOUND_CHANNELS).map((key) => (
            <option key={key} value={key}>
              {key}
            </option>
          ))}
        </select>
      </label>
      {Object.keys(OUTBOUND_CHANNELS[channel]).length > 0 && (
        <div data-testid="outbound-channel-mapping" className="text-xs">
          {Object.entries(OUTBOUND_CHANNELS[channel]).map(([key, value]) => (
            <span key={key} className="mr-3">
              <code>{key}</code> = <code>{value}</code>
            </span>
          ))}
        </div>
      )}
      {groups.map((group) => (
        <fieldset key={group.title} className="space-y-1.5">
          <legend className="text-xs font-medium text-[var(--tc-text)]">{group.title}</legend>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1">
            {group.keys.map((key) => (
              <label key={key} className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  data-testid={`outbound-macro-${key}`}
                  checked={selected.has(key)}
                  onChange={() => toggle(key)}
                />
                <code className="font-mono">{`{${key}}`}</code>
              </label>
            ))}
          </div>
        </fieldset>
      ))}

      <div className="space-y-2">
        <span className="block text-xs font-medium text-[var(--tc-text)]">Generated Tracking Link</span>
        <div className="flex items-center gap-2">
          <input
            readOnly
            data-testid="outbound-tracking-url"
            aria-label="Generated tracking link"
            value={link}
            placeholder={signedMode ? "Generate a signed link" : "Campaign tracking link"}
            className="tc-input min-w-0 flex-1 font-mono text-xs"
            onFocus={(event) => event.currentTarget.select()}
          />
          <button type="button" data-testid="outbound-tracking-copy" disabled={!link} onClick={copyLink}>
            {copyStatus === "copied" ? "Copied" : "Copy link"}
          </button>
        </div>
        {copyStatus === "error" && (
          <p role="alert" className="text-xs text-[var(--tc-danger)]">
            Could not access the clipboard. Select the link and copy it manually.
          </p>
        )}
        {link && selected.size > 0 && (
          <p data-testid="outbound-tracking-count" className="text-xs text-[var(--tc-muted)]">
            {selected.size} macro{selected.size === 1 ? "" : "s"} expanded in this link.
          </p>
        )}
      </div>
    </section>
  );
}
