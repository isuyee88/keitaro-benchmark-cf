import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../lib/api";
import {
  StoredCredentialBadge,
  SyncPolicySelectors,
  type ConnectorCredentialMeta as CredentialMeta,
} from "./ConnectorSyncPolicyFields";

type SourceConnectorKind = "trillion" | "activerevenue" | "propellerads";
type SyncMode = "manual" | "scheduled";
type UpdatePolicy = "upsert" | "preview_only";

interface SourceConnectorConfig {
  kind: SourceConnectorKind;
  baseUrl?: string;
  secretRef?: string;
  usernameRef?: string;
  passwordRef?: string;
  currency?: string;
  syncMode?: SyncMode;
  syncIntervalMinutes?: number;
  updatePolicy?: UpdatePolicy;
  lastSyncedAt?: string;
  lastSyncSummary?: string;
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
  baseUrl: string;
  apiToken: string;
  username: string;
  password: string;
  secretRef: string;
  usernameRef: string;
  passwordRef: string;
  currency: string;
  syncMode: SyncMode;
  syncIntervalMinutes: number;
  updatePolicy: UpdatePolicy;
}

const DEFAULT_REFS: Record<SourceConnectorKind, Partial<FormState>> = {
  trillion: {
    secretRef: "TRILLION_API_KEY",
    baseUrl: "https://trillion.com/api.html",
    usernameRef: "",
    passwordRef: "",
  },
  propellerads: {
    secretRef: "SSP_API_TOKEN",
    baseUrl: "https://ssp-api.propellerads.com/v5",
    usernameRef: "",
    passwordRef: "",
  },
  activerevenue: {
    secretRef: "",
    baseUrl: "https://api.activerevenue.com",
    usernameRef: "activerevenue_USER",
    passwordRef: "activerevenue_password",
  },
};

const BASE_FORM: Omit<FormState, "kind"> = {
  baseUrl: "",
  apiToken: "",
  username: "",
  password: "",
  secretRef: "",
  usernameRef: "",
  passwordRef: "",
  currency: "USD",
  syncMode: "manual",
  syncIntervalMinutes: 60,
  updatePolicy: "upsert",
};

function fromConfig(cfg: SourceConnectorConfig | null | undefined): FormState {
  const kind = cfg?.kind ?? "trillion";
  const merged = { ...BASE_FORM, ...DEFAULT_REFS[kind], ...cfg, kind };
  return { ...merged, apiToken: "", username: "", password: "" };
}

function buildPayload(form: FormState, clearCredential = false): Record<string, unknown> {
  const out: Record<string, unknown> = {
    kind: form.kind,
    currency: form.currency.trim().toUpperCase() || "USD",
    syncMode: form.syncMode,
    syncIntervalMinutes: form.syncIntervalMinutes,
    updatePolicy: form.updatePolicy,
  };
  if (form.baseUrl.trim()) out.baseUrl = form.baseUrl.trim();
  if (form.secretRef.trim()) out.secretRef = form.secretRef.trim();
  if (form.usernameRef.trim()) out.usernameRef = form.usernameRef.trim();
  if (form.passwordRef.trim()) out.passwordRef = form.passwordRef.trim();
  if (clearCredential) out.clearCredential = true;
  else {
    if (form.apiToken.trim()) out.apiToken = form.apiToken.trim();
    if (form.username.trim()) out.username = form.username.trim();
    if (form.password.trim()) out.password = form.password.trim();
  }
  return out;
}

function CredentialFields({
  form,
  cred,
  onChange,
  onClear,
  busy,
}: {
  form: FormState;
  cred?: CredentialMeta;
  onChange: (patch: Partial<FormState>) => void;
  onClear: () => void;
  busy: boolean;
}) {
  const isPassword = form.kind === "activerevenue";
  return (
    <div className="space-y-2 sm:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-[var(--tc-text)]">API Credentials (AES-256-GCM Encrypted in D1)</span>
        <StoredCredentialBadge cred={cred} busy={busy} onClear={onClear} />
      </div>
      {isPassword ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <input
            type="text"
            className="tc-input w-full text-xs"
            placeholder={cred?.hasStoredCredential ? "Leave blank to keep stored username" : "API Username"}
            value={form.username}
            onChange={(e) => onChange({ username: e.target.value })}
          />
          <input
            type="password"
            className="tc-input w-full text-xs"
            placeholder={cred?.hasStoredCredential ? "Leave blank to keep stored password" : "API Password"}
            value={form.password}
            onChange={(e) => onChange({ password: e.target.value })}
          />
        </div>
      ) : (
        <input
          type="password"
          className="tc-input w-full font-mono text-xs"
          placeholder={
            cred?.hasStoredCredential
              ? `Leave blank to keep stored token (${cred.hint})`
              : "Paste API Token (encrypted at rest in D1; falls back to Worker Secret if empty)"
          }
          value={form.apiToken}
          onChange={(e) => onChange({ apiToken: e.target.value })}
          data-testid="source-connector-api-token"
        />
      )}
    </div>
  );
}

const SOURCE_POLICY_OPTIONS = [
  { value: "upsert" as const, label: "Upsert (Auto-apply to ledger)" },
  { value: "preview_only" as const, label: "Preview only (No ledger write)" },
];

function SyncPolicyFields({ form, onChange }: { form: FormState; onChange: (patch: Partial<FormState>) => void }) {
  return (
    <SyncPolicySelectors
      syncMode={form.syncMode}
      syncIntervalMinutes={form.syncIntervalMinutes}
      updatePolicy={form.updatePolicy}
      policyLabel="Update Policy"
      policyOptions={SOURCE_POLICY_OPTIONS}
      onChangeMode={(syncMode) => onChange({ syncMode })}
      onChangeInterval={(syncIntervalMinutes) => onChange({ syncIntervalMinutes })}
      onChangePolicy={(updatePolicy) => onChange({ updatePolicy })}
    />
  );
}

function ConnectorInputs({
  form,
  cred,
  onChange,
  onClear,
  busy,
}: {
  form: FormState;
  cred?: CredentialMeta;
  onChange: (patch: Partial<FormState>) => void;
  onClear: () => void;
  busy: boolean;
}) {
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
      <label className="block text-xs text-[var(--tc-text-muted)] sm:col-span-2">
        API Base URL (optional override)
        <input
          type="url"
          className="tc-input mt-1 w-full font-mono text-xs"
          placeholder={DEFAULT_REFS[form.kind].baseUrl}
          value={form.baseUrl}
          onChange={(e) => onChange({ baseUrl: e.target.value })}
        />
      </label>
      <CredentialFields form={form} cred={cred} onChange={onChange} onClear={onClear} busy={busy} />
      <SyncPolicyFields form={form} onChange={onChange} />
    </div>
  );
}

function useSourceConnectorMutations(
  sourceId: string,
  form: FormState,
  onFeedback: (notice: string | null, error: string | null) => void,
  onSync: (res: CostSyncResult) => void,
  onBalance: (res: BalanceResult) => void,
  onSaved: () => void,
) {
  const qc = useQueryClient();
  const save = useMutation<unknown, Error, boolean | undefined>({
    mutationFn: (clearCredential = false) =>
      apiFetch(`/api/admin/sources/${sourceId}/cost-connector`, {
        method: "PUT",
        body: JSON.stringify(buildPayload(form, clearCredential)),
      }),
    onSuccess: () => {
      onSaved();
      onFeedback("Cost sync connector & encrypted credentials saved.", null);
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
      void qc.invalidateQueries({ queryKey: ["source-cost-connector", sourceId] });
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

function SourceConnectorStatus({
  connector,
  notice,
  error,
  syncResult,
}: {
  connector?: SourceConnectorConfig | null;
  notice: string | null;
  error: string | null;
  syncResult: CostSyncResult | null;
}) {
  return (
    <>
      {connector?.lastSyncedAt && (
        <p className="text-xs text-[var(--tc-text-muted)]">
          Last sync: {connector.lastSyncedAt} · {connector.lastSyncSummary ?? "ok"}
        </p>
      )}
      {notice && (
        <p role="status" className="text-xs text-[var(--tc-pos)]">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-[var(--tc-neg)]">
          {error}
        </p>
      )}
      {syncResult && (
        <div className="rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] p-2 text-xs text-[var(--tc-text-muted)]">
          Range {syncResult.range.from} → {syncResult.range.to} · {syncResult.summary.campaigns} campaigns ·{" "}
          {syncResult.summary.zones} zones
        </div>
      )}
    </>
  );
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
      apiFetch<{ ok: true; connector: SourceConnectorConfig | null; credential?: CredentialMeta }>(
        `/api/admin/sources/${sourceId}/cost-connector`,
      ),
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
    () => setDraft(null),
  );

  return (
    <section
      className="space-y-3 rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-4"
      data-testid="source-cost-connector-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-[var(--tc-text-strong)]">Cost Auto-Sync Connector</h3>
        {balanceResult && (
          <span className="rounded bg-[var(--tc-prof-bg)] px-2 py-0.5 text-xs font-medium text-[var(--tc-pos)]">
            Balance: {balanceResult.balance.toFixed(2)} {balanceResult.currency}
          </span>
        )}
      </div>
      <ConnectorInputs
        form={form}
        cred={cfgQuery.data?.credential}
        onChange={(patch) => setDraft({ ...form, ...patch })}
        onClear={() => save.mutate(true)}
        busy={busy}
      />
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button type="button" className="tc-btn tc-btn-primary" disabled={busy} onClick={() => save.mutate(false)}>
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
      <SourceConnectorStatus
        connector={cfgQuery.data?.connector}
        notice={notice}
        error={error}
        syncResult={syncResult}
      />
    </section>
  );
}
