/**
 * @module web/src/components/SourcePostbackStatuses
 * Traffic Source 回传转化状态过滤复选组。
 */
import { Button, Checkbox } from "@mantine/core";
import { POSTBACK_STATUSES, readSourcePostbackScope } from "../../../shared/postback-statuses";

/** 选择允许触发 Source S2S 回传的转化状态集合。 */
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
          <Button type="button" size="xs" variant="default" onClick={() => onChange("[]")}>
            Reset status scope
          </Button>
        </>
      ) : (
        <>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {POSTBACK_STATUSES.map((status) => (
              <Checkbox
                key={status}
                size="sm"
                label={status[0].toUpperCase() + status.slice(1)}
                data-testid={`status-toggle-${status}`}
                checked={scope.statuses.includes(status)}
                onChange={(event) =>
                  onChange(
                    JSON.stringify(
                      event.currentTarget.checked
                        ? POSTBACK_STATUSES.filter(
                            (candidate) => candidate === status || scope.statuses.includes(candidate),
                          )
                        : scope.statuses.filter((candidate) => candidate !== status),
                    ),
                  )
                }
              />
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
