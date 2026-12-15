// #874 / #881：Trends 桌面端常用维度快捷筛选（Campaign / Country），与 FilterDialog 共享 URL filters 状态。
// #1148：Campaign 改为远程搜索（服务端 q=），不再全量拉取实体目录。
// #1549：aria/placeholder 全部走 i18n。
import { Select } from "@mantine/core";
import { useTranslation } from "react-i18next";
import QueryErrorNotice from "./QueryErrorNotice";
import { useRemoteEntityOptions } from "../lib/use-remote-entity-options";

const QUICK_COUNTRIES = ["US", "GB", "CA", "DE", "FR", "AU", "BR", "IN", "JP", "SG", "NL", "ID", "TH", "VN"] as const;

function patchFilter(filters: Record<string, string>, key: string, value: string | null): Record<string, string> {
  const next = { ...filters };
  if (value) next[key] = value;
  else delete next[key];
  return next;
}

export default function TrendsQuickFilters({
  filters,
  onChange,
}: {
  filters: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
}) {
  const { t } = useTranslation();
  const campaigns = useRemoteEntityOptions("campaigns", filters.campaignId ?? null);

  return (
    <>
      <div className="hidden items-center gap-2 md:flex">
        <Select
          size="xs"
          w={160}
          clearable
          searchable
          aria-label={t("trends.quick.campaignAria", { defaultValue: "Quick filter campaign" })}
          data-testid="trends-quick-campaign"
          placeholder={t("trends.quick.allCampaigns", { defaultValue: "All Campaigns" })}
          comboboxProps={{ zIndex: 350 }}
          data={campaigns.options}
          searchValue={campaigns.search}
          onSearchChange={campaigns.setSearch}
          filter={(input) => input.options}
          loading={campaigns.isFetching}
          value={filters.campaignId ?? null}
          onChange={(val) => onChange(patchFilter(filters, "campaignId", val))}
        />
        <Select
          size="xs"
          w={130}
          clearable
          searchable
          aria-label={t("trends.quick.countryAria", { defaultValue: "Quick filter country" })}
          data-testid="trends-quick-country"
          placeholder={t("trends.quick.allCountries", { defaultValue: "All Countries" })}
          comboboxProps={{ zIndex: 350 }}
          data={QUICK_COUNTRIES.map((c) => ({ value: c, label: c }))}
          value={filters.country ?? null}
          onChange={(val) => onChange(patchFilter(filters, "country", val))}
        />
      </div>
      {/* F-DASH-19：快捷筛选远程实体失败不再静默为空目录——显式错误 + Retry，保留已选值。 */}
      {campaigns.isError ? (
        <div className="w-full" data-testid="trends-quick-campaign-error">
          <QueryErrorNotice
            scope="list"
            error={campaigns.error}
            fetching={campaigns.isFetching}
            onRetry={() => campaigns.refetch()}
          />
        </div>
      ) : null}
    </>
  );
}
