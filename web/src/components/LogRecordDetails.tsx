/**
 * @module web/src/components/LogRecordDetails
 * Right-side detail drawer for click and conversion log records with grouped fields and one-click copy.
 */
import { useId, useState, type ReactNode } from "react";
import { Button } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { JsonViewer } from "./JsonViewer";
import TcDetailDrawer from "./TcDetailDrawer";
import { groupLogDetails, type LogDetailField } from "../lib/log-details";
import { logCellText, logGroupLabel } from "../lib/log-columns";
import { useDisplayTimezone, utcOffsetLabel } from "../lib/display-timezone";

const COPY_KEYS = new Set(["clickId", "ip", "userAgent", "inboundUrl", "secFetchDest", "secFetchSite"]);

/** #1549: translate the display text while keeping the data-layer field state/value contract intact. */
function useFieldText() {
  const { t } = useTranslation();
  return (field: LogDetailField): string => {
    if (field.state === "empty") return t("logs.detail.noValue", { defaultValue: "No value" });
    if (field.state === "not_collected") {
      return field.value === "Collection disabled (privacy)"
        ? t("logs.detail.privacyDisabled", { defaultValue: "Collection disabled (privacy)" })
        : t("logs.detail.notCollected", { defaultValue: "Not collected" });
    }
    if (field.state === "unavailable") return t("logs.detail.unavailable", { defaultValue: "Unavailable" });
    return logCellText(field.key, field.value);
  };
}

function Fields({
  fields,
  copiedKey,
  onCopy,
}: {
  fields: LogDetailField[];
  copiedKey: string | null;
  onCopy: (field: LogDetailField) => Promise<void>;
}) {
  const { t } = useTranslation();
  const fieldText = useFieldText();
  return (
    <dl className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
      {fields.map((field) => (
        <div
          key={field.key}
          data-testid={"detail-" + field.key}
          className="min-w-0 border-b border-[var(--tc-border)] py-2.5 text-sm"
        >
          <dt className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--tc-text)]">
            <span>{field.label}</span>
            {field.state === "available" && COPY_KEYS.has(field.key) && (
              <Button
                type="button"
                variant="default"
                size="compact-xs"
                aria-label={t("logs.detail.copyField", { label: field.label, defaultValue: `Copy ${field.label}` })}
                onClick={() => void onCopy(field)}
              >
                {copiedKey === field.key
                  ? t("common.copied", { defaultValue: "Copied" })
                  : t("common.copy", { defaultValue: "Copy" })}
              </Button>
            )}
          </dt>
          <dd className="mt-1 whitespace-pre-wrap text-[var(--tc-text)] [overflow-wrap:anywhere]">
            {fieldText(field)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Groups({
  fields,
  copiedKey,
  onCopy,
}: {
  fields: LogDetailField[];
  copiedKey: string | null;
  onCopy: (field: LogDetailField) => Promise<void>;
}) {
  const id = useId();
  return groupLogDetails(fields).map((group) => (
    <section key={group.key} aria-labelledby={id + "-" + group.key} className="mb-5 min-w-0">
      <h3
        id={id + "-" + group.key}
        className="border-b border-[var(--tc-border)] pb-2 text-base font-semibold text-[var(--tc-text)]"
      >
        {logGroupLabel(group.key, group.label)}
      </h3>
      <Fields fields={group.fields} copiedKey={copiedKey} onCopy={onCopy} />
    </section>
  ));
}

function MissingFields({
  missing,
  copiedKey,
  onCopy,
}: {
  missing: LogDetailField[];
  copiedKey: string | null;
  onCopy: (field: LogDetailField) => Promise<void>;
}) {
  const { t } = useTranslation();
  if (missing.length === 0) return null;
  return (
    <details className="mt-4">
      <summary
        tabIndex={0}
        className="cursor-pointer text-sm text-[var(--tc-text)]"
        data-testid="log-missing-fields-toggle"
      >
        {t("logs.detail.missingFields", { count: missing.length, defaultValue: `Missing fields (${missing.length})` })}
      </summary>
      <p className="mt-2 text-xs text-[var(--tc-text)]">
        {t("logs.detail.stateLegend", {
          defaultValue:
            "No value: absent in this record. Not collected: unsupported by this log. Unavailable: original visitor context is not available.",
        })}
      </p>
      <Groups fields={missing} copiedKey={copiedKey} onCopy={onCopy} />
    </details>
  );
}

function buildRawLogPayload(fields: readonly LogDetailField[]): Record<string, string> {
  return Object.fromEntries(
    fields.map((field) => [field.key, field.state === "available" ? field.value : `[${field.state}]`]),
  );
}

/**
 * Displays a right-side drawer with grouped log record details, timezone context, and copyable identifiers.
 */
export default function LogRecordDetails({
  title,
  fields,
  onClose,
  children,
}: {
  title: string;
  fields: LogDetailField[];
  onClose: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const fieldText = useFieldText();
  const [copyStatus, setCopyStatus] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const zoneLabel = utcOffsetLabel(useDisplayTimezone()) ?? "UTC";
  async function copy(field: LogDetailField) {
    try {
      await navigator.clipboard.writeText(field.value);
      setCopyStatus(t("logs.detail.copiedField", { label: field.label, defaultValue: `Copied ${field.label}.` }));
      setCopiedKey(field.key);
      window.setTimeout(() => setCopiedKey((cur) => (cur === field.key ? null : cur)), 1600);
    } catch {
      setCopyStatus(
        t("logs.detail.copyFailed", {
          label: field.label,
          defaultValue: `Could not copy ${field.label}. Select the value and copy it manually.`,
        }),
      );
    }
  }
  const available = fields.filter((field) => field.state === "available");
  const missing = fields.filter((field) => field.state !== "available");
  const context = fields.find((field) => field.key === "contextState");
  const rawPayload = buildRawLogPayload(fields);
  return (
    <TcDetailDrawer title={title} onClose={onClose}>
      <p className="mb-3 text-sm text-[var(--tc-text)]">
        {t("logs.detail.reflect", { defaultValue: "Details reflect the displayed record." })}{" "}
        {t("logs.detail.timesZone", { zone: zoneLabel, defaultValue: `Times are ${zoneLabel}.` })}
      </p>
      <p role="status" className={copyStatus ? "mb-2 text-sm text-[var(--tc-text)]" : "sr-only"}>
        {copyStatus}
      </p>
      <div className="min-w-0">
        {context && (
          <p className="mb-3 rounded bg-[var(--tc-active)] p-3 text-sm">
            {t("logs.detail.visitorContext", {
              value: fieldText(context),
              defaultValue: `Visitor context: ${fieldText(context)}.`,
            })}
          </p>
        )}
        {available.length > 0 ? (
          <Groups fields={available} copiedKey={copiedKey} onCopy={copy} />
        ) : (
          <p>{t("logs.detail.noDetails", { defaultValue: "No captured details" })}</p>
        )}
        {children}
        <MissingFields missing={missing} copiedKey={copiedKey} onCopy={copy} />
        <div className="mt-4">
          <JsonViewer
            value={rawPayload}
            title={t("logs.detail.tabRawJson", { defaultValue: "Raw JSON" })}
            defaultCollapsed
            testId="log-detail-json-viewer"
            maxHeight={420}
          />
        </div>
      </div>
    </TcDetailDrawer>
  );
}
