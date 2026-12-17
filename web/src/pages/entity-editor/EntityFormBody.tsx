/**
 * @module web/src/pages/entity-editor/EntityFormBody
 * Renders the ordered field list for an entity tab, delegating specialized widgets to EntitySpecialFields.
 */
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { useQueryClient } from "@tanstack/react-query";
import HelpTip from "../../components/HelpTip";
import type { FlowSchemaMode } from "../../../../shared/flow-schema";
import type { EntityName, FieldConfig } from "../../lib/entities";
import { fieldText } from "../../lib/field-help";
import type { FlowPoolEntry } from "../../lib/flow-pools";
import i18n from "../../lib/i18n";
import type { fetchSettings } from "../../lib/settings";
import { EntityFieldControl } from "./EntityFieldControl";
import { renderSpecialEntityField } from "./EntitySpecialFields";
import type { DomainHostRow, FlowRowEntry } from "./types";

/**
 * Props for {@link EntityFormBody}.
 */
export interface EntityFormBodyProps {
  name: EntityName;
  id: string | undefined;
  isNew: boolean;
  keys: string[];
  fields: FieldConfig[];
  form: Record<string, string | number>;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
  qData: Record<string, unknown> | undefined;
  refetchDetail: () => Promise<unknown>;
  setSeenQData: (next: unknown) => void;
  moreHosts: DomainHostRow[];
  templatesState: {
    data?: Awaited<ReturnType<typeof fetchSettings>>;
    isLoading: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => Promise<unknown>;
  };
  fieldIssueFor: (key: string) => string | undefined;
  fieldErrorId: (key: string) => string;
  flowType: { isDefault: boolean; showPosition: boolean; showWeight: boolean };
  schemaRows: FlowRowEntry[];
  setSchemaRows: (next: FlowRowEntry[]) => void;
  schemaMode: FlowSchemaMode | null;
  setSchemaMode: (next: FlowSchemaMode | null) => void;
  landingPool: FlowPoolEntry[];
  setLandingPool: (next: FlowPoolEntry[]) => void;
  offerPool: FlowPoolEntry[];
  setOfferPool: (next: FlowPoolEntry[]) => void;
  allowLegacyAfter: boolean;
  schemaTransferError: string;
  setSchemaTransferError: (next: string) => void;
  schemaLoadError: string;
  campaignFlows: Array<Record<string, unknown>>;
}

interface EntityFieldRowProps {
  name: EntityName;
  fieldKey: string;
  f: FieldConfig;
  first: boolean;
  campaignFlows: Array<Record<string, unknown>>;
  fieldIssue: string | undefined;
  errorId: string;
  renderControl: (f: FieldConfig, autoFocus?: boolean) => ReactNode;
}

function EntityFieldRow({
  name,
  fieldKey,
  f,
  first,
  campaignFlows,
  fieldIssue,
  errorId,
  renderControl,
}: EntityFieldRowProps) {
  const fallbackOffer = name === "campaigns" && fieldKey === "default_offer_id";
  const text = fieldText(name, fieldKey, f, i18n.language);
  const hasActiveFlow = fallbackOffer && campaignFlows.some((flow) => flow.state === "active");
  const field = hasActiveFlow ? { ...f, label: `${text.label} (fallback)` } : { ...f, label: text.label };
  const tip = text.help ? <HelpTip text={text.help} label={i18n.language === "zh-CN" ? "帮助" : "Help"} /> : null;
  const errorNode = fieldIssue ? (
    <p id={errorId} role="alert" data-testid={`field-error-${name}-${f.key}`} className="text-sm text-[var(--tc-neg)]">
      {fieldIssue}
    </p>
  ) : null;

  if (f.type === "checkbox") {
    return (
      <div className="space-y-1 text-sm">
        <div className="flex items-center gap-1">
          <div className="inline-flex items-center gap-2 text-[var(--tc-text)]">{renderControl(field, first)}</div>
          {tip}
        </div>
        {errorNode}
      </div>
    );
  }

  return (
    <div className="space-y-2 text-sm">
      <div className="flex items-center gap-1 text-[var(--tc-text)]">
        <span>{field.label}</span>
        {tip}
      </div>
      {renderControl(field, first)}
      {errorNode}
      {text.hint && <span className="block text-xs text-[var(--tc-muted)]">{text.hint}</span>}
      {fallbackOffer && (
        <span data-testid="campaign-fallback-help" className="sr-only">
          {text.help}
        </span>
      )}
    </div>
  );
}

/**
 * Renders all visible fields for a given tab/section of an entity editor.
 */
export function EntityFormBody(props: EntityFormBodyProps) {
  const { name, keys, fields, isNew, form, setForm, moreHosts, templatesState, fieldIssueFor, fieldErrorId } = props;
  const qc = useQueryClient();

  const renderControl = (f: FieldConfig, autoFocus = false) => (
    <EntityFieldControl
      name={name}
      field={f}
      autoFocus={autoFocus}
      isNew={isNew}
      form={form}
      setForm={setForm}
      moreHosts={moreHosts}
      templatesState={templatesState}
      fieldIssue={fieldIssueFor(f.key)}
      errorId={fieldErrorId(f.key)}
    />
  );

  return (
    <div className="space-y-5">
      {keys.map((key) => {
        const f = fields.find((item) => item.key === key);
        const special = renderSpecialEntityField({
          ...props,
          key,
          f,
          renderControl,
          qc,
        });
        if (special !== undefined || !f) return special ?? null;

        return (
          <EntityFieldRow
            key={key}
            name={name}
            fieldKey={key}
            f={f}
            first={keys[0] === key}
            campaignFlows={props.campaignFlows}
            fieldIssue={fieldIssueFor(f.key)}
            errorId={fieldErrorId(f.key)}
            renderControl={renderControl}
          />
        );
      })}
    </div>
  );
}
