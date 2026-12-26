/**
 * @module web/src/pages/entity-editor/EntityFieldControl
 * Generic and entity-tailored form field control renderer for EntityEditor.
 */
import type { Dispatch, SetStateAction } from "react";
import { Checkbox, NativeSelect, TextInput, Textarea, UnstyledButton } from "@mantine/core";
import OfferUrlAssistCard from "../../components/OfferUrlAssistCard";
import RelationSelect from "../../components/RelationSelect";
import TemplateCombobox from "../../components/TemplateCombobox";
import TimezoneSelect from "../../components/TimezoneSelect";
import { CURRENCIES, ianaTimeZoneIds } from "../../../../shared/option-registry";
import type { EntityName, FieldConfig } from "../../lib/entities";
import type { fetchSettings } from "../../lib/settings";
import {
  networkTemplateOptions,
  networkTemplateRows,
  sourceTemplateOptions,
  sourceTemplateRows,
} from "../../lib/template-options";
import type { DomainHostRow } from "./types";

/**
 * Props for {@link EntityFieldControl}.
 */
export interface EntityFieldControlProps {
  /** Entity collection name. */
  name: EntityName;
  /** Field configuration metadata. */
  field: FieldConfig;
  /** Whether this is the first field in the active tab (auto-focus). */
  autoFocus?: boolean;
  /** Whether the editor is creating a new record. */
  isNew: boolean;
  /** Current form values. */
  form: Record<string, string | number>;
  /** Form state setter. */
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
  /** Additional domain rows (used to relax requiredness on primary hostname during batch create). */
  moreHosts: DomainHostRow[];
  /** Templates settings query state for `template` fields. */
  templatesState: {
    data?: Awaited<ReturnType<typeof fetchSettings>>;
    isLoading: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => Promise<unknown>;
  };
  /** Optional server validation issue message for this field. */
  fieldIssue?: string;
  /** DOM ID of the associated field error element. */
  errorId: string;
}

function TemplateFieldControl({
  name,
  field,
  form,
  setForm,
  templatesState,
}: Pick<EntityFieldControlProps, "name" | "field" | "form" | "setForm" | "templatesState">) {
  const current = String(form[field.key] ?? "");
  const lib = templatesState.data?.settings?.templates;
  const isSource = name === "sources";
  const opts = isSource ? sourceTemplateOptions(lib?.sources, current) : networkTemplateOptions(lib?.networks, current);

  const applyRows = (id: string) => {
    const rows = isSource
      ? sourceTemplateRows(lib?.sources?.find((t) => t.id === id))
      : networkTemplateRows(lib?.networks?.find((t) => t.id === id));
    const rowKey = isSource ? "api_config" : "offer_parameters";
    setForm((s) => {
      const next = { ...s, [field.key]: id };
      if (rows && !String(s[rowKey] ?? "").trim()) next[rowKey] = rows;
      return next;
    });
  };

  return (
    <>
      {templatesState.isLoading && <p role="status">Loading templates…</p>}
      {templatesState.isError && (
        <p role="alert" className="text-[var(--tc-danger)]">
          Templates unavailable: {(templatesState.error as Error).message}{" "}
          <UnstyledButton type="button" className="tc-link" onClick={() => void templatesState.refetch()}>
            Retry templates
          </UnstyledButton>
        </p>
      )}
      <TemplateCombobox
        label={field.label}
        value={current}
        options={opts}
        onChange={applyRows}
        testId={`template-combobox-${name}`}
      />
    </>
  );
}

function OfferCurrencySelect({
  field,
  testId,
  errorAria,
  form,
  setForm,
}: {
  field: FieldConfig;
  testId: string;
  errorAria: Record<string, unknown>;
  form: Record<string, string | number>;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
}) {
  const current = String(form.currency ?? "")
    .trim()
    .toUpperCase();
  return (
    <NativeSelect
      aria-label={field.label}
      {...errorAria}
      data-testid={testId}
      disabled={Number(form.payout_auto) === 1}
      data={[
        { value: "", label: "Default (global currency)" },
        ...(current && !CURRENCIES.some((c) => c.code === current) ? [{ value: current, label: current }] : []),
        ...CURRENCIES.map((c) => ({ value: c.code, label: `${c.code} — ${c.name}` })),
      ]}
      value={current}
      onChange={(e) => {
        const value = e.currentTarget.value;
        setForm((s) => ({ ...s, currency: value }));
      }}
    />
  );
}

function DefaultTextInputControl(
  props: EntityFieldControlProps & { testId: string; errorAria: Record<string, unknown> },
) {
  const { name, field: f, autoFocus, isNew, form, setForm, moreHosts, testId, errorAria } = props;
  const disabled = name === "offers" && (f.key === "payout" || f.key === "currency") && Number(form.payout_auto) === 1;
  const batchHostRelaxed =
    name === "domains" && isNew && f.key === "hostname" && moreHosts.some((row) => row.value.trim() !== "");

  return (
    <TextInput
      aria-label={f.label}
      {...errorAria}
      data-testid={testId}
      autoFocus={autoFocus}
      type={f.type === "number" ? "number" : "text"}
      disabled={disabled}
      required={Boolean(f.required) && !batchHostRelaxed}
      placeholder={f.placeholder}
      value={String(form[f.key] ?? "")}
      onChange={(e) => {
        const value = e.currentTarget.value;
        setForm((s) => ({ ...s, [f.key]: value }));
      }}
    />
  );
}

/**
 * Renders an individual form control for a {@link FieldConfig} entry.
 */
function renderSelectOrRelationControl(
  props: EntityFieldControlProps,
  testId: string,
  errorAria: Record<string, unknown>,
  setField: (v: string | number) => void,
) {
  const { name, field: f, form, templatesState } = props;
  if (f.type === "select") {
    return (
      <NativeSelect
        aria-label={f.label}
        {...errorAria}
        data-testid={testId}
        data={(f.options ?? []).map((o) => ({ value: o.value, label: o.label }))}
        value={String(form[f.key] ?? "")}
        onChange={(e) => setField(e.currentTarget.value)}
      />
    );
  }
  if (f.type === "group") {
    return (
      <RelationSelect
        label={f.label}
        entity="groups"
        valueKey="name"
        allowCreate
        value={String(form[f.key] ?? "")}
        onChange={setField}
      />
    );
  }
  if (f.type === "template") {
    return (
      <TemplateFieldControl name={name} field={f} form={form} setForm={props.setForm} templatesState={templatesState} />
    );
  }
  if (f.type === "entityRef") {
    const activeOnly = name === "campaigns" && f.key === "default_offer_id" && form.state === "active";
    return (
      <RelationSelect
        label={f.label}
        entity={f.refEntity ?? "offers"}
        value={String(form[f.key] ?? "")}
        testId={testId}
        allowCreate={f.refEntity === "sources" || f.refEntity === "domains"}
        state={activeOnly ? "active" : undefined}
        onChange={setField}
      />
    );
  }
  return undefined;
}

export function EntityFieldControl(props: EntityFieldControlProps) {
  const { name, field: f, form, setForm, fieldIssue, errorId } = props;
  const testId = `field-${name}-${f.key}`;
  const errorAria = fieldIssue ? { "aria-invalid": true as const, "aria-describedby": errorId } : {};
  const setField = (value: string | number) => setForm((s) => ({ ...s, [f.key]: value }));

  if (f.type === "textarea") {
    return (
      <Textarea
        aria-label={f.label}
        {...errorAria}
        data-testid={testId}
        rows={4}
        styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
        value={String(form[f.key] ?? "")}
        onChange={(e) => setField(e.currentTarget.value)}
      />
    );
  }
  const selectOrRel = renderSelectOrRelationControl(props, testId, errorAria, setField);
  if (selectOrRel !== undefined) return selectOrRel;
  if (f.type === "checkbox") {
    return (
      <Checkbox
        label={f.label}
        aria-label={f.label}
        {...errorAria}
        data-testid={testId}
        checked={Number(form[f.key]) === 1}
        onChange={(e) => setField(e.currentTarget.checked ? 1 : 0)}
      />
    );
  }
  if (name === "offers" && f.key === "currency") {
    return <OfferCurrencySelect field={f} testId={testId} errorAria={errorAria} form={form} setForm={setForm} />;
  }
  if (name === "offers" && f.key === "conversion_timezone") {
    return (
      <TimezoneSelect
        value={String(form.conversion_timezone ?? "")}
        onChange={(zone) => setForm((s) => ({ ...s, conversion_timezone: zone }))}
        zones={ianaTimeZoneIds()}
        testId={testId}
        placeholder="UTC (search IANA timezone…)"
      />
    );
  }
  if (name === "offers" && f.key === "url") {
    return (
      <>
        <DefaultTextInputControl {...props} testId={testId} errorAria={errorAria} />
        <OfferUrlAssistCard
          url={String(form.url ?? "")}
          networkId={String(form.network_id ?? "")}
          onSelectNetwork={(id) => setForm((s) => ({ ...s, network_id: id }))}
        />
      </>
    );
  }
  return <DefaultTextInputControl {...props} testId={testId} errorAria={errorAria} />;
}
