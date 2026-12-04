import { useId, useState, type ReactNode } from "react";
import Modal from "./Modal";
import { groupLogDetails, type LogDetailField } from "../lib/log-details";

const COPY_KEYS = new Set(["clickId", "ip", "userAgent", "inboundUrl", "secFetchDest", "secFetchSite"]);

function Fields({ fields, onCopy }: { fields: LogDetailField[]; onCopy: (field: LogDetailField) => Promise<void> }) {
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
              <button
                type="button"
                aria-label={"Copy " + field.label}
                onClick={() => void onCopy(field)}
                className="rounded border border-[var(--tc-border)] px-2 py-1 text-xs text-[var(--tc-text)] hover:bg-[var(--tc-active)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
              >
                Copy
              </button>
            )}
          </dt>
          <dd className="mt-1 whitespace-pre-wrap text-[var(--tc-text)] [overflow-wrap:anywhere]">{field.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Groups({ fields, onCopy }: { fields: LogDetailField[]; onCopy: (field: LogDetailField) => Promise<void> }) {
  const id = useId();
  return groupLogDetails(fields).map((group) => (
    <section key={group.key} aria-labelledby={id + "-" + group.key} className="mb-5 min-w-0">
      <h3
        id={id + "-" + group.key}
        className="border-b border-[var(--tc-border)] pb-2 text-base font-semibold text-[var(--tc-text)]"
      >
        {group.label}
      </h3>
      <Fields fields={group.fields} onCopy={onCopy} />
    </section>
  ));
}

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
  const [copyStatus, setCopyStatus] = useState("");
  async function copy(field: LogDetailField) {
    try {
      await navigator.clipboard.writeText(field.value);
      setCopyStatus("Copied " + field.label + ".");
    } catch {
      setCopyStatus("Could not copy " + field.label + ". Select the value and copy it manually.");
    }
  }
  const available = fields.filter((field) => field.state === "available");
  const missing = fields.filter((field) => field.state !== "available");
  const context = fields.find((field) => field.key === "contextState");
  return (
    <Modal title={title} onClose={onClose}>
      <p className="mb-3 text-sm text-[var(--tc-text)]">Details reflect the displayed record. Times are UTC.</p>
      <p role="status" className="mb-2 text-sm text-[var(--tc-text)]">
        {copyStatus}
      </p>
      <div className="max-h-[60vh] min-w-0 overflow-y-auto pr-2">
        {context && <p className="mb-3 rounded bg-[var(--tc-active)] p-3 text-sm">Visitor context: {context.value}.</p>}
        {available.length > 0 ? <Groups fields={available} onCopy={copy} /> : <p>No captured details</p>}
        {children}
        {missing.length > 0 && (
          <details className="mt-4">
            <summary tabIndex={0} className="cursor-pointer text-sm text-[var(--tc-text)]">
              Missing fields ({missing.length})
            </summary>
            <p className="mt-2 text-xs text-[var(--tc-text)]">
              No value: absent in this record. Not collected: unsupported by this log. Unavailable: original visitor
              context is not available.
            </p>
            <Groups fields={missing} onCopy={copy} />
          </details>
        )}
      </div>
    </Modal>
  );
}
