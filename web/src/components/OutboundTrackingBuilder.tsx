// OutboundTrackingBuilder.tsx —— #438: outbound Tracking Link macro builder for an existing Campaign.
// Lists the canonical macro set, lets the operator pick which to expand, renders the signed base
// Tracking Link plus the selected {macro} query params, and offers a copy button.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { createTrackingLink } from "../lib/entities";
import { OUTBOUND_MACRO_KEYS, outboundMacroGroups, renderOutboundTrackingLink } from "../lib/outbound-macros";

export default function OutboundTrackingBuilder({ campaignId }: { campaignId: string | null }) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [copied, setCopied] = useState(false);

  const base = useQuery({
    queryKey: ["campaign", campaignId, "outbound-tracking-base"],
    queryFn: () => {
      if (!campaignId) throw new Error("Save the campaign before building a tracking link");
      return createTrackingLink(campaignId);
    },
    enabled: !!campaignId,
    staleTime: Number.POSITIVE_INFINITY,
  });

  const baseUrl = base.data?.url ?? "";
  // Keep canonical catalog order so the rendered query is stable regardless of click order.
  const orderedSelection = useMemo(() => OUTBOUND_MACRO_KEYS.filter((key) => selected.has(key)), [selected]);
  const link = useMemo(
    () => (baseUrl ? renderOutboundTrackingLink(baseUrl, orderedSelection) : ""),
    [baseUrl, orderedSelection],
  );
  const { base: baseKeys, subIds } = outboundMacroGroups();

  const toggle = (key: string) => {
    setCopied(false);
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
      {base.isError && (
        <p role="alert" data-testid="outbound-tracking-error" className="text-sm text-[var(--tc-danger)]">
          {base.error instanceof Error ? base.error.message : "Tracking link unavailable for this campaign"}
        </p>
      )}
      {base.isFetching && <p className="text-sm text-[var(--tc-muted)]">Loading base tracking link…</p>}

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
            placeholder="Select macros to build the link"
            className="tc-input min-w-0 flex-1 font-mono text-xs"
            onFocus={(event) => event.currentTarget.select()}
          />
          <button
            type="button"
            data-testid="outbound-tracking-copy"
            disabled={!link}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(link);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}
          >
            {copied ? "Copied" : "Copy link"}
          </button>
        </div>
        {selected.size > 0 && (
          <p data-testid="outbound-tracking-count" className="text-xs text-[var(--tc-muted)]">
            {selected.size} macro{selected.size === 1 ? "" : "s"} expanded in this link.
          </p>
        )}
      </div>
    </section>
  );
}
