import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../lib/api";
import {
  ConnectorActionToolbar,
  ConnectorCredentialClearDialog,
  ConnectorFeedback,
  ConnectorLoadState,
  SourceCredentialFields,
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
      <SourceCredentialFields
        kind={form.kind}
        apiToken={form.apiToken}
        username={form.username}
        password={form.password}
        cred={cred}
        busy={busy}
        onTokenChange={(value) => onChange({ apiToken: value })}
        onUsernameChange={(value) => onChange({ username: value })}
        onPasswordChange={(value) => onChange({ password: value })}
        onClear={onClear}
      />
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

function SourceConnectorContent({
  form,
  credential,
  connector,
  busy,
  saving,
  notice,
  error,
  syncResult,
  onPatch,
  onClearCredential,
  onSave,
  onPreview,
  onApply,
  onBalance,
}: {
  form: FormState;
  credential?: CredentialMeta;
  connector: SourceConnectorConfig | null | undefined;
  busy: boolean;
  saving: boolean;
  notice: string | null;
  error: string | null;
  syncResult: CostSyncResult | null;
  onPatch: (patch: Partial<FormState>) => void;
  onClearCredential: () => void;
  onSave: () => void;
  onPreview: () => void;
  onApply: () => void;
  onBalance: () => void;
}) {
  return (
    <>
      <ConnectorInputs form={form} cred={credential} onChange={onPatch} onClear={onClearCredential} busy={busy} />
      <ConnectorActionToolbar
        busy={busy}
        saving={saving}
        save={{ label: "Save Connector", onClick: onSave, testId: "source-connector-save" }}
        preview={{ label: "Preview Costs", onClick: onPreview }}
        apply={{ label: "Sync & Apply Costs", onClick: onApply, testId: "source-connector-apply-costs" }}
        balance={form.kind !== "activerevenue" ? { label: "Check Balance", onClick: onBalance } : undefined}
      />
      <ConnectorFeedback notice={notice} error={error} testIdPrefix="source-cost-connector">
        {connector?.lastSyncedAt && (
          <p className="text-xs text-[var(--tc-text-muted)]">
            Last sync: {connector.lastSyncedAt} · {connector.lastSyncSummary ?? "ok"}
          </p>
        )}
        {syncResult && (
          <div className="rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] p-2 text-xs text-[var(--tc-text-muted)]">
            Range {syncResult.range.from} → {syncResult.range.to} · {syncResult.summary.campaigns} campaigns ·{" "}
            {syncResult.summary.zones} zones
          </div>
        )}
      </ConnectorFeedback>
    </>
  );
}

export default function SourceCostConnectorPanel({ sourceId }: { sourceId: string }) {
  const [draft, setDraft] = useState<FormState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncResult, setSyncResult] = useState<CostSyncResult | null>(null);
  const [balanceResult, setBalanceResult] = useState<BalanceResult | null>(null);
  // #1546：Clear 会立即删除加密凭据（不可逆）——先确认影响；取消不发 PUT。
  const [pendingClear, setPendingClear] = useState(false);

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
  const loadError = cfgQuery.isError ? (cfgQuery.error as Error).message : null;
  const confirmClear = () => {
    setPendingClear(false);
    save.mutate(true);
  };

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
      {cfgQuery.isPending || loadError ? (
        <ConnectorLoadState
          pending={cfgQuery.isPending}
          error={loadError}
          onRetry={() => void cfgQuery.refetch()}
          testIdPrefix="source-cost-connector"
        />
      ) : (
        <SourceConnectorContent
          form={form}
          credential={cfgQuery.data?.credential}
          connector={cfgQuery.data?.connector}
          busy={busy}
          saving={save.isPending}
          notice={notice}
          error={error}
          syncResult={syncResult}
          onPatch={(patch) => setDraft({ ...form, ...patch })}
          onClearCredential={() => setPendingClear(true)}
          onSave={() => save.mutate(false)}
          onPreview={() => sync.mutate(false)}
          onApply={() => sync.mutate(true)}
          onBalance={() => balance.mutate()}
        />
      )}
      <ConnectorCredentialClearDialog
        open={pendingClear}
        busy={save.isPending}
        message="Clear the stored API credential for this traffic source? Cost auto-sync will fail until a new credential is saved. Platform adapter, Base URL and sync policy are kept."
        onCancel={() => setPendingClear(false)}
        onConfirm={confirmClear}
      />
    </section>
  );
}
