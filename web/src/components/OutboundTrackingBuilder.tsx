// OutboundTrackingBuilder.tsx —— #438: signed Tracking Link (advanced) for an existing Campaign.
// Macros are no longer picked by hand: like the header link, the signed link carries the selected
// traffic source's Parameters macros (e.g. sub_id_1={zoneid}). Folded away by default.
import { useRef, useState } from "react";
import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
import { createTrackingLink, getEntity, listAllEntities, type TrackingLinkTargets } from "../lib/entities";
import { appendSourceParams, sourceParamRows } from "../lib/source-tracking-params";

const TARGETS = [
  { key: "offerId", entity: "offers", label: "Fallback offer" },
  { key: "flowId", entity: "flows", label: "Flow" },
  { key: "sourceId", entity: "sources", label: "Traffic source" },
] as const;

// The click route verifies signed entry links with the CT3 seven-day token lifetime.
const SIGNED_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export default function OutboundTrackingBuilder({
  campaignId,
  sourceId = "",
}: {
  campaignId: string | null;
  sourceId?: string;
}) {
  const [open, setOpen] = useState(false);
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
        enabled: open && !!campaignId,
      };
    }),
  });
  const source = useQuery({
    queryKey: ["entity", "sources", sourceId],
    queryFn: ({ signal }) => getEntity("sources", sourceId, signal),
    enabled: open && Boolean(sourceId),
    retry: false,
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
  const link = signed.data?.url ? appendSourceParams(signed.data.url, sourceParamRows(source.data?.api_config)) : "";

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

  return (
    <details
      data-testid="outbound-tracking-builder"
      className="rounded border border-[var(--tc-border)] p-3"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary data-testid="outbound-signed-mode" className="cursor-pointer text-sm font-medium">
        Signed link (advanced)
      </summary>
      {!campaignId ? (
        <p className="mt-2 text-xs text-[var(--tc-muted)]">Save the campaign to generate a link.</p>
      ) : (
        <div className="mt-3 space-y-3">
          <p className="text-xs text-[var(--tc-muted)]">
            Pin the target with a signed token (expires 7 days after generation). Flow routing takes priority over the
            fallback offer. The selected traffic source&apos;s parameters are appended automatically.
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
            className="tc-btn"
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
          <div className="flex items-center gap-2">
            <input
              readOnly
              data-testid="outbound-tracking-url"
              aria-label="Signed tracking link"
              value={link}
              placeholder="Generate a signed link"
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
          {expiresAt && (
            <p className="text-xs text-[var(--tc-muted)]" data-testid="outbound-tracking-expiry">
              Expires{" "}
              <time dateTime={expiresAt.toISOString()}>
                {expiresAt.toISOString().slice(0, 16).replace("T", " ")} UTC
              </time>
              .
            </p>
          )}
        </div>
      )}
    </details>
  );
}
