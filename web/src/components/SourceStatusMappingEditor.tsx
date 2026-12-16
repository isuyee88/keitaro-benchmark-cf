/**
 * @module web/src/components/SourceStatusMappingEditor
 * #981 S2S 状态映射键值对可视化下拉编辑器（键固定来自 POSTBACK_STATUSES，杜绝拼写错误）。
 */
import { Button, NativeSelect, Textarea, TextInput } from "@mantine/core";
import { POSTBACK_STATUSES } from "../../../shared/postback-statuses";
import { parseS2SStatusMapping, S2S_STATUS_MAPPING_MAX_VALUE_LENGTH } from "../../../shared/s2s-status-mapping";

function MappingRepair({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  return (
    <div className="space-y-2" data-testid="s2s-status-mapping-repair">
      <p role="alert" className="text-xs text-[var(--tc-danger)]">
        Saved status mapping JSON is invalid. Repair below or reset.
      </p>
      <Textarea
        autosize
        minRows={3}
        styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
      />
      <Button variant="default" size="xs" onClick={() => onChange("")}>
        Reset mapping
      </Button>
    </div>
  );
}

/** #981 S2S 状态映射键值对可视化下拉编辑器（键固定来自 POSTBACK_STATUSES，杜绝拼写错误）。 */
export default function SourceStatusMappingEditor({
  value,
  onChange,
}: {
  value: string;
  onChange: (next: string) => void;
}) {
  const parsed = parseS2SStatusMapping(value);
  if (!parsed.ok) return <MappingRepair value={value} onChange={onChange} />;

  const entries = Object.entries(parsed.mapping);
  const usedKeys = new Set(entries.map(([k]) => k));
  const availableKeys = POSTBACK_STATUSES.filter((s) => !usedKeys.has(s));

  const commit = (nextPairs: Array<[string, string]>) => {
    const clean = Object.fromEntries(nextPairs.filter(([k, v]) => k && v.trim()));
    onChange(Object.keys(clean).length > 0 ? JSON.stringify(clean) : "");
  };

  return (
    <div className="space-y-2" data-testid="s2s-status-mapping-editor">
      {entries.map(([statusKey, mappedValue], idx) => (
        <div key={statusKey} className="flex items-center gap-2">
          <NativeSelect
            size="sm"
            aria-label={`Status mapping key ${idx + 1}`}
            className="w-36"
            value={statusKey}
            onChange={(e) => {
              const nextKey = e.currentTarget.value;
              commit(entries.map(([k, v], i) => (i === idx ? [nextKey, v] : [k, v])));
            }}
          >
            <option value={statusKey}>{statusKey}</option>
            {availableKeys.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </NativeSelect>
          <span className="text-xs text-[var(--tc-muted)]">→</span>
          <TextInput
            size="sm"
            aria-label={`Status mapping value ${idx + 1}`}
            className="min-w-0 flex-1"
            classNames={{ input: "font-mono text-xs" }}
            maxLength={S2S_STATUS_MAPPING_MAX_VALUE_LENGTH}
            placeholder="e.g. converted / 1"
            value={mappedValue}
            onChange={(e) => {
              const nextVal = e.currentTarget.value;
              commit(entries.map(([k, v], i) => (i === idx ? [k, nextVal] : [k, v])));
            }}
          />
          <Button variant="default" size="xs" onClick={() => commit(entries.filter((_, i) => i !== idx))}>
            Remove
          </Button>
        </div>
      ))}
      {availableKeys.length > 0 && (
        <Button
          variant="default"
          size="xs"
          data-testid="s2s-status-mapping-add"
          onClick={() => commit([...entries, [availableKeys[0], availableKeys[0]]])}
        >
          Add status mapping
        </Button>
      )}
    </div>
  );
}
