import Modal from "./Modal";
import type { LogDetailField } from "../lib/log-details";

function Fields({ fields }: { fields: LogDetailField[] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
      {fields.map((field) => (
        <div
          key={field.key}
          data-testid={"detail-" + field.key}
          className="min-w-0 border-b border-[var(--tc-border)] py-2.5 text-sm"
        >
          <dt className="text-xs text-[var(--tc-text-muted)]">{field.label}</dt>
          <dd
            className={
              "mt-1 whitespace-pre-wrap [overflow-wrap:anywhere] " +
              (field.state === "available" ? "text-[var(--tc-text)]" : "text-[var(--tc-text-muted)]")
            }
          >
            {field.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export default function LogRecordDetails({
  title,
  fields,
  onClose,
}: {
  title: string;
  fields: LogDetailField[];
  onClose: () => void;
}) {
  const available = fields.filter((field) => field.state === "available");
  const missing = fields.filter((field) => field.state !== "available");
  const context = fields.find((field) => field.key === "contextState");
  return (
    <Modal title={title} onClose={onClose}>
      <p className="mb-3 text-sm text-[var(--tc-text-muted)]">Details reflect the displayed record. Times are UTC.</p>
      <div className="max-h-[60vh] overflow-y-auto pr-2">
        {context && <p className="mb-3 rounded bg-[var(--tc-active)] p-3 text-sm">Visitor context: {context.value}.</p>}
        {available.length > 0 ? <Fields fields={available} /> : <p>No captured details</p>}
        {missing.length > 0 && (
          <details className="mt-4">
            <summary tabIndex={0} className="cursor-pointer text-sm text-[var(--tc-link)]">
              Missing fields ({missing.length})
            </summary>
            <p className="mt-2 text-xs text-[var(--tc-text-muted)]">
              No value: absent in this record. Not collected: unsupported by this log. Unavailable: original visitor
              context is not available.
            </p>
            <Fields fields={missing} />
          </details>
        )}
      </div>
    </Modal>
  );
}
