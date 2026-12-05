// #874 / #881：Trends 桌面端常用维度快捷筛选（Campaign / Country），与 FilterDialog 共享 URL filters 状态；交互时才惰性加载实体列表。
import { useState } from "react";
import { Select } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { listAllEntities } from "../lib/entities";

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
  const [loadEntities, setLoadEntities] = useState(false);
  const campaignsQ = useQuery({
    queryKey: ["quick-filter-entities", "campaigns"],
    queryFn: () => listAllEntities("campaigns"),
    enabled: loadEntities,
    staleTime: 60_000,
  });

  const campaignOpts = (campaignsQ.data ?? []).map((row) => ({
    value: String(row.id),
    label: String(row.name ?? row.id),
  }));

  return (
    <div
      className="hidden items-center gap-2 md:flex"
      onFocus={() => setLoadEntities(true)}
      onPointerDown={() => setLoadEntities(true)}
    >
      <Select
        size="xs"
        w={160}
        clearable
        searchable
        aria-label="Quick filter campaign"
        data-testid="trends-quick-campaign"
        placeholder="All Campaigns"
        comboboxProps={{ zIndex: 350 }}
        data={campaignOpts}
        value={filters.campaignId ?? null}
        onChange={(val) => onChange(patchFilter(filters, "campaignId", val))}
      />
      <Select
        size="xs"
        w={130}
        clearable
        searchable
        aria-label="Quick filter country"
        data-testid="trends-quick-country"
        placeholder="All Countries"
        comboboxProps={{ zIndex: 350 }}
        data={QUICK_COUNTRIES.map((c) => ({ value: c, label: c }))}
        value={filters.country ?? null}
        onChange={(val) => onChange(patchFilter(filters, "country", val))}
      />
    </div>
  );
}
