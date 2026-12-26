/**
 * @module web/src/pages/entity-editor/EntitySpecialFields
 * Entity-specific specialized field widgets (Landings, Sources, Networks, Campaigns) and delegation to Offer/Flow helpers.
 */
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { NativeSelect, TextInput, Textarea, UnstyledButton } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import InboundParametersEditor from "../../components/InboundParametersEditor";
import LandingDomainUrlPreview from "../../components/LandingDomainUrlPreview";
import NetworkSyncHub from "../../components/NetworkSyncHub";
import NetworkPostbackKey from "../../components/NetworkPostbackKey";
import RowsEditor from "../../components/RowFieldEditor";
import S2sPostbacksEditor from "../../components/S2sPostbacksEditor";
import SourceCostConnectorPanel from "../../components/SourceCostConnectorPanel";
import SourcePostbackStatuses from "../../components/SourcePostbackStatuses";
import SourceStatusMappingEditor from "../../components/SourceStatusMappingEditor";
import { FLOW_ACTION_TYPES, type FlowSchemaMode } from "../../../../shared/flow-schema";
import { schemaActionLabel } from "../../../../shared/flow-display-labels";
import type { EntityName, FieldConfig } from "../../lib/entities";
import { refreshEntityCache } from "../../lib/entity-cache";
import type { FlowPoolEntry } from "../../lib/flow-pools";
import { renderFlowSpecialField } from "./FlowSpecialFields";
import { renderOfferSpecialField } from "./OfferSpecialFields";
import { ROW_FIELDS } from "./constants";
import type { FlowRowEntry } from "./types";

/**
 * Props for {@link renderSpecialEntityField}.
 */
export interface SpecialEntityFieldParams {
  name: EntityName;
  key: string;
  f: FieldConfig | undefined;
  id: string | undefined;
  isNew: boolean;
  form: Record<string, string | number>;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
  qData: Record<string, unknown> | undefined;
  refetchDetail: () => Promise<unknown>;
  setSeenQData: (next: unknown) => void;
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
  renderControl: (f: FieldConfig, autoFocus?: boolean) => ReactNode;
  qc: ReturnType<typeof useQueryClient>;
}

function isHiddenLandingField(typeValue: string | number | undefined, key: string): boolean {
  const redirect = typeValue === "redirect";
  const preload = typeValue === "preload";
  const action = typeValue === "action";
  if (redirect) return ["html", "folder", "action_type", "action_payload"].includes(key);
  if (preload) return ["html", "folder", "redirect_type", "action_type", "action_payload"].includes(key);
  if (action) return ["url", "redirect_type", "html", "folder"].includes(key);
  return ["url", "redirect_type", "action_type", "action_payload"].includes(key);
}

function renderLandingActionField({ key, form, setForm }: SpecialEntityFieldParams): ReactNode | undefined {
  if (form.type !== "action") return undefined;
  if (key === "action_type") {
    return (
      <div key={key} className="space-y-2">
        <span className="block text-sm text-[var(--tc-text)]">Action type</span>
        <NativeSelect
          aria-label="Action type"
          data-testid="landing-action-type"
          data={[
            { value: "", label: "Choose an Action" },
            ...FLOW_ACTION_TYPES.map((value) => ({ value, label: schemaActionLabel(value) })),
          ]}
          value={String(form.action_type ?? "")}
          onChange={(e) => {
            const value = e.currentTarget.value;
            setForm((s) => ({ ...s, action_type: value, action_payload: "" }));
          }}
        />
        <p className="text-xs text-[var(--tc-muted)]">
          Action option list matches the shared Flow contract. Runtime delivery of the Action Landing is tracked by #104
          S3; the current build routes it through HTML until then.
        </p>
      </div>
    );
  }
  if (key !== "action_payload") return undefined;
  const showPayload = ["show_text", "show_html"].includes(String(form.action_type ?? ""));
  const label = String(form.action_type ?? "") === "send_to_campaign" ? "Target Campaign" : "Action payload";
  return (
    <div key={key} className="space-y-2">
      <label className="block text-sm text-[var(--tc-text)]">{label}</label>
      {showPayload ? (
        <Textarea
          aria-label="Action payload"
          data-testid="landing-action-payload"
          rows={4}
          styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
          value={String(form[key] ?? "")}
          onChange={(e) => setForm((s) => ({ ...s, action_payload: e.currentTarget.value }))}
        />
      ) : (
        <TextInput
          aria-label="Action payload"
          data-testid="landing-action-payload"
          value={String(form[key] ?? "")}
          onChange={(e) => setForm((s) => ({ ...s, action_payload: e.currentTarget.value }))}
        />
      )}
    </div>
  );
}

function renderLandingSpecialField(params: SpecialEntityFieldParams): ReactNode | undefined {
  const { key, f, id, isNew, form, setForm, renderControl } = params;
  if (!f || isHiddenLandingField(form.type, key)) return null;
  if (key === "type") {
    return (
      <div key={key} className="space-y-2">
        <span className="block text-sm text-[var(--tc-text)]">{f.label}</span>
        <div className="tc-seg w-full" role="group" aria-label={f.label}>
          {(f.options ?? []).map((o) => (
            <UnstyledButton
              key={o.value}
              type="button"
              aria-pressed={String(form.type) === o.value}
              className="flex-1"
              onClick={() => setForm((s) => ({ ...s, type: o.value }))}
            >
              {o.label}
            </UnstyledButton>
          ))}
        </div>
      </div>
    );
  }
  if (key === "alias") {
    return (
      <div key={key} className="space-y-2">
        {renderControl(f)}
        <LandingDomainUrlPreview
          domainId={String(form.domain_id ?? "")}
          alias={String(form.alias ?? "")}
          landingId={isNew ? null : (id ?? null)}
        />
      </div>
    );
  }
  return renderLandingActionField(params);
}

function renderSourceSpecialField({
  key,
  f,
  id,
  isNew,
  form,
  setForm,
}: SpecialEntityFieldParams): ReactNode | undefined {
  if (!f) return null;
  if (key === "inbound_parameters") {
    return (
      <div key={key} className="space-y-4">
        <InboundParametersEditor
          value={String(form[key] ?? "")}
          onChange={(next) => setForm((current) => ({ ...current, [key]: next }))}
        />
        {!isNew && id && <SourceCostConnectorPanel sourceId={id} />}
      </div>
    );
  }
  if (key === "s2s_statuses") {
    return (
      <SourcePostbackStatuses
        key={key}
        value={String(form[key] ?? "")}
        onChange={(next) => setForm((current) => ({ ...current, [key]: next }))}
      />
    );
  }
  if (key === "s2s_status_mapping") {
    return (
      <div key={key} className="space-y-1">
        <span className="block text-sm text-[var(--tc-text)]">{f.label}</span>
        <SourceStatusMappingEditor
          value={String(form[key] ?? "")}
          onChange={(next) => setForm((current) => ({ ...current, [key]: next }))}
        />
      </div>
    );
  }
  return undefined;
}

function renderRowOrPostbackSpecialField({
  name,
  key,
  f,
  form,
  setForm,
}: SpecialEntityFieldParams): ReactNode | undefined {
  if (!f) return null;
  const rowField = ROW_FIELDS[name]?.[key];
  if (name === "campaigns" && key === "s2s_postbacks") {
    return (
      <div key={key} className="space-y-2">
        <span className="block text-sm text-[var(--tc-text)]">{f.label}</span>
        <S2sPostbacksEditor
          label={rowField?.label ?? "S2S postback"}
          value={String(form[key] ?? "")}
          onChange={(next) => setForm((s) => ({ ...s, [key]: next }))}
        />
      </div>
    );
  }
  if (!rowField) return undefined;
  return (
    <div key={key} className="space-y-2">
      <span className="block text-sm text-[var(--tc-text)]">{f.label}</span>
      <RowsEditor
        label={rowField.label}
        urlValues={rowField.urlValues}
        macros={rowField.macros}
        value={String(form[key] ?? "")}
        onChange={(next) => setForm((s) => ({ ...s, [key]: next }))}
      />
      {f.helpText && <p className="text-xs text-[var(--tc-muted)]">{f.helpText}</p>}
    </div>
  );
}

function renderSourceOrCampaignSpecialField(params: SpecialEntityFieldParams): ReactNode | undefined {
  const { name, key, f, form, setForm } = params;
  if (!f) return null;
  if (name === "sources") {
    const sourceNode = renderSourceSpecialField(params);
    if (sourceNode !== undefined) return sourceNode;
  }
  if (name === "campaigns" && key === "inbound_parameters") {
    return (
      <InboundParametersEditor
        key={key}
        value={String(form[key] ?? "")}
        onChange={(next) => setForm((current) => ({ ...current, [key]: next }))}
        subIdPreset
      />
    );
  }
  return renderRowOrPostbackSpecialField(params);
}

/**
 * Returns a custom React element if the given entity/key pair uses a specialized widget or should be hidden (`null`),
 * or `undefined` when the field should fall through to standard label + control rendering.
 */
export function renderSpecialEntityField(params: SpecialEntityFieldParams): ReactNode | undefined {
  const { name, key, f, id, isNew, form, qData, qc } = params;
  if (name === "networks" && key === "postback_key") {
    return (
      <div key={key} className="space-y-4">
        <NetworkPostbackKey
          networkId={isNew ? undefined : id}
          prefix={typeof qData?.postback_key_prefix === "string" ? qData.postback_key_prefix : null}
          templateId={String(form.template ?? "")}
          onChanged={async () => {
            if (!id) return;
            await refreshEntityCache(qc, "networks", [id]);
            await qc.refetchQueries({ queryKey: ["entity", "networks", id], exact: true, type: "active" });
          }}
        />
        {!isNew && id && <NetworkSyncHub networkId={id} />}
      </div>
    );
  }
  if (!f) return null;
  if (name === "landings") return renderLandingSpecialField(params);
  if (name === "flows") return renderFlowSpecialField(params);
  if (name === "offers") return renderOfferSpecialField({ ...params, f });
  return renderSourceOrCampaignSpecialField(params);
}
