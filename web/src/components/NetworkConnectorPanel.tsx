import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../lib/api";
import { StoredCredentialBadge, SyncPolicySelectors, type ConnectorCredentialMeta } from "./ConnectorSyncPolicyFields";

interface ConnectorConfig {
  kind: "generic_csv" | "generic_json";
  baseUrl?: string;
  offersUrl?: string;
  conversionsUrl?: string;
  balanceUrl?: string;
  itemsPath?: string;
  headerRow?: boolean;
  syncMode?: "manual" | "scheduled";
  syncIntervalMinutes?: number;
  updatePolicy?: "upsert" | "create_only" | "preview_only";
  lastSyncedAt?: string;
  lastSyncSummary?: string;
}

interface SyncOfferResult {
  ok: true;
  dryRun: boolean;
  fetched: number;
  create: number;
  update: number;
  unchanged: number;
  staleLocalOnly: number;
  created?: number;
  updated?: number;
  failed?: Array<{ name: string; reason: string }>;
}

interface BalanceResult {
  ok: true;
  balance: number;
  currency?: string;
  updatedAt?: string;
}

interface FormState {
  kind: "generic_csv" | "generic_json";
  baseUrl: string;
  apiToken: string;
  offersUrl: string;
  conversionsUrl: string;
  balanceUrl: string;
  itemsPath: string;
  syncMode: "manual" | "scheduled";
  syncIntervalMinutes: number;
  updatePolicy: "upsert" | "create_only" | "preview_only";
}

const EMPTY_FORM: FormState = {
  kind: "generic_json",
  baseUrl: "",
  apiToken: "",
  offersUrl: "",
  conversionsUrl: "",
  balanceUrl: "",
  itemsPath: "",
  syncMode: "manual",
  syncIntervalMinutes: 60,
  updatePolicy: "upsert",
};

function fromConfig(cfg: ConnectorConfig | null | undefined): FormState {
  return cfg ? { ...EMPTY_FORM, ...cfg, apiToken: "" } : EMPTY_FORM;
}

function buildSavePayload(form: FormState, clearCredential = false): Record<string, unknown> {
  const opt = (["baseUrl", "offersUrl", "conversionsUrl", "balanceUrl", "itemsPath"] as const).reduce(
    (acc, k) => (form[k].trim() ? { ...acc, [k]: form[k].trim() } : acc),
    {} as Record<string, unknown>,
  );
  return {
    kind: form.kind,
    syncMode: form.syncMode,
    syncIntervalMinutes: form.syncIntervalMinutes,
    updatePolicy: form.updatePolicy,
    ...opt,
    ...(clearCredential ? { clearCredential: true } : form.apiToken.trim() ? { apiToken: form.apiToken.trim() } : {}),
  };
}

const NETWORK_POLICY_OPTIONS = [
  { value: "upsert" as const, label: "Upsert (Create + Update)" },
  { value: "create_only" as const, label: "Create only (Keep existing edits)" },
  { value: "preview_only" as const, label: "Preview only" },
];

function NetworkAuthAndPolicy({
  form,
  cred,
  onChange,
  onClear,
  busy,
}: {
  form: FormState;
  cred?: ConnectorCredentialMeta;
  onChange: (patch: Partial<FormState>) => void;
  onClear: () => void;
  busy: boolean;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <label className="block text-xs text-[var(--tc-text-muted)]">
        API Base URL (optional)
        <input
          type="url"
          className="tc-input mt-1 w-full font-mono text-xs"
          placeholder="https://api.network.example"
          value={form.baseUrl}
          onChange={(e) => onChange({ baseUrl: e.target.value })}
        />
      </label>
      <label className="block text-xs text-[var(--tc-text-muted)]">
        <span className="flex items-center justify-between">
          <span>API Token (Encrypted in D1)</span>
          <StoredCredentialBadge cred={cred} busy={busy} onClear={onClear} />
        </span>
        <input
          type="password"
          className="tc-input mt-1 w-full font-mono text-xs"
          placeholder={cred?.hasStoredCredential ? `Keep stored (${cred.hint})` : "Bearer API Token"}
          value={form.apiToken}
          onChange={(e) => onChange({ apiToken: e.target.value })}
          data-testid="connector-api-token"
        />
      </label>
      <SyncPolicySelectors
        syncMode={form.syncMode}
        syncIntervalMinutes={form.syncIntervalMinutes}
        updatePolicy={form.updatePolicy}
        policyLabel="Offer Update Policy"
        policyOptions={NETWORK_POLICY_OPTIONS}
        onChangeMode={(syncMode) => onChange({ syncMode })}
        onChangeInterval={(syncIntervalMinutes) => onChange({ syncIntervalMinutes })}
        onChangePolicy={(updatePolicy) => onChange({ updatePolicy })}
      />
    </div>
  );
}

function ConnectorFields({ form, onChange }: { form: FormState; onChange: (patch: Partial<FormState>) => void }) {
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block text-xs text-[var(--tc-text-muted)]">
          Connector Type
          <select
            className="tc-input mt-1 w-full"
            value={form.kind}
            onChange={(e) => onChange({ kind: e.target.value as FormState["kind"] })}
            data-testid="connector-kind"
          >
            <option value="generic_json">REST JSON Feed</option>
            <option value="generic_csv">CSV Export URL</option>
          </select>
        </label>
        <label className="block text-xs text-[var(--tc-text-muted)]">
          JSON Items Path (optional)
          <input
            type="text"
            className="tc-input mt-1 w-full"
            placeholder="e.g. data.offers"
            value={form.itemsPath}
            onChange={(e) => onChange({ itemsPath: e.target.value })}
            disabled={form.kind !== "generic_json"}
          />
        </label>
      </div>
      <label className="block text-xs text-[var(--tc-text-muted)]">
        Offers Feed URL
        <input
          type="url"
          className="tc-input mt-1 w-full font-mono text-xs"
          placeholder="https://network.example/api/offers"
          value={form.offersUrl}
          onChange={(e) => onChange({ offersUrl: e.target.value })}
          data-testid="connector-offers-url"
        />
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block text-xs text-[var(--tc-text-muted)]">
          Conversions Feed URL (optional)
          <input
            type="url"
            className="tc-input mt-1 w-full font-mono text-xs"
            placeholder="https://network.example/api/conversions?from={from}&to={to}"
            value={form.conversionsUrl}
            onChange={(e) => onChange({ conversionsUrl: e.target.value })}
          />
        </label>
        <label className="block text-xs text-[var(--tc-text-muted)]">
          Balance Endpoint URL (optional)
          <input
            type="url"
            className="tc-input mt-1 w-full font-mono text-xs"
            placeholder="https://network.example/api/balance"
            value={form.balanceUrl}
            onChange={(e) => onChange({ balanceUrl: e.target.value })}
          />
        </label>
      </div>
    </>
  );
}

function SyncSummary({ result }: { result: SyncOfferResult }) {
  return (
    <div className="rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] p-2 text-xs text-[var(--tc-text)]">
      Fetched: <strong>{result.fetched}</strong> · Create: <strong>{result.create}</strong> · Update:{" "}
      <strong>{result.update}</strong> · Unchanged: <strong>{result.unchanged}</strong> · Local-only:{" "}
      <strong>{result.staleLocalOnly}</strong>
      {result.failed && result.failed.length > 0 && (
        <span className="ml-2 text-[var(--tc-neg)]">Failed: {result.failed.length}</span>
      )}
    </div>
  );
}

function useConnectorActions(
  networkId: string,
  form: FormState,
  onFeedback: (notice: string | null, error: string | null) => void,
  onSync: (res: SyncOfferResult) => void,
  onBalance: (res: BalanceResult) => void,
  onSaved: () => void,
) {
  const qc = useQueryClient();
  const save = useMutation<unknown, Error, boolean | undefined>({
    mutationFn: (clearCredential = false) =>
      apiFetch<{ ok: true }>(`/api/admin/networks/${networkId}/connector`, {
        method: "PUT",
        body: JSON.stringify(buildSavePayload(form, clearCredential)),
      }),
    onSuccess: () => {
      onSaved();
      onFeedback("Connector configuration & encrypted credentials saved.", null);
      void qc.invalidateQueries({ queryKey: ["network-connector", networkId] });
    },
    onError: (e: Error) => onFeedback(null, e.message),
  });
  const sync = useMutation<SyncOfferResult, Error, boolean>({
    mutationFn: (apply: boolean) =>
      apiFetch<SyncOfferResult>(`/api/admin/networks/${networkId}/sync-offers`, {
        method: "POST",
        body: JSON.stringify({ apply }),
      }),
    onSuccess: (res) => {
      onSync(res);
      const msg = res.dryRun
        ? `Dry-run: ${res.create} create, ${res.update} update, ${res.unchanged} unchanged.`
        : `Applied: ${res.created ?? 0} created, ${res.updated ?? 0} updated, ${res.unchanged} unchanged.`;
      onFeedback(msg, null);
      if (!res.dryRun) void qc.invalidateQueries({ queryKey: ["entities", "offers"] });
    },
    onError: (e: Error) => onFeedback(null, e.message),
  });
  const balance = useMutation<BalanceResult, Error, void>({
    mutationFn: () => apiFetch<BalanceResult>(`/api/admin/networks/${networkId}/connector/balance`),
    onSuccess: (res) => {
      onFeedback(null, null);
      onBalance(res);
    },
    onError: (e: Error) => onFeedback(null, e.message),
  });
  return { save, sync, balance, busy: save.isPending || sync.isPending || balance.isPending };
}

function ConnectorToolbar({
  form,
  busy,
  saving,
  onSave,
  onPreview,
  onApply,
  onBalance,
}: {
  form: FormState;
  busy: boolean;
  saving: boolean;
  onSave: () => void;
  onPreview: () => void;
  onApply: () => void;
  onBalance: () => void;
}) {
  const hasAnyUrl = Boolean(
    form.baseUrl.trim() || form.offersUrl.trim() || form.conversionsUrl.trim() || form.balanceUrl.trim(),
  );
  const hasOffers = Boolean(form.offersUrl.trim());
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      <button
        type="button"
        className="tc-btn tc-btn-primary"
        disabled={busy || !hasAnyUrl}
        onClick={onSave}
        data-testid="connector-save"
      >
        {saving ? "Saving…" : "Save Connector"}
      </button>
      <button
        type="button"
        className="tc-btn"
        disabled={busy || !hasOffers}
        onClick={onPreview}
        data-testid="connector-preview-offers"
      >
        Preview Offer Sync
      </button>
      <button
        type="button"
        className="tc-btn"
        disabled={busy || !hasOffers}
        onClick={onApply}
        data-testid="connector-apply-offers"
      >
        Sync &amp; Apply Offers
      </button>
      {form.kind === "generic_json" && form.balanceUrl.trim() && (
        <button
          type="button"
          className="tc-btn"
          disabled={busy}
          onClick={onBalance}
          data-testid="connector-fetch-balance"
        >
          Check Balance
        </button>
      )}
    </div>
  );
}

export default function NetworkConnectorPanel({ networkId }: { networkId: string }) {
  const [draft, setDraft] = useState<FormState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncResult, setSyncResult] = useState<SyncOfferResult | null>(null);
  const [balanceResult, setBalanceResult] = useState<BalanceResult | null>(null);

  const cfgQuery = useQuery({
    queryKey: ["network-connector", networkId],
    queryFn: () =>
      apiFetch<{ ok: true; connector: ConnectorConfig | null; credential?: ConnectorCredentialMeta }>(
        `/api/admin/networks/${networkId}/connector`,
      ),
    enabled: Boolean(networkId),
  });

  const form = draft ?? fromConfig(cfgQuery.data?.connector);
  const { save, sync, balance, busy } = useConnectorActions(
    networkId,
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
      data-testid="network-connector-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-[var(--tc-text-strong)]">API / Feed Connector</h3>
        {balanceResult && (
          <span className="rounded bg-[var(--tc-prof-bg)] px-2 py-0.5 text-xs font-medium text-[var(--tc-pos)]">
            Balance: {balanceResult.balance.toFixed(2)} {balanceResult.currency ?? "USD"}
          </span>
        )}
      </div>
      <NetworkAuthAndPolicy
        form={form}
        cred={cfgQuery.data?.credential}
        onChange={(patch) => setDraft({ ...form, ...patch })}
        onClear={() => save.mutate(true)}
        busy={busy}
      />
      <ConnectorFields form={form} onChange={(patch) => setDraft({ ...form, ...patch })} />
      <ConnectorToolbar
        form={form}
        busy={busy}
        saving={save.isPending}
        onSave={() => save.mutate(false)}
        onPreview={() => sync.mutate(false)}
        onApply={() => sync.mutate(true)}
        onBalance={() => balance.mutate()}
      />
      {cfgQuery.data?.connector?.lastSyncedAt && (
        <p className="text-xs text-[var(--tc-text-muted)]">
          Last sync: {cfgQuery.data.connector.lastSyncedAt} · {cfgQuery.data.connector.lastSyncSummary ?? "ok"}
        </p>
      )}
      {notice && <p className="text-xs text-[var(--tc-pos)]">{notice}</p>}
      {error && (
        <p role="alert" className="text-xs text-[var(--tc-neg)]">
          {error}
        </p>
      )}
      {syncResult && <SyncSummary result={syncResult} />}
    </section>
  );
}
