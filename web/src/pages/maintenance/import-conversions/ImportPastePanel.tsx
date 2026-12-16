/**
 * @module web/src/pages/maintenance/import-conversions/ImportPastePanel
 * Paste-input panel with sample loader, CSV template download, format instructions, and Mantine Textarea.
 */
import { Button, ScrollArea, Textarea, UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { IMPORT_SAMPLE_TEXT } from "../../../lib/import-paste";

/**
 * Props for {@link ImportPastePanel}.
 */
export interface ImportPastePanelProps {
  pasteText: string;
  onPasteTextChange: (value: string) => void;
  onClearError: () => void;
  onApplyPaste: () => void;
  onDownloadTemplate: () => void;
  disabled: boolean;
}

function ImportFormatInstructions() {
  const { t } = useTranslation();

  return (
    <ul className="mb-3 list-disc space-y-1 pl-5 text-xs text-[var(--tc-muted)]">
      <li>
        {t("maintenance.import.li1Before", { defaultValue: "Paste " })}
        <strong>{t("maintenance.import.li1Rows", { defaultValue: "10–50 rows" })}</strong>
        {t("maintenance.import.li1After", {
          defaultValue: " directly from Excel/Google Sheets (Tab-separated) or CSV text separated by ",
        })}
        <code>{t("maintenance.import.comma", { defaultValue: "comma" })}</code>
        {t("maintenance.import.or", { defaultValue: " or " })}
        <code>{t("maintenance.import.semicolon", { defaultValue: "semicolon" })}</code>.
      </li>
      <li>
        {t("maintenance.import.li2Required", { defaultValue: "Required columns: " })}
        <strong>{t("maintenance.import.li2ClickId", { defaultValue: "Click ID / Sub ID" })}</strong>
        {t("maintenance.import.li2And", { defaultValue: " and " })}
        <strong>{t("maintenance.import.li2Revenue", { defaultValue: "Revenue" })}</strong>
        {t("maintenance.import.li2Headers", { defaultValue: " (headers like " })}
        <code>click_id</code>, <code>subid</code>, <code>revenue</code>, <code>amount</code>
        {t("maintenance.import.li2AutoMapped", { defaultValue: " are auto-mapped)." })}{" "}
        <strong>{t("maintenance.import.li2Optional", { defaultValue: "Conversion ID is optional" })}</strong>
        {t("maintenance.import.li2Derived", {
          defaultValue: " — if omitted, a stable ID is derived from Click ID + status.",
        })}
      </li>
      <li>
        {t("maintenance.import.li3Optional", { defaultValue: "Optional columns: " })}
        <code>conversion_id</code>, <code>status</code>, <code>payout</code>
        {t("maintenance.import.li3Commission", { defaultValue: " (commission)" })}, <code>cost</code>,{" "}
        <code>currency</code>
        {t("maintenance.import.li3DefaultUsd", { defaultValue: " (default USD)" })}, <code>campaign_id</code>,{" "}
        <code>offer_id</code>, <code>flow_id</code>, <code>landing_id</code>, <code>source_id</code>,{" "}
        <code>unique</code>.
      </li>
      <li>
        {t("maintenance.import.li4", {
          defaultValue:
            "Amounts are plain numbers; negative values are allowed for rejected clawbacks. Without a header row the column order is: ",
        })}
        <code>click_id, revenue, status, payout, currency</code>.
      </li>
      <li>
        {t("maintenance.import.li5Before", {
          defaultValue: "Excel file? Copy the cells and paste here, or export/save as ",
        })}
        <strong>{t("maintenance.import.csvUtf8", { defaultValue: "CSV UTF-8" })}</strong>
        {t("maintenance.import.li5After", { defaultValue: " and upload below." })}
      </li>
    </ul>
  );
}

/**
 * Renders the conversion paste panel with sample data, formatting instructions, and paste actions.
 */
export function ImportPastePanel({
  pasteText,
  onPasteTextChange,
  onClearError,
  onApplyPaste,
  onDownloadTemplate,
  disabled,
}: ImportPastePanelProps) {
  const { t } = useTranslation();

  return (
    <div
      className="mb-6 max-w-4xl rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-4"
      data-testid="import-paste-panel"
    >
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <h2 className="text-base font-medium">
          {t("maintenance.import.pasteTitle", { defaultValue: "Paste conversion rows" })}
        </h2>
        <UnstyledButton
          type="button"
          className="tc-link"
          data-testid="import-sample"
          onClick={() => {
            onPasteTextChange(IMPORT_SAMPLE_TEXT);
            onClearError();
          }}
        >
          {t("maintenance.import.loadSample", { defaultValue: "Load sample" })}
        </UnstyledButton>
        <UnstyledButton
          type="button"
          className="tc-link"
          data-testid="import-template-download"
          onClick={onDownloadTemplate}
        >
          {t("maintenance.import.downloadSample", { defaultValue: "Download CSV sample" })}
        </UnstyledButton>
      </div>
      <ImportFormatInstructions />
      <ScrollArea type="auto" className="mb-3 rounded border border-[var(--tc-border)] bg-[var(--tc-bg)]">
        <pre className="p-2 text-xs" data-testid="import-sample-format">
          {IMPORT_SAMPLE_TEXT}
        </pre>
      </ScrollArea>
      <Textarea
        id="import-paste"
        label={t("maintenance.import.pasteLabel", { defaultValue: "Paste conversions" })}
        data-testid="import-paste"
        className="mb-3"
        classNames={{ input: "min-h-[120px] font-mono text-xs" }}
        value={pasteText}
        onChange={(e) => onPasteTextChange(e.target.value)}
        placeholder={IMPORT_SAMPLE_TEXT}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="default"
          data-testid="import-paste-apply"
          disabled={disabled}
          onClick={onApplyPaste}
        >
          {t("maintenance.import.usePasted", { defaultValue: "Use pasted rows" })}
        </Button>
        {pasteText && (
          <UnstyledButton type="button" className="tc-link" onClick={() => onPasteTextChange("")}>
            {t("maintenance.import.clearPasted", { defaultValue: "Clear pasted text" })}
          </UnstyledButton>
        )}
      </div>
    </div>
  );
}
