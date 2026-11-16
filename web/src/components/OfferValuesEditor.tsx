import OfferSettingsEditor, { type OfferSettingDto } from "./OfferSettingsEditor";

const valuesHelp =
  "Appended as landing Offer metadata for click-side consumption: stored as JSON rows {name,value} (max 50), " +
  "keys keep their stored case, the latest duplicate would win at consumption but duplicates are rejected on save. " +
  "Unknown per-row fields are preserved; malformed historical JSON is kept for explicit repair.";

/** Offer Values 结构化行编辑器：结构必须与 click 侧 offer-landing-metadata 消费者一致（[{name,value}] 数组）。 */
export default function OfferValuesEditor({
  fieldLabel = "Values",
  rowLabel = "Value",
  helpText = valuesHelp,
  testId = "offer-values-editor",
  gridTestId = "offer-values-rows",
  ...rest
}: Partial<OfferSettingDto> & Pick<OfferSettingDto, "value" | "onChange">) {
  return (
    <OfferSettingsEditor
      fieldLabel={fieldLabel}
      rowLabel={rowLabel}
      helpText={helpText}
      testId={testId}
      gridTestId={gridTestId}
      {...rest}
    />
  );
}
