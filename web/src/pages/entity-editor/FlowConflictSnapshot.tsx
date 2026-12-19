/**
 * @module web/src/pages/entity-editor/FlowConflictSnapshot
 * Read-only snapshot of conflicting Flow target fields when `schemaMode === null`.
 */
import { schemaActionLabel } from "../../../../shared/flow-display-labels";
import type { FlowPoolEntry } from "../../lib/flow-pools";
import type { FlowRowEntry } from "./types";

/**
 * Props for {@link FlowConflictSnapshot}.
 */
export interface FlowConflictSnapshotProps {
  form: Record<string, unknown>;
  independent: boolean;
  rows: FlowRowEntry[];
  landingPool: FlowPoolEntry[];
  offerPool: FlowPoolEntry[];
}

/**
 * Displays a read-only summary of existing conflicting Flow targets so the user can choose a single mode.
 */
export function FlowConflictSnapshot({ form, independent, rows, landingPool, offerPool }: FlowConflictSnapshotProps) {
  return (
    <section
      aria-label="Conflicting target snapshot"
      data-testid="flow-conflict-targets"
      className="space-y-2 rounded border border-[var(--tc-border)] p-3 text-sm"
    >
      <h3 className="font-medium">Current target draft (read-only)</h3>
      <dl className="space-y-2 break-words">
        {Boolean(form.direct_url) && (
          <div>
            <dt className="text-xs text-[var(--tc-muted)]">Direct URL</dt>
            <dd>{String(form.direct_url)}</dd>
          </div>
        )}
        {Boolean(form.action_type) && (
          <div>
            <dt className="text-xs text-[var(--tc-muted)]">Action</dt>
            <dd>{schemaActionLabel(String(form.action_type))}</dd>
            {Boolean(form.action_payload) && <dd className="whitespace-pre-wrap">{String(form.action_payload)}</dd>}
          </div>
        )}
        {Boolean(form.offer_id || form.landing_id) && (
          <div>
            <dt className="text-xs text-[var(--tc-muted)]">Default paired targets</dt>
            <dd>
              Landing: {String(form.landing_id || "none")} · Offer: {String(form.offer_id || "none")}
            </dd>
          </div>
        )}
        <div>
          <dt className="text-xs text-[var(--tc-muted)]">Allocation / Offer selection</dt>
          <dd>
            {independent ? "Independent pools" : "Paired rows"} · {String(form.offer_selection || "before_click")}
          </dd>
        </div>
      </dl>
      {rows.length > 0 && (
        <div>
          <p className="text-xs text-[var(--tc-muted)]">Paired rows</p>
          <ul className="list-inside list-disc">
            {rows.map((row, index) => (
              <li key={index}>
                Landing: {row.landing_id || "none"} · Offer: {row.offer_id || "none"} · Weight: {row.weight} · Position:{" "}
                {row.position}
              </li>
            ))}
          </ul>
        </div>
      )}
      {(
        [
          ["Landing pool", landingPool],
          ["Offer pool", offerPool],
        ] as const
      ).map(([label, entries]) =>
        entries.length ? (
          <div key={label}>
            <p className="text-xs text-[var(--tc-muted)]">{label}</p>
            <ul className="list-inside list-disc">
              {entries.map((row, index) => (
                <li key={index}>
                  {row.target} · Weight: {row.weight} · Position: {row.position}
                </li>
              ))}
            </ul>
          </div>
        ) : null,
      )}
    </section>
  );
}
