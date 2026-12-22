/**
 * @module web/src/pages/EntityEditor
 * Thin page entry and orchestrator for the M6.3 EntityEditor across all entity types.
 */
import { Button } from "@mantine/core";
import { useParams } from "react-router";
import { refreshEntityCache } from "../lib/entity-cache";
import { sessionIdentity } from "../lib/use-me";
import { CampaignEditorSection } from "./entity-editor/CampaignEditorSection";
import { OffersReadDenied } from "./entity-editor/EditorSharedUi";
import { EntityFormBody } from "./entity-editor/EntityFormBody";
import { FullpageEditorSection } from "./entity-editor/FullpageEditorSection";
import { LandingEditorSection } from "./entity-editor/LandingEditorSection";
import { StandardEditorSection } from "./entity-editor/StandardEditorSection";
import type { EntityEditorProps } from "./entity-editor/types";
import { useEntityEditorState } from "./entity-editor/useEntityEditorState";

/**
 * Top-level EntityEditor entry point. Keys {@link EntityEditorBody} by entity, record ID, and Offer session identity
 * so route transitions between records reset all local form and draft state cleanly.
 */
export default function EntityEditor(props: EntityEditorProps) {
  const { id: routeId } = useParams();
  const offersIdentity = props.name === "offers" ? sessionIdentity() : "";
  const identityKey = `${props.name}:${props.recordId ?? routeId ?? "new"}:${offersIdentity}`;
  return <EntityEditorBody key={identityKey} {...props} />;
}

function EntityEditorBody(props: EntityEditorProps) {
  const { name, embedded } = props;
  const st = useEntityEditorState(props);
  const { config, ui, id, isNew, formId, q, flowState, campaignFlowState } = st;

  const detailError = (
    <div className="px-6 py-5" role="alert">
      <p className="mb-3 text-sm text-[var(--tc-neg)]">{(q.error as Error | null)?.message}</p>
      <Button type="button" variant="default" onClick={() => void q.refetch()}>
        Retry
      </Button>
    </div>
  );

  const renderFormBody = (keys: string[]) => (
    <EntityFormBody
      name={name}
      id={id}
      isNew={isNew}
      keys={keys}
      fields={config.fields}
      form={st.form}
      setForm={st.setForm}
      qData={q.data as Record<string, unknown> | undefined}
      refetchDetail={() => q.refetch()}
      setSeenQData={st.setSeenQData}
      moreHosts={st.moreHosts}
      templatesState={st.templatesQ}
      fieldIssueFor={st.fieldIssueFor}
      fieldErrorId={st.fieldErrorId}
      flowType={st.flowType}
      schemaRows={flowState.schemaRows}
      setSchemaRows={flowState.setSchemaRows}
      schemaMode={flowState.schemaMode}
      setSchemaMode={flowState.setSchemaMode}
      landingPool={flowState.landingPool}
      setLandingPool={flowState.setLandingPool}
      offerPool={flowState.offerPool}
      setOfferPool={flowState.setOfferPool}
      allowLegacyAfter={st.poolDraft.allowLegacyAfter}
      schemaTransferError={flowState.schemaTransferError}
      setSchemaTransferError={flowState.setSchemaTransferError}
      schemaLoadError={flowState.schemaLoadError}
      campaignFlows={campaignFlowState.campaignFlows}
    />
  );

  if (name === "offers" && !st.offersReadable) {
    return <OffersReadDenied onClose={st.close} />;
  }

  if (ui.editor === "fullpage") {
    return (
      <FullpageEditorSection
        name={name}
        id={id}
        isNew={isNew}
        embedded={embedded}
        singular={config.singular}
        ui={ui}
        formId={formId}
        tab={st.tab}
        changeTab={st.changeTab}
        form={st.form}
        setForm={st.setForm}
        qData={q.data as Record<string, unknown> | undefined}
        seenQData={st.seenQData}
        qIsError={q.isError}
        detailError={detailError}
        err={st.err}
        editorValidationError={st.editorValidationError}
        defaultFlowRepairHint={st.defaultFlowRepairHint}
        savePending={st.save.isPending}
        saveDisabled={st.saveDisabled}
        removePending={st.remove.isPending}
        offersBlocked={st.offersBlocked}
        offersIdentity={st.offersIdentity}
        flowType={st.flowType}
        savedFilterCount={flowState.savedFilterCount}
        savedMonitoringCount={flowState.savedMonitoringCount}
        tabKeys={st.tabKeys}
        creation={st.creation}
        monitoringDrafts={flowState.monitoringDrafts}
        setMonitoringDrafts={flowState.setMonitoringDrafts}
        validateMonitoring={flowState.validateMonitoring}
        setFilterDraftCount={flowState.setFilterDraftCount}
        monitoringTasks={flowState.monitoringTasks}
        monitoringFlowChanged={flowState.monitoringFlowChanged}
        onMonitoringFlowChanged={() => {
          flowState.setMonitoringFlowChanged(true);
          flowState.setSchemaLoadError(
            "Monitoring changed this Flow. Your draft has been kept. Reload the latest Flow before saving.",
          );
          void refreshEntityCache(st.qc, "flows", [id!]).then(() =>
            st.qc.refetchQueries({ queryKey: ["entity", "flows", id], exact: true, type: "active" }),
          );
        }}
        onReloadFlow={async () => {
          const result = await q.refetch();
          if (result.error) throw result.error;
          st.setSeenQData(null);
        }}
        editorConfirm={st.editorConfirm}
        setEditorConfirm={st.setEditorConfirm}
        onClose={st.close}
        onNavigate={st.navigate}
        onSubmit={st.submit}
        onDelete={() => st.remove.mutate()}
        renderFormBody={renderFormBody}
      />
    );
  }

  if (ui.editor === "landing") {
    return (
      <LandingEditorSection
        name={name}
        id={id}
        isNew={isNew}
        embedded={embedded}
        ui={ui}
        form={st.form}
        setForm={st.setForm}
        tabKeys={st.tabKeys}
        seenQData={st.seenQData}
        qIsError={q.isError}
        detailError={detailError}
        err={st.err}
        editorValidationError={st.editorValidationError}
        landingError={st.landingError}
        landingMetaCollapsed={st.landingMetaCollapsed}
        setLandingMetaCollapsed={st.setLandingMetaCollapsed}
        landingTabOverride={st.landingTabOverride}
        setLandingTabOverride={st.setLandingTabOverride}
        landingRefs={st.landingRefsQ.data?.references}
        savePending={st.save.isPending}
        saveDisabled={st.saveDisabled}
        onClose={st.close}
        onNavigate={st.navigate}
        onRequestSave={st.requestSave}
        renderFormBody={renderFormBody}
      />
    );
  }

  if (ui.editor === "campaign") {
    return (
      <CampaignEditorSection
        id={id}
        isNew={isNew}
        embedded={embedded}
        singular={config.singular}
        tabs={ui.tabs}
        formId={formId}
        tab={st.tab}
        changeTab={st.changeTab}
        tabKeys={st.tabKeys}
        form={st.form}
        setForm={st.setForm}
        qData={q.data as Record<string, unknown> | undefined}
        seenQData={st.seenQData}
        qIsError={q.isError}
        detailError={detailError}
        err={st.err}
        inboundError={st.inboundError}
        selectorCatalogBlocked={st.selectorCatalogBlocked}
        listsInvalid={st.listsInvalid}
        listsMalformed={st.listsMalformed}
        blacklistSource={st.blacklistSource}
        whitelistSource={st.whitelistSource}
        blackListRepair={st.blackListRepair}
        whiteListRepair={st.whiteListRepair}
        trackingMethod={st.trackingMethod}
        setTrackingMethod={st.setTrackingMethod}
        copied={st.copied}
        setCopied={st.setCopied}
        tracking={st.tracking}
        savePending={st.save.isPending}
        saveDisabled={st.saveDisabled}
        saveSuccess={st.save.isSuccess}
        removePending={st.remove.isPending}
        offersBlocked={st.offersBlocked}
        setMabOpen={campaignFlowState.setMabOpen}
        flowOverlayId={st.flowOverlayId}
        openFlowEditor={st.openFlowEditor}
        renderFlowOverlay={(flowId) => (
          <EntityEditor key={flowId} name="flows" recordId={flowId} returnTo={`/campaigns/${String(id)}`} embedded />
        )}
        campaignFlows={campaignFlowState.campaignFlows}
        flowsLoading={campaignFlowState.flowsQ.isLoading}
        flowsError={campaignFlowState.flowsQ.error}
        refetchFlows={() => campaignFlowState.flowsQ.refetch()}
        flowStats={campaignFlowState.flowStats}
        refetchFlowStats={() => campaignFlowState.flowStatsQ.refetch()}
        favouriteFlowsOnly={campaignFlowState.favouriteFlowsOnly}
        setFavouriteFlowsOnly={campaignFlowState.setFavouriteFlowsOnly}
        statsRange={campaignFlowState.statsRange}
        setStatsRange={campaignFlowState.setStatsRange}
        progressionFlowId={campaignFlowState.progressionFlowId}
        setProgressionFlowId={campaignFlowState.setProgressionFlowId}
        progressionRange={campaignFlowState.progressionRange}
        setProgressionMoment={campaignFlowState.setProgressionMoment}
        flowActionError={campaignFlowState.flowActionError}
        associationBusy={campaignFlowState.associationBusy}
        setAssociationBusy={campaignFlowState.setAssociationBusy}
        associationReset={campaignFlowState.associationReset}
        patchAssociation={campaignFlowState.patchAssociation}
        clonePending={campaignFlowState.cloneFlow.isPending}
        archivePending={campaignFlowState.archiveFlow.isPending}
        onCloneFlow={(flow) => campaignFlowState.cloneFlow.mutate(flow)}
        onDetachFlow={(flowId) => campaignFlowState.detachMutation.mutate(flowId)}
        onArchiveFlow={(flowId) => campaignFlowState.archiveFlow.mutate(flowId)}
        flowOpen={campaignFlowState.flowOpen}
        setFlowOpen={campaignFlowState.setFlowOpen}
        attachOpen={campaignFlowState.attachOpen}
        setAttachOpen={campaignFlowState.setAttachOpen}
        flowForm={campaignFlowState.flowForm}
        setFlowForm={campaignFlowState.setFlowForm}
        flowTab={campaignFlowState.flowTab}
        setFlowTab={campaignFlowState.setFlowTab}
        newFlowType={campaignFlowState.newFlowType}
        newFlowMode={campaignFlowState.newFlowMode}
        setNewFlowMode={campaignFlowState.setNewFlowMode}
        newFlowRows={campaignFlowState.newFlowRows}
        setNewFlowRows={campaignFlowState.setNewFlowRows}
        newLandingPool={campaignFlowState.newLandingPool}
        setNewLandingPool={campaignFlowState.setNewLandingPool}
        newOfferPool={campaignFlowState.newOfferPool}
        setNewOfferPool={campaignFlowState.setNewOfferPool}
        newFilterCount={campaignFlowState.newFilterCount}
        setNewFilterDraftCount={campaignFlowState.setNewFilterDraftCount}
        monitoringDrafts={flowState.monitoringDrafts}
        setMonitoringDrafts={flowState.setMonitoringDrafts}
        validateMonitoring={flowState.validateMonitoring}
        setValidateMonitoring={flowState.setValidateMonitoring}
        newFlowRulesError={campaignFlowState.newFlowRulesError}
        creation={st.creation}
        restoreCreationDraft={st.restoreCreationDraft}
        flowCloseBlocked={st.flowCloseBlocked}
        inlineFlowLayer={st.inlineFlowLayer}
        inlineFlowDialogRef={st.inlineFlowDialogRef}
        onRequestCloseInlineFlow={st.requestCloseInlineFlow}
        onCreateFlow={st.createFlow}
        editorConfirm={st.editorConfirm}
        setEditorConfirm={st.setEditorConfirm}
        onClose={st.close}
        onNavigate={st.navigate}
        onSubmit={st.submit}
        onRequestSave={st.requestSave}
        onRequestSaveAndOpenFlow={st.requestSaveAndOpenFlow}
        onDelete={() => st.remove.mutate()}
        renderFormBody={renderFormBody}
      />
    );
  }

  return (
    <StandardEditorSection
      name={name}
      id={id}
      isNew={isNew}
      embedded={embedded}
      singular={config.singular}
      ui={ui}
      formId={formId}
      tab={st.tab}
      changeTab={st.changeTab}
      tabKeys={st.tabKeys}
      qData={q.data as Record<string, unknown> | undefined}
      seenQData={st.seenQData}
      qIsError={q.isError}
      detailError={detailError}
      err={st.err}
      selectorCatalogBlocked={st.selectorCatalogBlocked}
      flowRulesError={st.flowRulesError}
      inboundError={st.inboundError}
      landingError={st.landingError}
      schemaError={st.schemaError}
      defaultFlowRepairHint={st.defaultFlowRepairHint}
      batchResult={st.batchResult}
      moreHosts={st.moreHosts}
      setMoreHosts={st.setMoreHosts}
      flowType={st.flowType}
      savedFilterCount={flowState.savedFilterCount}
      savedMonitoringCount={flowState.savedMonitoringCount}
      creation={st.creation}
      offersBlocked={st.offersBlocked}
      offersIdentity={st.offersIdentity}
      savePending={st.save.isPending}
      saveDisabled={st.saveDisabled}
      removePending={st.remove.isPending}
      entityModalLayer={st.entityModalLayer}
      entityModalDialogRef={st.entityModalDialogRef}
      entityModalCloseRef={st.entityModalCloseRef}
      editorConfirm={st.editorConfirm}
      setEditorConfirm={st.setEditorConfirm}
      onClose={st.close}
      onNavigate={st.navigate}
      onSubmit={st.submit}
      onDelete={() => st.remove.mutate()}
      renderFormBody={renderFormBody}
    />
  );
}
