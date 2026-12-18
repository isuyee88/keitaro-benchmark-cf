/**
 * @module web/src/pages/entity-editor/CampaignFormPane
 * Left-hand tabbed form pane for CampaignEditorSection, including Lists repair, Tracking panel, and form actions.
 */
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { Button, Textarea, UnstyledButton } from "@mantine/core";
import { Icon } from "../../components/icons";
import CampaignClickApi from "../../components/CampaignClickApi";
import CampaignLists from "../../components/CampaignLists";
import type { parseRulesResult } from "../../lib/lists";
import { CampaignTrackingPanel } from "./CampaignTrackingPanel";
import type { EditorConfirmState } from "./types";

/**
 * Props for {@link CampaignFormPane}.
 */
export interface CampaignFormPaneProps {
  id: string | undefined;
  isNew: boolean;
  singular: string;
  tabs?: string[];
  formId: string;
  tab: string;
  changeTab: (next: string) => void;
  tabKeys: string[];
  form: Record<string, string | number>;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
  seenQData: unknown;
  qIsError: boolean;
  detailError: ReactNode;
  inboundError: string;
  selectorCatalogBlocked: boolean;
  listsInvalid: boolean;
  listsMalformed: boolean;
  blacklistSource: string;
  whitelistSource: string;
  blackListRepair: ReturnType<typeof parseRulesResult> | null;
  whiteListRepair: ReturnType<typeof parseRulesResult> | null;
  trackingMethod: "js" | "code";
  setTrackingMethod: (next: "js" | "code") => void;
  copied: boolean;
  setCopied: (next: boolean) => void;
  tracking: {
    isPending: boolean;
    error: unknown;
    data?: { url: string };
    mutate: () => void;
  };
  savePending: boolean;
  saveDisabled: boolean;
  saveSuccess?: boolean;
  removePending: boolean;
  offersBlocked: boolean;
  setEditorConfirm: (next: EditorConfirmState | null) => void;
  onClose: () => void;
  onSubmit: () => void;
  onDelete: () => void;
  renderFormBody: (keys: string[]) => ReactNode;
}

function CampaignListsTab({
  listsMalformed,
  blacklistSource,
  whitelistSource,
  blackListRepair,
  whiteListRepair,
  form,
  setForm,
}: {
  listsMalformed: boolean;
  blacklistSource: string;
  whitelistSource: string;
  blackListRepair: ReturnType<typeof parseRulesResult> | null;
  whiteListRepair: ReturnType<typeof parseRulesResult> | null;
  form: Record<string, string | number>;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
}) {
  if (listsMalformed) {
    return (
      <div data-testid="campaign-lists-repair" className="space-y-4">
        <p id="campaign-lists-repair-error" role="alert" className="text-sm text-[var(--tc-danger)]">
          Saved list JSON could not be read. Repair the original text below; it has not been cleared. Structured editing
          returns once both lists parse.
        </p>
        {blackListRepair && !blackListRepair.ok && (
          <Textarea
            aria-label="Blacklist JSON (repair)"
            aria-invalid
            aria-describedby="campaign-lists-repair-error"
            autosize
            minRows={4}
            styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
            value={blacklistSource}
            onChange={(e) => setForm((s) => ({ ...s, blacklist: e.currentTarget.value }))}
          />
        )}
        {whiteListRepair && !whiteListRepair.ok && (
          <Textarea
            aria-label="Whitelist JSON (repair)"
            aria-invalid
            aria-describedby="campaign-lists-repair-error"
            autosize
            minRows={4}
            styles={{ input: { fontFamily: "monospace", fontSize: "0.75rem" } }}
            value={whitelistSource}
            onChange={(e) => setForm((s) => ({ ...s, whitelist: e.currentTarget.value }))}
          />
        )}
      </div>
    );
  }
  return (
    <CampaignLists
      blacklist={blacklistSource}
      whitelist={whitelistSource}
      listMode={String(form.list_mode ?? "blacklist")}
      blockRedirect={String(form.block_redirect ?? "")}
      onChange={(key, value) => setForm((s) => ({ ...s, [key]: value }))}
    />
  );
}

/**
 * Renders the left-hand tabbed Campaign configuration form and action buttons.
 */
function CampaignFormAlerts({
  inboundError,
  selectorCatalogBlocked,
  listsInvalid,
  tab,
  changeTab,
}: {
  inboundError: string;
  selectorCatalogBlocked: boolean;
  listsInvalid: boolean;
  tab: string;
  changeTab: (next: string) => void;
}) {
  return (
    <>
      {inboundError && (
        <p role="alert" className="text-sm text-[var(--tc-danger)]">
          {inboundError} Open Parameters to review the mapping.
        </p>
      )}
      {selectorCatalogBlocked && (
        <p role="alert" className="mb-4 text-sm text-[var(--tc-danger)]">
          A selector catalog is still loading or unavailable. Retry it before saving.
        </p>
      )}
      {listsInvalid && tab !== "Lists" && (
        <p role="alert" className="mb-4 text-sm text-[var(--tc-danger)]">
          Fix the invalid entries in the{" "}
          <UnstyledButton type="button" className="tc-link" onClick={() => changeTab("Lists")}>
            Lists
          </UnstyledButton>{" "}
          tab before saving.
        </p>
      )}
    </>
  );
}

function CampaignFormActions({
  isNew,
  singular,
  savePending,
  saveDisabled,
  saveSuccess,
  removePending,
  offersBlocked,
  onClose,
  onDelete,
  setEditorConfirm,
}: Pick<
  CampaignFormPaneProps,
  | "isNew"
  | "singular"
  | "savePending"
  | "saveDisabled"
  | "saveSuccess"
  | "removePending"
  | "offersBlocked"
  | "onClose"
  | "onDelete"
  | "setEditorConfirm"
>) {
  const label = savePending ? "Saving…" : isNew ? "Create" : "Save";
  const showSaved = Boolean(saveSuccess) && !savePending;
  return (
    <div className="mt-5 flex items-center gap-2">
      <Button
        variant="action-primary"
        color={showSaved ? "green" : undefined}
        leftSection={showSaved ? <Icon name="check" width={14} height={14} /> : undefined}
        type="submit"
        data-testid="entity-form-submit"
        disabled={saveDisabled}
      >
        {label}
      </Button>
      <Button type="button" variant="default" onClick={onClose}>
        Cancel
      </Button>
      {!isNew && (
        <Button
          type="button"
          variant="light"
          color="red"
          className="ml-auto"
          disabled={removePending || offersBlocked}
          onClick={() =>
            setEditorConfirm({
              title: `Delete ${singular}`,
              message: `Delete this ${singular}?`,
              confirmLabel: "Delete",
              tone: "danger",
              onConfirm: onDelete,
            })
          }
        >
          Delete
        </Button>
      )}
    </div>
  );
}

function CampaignFormTabBar({
  tabs,
  tab,
  changeTab,
}: {
  tabs?: string[];
  tab: string;
  changeTab: (next: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-[var(--tc-border)]">
      {(tabs ?? []).map((tItem) => (
        <UnstyledButton
          key={tItem}
          type="button"
          aria-pressed={tab === tItem}
          className={`-mb-px border-b-2 px-1 pb-2 text-sm ${tab === tItem ? "border-[var(--tc-text)] text-[var(--tc-text)]" : "border-transparent text-[var(--tc-muted)]"}`}
          onClick={() => changeTab(tItem)}
        >
          {tItem}
        </UnstyledButton>
      ))}
    </div>
  );
}

function CampaignFormMainSection(props: CampaignFormPaneProps) {
  const {
    id,
    isNew,
    tab,
    changeTab,
    tabKeys,
    form,
    setForm,
    inboundError,
    selectorCatalogBlocked,
    listsInvalid,
    listsMalformed,
    blacklistSource,
    whitelistSource,
    blackListRepair,
    whiteListRepair,
    trackingMethod,
    setTrackingMethod,
    copied,
    setCopied,
    tracking,
    renderFormBody,
  } = props;
  return (
    <>
      <div className="py-5">
        <CampaignFormAlerts
          inboundError={inboundError}
          selectorCatalogBlocked={selectorCatalogBlocked}
          listsInvalid={listsInvalid}
          tab={tab}
          changeTab={changeTab}
        />
        {tab === "Lists" ? (
          <CampaignListsTab
            listsMalformed={listsMalformed}
            blacklistSource={blacklistSource}
            whitelistSource={whitelistSource}
            blackListRepair={blackListRepair}
            whiteListRepair={whiteListRepair}
            form={form}
            setForm={setForm}
          />
        ) : (
          renderFormBody(tabKeys)
        )}
        {tab === "General" && <CampaignClickApi key={id ?? "new-campaign"} campaignId={isNew ? null : (id ?? null)} />}
      </div>
      {tab === "Tracking" && !isNew && id && (
        <CampaignTrackingPanel
          id={id}
          form={form}
          onPrimaryOfferChange={(primaryId) => setForm((s) => ({ ...s, default_offer_id: primaryId }))}
          trackingMethod={trackingMethod}
          setTrackingMethod={setTrackingMethod}
          copied={copied}
          setCopied={setCopied}
          tracking={tracking}
        />
      )}
    </>
  );
}

export function CampaignFormPane(props: CampaignFormPaneProps) {
  const { isNew, tabs, formId, tab, changeTab, seenQData, qIsError, detailError, saveDisabled, onSubmit } = props;
  if (!isNew && !qIsError && seenQData === null) {
    return (
      <div className="w-full border-r border-[var(--tc-border)] px-4 py-4 lg:w-[25rem]">
        <p className="min-h-[1400px] text-sm text-[var(--tc-muted)] lg:min-h-0">Loading…</p>
      </div>
    );
  }
  if (qIsError)
    return <div className="w-full border-r border-[var(--tc-border)] px-4 py-4 lg:w-[25rem]">{detailError}</div>;

  return (
    <div className="w-full border-r border-[var(--tc-border)] px-4 py-4 lg:w-[25rem]">
      <form
        id={formId}
        data-testid="entity-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!saveDisabled) onSubmit();
        }}
      >
        <CampaignFormTabBar tabs={tabs} tab={tab} changeTab={changeTab} />
        <CampaignFormMainSection {...props} />
        <CampaignFormActions {...props} />
      </form>
    </div>
  );
}
