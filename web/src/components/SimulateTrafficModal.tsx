// SimulateTrafficModal.tsx —— Maintenance → Simulate traffic：用指定 IP/UA 走真实点击决策（dry-run）。
import { Button, Textarea, TextInput } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import Modal from "./Modal";
import { ApiError } from "../lib/api";
import { parseParameters, simulateTraffic, type SimulateResult } from "../lib/simulate";
import { closeIntent } from "../lib/dialog-layer";

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** 本地参数校验错误：可安全展示（不来自上游响应）。 */
class SimulateInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SimulateInputError";
  }
}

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
  const { t } = useTranslation();
  const [campaignId, setCampaignId] = useState("1");
  const [ip, setIp] = useState("203.0.113.10");
  const [userAgent, setUserAgent] = useState(DEFAULT_UA);
  const [referrer, setReferrer] = useState("");
  const [language, setLanguage] = useState("en-US");
  // #530：单值模拟输入（Source/Keyword/Sub ID 1/Parameters）。
  const [source, setSource] = useState("");
  const [keyword, setKeyword] = useState("");
  const [subId1, setSubId1] = useState("");
  const [parametersRaw, setParametersRaw] = useState("");
  const [result, setResult] = useState<SimulateResult | null>(null);

  const run = useMutation({
    mutationFn: () => {
      const parsed = parseParameters(parametersRaw);
      if (!parsed.ok) throw new SimulateInputError(parsed.message);
      return simulateTraffic({
        campaignId: campaignId.trim(),
        ip: ip.trim(),
        userAgent: userAgent.trim() || undefined,
        referrer: referrer.trim() || undefined,
        language: language.trim() || undefined,
        source: source.trim() || undefined,
        keyword: keyword.trim() || undefined,
        subId1: subId1.trim() || undefined,
        parameters: Object.keys(parsed.value).length > 0 ? parsed.value : undefined,
      });
    },
    onSuccess: (data) => setResult(data.result),
    onError: () => setResult(null),
  });
  const requestClose = () => {
    if (closeIntent(run.isPending) === "close") onClose();
  };
  // 本地参数校验保留可操作提示；上游错误不回显原文，400/409 给安全可操作文案。
  const errorMessage = run.error
    ? run.error instanceof SimulateInputError
      ? run.error.message
      : run.error instanceof ApiError && (run.error.status === 400 || run.error.status === 409)
        ? t("simulate.invalid", {
            defaultValue: "The simulation input was rejected. Check the Campaign ID, IP and parameters.",
          })
        : t("simulate.failed", { defaultValue: "Could not run the simulation. Check the inputs and retry." })
    : null;

  return (
    <Modal
      title="Simulate traffic"
      onClose={requestClose}
      closeDisabled={run.isPending}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-3">
          {errorMessage && (
            <p role="alert" data-testid="simulate-error" className="mr-auto text-sm text-[var(--tc-neg)]">
              {errorMessage}
            </p>
          )}
          <Button type="button" variant="default" onClick={() => run.mutate()} disabled={run.isPending}>
            {run.isPending ? "Simulating…" : "Simulate"}
          </Button>
        </div>
      }
    >
      <p className="mb-3 text-sm text-[var(--tc-muted)]">
        Runs the real click decision for the given visitor IP and User-Agent. Dry run: nothing is written to statistics,
        uniqueness or Flow caps.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <TextInput
          label="Campaign ID"
          aria-label="Simulate campaign ID"
          value={campaignId}
          onChange={(e) => setCampaignId(e.target.value)}
        />
        <TextInput label="Visitor IP" aria-label="Simulate IP" value={ip} onChange={(e) => setIp(e.target.value)} />
        <TextInput
          className="col-span-2"
          label="User-Agent"
          aria-label="Simulate user agent"
          value={userAgent}
          onChange={(e) => setUserAgent(e.target.value)}
        />
        <TextInput
          label="Referrer"
          aria-label="Simulate referrer"
          value={referrer}
          onChange={(e) => setReferrer(e.target.value)}
        />
        <TextInput
          label="Language"
          aria-label="Simulate language"
          value={language}
          onChange={(e) => setLanguage(e.target.value)}
        />
        <TextInput
          label="Source"
          aria-label="Simulate source"
          value={source}
          onChange={(e) => setSource(e.target.value)}
        />
        <TextInput
          label="Keyword"
          aria-label="Simulate keyword"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
        <TextInput
          label="Sub ID 1"
          aria-label="Simulate sub ID 1"
          value={subId1}
          onChange={(e) => setSubId1(e.target.value)}
        />
        <Textarea
          className="col-span-2"
          label="Parameters"
          aria-label="Simulate parameters"
          rows={3}
          placeholder="key=value per line, at most 100"
          value={parametersRaw}
          onChange={(e) => setParametersRaw(e.target.value)}
        />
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
