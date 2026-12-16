/**
 * @module web/src/pages/entity-editor/FlowLandingsModeFields
 * Paired rows and independent pool target controls for Flow Schema `landings` mode.
 */
import { NativeSelect } from "@mantine/core";
import FlowPoolEditor from "../../components/FlowPoolEditor";
import RelationSelect from "../../components/RelationSelect";
import type { FlowPoolEntry } from "../../lib/flow-pools";
import { flowAllocationChange } from "../../lib/flow-schema-form";
import { FlowRowsEditor } from "./FlowRowsEditor";
import type { FlowRowEntry } from "./types";

/**
 * Props for {@link FlowLandingsModeFields}.
 */
export interface FlowLandingsModeFieldsProps {
  form: Record<string, unknown>;
  independent: boolean;
  rows: FlowRowEntry[];
  landingPool: FlowPoolEntry[];
  offerPool: FlowPoolEntry[];
  landingCampaignId?: string;
  onChange: (patch: Record<string, string | number>) => void;
  onRowsChange: (next: FlowRowEntry[]) => void;
  onLandingPoolChange: (next: FlowPoolEntry[]) => void;
  onOfferPoolChange: (next: FlowPoolEntry[]) => void;
}

function DefaultPairedTargets({
  form,
  activeState,
  landingCampaignId,
  onChange,
}: {
  form: Record<string, unknown>;
  activeState: "active" | undefined;
  landingCampaignId?: string;
  onChange: (patch: Record<string, string | number>) => void;
}) {
  return (
    <fieldset className="space-y-3 rounded border border-[var(--tc-border)] p-3" aria-label="Default paired targets">
      <legend className="px-1 text-sm font-medium">Default targets</legend>
      <label className="block space-y-2 text-sm">
        <span>Offer</span>
        <RelationSelect
          label="Offer"
          entity="offers"
          testId="new-flow-offer-select"
          value={String(form.offer_id ?? "")}
          state={activeState}
          onChange={(offer_id) => onChange({ offer_id })}
        />
      </label>
      <label className="block space-y-2 text-sm">
        <span>Landing</span>
        <RelationSelect
          label="Landing"
          entity="landings"
          testId="new-flow-landing-select"
          value={String(form.landing_id ?? "")}
          campaignId={landingCampaignId}
          state={activeState}
          onChange={(landing_id) => onChange({ landing_id })}
        />
      </label>
      <p className="text-xs text-[var(--tc-muted)]">
        Rotation rows use their own targets first, then these defaults. An empty Landing sends traffic directly to the
        Offer. Active Flows require active targets.
      </p>
    </fieldset>
  );
}

function OfferSelectionSelect({
  offerSelection,
  independent,
  onChange,
}: {
  offerSelection: unknown;
  independent: boolean;
  onChange: (patch: Record<string, string | number>) => void;
}) {
  return (
    <>
      <label className="block space-y-2 text-sm">
        <span>Offer selection</span>
        <NativeSelect
          aria-label="Offer selection"
          data={[
            { value: "before_click", label: "Before Click" },
            {
              value: "after_click",
              label: `After Click${independent ? "" : " (requires independent pools)"}`,
              disabled: !independent,
            },
          ]}
          value={String(offerSelection ?? "before_click")}
          onChange={(e) => onChange({ offer_selection: e.currentTarget.value })}
        />
      </label>
      {offerSelection === "after_click" && !independent && (
        <p className="text-xs text-[var(--tc-muted)]">
          This paired configuration selects the Offer before the landing page. Use independent pools for After Click
          selection.
        </p>
      )}
    </>
  );
}

/**
 * Renders the allocation mode selector, paired/independent target pools, and offer selection timing for Flow Schema `landings` mode.
 */
export function FlowLandingsModeFields({
  form,
  independent,
  rows,
  landingPool,
  offerPool,
  landingCampaignId,
  onChange,
  onRowsChange,
  onLandingPoolChange,
  onOfferPoolChange,
}: FlowLandingsModeFieldsProps) {
  const activeState = form.state === "active" ? "active" : undefined;
  return (
    <>
      <label className="block space-y-2 text-sm">
        <span>Landing and Offer allocation</span>
        <NativeSelect
          aria-label="Landing and Offer allocation"
          data={[
            { value: "paired", label: "Paired rows (existing behavior)" },
            { value: "independent", label: "Independent pools" },
          ]}
          value={independent ? "independent" : "paired"}
          onChange={(event) => {
            const next = event.currentTarget.value === "independent" ? "independent" : "paired";
            onChange(flowAllocationChange(next));
            onRowsChange([]);
            onLandingPoolChange([]);
            onOfferPoolChange([]);
          }}
        />
      </label>
      <p className="text-xs text-[var(--tc-muted)]">
        Changing allocation clears the previous target sets and starts an inactive draft. Configure its targets before
        activating it.
      </p>
      {independent ? (
        <>
          <p role="status" className="text-sm text-[var(--tc-muted)]">
            Landing pages require local HTML with an explicit {`<a href="{offer}">`} link. Leave the Landing pool empty
            to go directly to an Offer.
          </p>
          <FlowPoolEditor label="Landing" rows={landingPool} onChange={onLandingPoolChange} state={activeState} />
          <FlowPoolEditor label="Offer" rows={offerPool} onChange={onOfferPoolChange} state={activeState} />
        </>
      ) : (
        <>
          <DefaultPairedTargets
            form={form}
            activeState={activeState}
            landingCampaignId={landingCampaignId}
            onChange={onChange}
          />
          <FlowRowsEditor
            rows={rows}
            onChange={onRowsChange}
            landingCampaignId={landingCampaignId}
            state={activeState}
          />
        </>
      )}
      <OfferSelectionSelect offerSelection={form.offer_selection} independent={independent} onChange={onChange} />
    </>
  );
}
