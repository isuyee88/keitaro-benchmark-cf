/**
 * @module web/src/components/InboundParametersEditor
 * 入站查询参数别名编辑器：将外部查询参数名按优先级映射到规范点击字段，并支持 T1…T10 一键预设。
 */
import { useState } from "react";
import { Button, NativeSelect, Textarea, TextInput } from "@mantine/core";
import { INBOUND_PARAMETER_KEYS } from "../../../shared/flow-filters";
import { readInboundAliasText } from "../lib/flow-filter-form";
import { applySubIdPreset } from "../lib/inbound-parameters-form";
import ConfirmDialog from "./ConfirmDialog";

interface Mapping {
  field: string;
  names: string;
}

function readDraft(value: string) {
  const parsed = readInboundAliasText(value);
  return {
    source: value,
    valid: parsed.ok,
    rows: parsed.ok
      ? Object.entries(parsed.aliases).map(([field, aliases]) => ({ field, names: aliases.join(", ") }))
      : ([] as Mapping[]),
  };
}

/**
 * 入站参数别名可视化编辑器；当 JSON 不可解析时退回到文本修复模式。
 */
export default function InboundParametersEditor({
  value,
  onChange,
  subIdPreset = false,
}: {
  value: string;
  onChange: (value: string) => void;
  subIdPreset?: boolean;
}) {
  const [draft, setDraft] = useState(() => readDraft(value));
  const [confirmPreset, setConfirmPreset] = useState(false);
  if (draft.source !== value) setDraft(readDraft(value));
  const commit = (rows: Mapping[]) => {
    const source = JSON.stringify(
      Object.fromEntries(
        rows.map((row) => [
          row.field,
          row.names
            .split(",")
            .map((name) => name.trim())
            .filter(Boolean),
        ]),
      ),
    );
    setDraft({ source, rows, valid: true });
    onChange(source);
  };
  const parsed = readInboundAliasText(value);
  const nextField = INBOUND_PARAMETER_KEYS.find((field) => !draft.rows.some((row) => row.field === field));
  return (
    <section
      data-testid="inbound-parameters-editor"
      aria-label="Inbound parameter aliases"
      className="space-y-3 rounded border border-[var(--tc-border)] p-3"
    >
      <h3 className="text-sm font-medium">Inbound parameter aliases</h3>
      <p className="text-xs text-[var(--tc-muted)]">
        Map incoming query parameter names to canonical click fields. First present alias wins, including an empty
        value. Precedence: Campaign &gt; Source &gt; canonical &gt; global.
      </p>
      {subIdPreset && (
        <Button variant="default" size="sm" data-testid="sub-id-preset" onClick={() => setConfirmPreset(true)}>
          Map T1…T10
        </Button>
      )}
      {draft.valid ? (
        <>
          {draft.rows.map((row, index) => (
            <div key={index} className="flex flex-wrap items-end gap-2">
              <NativeSelect
                label="Canonical field"
                size="sm"
                aria-label={`Inbound field ${index + 1}`}
                value={row.field}
                onChange={(event) => {
                  const nextFieldValue = event.currentTarget.value;
                  commit(
                    draft.rows.map((current, position) =>
                      position === index ? { ...current, field: nextFieldValue } : current,
                    ),
                  );
                }}
              >
                {INBOUND_PARAMETER_KEYS.map((field) => (
                  <option
                    key={field}
                    value={field}
                    disabled={draft.rows.some((other, position) => position !== index && other.field === field)}
                  >
                    {field.startsWith("sub_id_") ? `Sub ID ${field.slice(7)}` : field}
                  </option>
                ))}
              </NativeSelect>
              <TextInput
                label="Incoming query names, in priority order"
                size="sm"
                className="min-w-40 flex-1"
                aria-label={`Query parameter names ${index + 1}`}
                placeholder="utm_term, search_term"
                value={row.names}
                onChange={(event) => {
                  const nextNames = event.currentTarget.value;
                  commit(
                    draft.rows.map((current, position) =>
                      position === index ? { ...current, names: nextNames } : current,
                    ),
                  );
                }}
              />
              <Button
                variant="default"
                size="sm"
                aria-label={`Remove inbound mapping ${index + 1}`}
                onClick={() => commit(draft.rows.filter((_, position) => position !== index))}
              >
                Remove
              </Button>
            </div>
          ))}
          <Button
            variant="default"
            size="sm"
            disabled={!nextField}
            onClick={() => nextField && commit([...draft.rows, { field: nextField, names: "" }])}
          >
            Add inbound mapping
          </Button>
        </>
      ) : (
        <Textarea
          aria-label="Inbound mapping JSON"
          autosize
          minRows={5}
          styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      )}
      {!parsed.ok && (
        <p role="alert" className="text-sm text-[var(--tc-danger)]">
          Invalid inbound mapping. Use supported fields and up to 30 safe query names per field. The original draft is
          kept.
        </p>
      )}
      <ConfirmDialog
        open={confirmPreset}
        title="Map T1…T10"
        message="Map T1…T10 to Sub IDs 1–10? Existing mappings are kept."
        confirmLabel="Apply"
        onCancel={() => setConfirmPreset(false)}
        onConfirm={() => {
          const result = applySubIdPreset(draft.source);
          if (result.ok) {
            setDraft(readDraft(result.value));
            onChange(result.value);
          }
          setConfirmPreset(false);
        }}
      />
    </section>
  );
}
