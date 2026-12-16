/**
 * @module web/src/pages/entity-editor/FlowSpecialFields
 * Specialized field renderers for the Flows entity editor (Flow type, Schema rotation panel, Import/Export).
 */
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { Button, Radio } from "@mantine/core";
import type { FlowSchemaMode } from "../../../../shared/flow-schema";
import { flowPoolPayload, type FlowPoolEntry } from "../../lib/flow-pools";
import { flowSchemaFormMode as resolveFlowSchemaMode } from "../../lib/flow-schema-form";
import { exportFlowSchema, importFlowSchema } from "../../lib/flow-schema-transfer";
import { FlowSchemaFields } from "./FlowSchemaFields";
import { flowRowsToJson, parseFlowRows } from "./constants";
import type { FlowRowEntry } from "./types";

/**
 * Parameters for {@link renderFlowSpecialField}.
 */
export interface FlowSpecialFieldParams {
  key: string;
  form: Record<string, string | number>;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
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
}

function FlowTypeSelector({
  form,
  isDefault,
  setForm,
}: {
  form: Record<string, string | number>;
  isDefault: boolean;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm text-[var(--tc-text)]">Flow type</legend>
      <div className="flex flex-wrap items-center gap-5">
        <Radio
          name="flow-type"
          label="Regular"
          checked={Number(form.is_default) === 0}
          onChange={() => setForm((s) => ({ ...s, is_default: 0 }))}
        />
        <Radio
          name="flow-type"
          label="Default"
          checked={Number(form.is_default) === 1}
          onChange={() => setForm((s) => ({ ...s, is_default: 1 }))}
        />
        <Radio
          name="flow-type"
          label="Forced"
          data-testid="flow-type-forced"
          checked={Number(form.is_default) === 2}
          onChange={() => setForm((s) => ({ ...s, is_default: 2 }))}
        />
      </div>
      <p className="text-xs text-[var(--tc-muted)]">
        {isDefault
          ? "Default is the fallback when no other Flow applies. Filters, Position and Weight are kept but do not affect fallback selection."
          : "Forced = 强制 rotation（Forced 组按 position 优先拦截点击，#101 已接线）。"}
      </p>
    </fieldset>
  );
}

function triggerFlowExport(params: Omit<FlowSpecialFieldParams, "key">) {
  const { form, schemaRows, landingPool, offerPool, setSchemaTransferError } = params;
  try {
    const payload = exportFlowSchema({
      ...form,
      schema_rows: flowRowsToJson(schemaRows),
      landing_pool: flowPoolPayload(landingPool, "landing_id"),
      offer_pool: flowPoolPayload(offerPool, "offer_id"),
    });
    setSchemaTransferError("");
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `flow-${String(form.id ?? "new")}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  } catch (error) {
    setSchemaTransferError((error as Error).message);
  }
}

function handleFlowImportFile(file: File, params: Omit<FlowSpecialFieldParams, "key">) {
  const {
    form,
    schemaRows,
    setForm,
    setSchemaRows,
    setLandingPool,
    setOfferPool,
    setSchemaMode,
    setSchemaTransferError,
  } = params;
  file
    .text()
    .then((txt) => {
      try {
        const imported = importFlowSchema(JSON.parse(txt));
        const next = { ...form, ...imported.form };
        const nextRows = imported.rows ? parseFlowRows(imported.rows) : schemaRows;
        setForm(next);
        setSchemaRows(nextRows);
        setLandingPool(imported.landingPool);
        setOfferPool(imported.offerPool);
        setSchemaMode(resolveFlowSchemaMode(next, nextRows));
        setSchemaTransferError("");
      } catch (error) {
        setSchemaTransferError((error as Error).message);
      }
    })
    .catch(() => setSchemaTransferError("Unable to read Flow JSON. Your draft has been kept."));
}

function FlowRotationPanel(params: Omit<FlowSpecialFieldParams, "key">) {
  const {
    form,
    setForm,
    refetchDetail,
    setSeenQData,
    schemaRows,
    setSchemaRows,
    schemaMode,
    setSchemaMode,
    landingPool,
    setLandingPool,
    offerPool,
    setOfferPool,
    allowLegacyAfter,
    schemaTransferError,
    schemaLoadError,
  } = params;
  return (
    <div data-testid="flow-rotation-panel" className="space-y-3 rounded border border-[var(--tc-border)] p-4">
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="default"
          aria-label="Export flow JSON"
          data-testid="flow-export-json"
          onClick={() => triggerFlowExport(params)}
        >
          Export
        </Button>
        <Button component="label" variant="default" className="cursor-pointer">
          Import
          <input
            type="file"
            accept="application/json,.json"
            className="hidden"
            aria-label="Import flow JSON"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) handleFlowImportFile(file, params);
            }}
          />
        </Button>
      </div>
      {(schemaTransferError || schemaLoadError) && (
        <p role="alert" className="text-sm text-[var(--tc-neg)]">
          {schemaTransferError || schemaLoadError}
        </p>
      )}
      {schemaLoadError && (
        <Button
          type="button"
          variant="default"
          onClick={() => {
            setSeenQData(null);
            void refetchDetail();
          }}
        >
          Reload Flow schema
        </Button>
      )}
      <FlowSchemaFields
        form={form}
        mode={schemaMode}
        onModeChange={setSchemaMode}
        onChange={(patch) => setForm((s) => ({ ...s, ...patch }))}
        rows={schemaRows}
        onRowsChange={setSchemaRows}
        landingPool={landingPool}
        offerPool={offerPool}
        onLandingPoolChange={setLandingPool}
        onOfferPoolChange={setOfferPool}
        allowLegacyAfter={allowLegacyAfter}
      />
    </div>
  );
}

/**
 * Renders specialized Flow fields (`position`/`weight` hiding, `is_default` type radio, `rotation_panel`, `monitoring_panel`).
 */
export function renderFlowSpecialField(params: FlowSpecialFieldParams): ReactNode | undefined {
  const { key, flowType, form, setForm } = params;
  if ((key === "position" && !flowType.showPosition) || (key === "weight" && !flowType.showWeight)) return null;
  if (key === "is_default")
    return <FlowTypeSelector key={key} form={form} isDefault={flowType.isDefault} setForm={setForm} />;
  if (key === "rotation_panel") {
    const { key: _ignoredKey, ...panelProps } = params;
    void _ignoredKey;
    return <FlowRotationPanel key={key} {...panelProps} />;
  }
  if (key === "monitoring_panel") return null;
  return undefined;
}
