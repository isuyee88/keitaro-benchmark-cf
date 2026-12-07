import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../lib/api";

type SourceConnectorKind = "trillion" | "activerevenue" | "propellerads";

interface SourceConnectorConfig {
  kind: SourceConnectorKind;
  secretRef?: string;
  usernameRef?: string;
  passwordRef?: string;
  currency?: string;
  baseUrl?: string;
}

interface CostSyncResult {
  ok: true;
  dryRun: boolean;
  range: { from: string; to: string };
  summary: {
    rows: number;
    campaigns: number;
    zones: number;
    totalClicks: number;
    totalSpend: number;
    currency: string;
  };
}

interface BalanceResult {
  ok: true;
  balance: number;
  currency: string;
}

interface FormState {
  kind: SourceConnectorKind;
  secretRef: string;
  usernameRef: string;
  passwordRef: string;
  currency: string;
}

const DEFAULT_REFS: Record<SourceConnectorKind, Partial<FormState>> = {
  trillion: { secretRef: "TRILLION_API_KEY", usernameRef: "", passwordRef: "" },
  propellerads: { secretRef: "SSP_API_TOKEN", usernameRef: "", passwordRef: "" },
  activerevenue: { secretRef: "", usernameRef: "activerevenue_USER", passwordRef: "activerevenue_password" },
};

function fromConfig(cfg: SourceConnectorConfig | null | undefined): FormState {
  const kind = cfg?.kind ?? "trillion";
  const def = DEFAULT_REFS[kind];
  return {
    kind,
    secretRef: cfg?.secretRef ?? def.secretRef ?? "",
    usernameRef: cfg?.usernameRef ?? def.usernameRef ?? "",
    passwordRef: cfg?.passwordRef ?? def.passwordRef ?? "",
    currency: cfg?.currency ?? "USD",
  };
}

function buildPayload(form: FormState): Record<string, unknown> {
  const out: Record<string, unknown> = { kind: form.kind, currency: form.currency.trim().toUpperCase() || "USD" };
  if (form.secretRef.trim()) out.secretRef = form.secretRef.trim();
  if (form.usernameRef.trim()) out.usernameRef = form.usernameRef.trim();
  if (form.passwordRef.trim()) out.passwordRef = form.passwordRef.trim();
  return out;
}

function ConnectorInputs({ form, onChange }: { form: FormState; onChange: (patch: Partial<FormState>) => void }) {
  const isPassword = form.kind === "activerevenue";
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <label className="block text-xs text-[var(--tc-text-muted)]">
        Platform Adapter
        <select
          className="tc-input mt-1 w-full"
          value={form.kind}
          onChange={(e) => {
            const nextKind = e.target.value as SourceConnectorKind;
            onChange({ kind: nextKind, ...DEFAULT_REFS[nextKind] });
          }}
          data-testid="source-connector-kind"
        >
          <option value="trillion">Trillion Direct</option>
          <option value="activerevenue">ActiveRevenue (XmlClickReports)</option>
          <option value="propellerads">PropellerAds (SSP v5)</option>
        </select>
      </label>
      <label className="block text-xs text-[var(--tc-text-muted)]">
        Currency (ISO-4217)
        <input
          type="text"
          className="tc-input mt-1 w-full uppercase"
          maxLength={3}
          value={form.currency}
          onChange={(e) => onChange({ currency: e.target.value })}
        />
      </label>
      {isPassword ? (
        <>
          <label className="block text-xs text-[var(--tc-text-muted)]">
            Username Secret Ref
            <input
              type="text"
              className="tc-input mt-1 w-full font-mono text-xs"
              value={form.usernameRef}
              onChange={(e) => onChange({ usernameRef: e.target.value })}
            />
          </label>
          <label className="block text-xs text-[var(--tc-text-muted)]">
            Password Secret Ref
            <input
              type="text"
              className="tc-input mt-1 w-full font-mono text-xs"
              value={form.passwordRef}
              onChange={(e) => onChange({ passwordRef: e.target.value })}
            />
          </label>
        </>
      ) : (
        <label className="block text-xs text-[var(--tc-text-muted)] sm:col-span-2">
          API Token Secret Ref (Worker Secret name only, never raw token)
          <input
            type="text"
            className="tc-input mt-1 w-full font-mono text-xs"
            value={form.secretRef}
            onChange={(e) => onChange({ secretRef: e.target.value })}
            data-testid="source-connector-secret-ref"
          />
        </label>
      )}
    </div>
  );
}

function useSourceConnectorMutations(
  sourceId: string,
  form: FormState,
  onFeedback: (notice: string | null, error: string | null) => void,
  onSync: (res: CostSyncResult) => void,
  onBalance: (res: BalanceResult) => void,
) {
  const qc = useQueryClient();
  const save = useMutation<unknown, Error, void>({
    mutationFn: () =>
      apiFetch(`/api/admin/sources/${sourceId}/cost-connector`, {
        method: "PUT",
        body: JSON.stringify(buildPayload(form)),
      }),
    onSuccess: () => {
      onFeedback("Cost sync connector saved.", null);
      void qc.invalidateQueries({ queryKey: ["source-cost-connector", sourceId] });
    },
    onError: (e) => onFeedback(null, e.message),
  });
  const sync = useMutation<CostSyncResult, Error, boolean>({
    mutationFn: (apply) =>
      apiFetch<CostSyncResult>(`/api/admin/sources/${sourceId}/sync-costs`, {
        method: "POST",
        body: JSON.stringify({ apply }),
      }),
    onSuccess: (res) => {
      onSync(res);
      const s = res.summary;
      onFeedback(
        `${res.dryRun ? "Preview" : "Synced"}: ${s.rows} rows, ${s.totalClicks} clicks, $${s.totalSpend} ${s.currency}`,
        null,
      );
    },
    onError: (e) => onFeedback(null, e.message),
  });
  const balance = useMutation<BalanceResult, Error, void>({
    mutationFn: () => apiFetch<BalanceResult>(`/api/admin/sources/${sourceId}/cost-connector/balance`),
    onSuccess: (res) => {
      onFeedback(null, null);
      onBalance(res);
    },
    onError: (e) => onFeedback(null, e.message),
  });
  return { save, sync, balance, busy: save.isPending || sync.isPending || balance.isPending };
}

export default function SourceCostConnectorPanel({ sourceId }: { sourceId: string }) {
  const [draft, setDraft] = useState<FormState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncResult, setSyncResult] = useState<CostSyncResult | null>(null);
  const [balanceResult, setBalanceResult] = useState<BalanceResult | null>(null);

  const cfgQuery = useQuery({
    queryKey: ["source-cost-connector", sourceId],
    queryFn: () =>
      apiFetch<{ ok: true; connector: SourceConnectorConfig | null }>(`/api/admin/sources/${sourceId}/cost-connector`),
    enabled: Boolean(sourceId),
  });

  const form = draft ?? fromConfig(cfgQuery.data?.connector);
  const { save, sync, balance, busy } = useSourceConnectorMutations(
    sourceId,
    form,
    (n, e) => {
      setNotice(n);
      setError(e);
    },
    setSyncResult,
    setBalanceResult,
  );

  return (
    <section
      className="space-y-3 rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-4"
      data-testid="source-cost-connector-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-[var(--tc-text-strong)]">Cost Auto-Sync Connector (Read-Only)</h3>
        {balanceResult && (
          <span className="rounded bg-[var(--tc-prof-bg)] px-2 py-0.5 text-xs font-medium text-[var(--tc-pos)]">
            Balance: {balanceResult.balance.toFixed(2)} {balanceResult.currency}
          </span>
        )}
      </div>
      <ConnectorInputs form={form} onChange={(patch) => setDraft({ ...form, ...patch })} />
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button type="button" className="tc-btn tc-btn-primary" disabled={busy} onClick={() => save.mutate()}>
          {save.isPending ? "Saving…" : "Save Connector"}
        </button>
        <button type="button" className="tc-btn" disabled={busy} onClick={() => sync.mutate(false)}>
          Preview Costs
        </button>
        <button type="button" className="tc-btn" disabled={busy} onClick={() => sync.mutate(true)}>
          Sync &amp; Apply Costs
        </button>
        {form.kind !== "activerevenue" && (
          <button type="button" className="tc-btn" disabled={busy} onClick={() => balance.mutate()}>
            Check Balance
          </button>
        )}
      </div>
      {notice && <p className="text-xs text-[var(--tc-pos)]">{notice}</p>}
      {error && (
        <p role="alert" className="text-xs text-[var(--tc-neg)]">
          {error}
        </p>
      )}
      {syncResult && (
        <div className="rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] p-2 text-xs">
          Range {syncResult.range.from} → {syncResult.range.to} · Campaigns:{" "}
          <strong>{syncResult.summary.campaigns}</strong> · Zones: <strong>{syncResult.summary.zones}</strong> · Spend:{" "}
          <strong>
            ${syncResult.summary.totalSpend} {syncResult.summary.currency}
          </strong>
        </div>
      )}
    </section>
  );
}
