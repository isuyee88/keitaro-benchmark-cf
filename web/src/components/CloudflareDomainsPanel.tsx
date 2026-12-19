/**
 * @module web/src/components/CloudflareDomainsPanel
 * Cloudflare account zone and Worker custom domain inventory panel with one-click domain import.
 */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, NativeSelect, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { ApiError, apiFetch } from "../lib/api";
import { buildSubdomainHostname, extractRootDomainOptions } from "../lib/domain-subdomain";
import { createEntity } from "../lib/entities";
import { refreshEntityCache } from "../lib/entity-cache";
import { EmptyOrErrorState } from "./ui-blocks/barrel";

type ImportFailureReason = "duplicate" | "invalid";
type CloudflarePanelError = { kind: "load" } | { kind: "import"; reason?: ImportFailureReason };

function importFailureDescription(t: TFunction, reason?: ImportFailureReason): string {
  if (reason === "duplicate") {
    return t("domains.cloudflare.importDuplicateDescription", {
      defaultValue: "This hostname is already registered. Remove or rename the existing domain and retry.",
    });
  }
  if (reason === "invalid") {
    return t("domains.cloudflare.importInvalidDescription", {
      defaultValue: "The hostname is not valid for import. Check its format and retry.",
    });
  }
  return t("domains.cloudflare.importErrorDescription", {
    defaultValue: "The domain could not be imported. Check the hostname and try again.",
  });
}

function CloudflareErrorNotice({
  error,
  onRetry,
  t,
}: {
  error: CloudflarePanelError;
  onRetry: () => void;
  t: TFunction;
}) {
  const loading = error.kind === "load";
  return (
    <EmptyOrErrorState
      kind="error"
      className="mt-2"
      testId="cf-domains-error"
      title={
        loading
          ? t("domains.cloudflare.loadErrorTitle", {
              defaultValue: "Could not load Cloudflare account domains",
            })
          : t("domains.cloudflare.importErrorTitle", { defaultValue: "Could not import the domain" })
      }
      description={
        loading
          ? t("domains.cloudflare.loadErrorDescription", {
              defaultValue: "The Cloudflare account inventory could not be loaded. Try again in a moment.",
            })
          : importFailureDescription(t, error.reason)
      }
      actionLabel={loading ? t("common.retry", { defaultValue: "Retry" }) : undefined}
      onAction={loading ? onRetry : undefined}
    />
  );
}

interface CfZoneItem {
  id: string;
  name: string;
  status: string;
  nameServers: string[];
  registeredDomainId: string | null;
}

interface CfWorkerDomainItem {
  id: string;
  hostname: string;
  zoneId: string;
  zoneName: string;
  service: string;
  registeredDomainId: string | null;
}

interface CfInventoryResponse {
  ok: true;
  zones: CfZoneItem[];
  workerDomains: CfWorkerDomainItem[];
}

function InventoryRow({
  hostname,
  badge,
  registeredId,
  importing,
  onImport,
}: {
  hostname: string;
  badge: string;
  registeredId: string | null;
  importing: boolean;
  onImport: () => void;
}) {
  return (
    <li className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs">
      <span className="min-w-0 truncate">
        <strong className="font-mono">{hostname}</strong> <span className="text-[var(--tc-muted)]">({badge})</span>
      </span>
      {registeredId ? (
        <span className="shrink-0 text-[var(--tc-pos)]">Added (#{registeredId})</span>
      ) : (
        <Button
          type="button"
          variant="default"
          size="xs"
          className="shrink-0"
          disabled={importing}
          onClick={onImport}
          data-testid={`cf-import-${hostname}`}
        >
          {importing ? "Adding…" : "Import"}
        </Button>
      )}
    </li>
  );
}

function InventoryList({
  title,
  emptyText,
  items,
  importingHost,
  onImport,
}: {
  title: string;
  emptyText: string;
  items: Array<{ key: string; hostname: string; badge: string; registeredId: string | null }>;
  importingHost: string | null;
  onImport: (hostname: string) => void;
}) {
  return (
    <div>
      <p className="mb-1 text-xs font-medium text-[var(--tc-text)]">
        {title} ({items.length})
      </p>
      <ul className="max-h-48 divide-y divide-[var(--tc-divider)] overflow-y-auto rounded border border-[var(--tc-border)] bg-[var(--tc-surface)]">
        {items.length === 0 ? (
          <li className="px-3 py-2 text-xs text-[var(--tc-muted)]">{emptyText}</li>
        ) : (
          items.map((item) => (
            <InventoryRow
              key={item.key}
              hostname={item.hostname}
              badge={item.badge}
              registeredId={item.registeredId}
              importing={importingHost === item.hostname}
              onImport={() => onImport(item.hostname)}
            />
          ))
        )}
      </ul>
    </div>
  );
}

function InventoryColumns({
  data,
  importingHost,
  onImport,
}: {
  data: CfInventoryResponse;
  importingHost: string | null;
  onImport: (hostname: string) => void;
}) {
  return (
    <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
      <InventoryList
        title="Worker Custom Domains"
        emptyText="No Worker custom domains found."
        importingHost={importingHost}
        onImport={onImport}
        items={data.workerDomains.map((d) => ({
          key: d.id || d.hostname,
          hostname: d.hostname,
          badge: d.service || d.zoneName || "worker",
          registeredId: d.registeredDomainId,
        }))}
      />
      <InventoryList
        title="Account Zones"
        emptyText="No zones found."
        importingHost={importingHost}
        onImport={onImport}
        items={data.zones.map((z) => ({
          key: z.id || z.name,
          hostname: z.name,
          badge: z.status,
          registeredId: z.registeredDomainId,
        }))}
      />
    </div>
  );
}

function SubdomainPreviewHint({
  built,
  duplicate,
  prefix,
  t,
}: {
  built: ReturnType<typeof buildSubdomainHostname>;
  duplicate: boolean;
  prefix: string;
  t: TFunction;
}) {
  if (built.ok) {
    return (
      <span
        className={`pb-1 text-xs font-mono ${duplicate ? "text-[var(--tc-neg)]" : "text-[var(--tc-muted)]"}`}
        data-testid="cf-subdomain-preview"
      >
        {built.hostname}
        {duplicate ? ` (${t("domains.cloudflare.alreadyAdded", { defaultValue: "already added" })})` : ""}
      </span>
    );
  }
  if (prefix.trim().length === 0) return null;
  return (
    <span className="pb-1 text-xs text-[var(--tc-neg)]" data-testid="cf-subdomain-invalid">
      {t("domains.cloudflare.invalidPrefix", { defaultValue: "Invalid subdomain label" })}
    </span>
  );
}

function SubdomainQuickCreate({
  data,
  importingHost,
  onCreateHost,
}: {
  data: CfInventoryResponse;
  importingHost: string | null;
  onCreateHost: (hostname: string) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const rootOptions = extractRootDomainOptions(data.zones, data.workerDomains);
  const [prefix, setPrefix] = useState("");
  const [selectedRoot, setSelectedRoot] = useState("");
  if (rootOptions.length === 0) return null;

  const activeRoot = rootOptions.includes(selectedRoot) ? selectedRoot : rootOptions[0];
  const built = buildSubdomainHostname(prefix, activeRoot);
  const registeredHosts = new Set([
    ...data.zones.filter((z) => z.registeredDomainId).map((z) => z.name.toLowerCase()),
    ...data.workerDomains.filter((w) => w.registeredDomainId).map((w) => w.hostname.toLowerCase()),
  ]);
  const duplicate = built.ok && registeredHosts.has(built.hostname);
  const busy = importingHost !== null;
  const canSubmit = built.ok && !duplicate && !busy;

  const handleSubmit = async () => {
    if (!built.ok || duplicate || busy) return;
    const ok = await onCreateHost(built.hostname);
    if (ok) setPrefix("");
  };

  return (
    <div
      className="mt-3 flex flex-wrap items-end gap-2 rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] p-2.5"
      data-testid="cf-subdomain-builder"
    >
      <TextInput
        size="xs"
        label={t("domains.cloudflare.subdomainPrefix", { defaultValue: "Subdomain prefix" })}
        placeholder="trk"
        value={prefix}
        onChange={(e) => setPrefix(e.currentTarget.value)}
        disabled={busy}
        className="w-36"
        data-testid="cf-subdomain-prefix"
      />
      <span className="pb-1.5 text-sm font-mono text-[var(--tc-muted)]">.</span>
      <NativeSelect
        size="xs"
        label={t("domains.cloudflare.rootDomain", { defaultValue: "Existing domain" })}
        value={activeRoot}
        onChange={(e) => setSelectedRoot(e.currentTarget.value)}
        disabled={busy}
        data={rootOptions}
        className="min-w-[180px]"
        data-testid="cf-subdomain-root"
      />
      <Button
        type="button"
        size="xs"
        disabled={!canSubmit}
        loading={built.ok && importingHost === built.hostname}
        onClick={() => void handleSubmit()}
        data-testid="cf-subdomain-create"
      >
        {t("domains.cloudflare.createSubdomain", { defaultValue: "Create subdomain" })}
      </Button>
      <SubdomainPreviewHint built={built} duplicate={duplicate} prefix={prefix} t={t} />
    </div>
  );
}

/** Cloudflare 账户域名盘点与一键导入面板（嵌入 Domains 列表页顶部）。 */
export default function CloudflareDomainsPanel() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [data, setData] = useState<CfInventoryResponse | null>(null);
  const [error, setError] = useState<CloudflarePanelError | null>(null);
  const [importingHost, setImportingHost] = useState<string | null>(null);

  const load = useMutation<CfInventoryResponse, Error, void>({
    mutationFn: () => apiFetch<CfInventoryResponse>("/api/admin/domains/cloudflare-inventory"),
    onSuccess: (res) => {
      setError(null);
      setData(res);
    },
    onError: () => setError({ kind: "load" }),
  });

  const importHost = async (hostname: string): Promise<boolean> => {
    setImportingHost(hostname);
    setError(null);
    try {
      await createEntity("domains", { hostname });
      await refreshEntityCache(qc, "domains");
      load.mutate();
      return true;
    } catch (cause) {
      const reason: ImportFailureReason | undefined =
        cause instanceof ApiError && cause.status === 409
          ? "duplicate"
          : cause instanceof ApiError && cause.status === 400
            ? "invalid"
            : undefined;
      setError({ kind: "import", reason });
      return false;
    } finally {
      setImportingHost(null);
    }
  };

  return (
    <section
      className="mb-3 rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-3"
      data-testid="cloudflare-domains-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h2 className="text-xs font-semibold text-[var(--tc-text-strong)]">Cloudflare Account Domains</h2>
          <p className="text-xs text-[var(--tc-text-muted)]">
            Import zones/Worker domains or create a subdomain from an existing zone.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          disabled={load.isPending}
          onClick={() => load.mutate()}
          data-testid="cf-domains-fetch"
        >
          {load.isPending ? "Loading…" : data ? "Refresh Cloudflare Domains" : "Load Cloudflare Domains"}
        </Button>
      </div>
      {error && <CloudflareErrorNotice error={error} t={t} onRetry={() => load.mutate()} />}
      {data && (
        <>
          <SubdomainQuickCreate data={data} importingHost={importingHost} onCreateHost={importHost} />
          <InventoryColumns data={data} importingHost={importingHost} onImport={(h) => void importHost(h)} />
        </>
      )}
    </section>
  );
}
