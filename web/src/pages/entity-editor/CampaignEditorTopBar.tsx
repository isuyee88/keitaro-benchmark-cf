/**
 * @module web/src/pages/entity-editor/CampaignEditorTopBar
 * Sticky top bar for CampaignEditorSection with Campaign name input, Auto name button, tracking link, MAB, Save, and Log.
 */
import type { Dispatch, SetStateAction } from "react";
import { Button, TextInput } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import CampaignMabDialog from "../../components/CampaignMabDialog";
import CampaignTrackingLink from "../../components/CampaignTrackingLink";
import { buildAutoCampaignName } from "../../lib/campaign-auto-name";
import { readEntityDetail } from "../../lib/entity-cache";
import { sessionIdentity } from "../../lib/use-me";
import { entityClicksLogUrl } from "./constants";

/**
 * Props for {@link CampaignEditorTopBar}.
 */
export interface CampaignEditorTopBarProps {
  id: string | undefined;
  isNew: boolean;
  form: Record<string, string | number>;
  setForm: Dispatch<SetStateAction<Record<string, string | number>>>;
  qData: Record<string, unknown> | undefined;
  campaignFlows: Array<Record<string, unknown>>;
  savePending: boolean;
  saveDisabled: boolean;
  setMabOpen: (open: boolean) => void;
  onRequestSave: () => void;
  onNavigate: (to: string) => void;
}

function suggestCampaignName(
  qc: ReturnType<typeof useQueryClient>,
  form: Record<string, string | number>,
  campaignFlows: Array<Record<string, unknown>>,
): string | undefined {
  const srcId = String(form.default_source_id ?? "").trim();
  const offId = String(form.default_offer_id ?? "").trim();
  const srcRow = srcId ? readEntityDetail<Record<string, unknown>>(qc, "sources", srcId) : undefined;
  const offRow = offId ? readEntityDetail<Record<string, unknown>>(qc, "offers", offId, sessionIdentity()) : undefined;
  return buildAutoCampaignName({
    sourceName: typeof srcRow?.name === "string" ? srcRow.name : undefined,
    offerName: typeof offRow?.name === "string" ? offRow.name : undefined,
    groupName: typeof form.group_name === "string" ? form.group_name : undefined,
    flowNames: campaignFlows.map((fl) => (typeof fl.name === "string" ? fl.name : "")),
  });
}

function TopBarActions({
  id,
  isNew,
  saveDisabled,
  saveLabel,
  logTitle,
  setMabOpen,
  onRequestSave,
  onNavigate,
}: {
  id: string | undefined;
  isNew: boolean;
  saveDisabled: boolean;
  saveLabel: string;
  logTitle: string;
  setMabOpen: (open: boolean) => void;
  onRequestSave: () => void;
  onNavigate: (to: string) => void;
}) {
  return (
    <div className="ml-auto flex flex-wrap items-center gap-2">
      <CampaignMabDialog campaignId={isNew ? undefined : (id ?? undefined)} onOpenChange={setMabOpen} />
      <Button variant="action-primary" type="button" disabled={saveDisabled} onClick={onRequestSave}>
        {saveLabel}
      </Button>
      <Button
        type="button"
        variant="default"
        disabled={isNew || !id}
        title={logTitle}
        onClick={() => {
          const target = entityClicksLogUrl("campaigns", id);
          if (target) onNavigate(target);
        }}
      >
        Log
      </Button>
    </div>
  );
}

/**
 * Renders the sticky Campaign editor header bar.
 */
export function CampaignEditorTopBar({
  id,
  isNew,
  form,
  setForm,
  qData,
  campaignFlows,
  savePending,
  saveDisabled,
  setMabOpen,
  onRequestSave,
  onNavigate,
}: CampaignEditorTopBarProps) {
  const qc = useQueryClient();
  const saveLabel = savePending ? "Saving…" : isNew ? "Create" : "Save";
  const logTitle = isNew ? "Save first to view click logs" : "View raw click logs for this campaign";

  return (
    <div className="sticky top-[44px] z-10 -mx-4 flex flex-wrap items-center gap-2 border-b border-[var(--tc-border)] bg-[var(--tc-bg)] px-4 pb-3">
      <TextInput
        aria-label="Campaign name"
        style={{ width: 320, maxWidth: "100%" }}
        placeholder="Campaign name (auto-named if left blank)"
        value={String(form.name ?? "")}
        onChange={(e) => {
          const value = e.currentTarget.value;
          setForm((s) => ({ ...s, name: value }));
        }}
      />
      {!String(form.name ?? "").trim() && (
        <Button
          type="button"
          variant="default"
          data-testid="campaign-auto-name"
          onClick={() => {
            const suggested = suggestCampaignName(qc, form, campaignFlows);
            if (suggested) setForm((s) => ({ ...s, name: suggested }));
          }}
        >
          Auto name
        </Button>
      )}
      <CampaignTrackingLink
        campaignId={isNew ? null : (id ?? null)}
        active={String(qData?.state ?? "") === "active"}
        sourceId={String(form.default_source_id ?? "")}
        domainId={String(form.domain_id ?? "")}
        alias={String(form.alias ?? "")}
        inboundParameters={form.inbound_parameters}
      />
      <TopBarActions
        id={id}
        isNew={isNew}
        saveDisabled={saveDisabled}
        saveLabel={saveLabel}
        logTitle={logTitle}
        setMabOpen={setMabOpen}
        onRequestSave={onRequestSave}
        onNavigate={onNavigate}
      />
    </div>
  );
}
