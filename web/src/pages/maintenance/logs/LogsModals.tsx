/**
 * @module web/src/pages/maintenance/logs/LogsModals
 * Clean log modal and system log detail drawer for Maintenance → Logs.
 */
import type { ReactNode } from "react";
import { Button, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";

import Modal from "../../../components/Modal";
import TcDetailDrawer from "../../../components/TcDetailDrawer";
import { formatDateTime } from "../../../lib/display-format";
import { deriveSystemLogView, type LogLabelResolver } from "../../../lib/system-log-meta";
import { formatMetadataJson, type LogRow, type SystemAdminLog } from "./types";

interface CleanLogModalProps {
  open: boolean;
  cutoff: string;
  cleaning: boolean;
  cleanError: string | null;
  onCutoffChange: (value: string) => void;
  onClose: () => void;
  onClean: () => void;
}

export function CleanLogModal({
  open,
  cutoff,
  cleaning,
  cleanError,
  onCutoffChange,
  onClose,
  onClean,
}: CleanLogModalProps) {
  const { t } = useTranslation();
  if (!open) return null;

  return (
    <Modal title={t("maintenance.logs.clean", { defaultValue: "Clean log" })} width={500} onClose={onClose}>
      <p className="text-sm text-[var(--tc-muted)]">
        {t("maintenance.logs.cleanBody", {
          defaultValue:
            "Delete System log entries (hourly rollup runs) older than the chosen date. This cannot be undone.",
        })}
      </p>
      <TextInput
        id="clean-cutoff"
        type="date"
        size="sm"
        className="mt-4"
        label={t("maintenance.logs.deleteBefore", { defaultValue: "Delete entries before" })}
        value={cutoff}
        onChange={(e) => onCutoffChange(e.target.value)}
      />
      {cleanError && (
        <p role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
          {cleanError}
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="default" size="sm" onClick={onClose}>
          {t("common.cancel", { defaultValue: "Cancel" })}
        </Button>
        <Button color="red" size="sm" disabled={cleaning || !cutoff} onClick={onClean}>
          {cleaning
            ? t("maintenance.logs.cleaning", { defaultValue: "Cleaning…" })
            : t("common.delete", { defaultValue: "Delete" })}
        </Button>
      </div>
    </Modal>
  );
}

interface DetailFieldProps {
  label: string;
  children: ReactNode;
  fullWidth?: boolean;
  ddClassName?: string;
}

function DetailField({ label, children, fullWidth = false, ddClassName }: DetailFieldProps) {
  return (
    <div className={fullWidth ? "sm:col-span-2" : undefined}>
      <dt className="text-xs text-[var(--tc-muted)]">{label}</dt>
      <dd className={ddClassName}>{children}</dd>
    </div>
  );
}

function retryToneClass(tone: LogRow["retryTone"]): string {
  if (tone === "ok") return "text-[var(--tc-success-strong)]";
  if (tone === "error") return "text-[var(--tc-neg)]";
  if (tone === "warn") return "text-[var(--tc-warning-text)]";
  return "text-[var(--tc-muted)]";
}

function LogDetailFields({ detail, logLabel }: { detail: SystemAdminLog; logLabel: LogLabelResolver }) {
  const { t } = useTranslation();
  const detailView = deriveSystemLogView(detail, logLabel);

  return (
    <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
      <DetailField label={t("maintenance.logs.detailTime", { defaultValue: "Time" })}>
        {formatDateTime(detail.createdAt)}
      </DetailField>
      <DetailField label={t("maintenance.logs.detailAction", { defaultValue: "Action" })}>{detail.action}</DetailField>
      <DetailField label={t("maintenance.logs.detailMethodStatus", { defaultValue: "Method / Status" })}>
        {detail.method ?? "—"} / {detail.status ?? "—"}
      </DetailField>
      <DetailField label={t("maintenance.logs.detailEntity", { defaultValue: "Entity" })}>
        {detail.entityType ? `${detail.entityType}:${detail.entityId ?? ""}` : "—"}
      </DetailField>
      <DetailField
        label={t("maintenance.logs.detailConversionId", { defaultValue: "Conversion ID" })}
        ddClassName="break-all font-mono text-xs"
      >
        {detailView.conversionId ?? "—"}
      </DetailField>
      <DetailField
        label={t("maintenance.logs.detailClickId", { defaultValue: "Click ID" })}
        ddClassName="break-all font-mono text-xs"
      >
        {detailView.clickId ?? "—"}
      </DetailField>
      <DetailField
        label={t("maintenance.logs.colRetryDelivery", { defaultValue: "Retry / Delivery" })}
        fullWidth
        ddClassName={retryToneClass(detailView.retryTone)}
      >
        {detailView.retryLabel ?? "—"}
      </DetailField>
      <DetailField
        label={t("maintenance.logs.colRequestUrl", { defaultValue: "Request URL" })}
        fullWidth
        ddClassName="break-all font-mono text-xs"
      >
        {detailView.requestUrl ?? "—"}
      </DetailField>
      <DetailField
        label={t("maintenance.logs.colDestinationUrl", { defaultValue: "Destination URL" })}
        fullWidth
        ddClassName="whitespace-pre-line break-all font-mono text-xs"
      >
        {detailView.destinationUrl ?? "—"}
      </DetailField>
      {detail.error && (
        <DetailField
          label={t("maintenance.logs.detailError", { defaultValue: "Error" })}
          fullWidth
          ddClassName="text-[var(--tc-neg)]"
        >
          {detail.error}
        </DetailField>
      )}
      <div className="sm:col-span-2">
        <dt className="text-xs text-[var(--tc-muted)]">
          {t("maintenance.logs.detailMetadata", { defaultValue: "Metadata" })}
        </dt>
        <pre className="mt-1 max-h-72 overflow-auto rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-3 font-mono text-xs">
          {formatMetadataJson(detail.metadata)}
        </pre>
      </div>
    </dl>
  );
}

interface LogDetailModalProps {
  detail: SystemAdminLog | null;
  logLabel: LogLabelResolver;
  onClose: () => void;
}

export function LogDetailModal({ detail, logLabel, onClose }: LogDetailModalProps) {
  const { t } = useTranslation();
  if (!detail) return null;

  return (
    <TcDetailDrawer
      title={t("maintenance.logs.detailTitle", {
        id: detail.id,
        category: detail.category,
        defaultValue: `Log #${detail.id} · ${detail.category}`,
      })}
      onClose={onClose}
    >
      <LogDetailFields detail={detail} logLabel={logLabel} />
    </TcDetailDrawer>
  );
}
