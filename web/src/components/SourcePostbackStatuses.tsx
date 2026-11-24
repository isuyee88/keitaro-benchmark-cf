import { POSTBACK_STATUSES, readSourcePostbackScope } from "../../../shared/postback-statuses";

export default function SourcePostbackStatuses({
  value,
  onChange,
}: {
  value: string;
  onChange: (next: string) => void;
}) {
  const scope = readSourcePostbackScope(value);
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm text-[var(--tc-text)]">Send only statuses</legend>
      {!scope.ok ? (
        <>
          <p role="alert" className="text-sm text-[var(--tc-danger)]">
            Invalid saved status scope. Review the Source configuration or explicitly reset it before saving.
          </p>
          <button type="button" className="tc-btn" onClick={() => onChange("[]")}>
            Reset status scope
          </button>
        </>
      ) : (
        <>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {POSTBACK_STATUSES.map((status) => (
              <label key={status} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  data-testid={`status-toggle-${status}`}
                  checked={scope.statuses.includes(status)}
                  onChange={(event) =>
                    onChange(
                      JSON.stringify(
                        event.target.checked
                          ? POSTBACK_STATUSES.filter(
                              (candidate) => candidate === status || scope.statuses.includes(candidate),
                            )
                          : scope.statuses.filter((candidate) => candidate !== status),
                      ),
                    )
                  }
                />
                {status[0].toUpperCase() + status.slice(1)}
              </label>
            ))}
          </div>
          <p className="text-xs text-[var(--tc-muted)]">
            No selection sends every status. Matching uses the normalized conversion status.
          </p>
        </>
      )}
    </fieldset>
  );
}
