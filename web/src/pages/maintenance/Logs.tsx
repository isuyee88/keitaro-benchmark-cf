// Logs.tsx —— Maintenance → Logs（System / Received postbacks / S2S / Traffic / SSL）。
// S2S task/attempt records have separate read-only views.
// Clean log：仅 System（D1 rollup_runs）可删；Received（D1 conversions）无清理入口，Traffic（AE）无删除 API（#14）。
import { useMemo } from "react";
import { Anchor, Button, Table, UnstyledButton } from "@mantine/core";

import { formatDateTime } from "../../lib/display-format";
import CursorPager from "../../components/CursorPager";
import TcDataTable from "../../components/TcDataTable";
import S2SLogs from "./S2SLogs";
import { useHelp } from "../../components/HelpPanel";
import { TAB_LABEL_KEY, TAB_SLUG, TABS, type LogRow } from "./logs/types";
import { useLogsState } from "./logs/useLogsState";
import { LogsToolbar } from "./logs/LogsToolbar";
import { CleanLogModal, LogDetailModal } from "./logs/LogsModals";
import { buildLogsColumns } from "./logs/logsColumns";

export default function Logs() {
  const help = useHelp();
  const state = useLogsState();
  const { t, tab, rows, summary, showSummary, active, isFetching, error, loading } = state;

  const columns = useMemo(
    () => buildLogsColumns(t, state.setSelectedDetail),
    [t, state.setSelectedDetail],
  );

  return (
    <section data-testid="maintenance-logs">
      <header className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="page-title !mb-0">{t("maintenance.logs.title", { defaultValue: "Logs" })}</h1>
        <Anchor
          component="button"
          type="button"
          className="tc-link inline-flex min-h-[44px] items-center gap-1 sm:min-h-0"
          onClick={() => help.open("logs")}
        >
          {t("maintenance.logs.help", { defaultValue: "How to work with logs?" })}
        </Anchor>
      </header>

      <div
        role="tablist"
        aria-label={t("maintenance.logs.typesAria", { defaultValue: "Log types" })}
        onKeyDown={state.onTabKeyDown}
        className="mb-4 flex flex-wrap gap-x-4 gap-y-1 border-b border-[var(--tc-border)] text-sm sm:gap-x-6"
      >
        {TABS.map((tabValue) => (
          <UnstyledButton
            key={tabValue}
            id={`logs-tab-${TAB_SLUG[tabValue]}`}
            type="button"
            role="tab"
            aria-selected={tab === tabValue}
            aria-controls="logs-panel"
            tabIndex={tab === tabValue ? 0 : -1}
            onClick={() => state.switchTab(tabValue)}
            className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-1 py-2.5 text-sm ${
              tab === tabValue
                ? "border-[var(--tc-text)] font-medium text-[var(--tc-text)]"
                : "border-transparent text-[var(--tc-muted)]"
            }`}
          >
            {t(TAB_LABEL_KEY[tabValue], { defaultValue: tabValue })}
          </UnstyledButton>
        ))}
      </div>

      <div role="tabpanel" id="logs-panel" aria-labelledby={`logs-tab-${TAB_SLUG[tab]}`} tabIndex={-1}>
        {tab === "S2S postbacks" ? (
          <S2SLogs />
        ) : tab === "SSL" ? (
          // #1547：不伪造当前时间的 OK 行；如实说明该部署没有 SSL 日志存储 / 证书状态 API。
          <div
            role="status"
            data-testid="ssl-unavailable"
            className="max-w-3xl rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-4 text-sm"
          >
            <h2 className="text-base font-medium text-[var(--tc-text)]">
              {t("maintenance.logs.sslTitle", {
                defaultValue: "SSL / TLS certificate status is not available in this deployment",
              })}
            </h2>
            <p className="mt-2 text-[var(--tc-muted)]">
              {t("maintenance.logs.sslBody", {
                defaultValue:
                  "TLS certificates and renewal are managed by Cloudflare for the custom domain. This deployment does not expose an SSL inspection log store or a certificate status API, so no log rows are shown and no live certificate state is claimed here.",
              })}
            </p>
            <p className="mt-2 text-[var(--tc-muted)]">
              {t("maintenance.logs.sslHint", {
                defaultValue: "To inspect certificates or renewal settings, use the Cloudflare dashboard for the zone.",
              })}
            </p>
          </div>
        ) : (
          <>
            {showSummary && (
              <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="logs-summary">
                {(
                  [
                    {
                      key: "total",
                      label: t("maintenance.logs.summaryTotal", { defaultValue: "Total" }),
                      value: summary.total,
                    },
                    {
                      key: "approved",
                      label: t("maintenance.logs.summaryApproved", { defaultValue: "Approved" }),
                      value: summary.success,
                    },
                    {
                      key: "rejected",
                      label: t("maintenance.logs.summaryRejected", { defaultValue: "Rejected" }),
                      value: summary.failed,
                    },
                  ] as const
                ).map((c) => (
                  <div
                    key={c.key}
                    className="border border-[var(--tc-border)] px-4 py-3"
                    data-testid={`logs-summary-${c.key}`}
                  >
                    <div className="text-xs text-[var(--tc-muted)]">{c.label}</div>
                    <div className="mt-1 text-xl font-medium">{c.value}</div>
                  </div>
                ))}
              </div>
            )}
            {showSummary && (
              <p className="mb-3 text-sm text-[var(--tc-muted)]">
                {t("maintenance.logs.summaryNote", {
                  defaultValue:
                    "Conversion states in the loaded records for the current search. These are not outbound delivery results.",
                })}
              </p>
            )}

            {active && (
              <p className="mb-3 text-sm text-[var(--tc-muted)] [overflow-wrap:anywhere]">
                {tab === "System"
                  ? t("maintenance.logs.searchNoteSystem", {
                      defaultValue:
                        "Search runs on the server across hourly records before the current snapshot, not just this page.",
                    })
                  : t("maintenance.logs.searchNoteOther", {
                      defaultValue:
                        "Search runs on the server and covers every record in the window, not just this page.",
                    })}
                {tab === "System"
                  ? t("maintenance.logs.searchDetailSystem", {
                      defaultValue:
                        " URL columns show the complete path/query with secret values masked. Hour or error text; newest first. ASCII letters ignore case; special characters match literally.",
                    })
                  : t("maintenance.logs.searchDetailWindow", {
                      since: formatDateTime(state.sinceIso, { zone: "UTC" }),
                      until: formatDateTime(state.untilIso, { zone: "UTC" }),
                      defaultValue: ` Seven-day window: ${state.sinceIso} to ${state.untilIso} (UTC, end excluded). ASCII letters ignore case; special characters match literally.`,
                    })}
              </p>
            )}

            <LogsToolbar
              tab={tab}
              search={state.search}
              category={state.category}
              action={state.action}
              level={state.level}
              availableCategories={state.availableCategories}
              hasActiveQuery={Boolean(active)}
              canClean={state.canClean}
              cleanTitle={state.cleanTitle}
              onUpdateUrl={state.updateLogsUrl}
              onReload={state.reload}
              onOpenClean={state.openCleanModal}
            />

            {state.cleanResult && (
              <p role="status" className="mb-2 text-sm text-[var(--tc-muted)]" data-testid="clean-result">
                {state.cleanResult}
              </p>
            )}

            <CleanLogModal
              open={state.cleanOpen}
              cutoff={state.cutoff}
              cleaning={state.cleaning}
              cleanError={state.cleanError}
              onCutoffChange={state.setCutoff}
              onClose={() => state.setCleanOpen(false)}
              onClean={() => void state.clean()}
            />

            {error && (
              <p role="alert" className="mb-2 text-sm text-[var(--tc-neg)]">
                {t("maintenance.logs.loadFailed", {
                  message: (error as Error).message,
                  defaultValue: `Load failed: ${(error as Error).message}`,
                })}
                <Button variant="default" size="xs" className="ml-2" disabled={isFetching} onClick={state.retryActive}>
                  {t("maintenance.logs.retryPage", { defaultValue: "Retry page" })}
                </Button>
              </p>
            )}

            <div data-testid="logs-table">
              <TcDataTable<LogRow>
                rows={rows}
                getKey={(r) => (r.detail ? `admin-${r.detail.id}` : `${r.ts}-${r.level}-${r.context}-${r.message}`)}
                emptyText={t("common.noData", { defaultValue: "No data" })}
                resizableColumns
                storeColumnsKey="logs.columns.v1"
                columnToggleKey="logs.columns-visible.v1"
                fetching={loading}
                // e2e（maintenance-pagination）以 role=cell 的 "No data" 区分空历史与失败首载：
                // 保留真实表格 cell 角色，并在 loading/error 时抑制空态渲染。
                emptyState={
                  !loading && !error && rows.length === 0 ? (
                    <Table w="100%">
                      <Table.Tbody>
                        <Table.Tr>
                          <Table.Td className="py-6 text-center text-[var(--tc-muted)]">
                            {t("common.noData", { defaultValue: "No data" })}
                          </Table.Td>
                        </Table.Tr>
                      </Table.Tbody>
                    </Table>
                  ) : (
                    <></>
                  )
                }
                columns={columns}
              />
            </div>

            <LogDetailModal
              detail={state.selectedDetail}
              logLabel={state.logLabel}
              onClose={() => state.setSelectedDetail(null)}
            />

            {active && (
              <nav
                aria-label={t("maintenance.logs.pagesAria", { defaultValue: "Log pages" })}
                className="mt-3 flex items-center gap-2"
              >
                <CursorPager
                  onPrevious={state.prevPage}
                  previousDisabled={state.window.page === 0 || isFetching}
                  onNext={state.next}
                  nextDisabled={!state.nextCursor || isFetching || !!error}
                  textPrevious={t("maintenance.logs.prev", { defaultValue: "Previous" })}
                  textNext={t("maintenance.logs.next", { defaultValue: "Next" })}
                  ariaPrevious={t("maintenance.logs.prevAria", { defaultValue: "Previous log page" })}
                  ariaNext={t("maintenance.logs.nextAria", { defaultValue: "Next log page" })}
                />
                <span data-testid="logs-page-range" className="text-sm text-[var(--tc-muted)]">
                  {!loading && !error && rows.length > 0
                    ? `${state.window.page * state.pageSize + 1}–${state.window.page * state.pageSize + rows.length}`
                    : ""}
                </span>
              </nav>
            )}
          </>
        )}
      </div>
    </section>
  );
}
