/**
 * @module web/src/pages/entity-editor/OfferSpecialFields
 * Specialized field renderers for the Offers entity editor.
 */
import type { Dispatch, ReactNode, SetStateAction } from "react";
import CountryJsonField from "../../components/CountryJsonField";
import OfferSettingsEditor from "../../components/OfferSettingsEditor";
import { OfferSpecsPanel } from "../../components/OfferSpecsPanel";
import OfferValuesEditor from "../../components/OfferValuesEditor";
import type { FieldConfig } from "../../lib/entities";

const HIDDEN_OFFER_KEYS = new Set(["outbound_mode", "hide_referer", "probe_status_json", "on_dead_link"]);

function renderOfferSpecsField(params: {
  key: string;
  id: string | undefined;
  isNew: boolean;
  form: Record<string, string | number>;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
}): ReactNode {
  const { key, id, isNew, form, setForm } = params;
  const deadLink =
    form.on_dead_link === "alert_only" || form.on_dead_link === "ignore" ? form.on_dead_link : "pause_and_fallback";
  return (
    <OfferSpecsPanel
      key={key}
      offerId={isNew ? undefined : id}
      metadataJson={String(form.metadata_json ?? "")}
      onMetadataChange={(next) => setForm((current) => ({ ...current, metadata_json: next }))}
      outboundMode={form.outbound_mode === "redirect_302" ? "redirect_302" : "direct"}
      onOutboundModeChange={(next) => setForm((current) => ({ ...current, outbound_mode: next }))}
      hideReferer={Number(form.hide_referer) === 1}
      onHideRefererChange={(next) => setForm((current) => ({ ...current, hide_referer: next ? 1 : 0 }))}
      onDeadLink={deadLink}
      onDeadLinkChange={(next) => setForm((current) => ({ ...current, on_dead_link: next }))}
      probeStatusJson={String(form.probe_status_json ?? "")}
      onProbeUpdated={(nextProbe) => setForm((current) => ({ ...current, probe_status_json: nextProbe }))}
    />
  );
}

/**
 * Renders specialized Offer fields (`country`, `settings`, `values_json`, `metadata_json`, or hidden Offer fields).
 * Returns `undefined` when the key should use standard field rendering.
 */
export function renderOfferSpecialField(params: {
  key: string;
  f: FieldConfig;
  id: string | undefined;
  isNew: boolean;
  form: Record<string, string | number>;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
}): ReactNode | undefined {
  const { key, f, form, setForm } = params;
  if (key === "redirect_type" && String(form.offer_type ?? "local") === "local") return null;
  if (HIDDEN_OFFER_KEYS.has(key)) return null;
  if (key === "country") {
    return (
      <CountryJsonField
        key={key}
        value={String(form[key] ?? "")}
        onChange={(next) => setForm((current) => ({ ...current, [key]: next }))}
      />
    );
  }
  if (key === "settings") {
    return (
      <OfferSettingsEditor
        key={key}
        fieldLabel={f.label}
        rowLabel="Setting"
        testId="offer-settings-editor"
        gridTestId="offer-settings-rows"
        helpText="Stored as JSON rows {name,value} (max 50); duplicate names are rejected on save, matching Keitaro. Existing stored JSON is read back and preserved."
        value={String(form[key] ?? "")}
        onChange={(next) => setForm((current) => ({ ...current, [key]: next }))}
      />
    );
  }
  if (key === "values_json") {
    return (
      <OfferValuesEditor
        key={key}
        value={String(form[key] ?? "")}
        onChange={(next) => setForm((current) => ({ ...current, [key]: next }))}
      />
    );
  }
  if (key === "metadata_json") return renderOfferSpecsField(params);
  return undefined;
}
