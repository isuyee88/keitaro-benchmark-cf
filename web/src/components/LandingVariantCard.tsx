import { Textarea, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { LANDING_REDIRECT_TYPES, LANDING_VARIANT_TYPES, type LandingVariant } from "../../../shared/landing-routing";
import { FLOW_ACTION_TYPES } from "../../../shared/flow-schema";
import { schemaActionLabel } from "../../../shared/flow-display-labels";
import StackedSelect from "./StackedSelect";

function VariantBody({ variant, onChange }: { variant: LandingVariant; onChange: (next: LandingVariant) => void }) {
  const { t } = useTranslation();
  if (variant.type === "local") {
    return (
      <textarea
        rows={4}
        className="w-full rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] px-2 py-2 font-mono text-xs text-[var(--tc-text)]"
        placeholder={t("landingRouting.htmlPlaceholder")}
        value={variant.html ?? ""}
        onChange={(e) => onChange({ ...variant, html: e.target.value })}
      />
    );
  }
  if (variant.type === "preload") {
    return (
      <TextInput
        size="xs"
        placeholder="https://example.com/landing (单跳 Preload 源站 URL)"
        value={variant.url ?? ""}
        onChange={(e) => onChange({ ...variant, url: e.currentTarget.value })}
      />
    );
  }
  if (variant.type === "redirect") {
    return (
      <div className="grid gap-2 sm:grid-cols-[180px_1fr]">
        <select
          className="h-8 rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] px-2 text-xs text-[var(--tc-text)] w-full"
          value={variant.redirect_type}
          onChange={(e) => onChange({ ...variant, redirect_type: e.target.value as LandingVariant["redirect_type"] })}
        >
          {LANDING_REDIRECT_TYPES.map((rt) => (
            <option key={rt} value={rt}>
              {rt}
            </option>
          ))}
        </select>
        <input
          className="h-8 rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] px-2 text-xs text-[var(--tc-text)] w-full"
          placeholder={t("landingRouting.urlPlaceholder")}
          value={variant.url ?? ""}
          onChange={(e) => onChange({ ...variant, url: e.target.value })}
        />
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <select
        className="h-8 rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] px-2 text-xs text-[var(--tc-text)] w-full"
        value={variant.action_type ?? "show_404"}
        onChange={(e) => onChange({ ...variant, action_type: e.target.value as LandingVariant["action_type"] })}
      >
        {FLOW_ACTION_TYPES.map((a) => (
          <option key={a} value={a}>
            {schemaActionLabel(a, (key, defaultValue, values) => t(key, defaultValue, values ?? {}))}
          </option>
        ))}
      </select>
      {["show_html", "show_text"].includes(String(variant.action_type ?? "")) && (
        <Textarea
          autosize
          minRows={3}
          styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
          placeholder={t("landingRouting.payloadPlaceholder")}
          value={variant.action_payload ?? ""}
          onChange={(e) => onChange({ ...variant, action_payload: e.currentTarget.value })}
        />
      )}
    </div>
  );
}

function VariantOfferOverrideBar({
  variant,
  offerOptions,
  onChange,
}: {
  variant: LandingVariant;
  offerOptions: Array<{ value: string; label: string }>;
  onChange: (next: LandingVariant) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <StackedSelect
        size="xs"
        style={{ width: 220 }}
        placeholder="跟随 Campaign 默认 Offer"
        data={[
          { value: "", label: "跟随 Campaign 默认" },
          { value: "__none__", label: "无 Offer (禁用)" },
          ...offerOptions,
        ]}
        value={variant.offer_id ?? ""}
        onChange={(val) => onChange({ ...variant, offer_id: val || null })}
      />
      <label className="flex items-center gap-1.5 text-xs text-[var(--tc-text)]">
        <input
          type="checkbox"
          checked={Boolean(variant.hide_referer)}
          onChange={(e) => onChange({ ...variant, hide_referer: e.target.checked })}
        />
        <span>Hide Referer</span>
      </label>
    </div>
  );
}

export default function LandingVariantCard({
  variant,
  canRemove,
  offerOptions,
  onChange,
  onRemove,
}: {
  variant: LandingVariant;
  canRemove: boolean;
  offerOptions: Array<{ value: string; label: string }>;
  onChange: (next: LandingVariant) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2 rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          className="h-8 rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] px-2 text-xs text-[var(--tc-text)] w-[160px]"
          placeholder={t("landingRouting.variantNamePlaceholder")}
          value={variant.name}
          onChange={(e) => onChange({ ...variant, name: e.target.value })}
        />
        <label className="flex items-center gap-1.5 text-xs text-[var(--tc-muted)]">
          <span>{t("landingRouting.weight")}</span>
          <input
            type="number"
            min={0}
            max={10000}
            className="h-8 rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] px-2 text-xs text-[var(--tc-text)] w-[84px] tabular-nums"
            value={variant.weight}
            onChange={(e) => onChange({ ...variant, weight: Math.max(0, Number(e.target.value) || 0) })}
          />
        </label>
        <select
          className="h-8 rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] px-2 text-xs text-[var(--tc-text)] w-[120px]"
          value={variant.type}
          onChange={(e) => {
            const nextType = e.target.value as LandingVariant["type"];
            onChange({
              ...variant,
              type: nextType,
              action_type: nextType === "action" ? (variant.action_type ?? "show_404") : null,
            });
          }}
        >
          {LANDING_VARIANT_TYPES.map((type) => (
            <option key={type} value={type}>
              {t(`landingRouting.variantType.${type}`, { defaultValue: type })}
            </option>
          ))}
        </select>
        {canRemove && (
          <button
            type="button"
            className="ml-auto rounded border border-[var(--tc-border)] px-2 py-1 text-xs text-[var(--tc-neg)] hover:bg-[var(--tc-surface-alt)]"
            onClick={onRemove}
          >
            {t("common.remove")}
          </button>
        )}
      </div>
      <VariantOfferOverrideBar variant={variant} offerOptions={offerOptions} onChange={onChange} />
      <VariantBody variant={variant} onChange={onChange} />
    </div>
  );
}
