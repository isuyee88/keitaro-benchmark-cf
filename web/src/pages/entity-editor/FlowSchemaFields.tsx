/**
 * @module web/src/pages/entity-editor/FlowSchemaFields
 * Schema mode selector and target configuration fields for Flow and inline Create Flow editors.
 */
import { useId } from "react";
import { NativeSelect, Radio, TextInput, Textarea } from "@mantine/core";
import RelationSelect from "../../components/RelationSelect";
import { FLOW_ACTION_TYPES, resolveFlowTarget, type FlowSchemaMode } from "../../../../shared/flow-schema";
import { schemaActionLabel } from "../../../../shared/flow-display-labels";
import type { FlowPoolEntry } from "../../lib/flow-pools";
import { flowSchemaFormError, flowSchemaModeChange } from "../../lib/flow-schema-form";
import { FlowConflictSnapshot } from "./FlowConflictSnapshot";
import { FlowLandingsModeFields } from "./FlowLandingsModeFields";
import type { FlowRowEntry } from "./types";

/**
 * Props for {@link FlowSchemaFields}.
 */
export interface FlowSchemaFieldsProps {
  /** Current Flow form field values. */
  form: Record<string, unknown>;
  /** Active schema mode (`landings`, `direct`, `action`, or `null` when conflicting). */
  mode: FlowSchemaMode | null;
  /** Callback fired when schema mode changes. */
  onModeChange: (next: FlowSchemaMode) => void;
  /** Callback fired to patch Flow form fields. */
  onChange: (patch: Record<string, string | number>) => void;
  /** Paired rotation rows. */
  rows: FlowRowEntry[];
  /** Callback fired when paired rotation rows change. */
  onRowsChange: (next: FlowRowEntry[]) => void;
  /** Independent Landing pool entries. */
  landingPool: FlowPoolEntry[];
  /** Independent Offer pool entries. */
  offerPool: FlowPoolEntry[];
  /** Callback fired when Landing pool changes. */
  onLandingPoolChange: (next: FlowPoolEntry[]) => void;
  /** Callback fired when Offer pool changes. */
  onOfferPoolChange: (next: FlowPoolEntry[]) => void;
  /** Allows legacy `after_click` selection on paired rows when already persisted. */
  allowLegacyAfter?: boolean;
  /** Optional Campaign ID to scope Landing selections. */
  landingCampaignId?: string;
}

interface FlowActionModeFieldsProps {
  form: Record<string, unknown>;
  onChange: (patch: Record<string, string | number>) => void;
}

function FlowActionModeFields({ form, onChange }: FlowActionModeFieldsProps) {
  return (
    <>
      <label className="block space-y-2 text-sm">
        <span>Action type</span>
        <NativeSelect
          aria-label="Action type"
          data-testid="flow-action-type"
          data={[
            { value: "", label: "Choose an Action" },
            ...FLOW_ACTION_TYPES.map((value) => ({ value, label: schemaActionLabel(value) })),
          ]}
          value={String(form.action_type ?? "")}
          onChange={(e) => onChange({ action_type: e.currentTarget.value, action_payload: "" })}
        />
      </label>
      {form.action_type === "send_to_campaign" && (
        <div className="space-y-2 text-sm">
          <label className="block space-y-2">
            <span>Target Campaign</span>
            <RelationSelect
              label="Target Campaign"
              entity="campaigns"
              testId="flow-target-campaign"
              value={String(form.action_payload ?? "").trim()}
              state="active"
              excludeIds={[String(form.campaign_id ?? "")]}
              emptyLabel="Choose a target Campaign"
              onChange={(action_payload) => onChange({ action_payload })}
            />
          </label>
          <span className="block text-xs text-[var(--tc-muted)]">
            Continue in an active Campaign while retaining the original traffic parameters.
          </span>
        </div>
      )}
      {["show_text", "show_html"].includes(String(form.action_type)) && (
        <label className="block space-y-2 text-sm">
          <span>Action payload</span>
          <Textarea
            aria-label="Action payload"
            data-testid="flow-action-payload"
            rows={4}
            value={String(form.action_payload ?? "")}
            onChange={(e) => onChange({ action_payload: e.currentTarget.value })}
          />
        </label>
      )}
    </>
  );
}

function conflictRuntimeLabel(runtime: ReturnType<typeof resolveFlowTarget>): string {
  if (runtime.mode === "direct") return "Direct URL";
  if (runtime.mode === "action") return `Action (${schemaActionLabel(runtime.actionType ?? "")})`;
  return "Landing pages & offers";
}

/**
 * Renders Flow Schema mode radio group, paired/independent target pools, direct URL, or action fields.
 */
function SchemaModeRadioGroup(props: {
  group: string;
  form: Record<string, unknown>;
  mode: FlowSchemaMode | null;
  onModeChange: (next: FlowSchemaMode) => void;
  onChange: (patch: Record<string, string | number>) => void;
  onRowsChange: (next: FlowRowEntry[]) => void;
  onLandingPoolChange: (next: FlowPoolEntry[]) => void;
  onOfferPoolChange: (next: FlowPoolEntry[]) => void;
}) {
  const { group, form, mode, onModeChange, onChange, onRowsChange, onLandingPoolChange, onOfferPoolChange } = props;
  return (
    <fieldset className="space-y-2" aria-label="Schema mode">
      <legend className="text-sm font-medium">Schema</legend>
      {(
        [
          ["landings", "Landing pages & offers"],
          ["direct", "Direct URL"],
          ["action", "Action"],
        ] as const
      ).map(([value, label]) => (
        <Radio
          key={value}
          name={group}
          value={value}
          label={label}
          checked={mode === value}
          onChange={() => {
            const change = flowSchemaModeChange(form, value);
            onModeChange(value);
            onChange(change.fields);
            if (change.clearRows) onRowsChange([]);
            if (change.clearPools) {
              onLandingPoolChange([]);
              onOfferPoolChange([]);
            }
          }}
        />
      ))}
    </fieldset>
  );
}

function LegacyDeliverySection({
  schemaType,
  onChange,
}: {
  schemaType: unknown;
  onChange: (patch: Record<string, string | number>) => void;
}) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer" data-testid="advanced-legacy-delivery-toggle">
        Advanced legacy delivery
      </summary>
      <p className="my-2 text-xs text-[var(--tc-muted)]">
        Historical delivery metadata is preserved separately from the Schema mode.
      </p>
      <label className="block space-y-2">
        <span>Legacy delivery</span>
        <NativeSelect
          aria-label="Legacy delivery"
          data={["redirect", "preload", "action"].map((value) => ({ value, label: value }))}
          value={String(schemaType ?? "redirect")}
          onChange={(e) => onChange({ schema_type: e.currentTarget.value })}
        />
      </label>
    </details>
  );
}

function FlowModeBody(props: FlowSchemaFieldsProps & { independent: boolean }) {
  const {
    form,
    mode,
    independent,
    rows,
    landingPool,
    offerPool,
    landingCampaignId,
    onChange,
    onRowsChange,
    onLandingPoolChange,
    onOfferPoolChange,
  } = props;
  if (mode === null)
    return (
      <FlowConflictSnapshot
        form={form}
        independent={independent}
        rows={rows}
        landingPool={landingPool}
        offerPool={offerPool}
      />
    );
  if (mode === "landings") {
    return (
      <FlowLandingsModeFields
        form={form}
        independent={independent}
        rows={rows}
        landingPool={landingPool}
        offerPool={offerPool}
        landingCampaignId={landingCampaignId}
        onChange={onChange}
        onRowsChange={onRowsChange}
        onLandingPoolChange={onLandingPoolChange}
        onOfferPoolChange={onOfferPoolChange}
      />
    );
  }
  if (mode === "direct") {
    return (
      <label className="block space-y-2 text-sm">
        <span>Direct URL</span>
        <TextInput
          aria-label="Direct URL"
          data-testid="flow-direct-url"
          placeholder="https://…"
          value={String(form.direct_url ?? "")}
          onChange={(e) => onChange({ direct_url: e.currentTarget.value })}
        />
      </label>
    );
  }
  return <FlowActionModeFields form={form} onChange={onChange} />;
}

export function FlowSchemaFields(props: FlowSchemaFieldsProps) {
  const {
    form,
    mode,
    onModeChange,
    onChange,
    onRowsChange,
    landingPool,
    offerPool,
    onLandingPoolChange,
    onOfferPoolChange,
    allowLegacyAfter,
  } = props;
  const group = useId();
  const independent = form.landing_offer_mode === "independent";
  const error = flowSchemaFormError(mode, form, window.location.href, { landingPool, offerPool, allowLegacyAfter });
  const runtime = resolveFlowTarget(
    { directUrl: String(form.direct_url ?? ""), actionType: String(form.action_type ?? "") },
    window.location.href,
  );
  return (
    <div className="space-y-4">
      <SchemaModeRadioGroup
        group={group}
        form={form}
        mode={mode}
        onModeChange={onModeChange}
        onChange={onChange}
        onRowsChange={onRowsChange}
        onLandingPoolChange={onLandingPoolChange}
        onOfferPoolChange={onOfferPoolChange}
      />
      <p data-testid="flow-mode-help" className="text-xs text-[var(--tc-muted)]">
        Choose one target mode. Switching clears incompatible targets from this unsaved draft. Save or Apply commits the
        change; Cancel keeps the saved configuration.
      </p>
      {error && (
        <p role="alert" data-testid="flow-schema-error" className="text-sm text-[var(--tc-neg)]">
          {error}
          {mode === null &&
            ` Existing click behavior: ${conflictRuntimeLabel(runtime)}. Review the saved targets below, then choose one mode to edit. Choosing a mode clears incompatible targets from the draft before saving.`}
        </p>
      )}
      <FlowModeBody {...props} independent={independent} />
      <LegacyDeliverySection schemaType={form.schema_type} onChange={onChange} />
    </div>
  );
}
