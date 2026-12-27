import { useContext, useState } from "react";
import { Badge, Button, PasswordInput, Select, Switch, TextInput } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../lib/api";
import { DialogDepth, popupZIndex } from "../lib/dialog-layer";
import OfferDiscoveryModal from "./OfferDiscoveryModal";

interface NetworkSyncState {
  ok: boolean;
  syncAdapter: string;
  apiUrl: string;
  hasApiKey: boolean;
  apiKeyHint: string;
  syncEnabled: boolean;
  lastSyncAt: string | null;
  lastSyncStatus: string | null;
  lastSyncLog: string | null;
}

function NetworkSyncHeader(props: {
  lastSyncStatus?: string | null;
  curAdapter: string;
  running: boolean;
  saving: boolean;
  onDiscover: () => void;
  onRun: () => void;
  onSave: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tc-border)] pb-2">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-medium text-[var(--tc-text)]">联盟 Offer 自动同步</h3>
        {props.lastSyncStatus && (
          <Badge size="xs" variant="light" color={props.lastSyncStatus === "ok" ? "teal" : "red"}>
            {props.lastSyncStatus}
          </Badge>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="xs"
          variant="light"
          disabled={props.curAdapter === "none"}
          data-testid="network-sync-discover-btn"
          onClick={props.onDiscover}
        >
          筛选并挑选导入
        </Button>
        <Button
          type="button"
          size="xs"
          variant="default"
          loading={props.running}
          disabled={props.curAdapter === "none"}
          data-testid="network-sync-run-btn"
          onClick={props.onRun}
        >
          全量同步
        </Button>
        <Button
          type="button"
          size="xs"
          variant="action-primary"
          loading={props.saving}
          data-testid="network-sync-save-btn"
          onClick={props.onSave}
        >
          保存同步配置
        </Button>
      </div>
    </div>
  );
}

function NetworkSyncFields(props: {
  curAdapter: string;
  curUrl: string;
  apiKey: string;
  curEnabled: boolean;
  hasApiKey: boolean;
  apiKeyHint: string;
  onAdapterChange: (v: string) => void;
  onUrlChange: (v: string) => void;
  onApiKeyChange: (v: string) => void;
  onEnabledChange: (v: boolean) => void;
}) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Select
        size="xs"
        label="同步适配器"
        comboboxProps={{ zIndex: popupZIndex(useContext(DialogDepth)) }}
        data={[
          { value: "none", label: "关闭" },
          { value: "partnerboost", label: "PartnerBoost" },
          { value: "impact", label: "Impact" },
        ]}
        value={props.curAdapter}
        onChange={(v) => props.onAdapterChange(v ?? "none")}
      />
      <TextInput
        size="xs"
        label="API URL"
        placeholder="https://api.partnerboost.com/..."
        value={props.curUrl}
        onChange={(e) => props.onUrlChange(e.currentTarget.value)}
      />
      <PasswordInput
        size="xs"
        label={props.hasApiKey ? `API Key（已保存 ${props.apiKeyHint}）` : "API Key"}
        placeholder={props.hasApiKey ? "留空则保留现有加密凭据" : "输入联盟 API Key"}
        value={props.apiKey}
        onChange={(e) => props.onApiKeyChange(e.currentTarget.value)}
      />
      <div className="flex items-end pb-1">
        <Switch
          size="xs"
          label="启用 Cron 定时同步"
          checked={props.curEnabled}
          onChange={(e) => props.onEnabledChange(e.currentTarget.checked)}
        />
      </div>
    </div>
  );
}

function resolveSyncValues(
  data: NetworkSyncState | undefined,
  adapter: string | null,
  apiUrl: string | null,
  enabled: boolean | null,
) {
  return {
    curAdapter: adapter ?? data?.syncAdapter ?? "none",
    curUrl: apiUrl ?? data?.apiUrl ?? "",
    curEnabled: enabled ?? data?.syncEnabled ?? false,
  };
}

export default function NetworkSyncPanel({ networkId }: { networkId: string }) {
  const qc = useQueryClient();
  const syncQ = useQuery({
    queryKey: ["network-sync", networkId],
    queryFn: () => apiFetch<NetworkSyncState>(`/api/admin/networks/${networkId}/sync`),
    enabled: Boolean(networkId),
  });

  const [adapter, setAdapter] = useState<string | null>(null);
  const [apiUrl, setApiUrl] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [discoverOpen, setDiscoverOpen] = useState(false);

  const { curAdapter, curUrl, curEnabled } = resolveSyncValues(syncQ.data, adapter, apiUrl, enabled);

  const saveMut = useMutation({
    mutationFn: () =>
      apiFetch(`/api/admin/networks/${networkId}/sync`, {
        method: "PUT",
        body: JSON.stringify({
          syncAdapter: curAdapter,
          apiUrl: curUrl,
          apiKey: apiKey.trim() || undefined,
          syncEnabled: curEnabled,
        }),
      }),
    onSuccess: () => {
      setApiKey("");
      void qc.invalidateQueries({ queryKey: ["network-sync", networkId] });
    },
  });

  const runMut = useMutation({
    mutationFn: () => apiFetch<{ message?: string }>(`/api/admin/networks/${networkId}/sync/run`, { method: "POST" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["network-sync", networkId] }),
  });

  return (
    <section
      data-testid="network-sync-panel"
      className="space-y-3 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-4"
    >
      <NetworkSyncHeader
        lastSyncStatus={syncQ.data?.lastSyncStatus}
        curAdapter={curAdapter}
        running={runMut.isPending}
        saving={saveMut.isPending}
        onDiscover={() => setDiscoverOpen(true)}
        onRun={() => runMut.mutate()}
        onSave={() => saveMut.mutate()}
      />
      <OfferDiscoveryModal open={discoverOpen} networkId={networkId} onClose={() => setDiscoverOpen(false)} />
      <NetworkSyncFields
        curAdapter={curAdapter}
        curUrl={curUrl}
        apiKey={apiKey}
        curEnabled={curEnabled}
        hasApiKey={Boolean(syncQ.data?.hasApiKey)}
        apiKeyHint={syncQ.data?.apiKeyHint ?? ""}
        onAdapterChange={setAdapter}
        onUrlChange={setApiUrl}
        onApiKeyChange={setApiKey}
        onEnabledChange={setEnabled}
      />
      {syncQ.data?.lastSyncLog && (
        <p className="text-xs text-[var(--tc-muted)]">
          最近同步 ({syncQ.data.lastSyncAt ?? "-"}): {syncQ.data.lastSyncLog}
        </p>
      )}
    </section>
  );
}
