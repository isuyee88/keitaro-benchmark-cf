/**
 * @module web/src/components/LandingVariantBody
 * 着陆页 A/B Test 变体内容编辑区（local HTML / preload URL / redirect / action）。
 */
import { NativeSelect, Textarea, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { LANDING_REDIRECT_TYPES, type LandingVariant } from "../../../shared/landing-routing";
import { FLOW_ACTION_TYPES } from "../../../shared/flow-schema";
import { schemaActionLabel } from "../../../shared/flow-display-labels";

/** 渲染单个着陆页变体的动作/内容编辑字段。 */
export default function VariantBody({
  variant,
  onChange,
}: {
  variant: LandingVariant;
  onChange: (next: LandingVariant) => void;
}) {
  const { t } = useTranslation();
  if (variant.type === "local") {
    return (
      <Textarea
        minRows={4}
        autosize
        size="xs"
        styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
        placeholder={t("landingRouting.htmlPlaceholder")}
        value={variant.html ?? ""}
        onChange={(e) => onChange({ ...variant, html: e.currentTarget.value })}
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
        <NativeSelect
          size="xs"
          data={LANDING_REDIRECT_TYPES.map((rt) => ({ value: rt, label: rt }))}
          value={variant.redirect_type}
          onChange={(e) =>
            onChange({ ...variant, redirect_type: e.currentTarget.value as LandingVariant["redirect_type"] })
          }
        />
        <TextInput
          size="xs"
          placeholder={t("landingRouting.urlPlaceholder")}
          value={variant.url ?? ""}
          onChange={(e) => onChange({ ...variant, url: e.currentTarget.value })}
        />
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <NativeSelect
        size="xs"
        data={FLOW_ACTION_TYPES.map((a) => ({
          value: a,
          label: schemaActionLabel(a, (key, defaultValue, values) => t(key, defaultValue, values ?? {})),
        }))}
        value={variant.action_type ?? "show_404"}
        onChange={(e) => onChange({ ...variant, action_type: e.currentTarget.value as LandingVariant["action_type"] })}
      />
      {["show_html", "show_text"].includes(String(variant.action_type ?? "")) && (
        <Textarea
          minRows={3}
          autosize
          size="xs"
          styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
          placeholder={t("landingRouting.payloadPlaceholder")}
          value={variant.action_payload ?? ""}
          onChange={(e) => onChange({ ...variant, action_payload: e.currentTarget.value })}
        />
      )}
    </div>
  );
}
