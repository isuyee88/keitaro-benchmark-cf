/**
 * @module web/src/components/MantineEntityList
 * Thin orchestrator for the Mantine 9 + Mantine DataTable entity list page.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { useTranslation } from "react-i18next";
import { Stack, Text } from "@mantine/core";

import CloudflareDomainsPanel from "./CloudflareDomainsPanel";
import ConfirmDialog from "./ConfirmDialog";
import QueryErrorNotice from "./QueryErrorNotice";
import "./MantineEntityList.css";

import { type EntityName } from "../lib/entities";
import { L } from "../lib/ui-label";
import { sessionIdentity } from "../lib/use-me";

import { EntityBulkActions } from "./entity-list/EntityBulkActions";
import { EntityListTable } from "./entity-list/EntityListTable";
import { EntityListToolbar } from "./entity-list/EntityListToolbar";
import { EntityStatusAlerts } from "./entity-list/EntityStatusAlerts";
import { buildEntityColumns } from "./entity-list/columns";
import { entityTr, type PendingConfirm } from "./entity-list/types";
import { useEntityBulkActions } from "./entity-list/useEntityBulkActions";
import { useEntityColumns } from "./entity-list/useEntityColumns";
import { useEntityListState } from "./entity-list/useEntityListState";
import { useEntityRowAndIoActions } from "./entity-list/useEntityRowAndIoActions";
import { useIsNarrow } from "./entity-list/useEntitySyncHooks";

/**
 * Renders the Mantine entity list view for the given entity type, isolated by session identity for offers/campaigns.
 */
export default function MantineEntityList({ name }: { name: EntityName }) {
  useLocation();
  // #538/#486：Offers 与 Campaigns（权限门控的 Flows 投影）按会话身份隔离缓存；换账号即整体重挂载。
  return (
    <MantineEntityListBody key={name === "offers" || name === "campaigns" ? sessionIdentity() : "entity"} name={name} />
  );
}

function useEntityListControllers(name: EntityName, narrow: boolean, onResetCsvInput: () => void) {
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const openConfirm = useCallback((request: PendingConfirm) => setPendingConfirm(request), []);
  const resetBulkRef = useRef<() => void>(() => {});
  const onClearBulkResult = useCallback(() => resetBulkRef.current(), []);

  const cols = useEntityColumns(name, narrow);
  const state = useEntityListState({ name, visibleKeys: cols.visibleKeys, onClearBulkResult });

  const bulk = useEntityBulkActions({
    name,
    selected: state.selected,
    setSelected: state.setSelected,
    pageIds: state.pageIds,
    total: state.total,
    scopeActionable: state.scopeActionable,
    selectionEpoch: state.selectionEpoch,
    listFilters: state.listFilters,
    sortOptions: state.sortOptions,
    offersIdentity: state.offersIdentity,
    campaignsIdentity: state.campaignsIdentity,
    assertListSession: state.assertListSession,
    assertOfferWriteSession: state.assertOfferWriteSession,
    openConfirm,
  });

  useEffect(() => {
    resetBulkRef.current = bulk.resetBulkUiState;
  }, [bulk.resetBulkUiState]);

  const rowIo = useEntityRowAndIoActions({
    name,
    ui: state.ui,
    visibleColumns: cols.visibleColumns,
    listFilters: state.listFilters,
    sortOptions: state.sortOptions,
    flowsColumnVisible: state.flowsColumnVisible,
    dateValue: state.dateValue,
    urlRange: state.urlState.range,
    stats: state.stats,
    statsQ: state.statsQ,
    landingLpQ: state.landingLpQ,
    statsQueryKey: state.statsQueryKey,
    landingLpQueryKey: state.landingLpQueryKey,
    sourceNames: state.sourceNames,
    networkNames: state.networkNames,
    assertOfferReadSession: state.assertOfferReadSession,
    assertCampaignReadSession: state.assertCampaignReadSession,
    assertListSession: state.assertListSession,
    assertOfferWriteSession: state.assertOfferWriteSession,
    openConfirm,
    onResetCsvInput,
  });

  const columnsWithActions = buildEntityColumns({
    name,
    config: state.config,
    narrow,
    writable: state.writable,
    visibleColumns: cols.visibleColumns,
    sortableKeys: state.sortableKeys,
    sort: state.sort,
    order: state.order,
    reorder: cols.reorder,
    columnWidth: cols.columnWidth,
    startResize: cols.startResize,
    resetColumnWidth: cols.resetColumnWidth,
    resizeByKey: cols.resizeByKey,
    sortByColumn: state.sortByColumn,
    stats: state.stats,
    statsLoading: state.statsQ.isLoading,
    statsError: Boolean(state.statsQ.error),
    sourceNames: state.sourceNames,
    networkNames: state.networkNames,
    entityCellText: rowIo.entityCellText,
    duplicate: rowIo.duplicate,
    duplicateBusyId: rowIo.duplicateBusyId,
    cfBusyId: rowIo.cfBusyId,
    recheckBusyIds: rowIo.recheckBusyIds,
    groupDeleteBusyId: rowIo.groupDeleteBusyId,
    onToggleCf: rowIo.toggleCf,
    onRecheckDomain: rowIo.recheckDomain,
    onConfirmDeleteGroup: rowIo.confirmDeleteGroup,
    onExportRow: rowIo.exportRow,
  });

  return { cols, state, bulk, rowIo, columnsWithActions, pendingConfirm, setPendingConfirm };
}

function MantineEntityListBody({ name }: { name: EntityName }) {
  const narrow = useIsNarrow();
  useTranslation();
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const resetCsvInput = useCallback(() => {
    if (csvInputRef.current) csvInputRef.current.value = "";
  }, []);
  const { cols, state, bulk, rowIo, columnsWithActions, pendingConfirm, setPendingConfirm } = useEntityListControllers(
    name,
    narrow,
    resetCsvInput,
  );

  return (
    <Stack gap="sm" className="tc-mantine-page" data-testid={`object-list-${name}`}>
      {name === "offers" && state.writable && (
        <input
          hidden
          ref={csvInputRef}
          type="file"
          accept=".csv,text/csv"
          data-testid={`${name}-csv-input`}
          onChange={(event) => void rowIo.handleOfferCsvFile(event.target.files?.[0])}
        />
      )}

      <EntityListToolbar
        name={name}
        config={state.config}
        ui={state.ui}
        writable={state.writable}
        importBusy={rowIo.importBusy}
        onImportCsvClick={() => csvInputRef.current?.click()}
        dateOpen={state.dateOpen}
        setDateOpen={state.setDateOpen}
        dateValue={state.dateValue}
        rangeLabel={state.rangeLabel}
        refreshing={state.listQ.isFetching || (state.scopedTotals && state.statsQ.isFetching)}
        onRefresh={() =>
          void Promise.all([
            state.qc.invalidateQueries({ queryKey: ["entities", name] }),
            ...(state.scopedTotals ? [state.statsQ.refetch()] : []),
          ])
        }
        search={state.search}
        writeSearch={state.writeSearch}
        state={state.state}
        group={state.group}
        source={state.source}
        network={state.network}
        landing={state.landing}
        withClicks={state.withClicks}
        writeWithClicks={state.writeWithClicks}
        favouriteOnly={state.favouriteOnly}
        writeFavouriteOnly={state.writeFavouriteOnly}
        groupsData={state.groupsQ.data}
        sourcesData={state.sourcesQ.data}
        networksData={state.networksQ.data}
        writeListState={state.writeListState}
        clearSelection={state.clearSelection}
        columnsPopoverProps={{
          name,
          columnsOpen: cols.columnsOpen,
          setColumnsOpen: cols.setColumnsOpen,
          setColumnsDragging: cols.setColumnsDragging,
          dialogDepth: cols.dialogDepth,
          columnsSearch: cols.columnsSearch,
          setColumnsSearch: cols.setColumnsSearch,
          visibleKeys: cols.visibleKeys,
          filteredPickerColumns: cols.filteredPickerColumns,
          allFilteredPickerSelected: cols.allFilteredPickerSelected,
          onSelectAll: cols.selectAllPickerColumns,
          onToggleColumn: cols.toggleColumn,
          onResetColumns: cols.resetColumns,
          onMoveColumn: cols.moveColumn,
          pickerReorder: cols.pickerReorder,
          onPointerDownCapture: cols.onColumnsPanelPointerDownCapture,
        }}
      />

      {state.listQ.isLoading && (
        <Text size="sm" data-testid={`${name}-loading`}>
          {L("Loading…")}
        </Text>
      )}
      <QueryErrorNotice
        scope="list"
        error={state.listQ.error}
        fetching={state.listQ.isFetching}
        onRetry={() => state.listQ.refetch()}
      />
      <QueryErrorNotice
        scope="metrics"
        error={state.statsQ.error}
        fetching={state.statsQ.isFetching}
        onRetry={() => state.statsQ.refetch()}
      />

      <EntityBulkActions
        name={name}
        selectedCount={state.selected.length}
        total={state.total}
        writable={state.writable}
        supportsGroup={state.supportsGroup}
        scopeActionable={state.scopeActionable}
        bulkBusy={bulk.bulkBusy}
        selectAllBusy={bulk.selectAllBusy}
        unknownUnresolved={bulk.unknownUnresolved}
        bulkGroup={bulk.bulkGroup}
        setBulkGroup={bulk.setBulkGroup}
        groupsData={state.groupsQ.data}
        bulkResult={bulk.bulkResult}
        setBulkResult={bulk.setBulkResult}
        unresolved={bulk.unresolved}
        replaceDomain={bulk.replaceDomain}
        setReplaceDomain={bulk.setReplaceDomain}
        replacePreview={bulk.replacePreview}
        setReplacePreview={bulk.setReplacePreview}
        replaceProgress={bulk.replaceProgress}
        replaceUnresolved={bulk.replaceUnresolved}
        onSelectAllMatching={bulk.selectAllMatching}
        onInvertPage={bulk.invertPage}
        onClearSelection={state.clearSelection}
        onBulkEnable={bulk.runBulkEnable}
        onBulkDisable={bulk.runBulkDisable}
        onBulkClone={bulk.runBulkClone}
        onBulkDelete={bulk.runBulkDelete}
        onBulkReport={bulk.runBulkReport}
        onBulkAssign={bulk.runBulkAssign}
        onReconcileUnknown={bulk.reconcileUnknown}
        onReplaceDomain={bulk.runReplaceDomain}
        onReconcileReplaceDomain={bulk.reconcileReplaceDomain}
      />

      <EntityStatusAlerts
        name={name}
        duplicateError={rowIo.duplicateError}
        onClearDuplicateError={() => rowIo.setDuplicateError(null)}
        importError={rowIo.importError}
        onClearImportError={() => rowIo.setImportError(null)}
        importPreview={rowIo.importPreview}
        importBusy={rowIo.importBusy}
        onCloseImportPreview={() => {
          rowIo.setImportPreview(null);
          resetCsvInput();
        }}
        onConfirmOfferImport={rowIo.confirmOfferImport}
        exportError={rowIo.exportError}
        onClearExportError={() => rowIo.setExportError(null)}
        cfError={rowIo.cfError}
        onClearCfError={() => rowIo.setCfError(null)}
        recheckError={rowIo.recheckError}
        onClearRecheckError={() => rowIo.setRecheckError(null)}
        groupDeleteError={rowIo.groupDeleteError}
        onClearGroupDeleteError={() => rowIo.setGroupDeleteError(null)}
      />

      {name === "domains" && state.writable && <CloudflareDomainsPanel />}

      {pendingConfirm && (
        <ConfirmDialog
          open
          title={pendingConfirm.title}
          message={pendingConfirm.message}
          tone={pendingConfirm.tone}
          confirmLabel={pendingConfirm.confirmLabel}
          onConfirm={() => {
            const { onConfirm } = pendingConfirm;
            setPendingConfirm(null);
            onConfirm();
          }}
          onCancel={() => setPendingConfirm(null)}
        />
      )}

      {name === "networks" && (
        <Text size="xs" c="dimmed" data-testid="network-metrics-note">
          {entityTr(
            "entityList.networkMetricsNote",
            "Metrics group offers by their current network. Moving an offer reassigns its historical totals. Offers includes archived offers.",
          )}
        </Text>
      )}

      <EntityListTable
        name={name}
        config={state.config}
        ui={state.ui}
        narrow={narrow}
        writable={state.writable}
        offersReadable={state.offersReadable}
        urlState={state.urlState}
        rows={state.rows}
        total={state.total}
        pages={state.pages}
        page={state.page}
        pageSize={state.pageSize}
        sort={state.sort}
        order={state.order}
        sortableKeys={state.sortableKeys}
        visibleColumns={cols.visibleColumns}
        metricColumns={cols.metricColumns}
        columnsWithActions={columnsWithActions}
        widths={cols.widths}
        columnWidth={cols.columnWidth}
        reorder={cols.reorder}
        listLoading={state.listQ.isLoading}
        listFetching={state.listQ.isFetching}
        listSuccess={state.listQ.isSuccess}
        listPlaceholderData={state.listQ.isPlaceholderData}
        listError={state.listQ.isError}
        statsLoading={state.statsQ.isLoading}
        totals={state.totals}
        totalsReady={state.totalsReady}
        selected={state.selected}
        setSelected={state.setSelected}
        selectedRecords={state.selectedRecords}
        pageIds={state.pageIds}
        scopeActionable={state.scopeActionable}
        jumpValue={state.jumpValue}
        setJumpValue={state.setJumpValue}
        exportBusy={rowIo.exportBusy}
        writeSearch={state.writeSearch}
        writeListState={state.writeListState}
        goToPage={state.goToPage}
        applyJump={state.applyJump}
        prefetchPage={state.prefetchPage}
        clearSelection={state.clearSelection}
        onExportCsv={rowIo.exportCsv}
      />
    </Stack>
  );
}
