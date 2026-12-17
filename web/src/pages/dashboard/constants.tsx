/**
 * @module web/src/pages/dashboard/constants
 * Static metric options and Recent Clicks column definitions for the Dashboard page.
 */
import DimensionValue from "../../components/DimensionValue";
import EntityRefLink from "../../components/EntityRefLink";
import type { GridColumn } from "../../components/ReportGrid";
import { CLICK_COLUMNS, type ClickRow } from "../../lib/clicks";
import { fmtDateTime } from "../../lib/report";

/**
 * Web performance metrics available in the Dashboard chart metric selector.
 */
export const DASHBOARD_WEB_PERF_CHART_METRICS = [
  { key: "ttbAvg", label: "Worker avg (ms)" },
  { key: "ttfbP75", label: "TTFB P75 (ms)" },
  { key: "lcpP75", label: "LCP P75 (ms)" },
  { key: "clsP75", label: "CLS P75" },
  { key: "inpP75", label: "INP P75 (ms)" },
  { key: "fcpP75", label: "FCP P75 (ms)" },
] as const;

const RECENT_CLICK_UUID = CLICK_COLUMNS.find((column) => column.key === "clickId")!;
const RECENT_CLICK_IP = CLICK_COLUMNS.find((column) => column.key === "ip")!;

/**
 * Column definitions for the Dashboard Recent Clicks table.
 */
export const RECENT_COLUMNS: Array<GridColumn<ClickRow>> = [
  {
    key: "id",
    label: RECENT_CLICK_UUID.label,
    // #463：完整 UUID 长串挤占列宽且不可读；截断显示 + title 保全值（Keitaro 用短 Event id）。
    render: (row) => {
      const full = String(RECENT_CLICK_UUID.value(row));
      return (
        <span className="block max-w-[96px] truncate font-mono text-xs" title={full}>
          {full}
        </span>
      );
    },
    sortValue: (row) => RECENT_CLICK_UUID.value(row),
  },
  { key: "ts", label: "Date and time", render: (row) => fmtDateTime(row.ts), sortValue: (row) => row.ts },
  {
    key: "campaign",
    label: "Campaign",
    // #677：管理首页的 Campaign 引用直达编辑页；标签沿用服务端 labels 回退。
    render: (row) => <EntityRefLink entity="campaigns" id={row.campaignId} label={row.labels?.campaign} />,
    sortValue: (row) => row.labels?.campaign ?? row.campaignId ?? "",
  },
  {
    key: "os",
    label: "OS Logo",
    render: (row) => <DimensionValue kind="os" value={row.os} />,
    sortValue: (row) => row.os,
  },
  {
    key: "browser",
    label: "Browser",
    render: (row) => <DimensionValue kind="browser" value={row.browser} />,
    sortValue: (row) => row.browser,
  },
  {
    key: "ip",
    label: RECENT_CLICK_IP.label,
    render: (row) => <span className="whitespace-nowrap font-mono text-xs">{RECENT_CLICK_IP.value(row)}</span>,
    sortValue: (row) => RECENT_CLICK_IP.value(row),
  },
  {
    key: "dest",
    label: "Destination",
    render: (row) => <EntityRefLink entity="offers" id={row.offerId} label={row.labels?.offer} />,
    sortValue: (row) => row.labels?.offer ?? row.offerId ?? "",
  },
];
