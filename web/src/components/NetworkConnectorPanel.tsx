import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../lib/api";
import {
  ConnectorActionToolbar,
  ConnectorCredentialClearDialog,
  ConnectorFeedback,
  ConnectorLoadState,
  NetworkConnectorAuthFields,
  type ConnectorCredentialMeta,
  type NetworkConnectorAuthForm,
} from "./ConnectorSyncPolicyFields";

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

// #1546：与共享字段组件共用同一表单形状，避免各面板维护一份漂移的字段类型。
type FormState = NetworkConnectorAuthForm;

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

function fetchNetworkConnector(networkId: string) {
  return apiFetch<{ ok: true; connector: ConnectorConfig | null; credential?: ConnectorCredentialMeta }>(
    `/api/admin/networks/${networkId}/connector`,
  );
}

function ConnectorFields({ form, onChange }: { form: FormState; onChange: (patch: Partial<FormState>) => void }) {
  const { t } = useTranslation();
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block text-xs text-[var(--tc-text-muted)]">
          {t("networkConnector.kind")}
          <select
            className="tc-input mt-1 w-full"
            value={form.kind}
            onChange={(e) => onChange({ kind: e.target.value as FormState["kind"] })}
            data-testid="connector-kind"
          >
            <option value="generic_json">{t("networkConnector.kind.json")}</option>
            <option value="generic_csv">{t("networkConnector.kind.csv")}</option>
          </select>
        </label>
        <label className="block text-xs text-[var(--tc-text-muted)]">
          {t("networkConnector.itemsPath")}
          <input
            type="text"
            className="tc-input mt-1 w-full"
            placeholder={t("networkConnector.itemsPathPlaceholder")}
            value={form.itemsPath}
            onChange={(e) => onChange({ itemsPath: e.target.value })}
            disabled={form.kind !== "generic_json"}
          />
        </label>
      </div>
      <label className="block text-xs text-[var(--tc-text-muted)]">
        {t("networkConnector.offersUrl")}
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
          {t("networkConnector.conversionsUrl")}
          <input
            type="url"
            className="tc-input mt-1 w-full font-mono text-xs"
            placeholder="https://network.example/api/conversions?from={from}&to={to}"
            value={form.conversionsUrl}
            onChange={(e) => onChange({ conversionsUrl: e.target.value })}
          />
        </label>
        <label className="block text-xs text-[var(--tc-text-muted)]">
          {t("networkConnector.balanceUrl")}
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
  const { t } = useTranslation();
  return (
    <div className="rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] p-2 text-xs text-[var(--tc-text)]">
      {t("networkConnector.fetched")}
      <strong>{result.fetched}</strong> · {t("networkConnector.create")}
      <strong>{result.create}</strong> · {t("networkConnector.update")}
      <strong>{result.update}</strong> · {t("networkConnector.unchanged")}
      <strong>{result.unchanged}</strong> · {t("networkConnector.localOnly")}
      <strong>{result.staleLocalOnly}</strong>
      {result.failed && result.failed.length > 0 && (
        <span className="ml-2 text-[var(--tc-neg)]">
          {t("networkConnector.failed", { count: result.failed.length })}
        </span>
      )}
    </div>
  );
}

function useConnectorActions(
  networkId: string,
  form: FormState,
  handlers: {
    feedback: (notice: string | null, error: string | null) => void;
    sync: (res: SyncOfferResult) => void;
    balance: (res: BalanceResult) => void;
    saved: () => void;
  },
) {
  const { t } = useTranslation();
  const { feedback: onFeedback, sync: onSync, balance: onBalance, saved: onSaved } = handlers;
  const qc = useQueryClient();
  const save = useMutation<unknown, Error, boolean | undefined>({
    mutationFn: (clearCredential = false) =>
      apiFetch<{ ok: true }>(`/api/admin/networks/${networkId}/connector`, {
        method: "PUT",
        body: JSON.stringify(buildSavePayload(form, clearCredential)),
      }),
    onSuccess: () => {
      onSaved();
      onFeedback(t("networkConnector.saved"), null);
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
        ? t("networkConnector.dryRun", { create: res.create, update: res.update, unchanged: res.unchanged })
        : t("networkConnector.applied", {
            created: res.created ?? 0,
            updated: res.updated ?? 0,
            unchanged: res.unchanged,
          });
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

function NetworkConnectorContent({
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
  credential?: ConnectorCredentialMeta;
  connector: ConnectorConfig | null | undefined;
  busy: boolean;
  saving: boolean;
  notice: string | null;
  error: string | null;
  syncResult: SyncOfferResult | null;
  onPatch: (patch: Partial<FormState>) => void;
  onClearCredential: () => void;
  onSave: () => void;
  onPreview: () => void;
  onApply: () => void;
  onBalance: () => void;
}) {
  const { t } = useTranslation();
  const hasAnyUrl = [form.baseUrl, form.offersUrl, form.conversionsUrl, form.balanceUrl].some((value) => value.trim());
  const hasOffers = Boolean(form.offersUrl.trim());
  return (
    <>
      <NetworkConnectorAuthFields
        form={form}
        cred={credential}
        onChange={onPatch}
        onClear={onClearCredential}
        busy={busy}
      />
      <ConnectorFields form={form} onChange={onPatch} />
      <ConnectorActionToolbar
        busy={busy}
        saving={saving}
        save={{ label: t("connectors.saveConnector"), onClick: onSave, testId: "connector-save", disabled: !hasAnyUrl }}
        preview={{
          label: t("connectors.previewOfferSync"),
          onClick: onPreview,
          testId: "connector-preview-offers",
          disabled: !hasOffers,
        }}
        apply={{
          label: t("connectors.syncApplyOffers"),
          onClick: onApply,
          testId: "connector-apply-offers",
          disabled: !hasOffers,
        }}
        balance={
          form.kind === "generic_json" && form.balanceUrl.trim()
            ? { label: t("connectors.checkBalance"), onClick: onBalance, testId: "connector-fetch-balance" }
            : undefined
        }
      />
      <ConnectorFeedback notice={notice} error={error} testIdPrefix="network-connector">
        {connector?.lastSyncedAt && (
          <p className="text-xs text-[var(--tc-text-muted)]">
            {t("connectors.lastSync", {
              time: connector.lastSyncedAt,
              summary: connector.lastSyncSummary ?? t("connectors.lastSyncOk"),
            })}
          </p>
        )}
        {syncResult && <SyncSummary result={syncResult} />}
      </ConnectorFeedback>
    </>
  );
}

export default function NetworkConnectorPanel({ networkId }: { networkId: string }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<FormState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncResult, setSyncResult] = useState<SyncOfferResult | null>(null);
  const [balanceResult, setBalanceResult] = useState<BalanceResult | null>(null);
  // #1546：Clear 是不可逆的凭据删除——先确认影响，取消不发 PUT。
  const [pendingClear, setPendingClear] = useState(false);

  const cfgQuery = useQuery({
    queryKey: ["network-connector", networkId],
    queryFn: () => fetchNetworkConnector(networkId),
    enabled: Boolean(networkId),
  });

  const form = draft ?? fromConfig(cfgQuery.data?.connector);
  const { save, sync, balance, busy } = useConnectorActions(networkId, form, {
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
      data-testid="network-connector-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-[var(--tc-text-strong)]">{t("networkConnector.title")}</h3>
        {balanceResult && (
          <span className="rounded bg-[var(--tc-prof-bg)] px-2 py-0.5 text-xs font-medium text-[var(--tc-pos)]">
            {t("connectors.balance", {
              amount: balanceResult.balance.toFixed(2),
              currency: balanceResult.currency ?? "USD",
            })}
          </span>
        )}
      </div>
      {cfgQuery.isPending || loadError ? (
        <ConnectorLoadState
          pending={cfgQuery.isPending}
          error={loadError}
          onRetry={() => void cfgQuery.refetch()}
          testIdPrefix="network-connector"
        />
      ) : (
        <NetworkConnectorContent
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
        message={t("networkConnector.clearMessage")}
        onCancel={() => setPendingClear(false)}
        onConfirm={confirmClear}
      />
    </section>
  );
}
