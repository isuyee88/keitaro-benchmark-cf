// SimulateTrafficModal.tsx —— Maintenance → Simulate traffic：用指定 IP/UA 走真实点击决策（dry-run）。
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import Modal from "./Modal";
import { simulateTraffic, type SimulateResult } from "../lib/simulate";

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function Row({ label, value }: { label: string; value: string | number | boolean | null }) {
  if (value === null || value === "") return null;
  return (
    <div className="flex justify-between gap-4 border-b border-[var(--tc-border)] py-1.5 text-sm last:border-b-0">
      <span className="text-[var(--tc-muted)]">{label}</span>
      <span className="text-right text-[var(--tc-text)]">{String(value)}</span>
    </div>
  );
}

export default function SimulateTrafficModal({ onClose }: { onClose: () => void }) {
  const [campaignId, setCampaignId] = useState("1");
  const [ip, setIp] = useState("203.0.113.10");
  const [userAgent, setUserAgent] = useState(DEFAULT_UA);
  const [referrer, setReferrer] = useState("");
  const [language, setLanguage] = useState("en-US");
  const [result, setResult] = useState<SimulateResult | null>(null);

  const run = useMutation({
    mutationFn: () =>
      simulateTraffic({
        campaignId: campaignId.trim(),
        ip: ip.trim(),
        userAgent: userAgent.trim() || undefined,
        referrer: referrer.trim() || undefined,
        language: language.trim() || undefined,
      }),
    onSuccess: (data) => setResult(data.result),
    onError: () => setResult(null),
  });

  return (
    <Modal title="Simulate traffic" onClose={onClose}>
      <p className="mb-3 text-sm text-[var(--tc-muted)]">
        Runs the real click decision for the given visitor IP and User-Agent. Dry run: nothing is written to statistics,
        uniqueness or Flow caps.
      </p>
      <div className="grid grid-cols-2 gap-3">
        <label className="text-sm">
          <span className="mb-1 block text-[var(--tc-muted)]">Campaign ID</span>
          <input
            className="tc-input w-full"
            aria-label="Simulate campaign ID"
            value={campaignId}
            onChange={(e) => setCampaignId(e.target.value)}
          />
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-[var(--tc-muted)]">Visitor IP</span>
          <input
            className="tc-input w-full"
            aria-label="Simulate IP"
            value={ip}
            onChange={(e) => setIp(e.target.value)}
          />
        </label>
        <label className="col-span-2 text-sm">
          <span className="mb-1 block text-[var(--tc-muted)]">User-Agent</span>
          <input
            className="tc-input w-full"
            aria-label="Simulate user agent"
            value={userAgent}
            onChange={(e) => setUserAgent(e.target.value)}
          />
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-[var(--tc-muted)]">Referrer</span>
          <input
            className="tc-input w-full"
            aria-label="Simulate referrer"
            value={referrer}
            onChange={(e) => setReferrer(e.target.value)}
          />
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-[var(--tc-muted)]">Language</span>
          <input
            className="tc-input w-full"
            aria-label="Simulate language"
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
          />
        </label>
      </div>

      <div className="mt-3 flex items-center gap-3">
        <button type="button" className="tc-btn" onClick={() => run.mutate()} disabled={run.isPending}>
          {run.isPending ? "Simulating…" : "Simulate"}
        </button>
        {run.error && (
          <p role="alert" className="text-sm text-[var(--tc-neg)]">
            {(run.error as Error).message}
          </p>
        )}
      </div>

      {result && (
        <div className="mt-4 rounded border border-[var(--tc-border)] p-3" data-testid="simulate-result">
          <Row label="HTTP status" value={result.httpStatus} />
          <Row label="Destination" value={result.destination} />
          <Row label="Flow" value={result.flowId} />
          <Row label="Offer" value={result.offerId} />
          <Row label="Is bot" value={result.isBot} />
          <Row label="Unique" value={result.unique} />
          {result.reputation && (
            <>
              <Row label="IP class" value={result.reputation.ipClass} />
              <Row label="Proxy" value={result.reputation.proxy} />
              <Row label="IP score" value={result.reputation.score} />
              <Row label="Reasons" value={result.reputation.reasons.join(", ")} />
            </>
          )}
          {!result.asnEvaluated && (
            <p className="mt-2 text-xs text-[var(--tc-muted)]">
              ASN-based sources are not evaluated for asserted IPs; a real edge click may classify differently.
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
