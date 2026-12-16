import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../lib/api";
import {
  ConnectorActionToolbar,
  ConnectorCredentialClearDialog,
  ConnectorFeedback,
  ConnectorLoadState,
  type ConnectorCredentialMeta as CredentialMeta,
} from "./ConnectorSyncPolicyFields";
import {
  ConnectorInputs,
  fromConfig,
  type FormState,
  type SourceConnectorKind,
  type SyncMode,
  type UpdatePolicy,
} from "./SourceConnectorFields";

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

function fetchSourceConnector(sourceId: string) {
  return apiFetch<{ ok: true; connector: SourceConnectorConfig | null; credential?: CredentialMeta }>(
    `/api/admin/sources/${sourceId}/cost-connector`,
  );
}

function useSourceConnectorMutations(
  sourceId: string,
  form: FormState,
  handlers: {
    feedback: (notice: string | null, error: string | null) => void;
    sync: (res: CostSyncResult) => void;
    balance: (res: BalanceResult) => void;
    saved: () => void;
  },
) {
  const { t } = useTranslation();
  const { feedback: onFeedback, sync: onSync, balance: onBalance, saved: onSaved } = handlers;
  const qc = useQueryClient();
  const save = useMutation<unknown, Error, boolean | undefined>({
    mutationFn: (clearCredential = false) =>
      apiFetch(`/api/admin/sources/${sourceId}/cost-connector`, {
        method: "PUT",
        body: JSON.stringify(buildPayload(form, clearCredential)),
      }),
    onSuccess: () => {
      onSaved();
      onFeedback(t("sourceConnector.saved"), null);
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
        t(res.dryRun ? "sourceConnector.preview" : "sourceConnector.synced", {
          rows: s.rows,
          clicks: s.totalClicks,
          spend: s.totalSpend,
          currency: s.currency,
        }),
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
  const { t } = useTranslation();
  return (
    <>
      <ConnectorInputs form={form} cred={credential} onChange={onPatch} onClear={onClearCredential} busy={busy} />
      <ConnectorActionToolbar
        busy={busy}
        saving={saving}
        save={{ label: t("connectors.saveConnector"), onClick: onSave, testId: "source-connector-save" }}
        preview={{ label: t("connectors.previewCosts"), onClick: onPreview }}
        apply={{ label: t("connectors.syncApplyCosts"), onClick: onApply, testId: "source-connector-apply-costs" }}
        balance={
          form.kind !== "activerevenue" ? { label: t("connectors.checkBalance"), onClick: onBalance } : undefined
        }
      />
      <ConnectorFeedback notice={notice} error={error} testIdPrefix="source-cost-connector">
        {connector?.lastSyncedAt && (
          <p className="text-xs text-[var(--tc-text-muted)]">
            {t("connectors.lastSync", {
              time: connector.lastSyncedAt,
              summary: connector.lastSyncSummary ?? t("connectors.lastSyncOk"),
            })}
          </p>
        )}
        {syncResult && (
          <div className="rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] p-2 text-xs text-[var(--tc-text-muted)]">
            {t("sourceConnector.range", {
              from: syncResult.range.from,
              to: syncResult.range.to,
              campaigns: syncResult.summary.campaigns,
              zones: syncResult.summary.zones,
            })}
          </div>
        )}
      </ConnectorFeedback>
    </>
  );
}

export default function SourceCostConnectorPanel({ sourceId }: { sourceId: string }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<FormState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncResult, setSyncResult] = useState<CostSyncResult | null>(null);
  const [balanceResult, setBalanceResult] = useState<BalanceResult | null>(null);
  // #1546：Clear 会立即删除加密凭据（不可逆）——先确认影响；取消不发 PUT。
  const [pendingClear, setPendingClear] = useState(false);

  const cfgQuery = useQuery({
    queryKey: ["source-cost-connector", sourceId],
    queryFn: () => fetchSourceConnector(sourceId),
    enabled: Boolean(sourceId),
  });

  const form = draft ?? fromConfig(cfgQuery.data?.connector);
  const { save, sync, balance, busy } = useSourceConnectorMutations(sourceId, form, {
    feedback: (n, e) => {
      setNotice(n);
      setError(e);
    },
    sync: setSyncResult,
    balance: setBalanceResult,
    saved: () => setDraft(null),
  });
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
        <h3 className="text-sm font-semibold text-[var(--tc-text-strong)]">{t("sourceConnector.title")}</h3>
        {balanceResult && (
          <span className="rounded bg-[var(--tc-prof-bg)] px-2 py-0.5 text-xs font-medium text-[var(--tc-pos)]">
            {t("connectors.balance", {
              amount: balanceResult.balance.toFixed(2),
              currency: balanceResult.currency,
            })}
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
        message={t("sourceConnector.clearMessage")}
        onCancel={() => setPendingClear(false)}
        onConfirm={confirmClear}
      />
    </section>
  );
}
