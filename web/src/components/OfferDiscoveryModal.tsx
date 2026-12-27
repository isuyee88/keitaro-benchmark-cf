/**
 * @module web/src/components/OfferDiscoveryModal
 * Universal affiliate Offer discovery & selective import modal:
 * 1. Filter remote offers by EPC, CR%, Payout, Commission Rate, Country, Approval Status, or Presets.
 * 2. Preview candidates with "New / Already Synced" badges without writing to D1.
 * 3. Check specific offers and import only the selected ones in a single click.
 */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Badge, Button, Checkbox, Group, Stack, Table, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { OFFER_SYNC_FILTER_PRESETS, type OfferSyncFilters } from "../../../shared/offer-sync-filters";
import { apiFetch } from "../lib/api";
import Modal from "./Modal";
import OfferDiscoveryFilterBar from "./OfferDiscoveryFilterBar";

interface PreviewOfferItem {
  externalOfferId: string;
  name: string;
  payout: number;
  currency: string;
  country?: string | null;
  epc?: number | null;
  conversionRate?: number | null;
  approvalRate?: number | null;
  commissionRate?: number | null;
  alreadySynced: boolean;
  localOfferId: string | null;
}

interface PreviewResponse {
  ok: boolean;
  totalFetched: number;
  matchedCount: number;
  hasEpcOrCrMetrics?: boolean;
  hasFixedPayout?: boolean;
  items: PreviewOfferItem[];
  error?: string;
}

const DEFAULT_FILTERS: OfferSyncFilters = { ...OFFER_SYNC_FILTER_PRESETS[2].filters };

function CandidatesTable({
  items,
  selected,
  onToggle,
  onToggleAll,
}: {
  items: PreviewOfferItem[];
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onToggleAll: () => void;
}) {
  const allSelected = items.length > 0 && items.every((i) => selected.has(i.externalOfferId));
  return (
    <div className="max-h-[360px] overflow-y-auto rounded border border-[var(--tc-border)]">
      <Table fz="xs" highlightOnHover withRowBorders>
        <Table.Thead>
          <Table.Tr>
            <Table.Th w={32}>
              <Checkbox size="xs" checked={allSelected} onChange={onToggleAll} aria-label="全选" />
            </Table.Th>
            <Table.Th>Offer / 品牌</Table.Th>
            <Table.Th>国家</Table.Th>
            <Table.Th className="text-right">EPC</Table.Th>
            <Table.Th className="text-right">CR %</Table.Th>
            <Table.Th className="text-right">佣金 / Payout</Table.Th>
            <Table.Th>状态</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {items.map((item) => (
            <Table.Tr key={item.externalOfferId}>
              <Table.Td>
                <Checkbox
                  size="xs"
                  checked={selected.has(item.externalOfferId)}
                  onChange={() => onToggle(item.externalOfferId)}
                  aria-label={`选择 ${item.name}`}
                />
              </Table.Td>
              <Table.Td>
                <div className="font-medium text-[var(--tc-text)]">{item.name}</div>
                <div className="text-[var(--tc-muted)]">ID: {item.externalOfferId}</div>
              </Table.Td>
              <Table.Td>{item.country || "—"}</Table.Td>
              <Table.Td className="text-right tabular-nums">
                {item.epc != null ? `$${item.epc.toFixed(2)}` : "—"}
              </Table.Td>
              <Table.Td className="text-right tabular-nums">
                {item.conversionRate != null ? `${item.conversionRate.toFixed(2)}%` : "—"}
              </Table.Td>
              <Table.Td className="text-right tabular-nums">
                {item.commissionRate != null ? `${item.commissionRate}%` : `$${item.payout.toFixed(2)}`}
              </Table.Td>
              <Table.Td>
                <Badge size="xs" variant="light" color={item.alreadySynced ? "blue" : "teal"}>
                  {item.alreadySynced ? `已同步 #${item.localOfferId}` : "新 Offer"}
                </Badge>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </div>
  );
}

function useOfferDiscoveryMutations(
  networkId: string,
  filters: OfferSyncFilters,
  selected: ReadonlySet<string>,
  onPreviewSuccess: (res: PreviewResponse) => void,
  onClose: () => void,
) {
  const qc = useQueryClient();
  const previewMut = useMutation({
    mutationFn: () =>
      apiFetch<PreviewResponse>(`/api/admin/networks/${encodeURIComponent(networkId)}/sync/preview`, {
        method: "POST",
        body: JSON.stringify({ filters }),
      }),
    onSuccess: onPreviewSuccess,
    onError: () => {
      notifications.show({
        title: "拉取远端 Offer 失败",
        message: "请确认已保存有效的同步适配器、API URL 与 API Key 后重试。",
        color: "red",
      });
    },
  });

  const importMut = useMutation({
    mutationFn: () =>
      apiFetch<{ inserted?: number; updated?: number; message?: string }>(
        `/api/admin/networks/${encodeURIComponent(networkId)}/sync/run`,
        { method: "POST", body: JSON.stringify({ selectedExternalIds: [...selected] }) },
      ),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["network-sync", networkId] });
      void qc.invalidateQueries({ queryKey: ["entities", "offers"] });
      notifications.show({
        title: "已按需同步选中 Offer",
        message: res.message || `新增 ${res.inserted ?? 0} 条，更新 ${res.updated ?? 0} 条`,
        color: "teal",
      });
      onClose();
    },
    onError: () => {
      notifications.show({ title: "导入失败", message: "同步所选 Offer 时出错，请稍后重试。", color: "red" });
    },
  });

  return { previewMut, importMut };
}

function useOfferDiscoveryState(networkId: string, onClose: () => void) {
  const [presetId, setPresetId] = useState("all_approved");
  const [filters, setFilters] = useState<OfferSyncFilters>(DEFAULT_FILTERS);
  const [countryText, setCountryText] = useState("");
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  const { previewMut, importMut } = useOfferDiscoveryMutations(
    networkId,
    filters,
    selected,
    (res) => {
      setPreview(res);
      setSelected(new Set());
    },
    onClose,
  );

  const applyPreset = (id: string) => {
    setPresetId(id);
    const hit = OFFER_SYNC_FILTER_PRESETS.find((p) => p.id === id);
    if (!hit) return;
    setFilters({ ...hit.filters });
    setCountryText(hit.filters.countries.join(","));
  };

  const patchFilters = (patch: Partial<OfferSyncFilters>) => {
    setPresetId("custom");
    setFilters((cur) => ({ ...cur, ...patch }));
  };

  const handleCountryChange = (raw: string) => {
    setCountryText(raw);
    const codes = raw
      .toUpperCase()
      .split(/[^A-Z]+/)
      .filter((c) => c.length === 2);
    patchFilters({ countries: codes });
  };

  const toggleOne = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleAll = () => {
    const items = preview?.items ?? [];
    const allSelected = items.length > 0 && items.every((i) => selected.has(i.externalOfferId));
    setSelected(allSelected ? new Set() : new Set(items.map((i) => i.externalOfferId)));
  };

  return {
    presetId,
    filters,
    countryText,
    preview,
    selected,
    previewMut,
    importMut,
    applyPreset,
    patchFilters,
    handleCountryChange,
    toggleOne,
    toggleAll,
  };
}

function EmptyMatchHints({ preview, filters }: { preview: PreviewResponse | null; filters: OfferSyncFilters }) {
  if (!preview || preview.totalFetched === 0 || preview.matchedCount > 0) return null;
  const missingEpcCr = preview.hasEpcOrCrMetrics === false && (filters.minEpc != null || filters.minCr != null);
  const missingPayout = preview.hasFixedPayout === false && filters.minPayout != null && filters.minPayout > 0;
  return (
    <>
      {missingEpcCr && (
        <Alert color="yellow" variant="light" py="xs">
          当前联盟 API 未返回 EPC / CR 字段，请清空「最低 EPC / 最低 CR」，改用「最低佣金率 / 国家 / Brand ID（如
          136976, 107127）」筛选。
        </Alert>
      )}
      {missingPayout && (
        <Alert color="yellow" variant="light" py="xs">
          当前拉取的均为百分比分佣（CPS）Offer，无固定美元 Payout（均为 $0）。请清空「最低 Payout」，改用「最低佣金率
          (%)」筛选。
        </Alert>
      )}
    </>
  );
}

export default function OfferDiscoveryModal({
  open,
  networkId,
  onClose,
}: {
  open: boolean;
  networkId: string;
  onClose: () => void;
}) {
  const s = useOfferDiscoveryState(networkId, onClose);
  if (!open) return null;

  return (
    <Modal title="联盟选品筛选与按需导入（EPC / CR / 佣金）" onClose={onClose} width={860}>
      <Stack gap="sm" data-testid="offer-discovery-modal">
        <OfferDiscoveryFilterBar
          filters={s.filters}
          countryText={s.countryText}
          presetId={s.presetId}
          busy={s.previewMut.isPending}
          onPresetChange={s.applyPreset}
          onPatch={s.patchFilters}
          onCountryChange={s.handleCountryChange}
          onPreview={() => s.previewMut.mutate()}
        />
        {s.preview && (
          <Text size="xs" c="dimmed">
            远端共拉取 {s.preview.totalFetched} 条，符合条件 {s.preview.matchedCount} 条
            {s.preview.matchedCount > s.preview.items.length ? `（展示前 ${s.preview.items.length} 条）` : ""}。
          </Text>
        )}
        <EmptyMatchHints preview={s.preview} filters={s.filters} />
        {s.preview && s.preview.items.length > 0 ? (
          <CandidatesTable
            items={s.preview.items}
            selected={s.selected}
            onToggle={s.toggleOne}
            onToggleAll={s.toggleAll}
          />
        ) : (
          <Text size="xs" c="dimmed" py="md" ta="center">
            {s.preview
              ? "当前筛选条件下没有命中的 Offer，请适当放宽 EPC / CR 或国家门槛。"
              : "点击「拉取筛选」查看远端可导入 Offer 列表。"}
          </Text>
        )}
        <Group justify="space-between" mt="xs">
          <Text size="xs" c="dimmed">
            已勾选 {s.selected.size} 个 Offer
          </Text>
          <Group gap="xs">
            <Button size="xs" variant="default" onClick={onClose}>
              关闭
            </Button>
            <Button
              size="xs"
              loading={s.importMut.isPending}
              disabled={s.selected.size === 0}
              data-testid="offer-discovery-import"
              onClick={() => s.importMut.mutate()}
            >
              导入选中 Offer（{s.selected.size}）
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
}
